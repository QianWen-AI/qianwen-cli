import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../src/api/api-client.js';
import type { BaseClient, RequestOptions } from '../../src/api/base-client.js';
import { GatewayShapeError } from '../../src/api/request-adapter.js';
import {
  BILLING_FINE_TUNE_NAME_API,
  BILLING_MEMORY_NAME_API,
} from '../../src/types/billing-payg.js';

function client(
  ret = 'SUCCESS::ok',
  status: Record<string, unknown> = { code: 200, success: true },
  variant = false,
) {
  const requests: RequestOptions[] = [];
  const base: BaseClient = {
    request: async <T>(options: RequestOptions): Promise<T> => {
      requests.push(options);
      return {
        code: '200',
        data: variant
          ? { ret: [ret], data: { data: { name: 'verified' }, ...status } }
          : { DataV2: { ret: [ret], data: { data: { name: 'verified' }, ...status } } },
      } as T;
    },
  };
  return { api: createApiClient({ baseClient: base }), requests };
}

function sentData(request: RequestOptions): Record<string, unknown> {
  const body = JSON.parse(request.body ?? '{}') as { params: { Data: string } };
  return JSON.parse(body.params.Data) as Record<string, unknown>;
}

describe('Allowlisted envelopes for billing name lookups', () => {
  const nameRequests = [
    {
      api: BILLING_FINE_TUNE_NAME_API,
      dataMode: 'input' as const,
      data: { jobId: 'job-id', page: 1, itemsPerPage: 1 },
    },
    {
      api: BILLING_MEMORY_NAME_API,
      dataMode: 'request' as const,
      data: { memoryLibraryId: 'library' },
    },
  ];

  it.each(
    nameRequests.flatMap((request) =>
      [false, true].flatMap((variant) =>
        [
          { code: 'FAILED', success: true },
          { code: 200, success: false },
          { code: 200, success: true, failed: true },
          { Code: 'FAILED', Success: true },
          { code: null, success: true },
        ].map((status) => ({ request, variant, status })),
      ),
    ),
  )(
    'rejects business failures and conflicting statuses before unwrapping %#',
    async ({ request, variant, status }) => {
      const { api } = client('SUCCESS::ok', status, variant);
      await expect(api.callEnvelopeApi(request)).rejects.toThrow();
    },
  );

  it.each(
    nameRequests.flatMap((request) =>
      [{}, { code: '200', success: true }].map((status) => ({ request, status })),
    ),
  )(
    'accepts omitted status and recognized success codes for name lookups %#',
    async ({ request, status }) => {
      const { api } = client('SUCCESS::ok', status);
      expect(await api.callEnvelopeApi(request)).toEqual({ name: 'verified' });
    },
  );

  it('preserves the existing reqDTO payload contract', async () => {
    const { api } = client('SUCCESS::ok', { code: 'FAILED', success: false });
    expect(
      await api.callEnvelopeApi({ api: 'zeldaEasy.test.qianwenai.com.read', data: {} }),
    ).toEqual({ name: 'verified' });
  });

  it('preserves input wrapping, tenant, and signal for fine-tuning without adding reqDTO', async () => {
    const { api, requests } = client();
    const controller = new AbortController();
    expect(
      await api.callEnvelopeApi({
        api: BILLING_FINE_TUNE_NAME_API,
        dataMode: 'input',
        data: { jobId: 'job-id', page: 1, itemsPerPage: 1 },
        switchAgent: 7,
        signal: controller.signal,
      }),
    ).toEqual({ name: 'verified' });
    expect(sentData(requests[0]!)).toMatchObject({
      input: { jobId: 'job-id', page: 1, itemsPerPage: 1 },
      cornerstoneParam: { switchAgent: 7, consoleSite: 'QIANWENAI' },
    });
    expect(sentData(requests[0]!)).not.toHaveProperty('reqDTO');
    expect(requests[0]?.signal).toBe(controller.signal);
  });

  it('preserves request wrapping for memory and reqDTO for existing APIs', async () => {
    const { api, requests } = client();
    await api.callEnvelopeApi({
      api: BILLING_MEMORY_NAME_API,
      dataMode: 'request',
      data: { memoryLibraryId: 'library' },
      switchAgent: 8,
    });
    expect(sentData(requests[0]!)).toMatchObject({
      request: { memoryLibraryId: 'library' },
      cornerstoneParam: { switchAgent: 8 },
    });
    expect(sentData(requests[0]!)).not.toHaveProperty('reqDTO');
    await api.callEnvelopeApi({ api: 'zeldaEasy.test.qianwenai.com.read', data: { id: 'legacy' } });
    expect(sentData(requests[1]!)).toHaveProperty('reqDTO', { id: 'legacy' });
    expect(sentData(requests[1]!)).not.toHaveProperty('input');
  });

  it.each([
    {
      api: BILLING_MEMORY_NAME_API,
      dataMode: 'input' as const,
      data: { jobId: 'id', page: 1, itemsPerPage: 1 },
    },
    {
      api: BILLING_FINE_TUNE_NAME_API,
      dataMode: 'request' as const,
      data: { memoryLibraryId: 'id' },
    },
    {
      api: BILLING_FINE_TUNE_NAME_API,
      dataMode: 'input' as const,
      data: { jobId: '', page: 1, itemsPerPage: 1 },
    },
    {
      api: BILLING_FINE_TUNE_NAME_API,
      dataMode: 'input' as const,
      data: { jobId: 'id', page: 1, itemsPerPage: 1, extra: true },
    },
    { api: BILLING_MEMORY_NAME_API, dataMode: 'request' as const, data: { memoryLibraryId: ' ' } },
  ])('rejects an invalid API or payload shape before sending %#', async (options) => {
    const { api, requests } = client();
    await expect(api.callEnvelopeApi(options)).rejects.toBeInstanceOf(GatewayShapeError);
    expect(requests).toHaveLength(0);
  });

  it('keeps existing gateway success rules and flat routing restrictions', async () => {
    const { api } = client('FAIL::denied');
    await expect(
      api.callEnvelopeApi({
        api: BILLING_MEMORY_NAME_API,
        dataMode: 'request',
        data: { memoryLibraryId: 'id' },
      }),
    ).rejects.toThrow('denied');
    await expect(
      api.callEnvelopeApi({ api: BILLING_MEMORY_NAME_API, dataMode: 'flat', data: {} }),
    ).rejects.toBeInstanceOf(GatewayShapeError);
  });
});
