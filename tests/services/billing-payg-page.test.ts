import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadBillingPaygRowsPage,
  type BillingPaygPageCache,
} from '../../src/services/billing-payg-collection.js';
import {
  getPaygBreakdown,
  pageBillingPaygSnapshot,
  type BillingPaygCollectionCache,
} from '../../src/services/billing-payg-service.js';
import { BillingQueryContext } from '../../src/services/billing-query.js';
import type { NormalizedBillingPaygOptions } from '../../src/types/billing-payg.js';
import { makeMockApiClient, type MockApiClient } from '../helpers/service-mocks.js';

const now = new Date('2026-11-03T00:00:00Z');
const nbid = 'nbid-page-fixture';
const options: NormalizedBillingPaygOptions = {
  granularity: 'day',
  from: '2026-11-01',
  to: '2026-11-03',
  page: 9,
  pageSize: 5,
};
const key = (index: number) => `opaque/中文+${index}=%:not-a-row-id`;
const row = (index: number, extra: Record<string, unknown> = {}) => ({
  HashKey: `bill-${index}`,
  OtsKey: `ots-${index}`,
  BillingMonth: '2026-11',
  BillingDate: '2026-11-03',
  CommodityCode: 'service-page',
  CommodityName: 'Page service',
  BaseModel: 'base-page',
  Currency: 'CNY',
  RequireAmount: '0.123456789012',
  ListPrice: '0.30',
  SavingPlanDeductListPrice: null,
  PromotionAmount: '0',
  CouponAmount: '0',
  ...extra,
});

// This models the frontend's server contract, not the client's collection algorithm.
function serverPage(params: Record<string, unknown> = {}, total = 53) {
  const size = Number(params.MaxResults);
  const current = Number(params.CurrentPage);
  const offset = (current - 1) * size;
  const batchOffset = Math.floor((current - 1) / 5) * 5 * size;
  const count = Math.max(0, Math.min(size, total - offset));
  return {
    Success: true,
    Data: Array.from({ length: count }, (_, i) => row(offset + i)),
    TotalCount: total,
    MaxResults: size,
    PrimaryKeys:
      params.PrimaryKeys ??
      Array.from(
        {
          length: Math.max(0, Math.min(5 * size, total - batchOffset)),
        },
        (_, i) => key(batchOffset + i),
      ),
    NextBatchToken: '',
  };
}
function fixture(total = 53) {
  return makeMockApiClient({
    flat: async ({ action, params }) => {
      if (action === 'LoadHumanInfo')
        return { Success: true, Data: { SellerInfoDto: { Nbid: nbid } } };
      expect(action).toBe('MaasListConsumeSummary');
      return serverPage(params, total);
    },
  });
}
function calls(api: MockApiClient) {
  return api.callFlatApi.mock.calls
    .map(([call]) => call)
    .filter((call) => call.action === 'MaasListConsumeSummary');
}
async function load(
  api: MockApiClient,
  input = options,
  cache?: BillingPaygPageCache,
  account = nbid,
) {
  const ctx = new BillingQueryContext(input.signal);
  try {
    return await loadBillingPaygRowsPage(api, ctx, input, account, cache);
  } finally {
    ctx.close();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PAYG daily frontend page contract', () => {
  it('cold-jumps to page 9/size 5 with exactly batch page 6 then target page 9', async () => {
    const api = fixture();
    const result = await load(api);
    expect(result).toEqual({ rows: [row(40), row(41), row(42), row(43), row(44)], totalCount: 53 });
    expect(calls(api).map((call) => call.params.CurrentPage)).toEqual([6, 9]);
    expect(calls(api)[0].params).not.toHaveProperty('PrimaryKeys');
    expect(calls(api)[1].params.PrimaryKeys).toEqual([key(40), key(41), key(42), key(43), key(44)]);
    for (const call of calls(api)) {
      expect(call.params).toMatchObject({
        MaxResults: 5,
        SortName: 'BillingDate',
        SortOrder: 'DESC',
        Granularity: 'DAILY',
        Nbid: nbid,
      });
      expect(call.params).not.toHaveProperty('GroupBy');
      expect(call.params).not.toHaveProperty('NextBatchToken');
      expect(call.params).not.toHaveProperty('ZeroFilter');
    }
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
  });

  it.each([
    { page: 1, pageSize: 1, total: 53, requested: [1], first: 0, length: 1 },
    { page: 4, pageSize: 7, total: 53, requested: [1, 4], first: 21, length: 7 },
    { page: 6, pageSize: 5, total: 53, requested: [6], first: 25, length: 5 },
    { page: 11, pageSize: 5, total: 53, requested: [11], first: 50, length: 3 },
    { page: 10, pageSize: 5, total: 48, requested: [6, 10], first: 45, length: 3 },
    { page: 2, pageSize: 100, total: 103, requested: [1, 2], first: 100, length: 3 },
    { page: 9, pageSize: 5, total: 0, requested: [6, 1], first: -1, length: 0 },
    { page: 10, pageSize: 5, total: 42, requested: [6], first: -1, length: 0 },
    { page: 10000, pageSize: 100, total: 1, requested: [9996], first: -1, length: 0 },
  ])(
    'returns arbitrary/tail/empty/out-of-range page $page/$pageSize, total=$total',
    async ({ page, pageSize, total, requested, first, length }) => {
      const api = fixture(total);
      const result = await load(api, { ...options, page, pageSize });
      expect(result.totalCount).toBe(total);
      expect(result.rows).toHaveLength(length);
      if (length) expect(result.rows[0]).toEqual(row(first));
      else expect(result.rows).toEqual([]);
      expect(calls(api).map((call) => call.params.CurrentPage)).toEqual(requested);
      expect(calls(api).every((call) => call.params.MaxResults === pageSize)).toBe(true);
    },
  );

  it.each([
    { cached: false, requested: [6, 1, 11] },
    { cached: true, requested: [1, 6, 11] },
  ])(
    'preserves the positive total when later batches return zero (cached=$cached)',
    async ({ cached, requested }) => {
      const total = 9;
      const input = { ...options, feeType: 'Usage_UsageView' };
      const api = makeMockApiClient({
        flat: async ({ params }) =>
          Number(params?.CurrentPage) > 1
            ? { Success: true, Data: [], TotalCount: 0, MaxResults: params?.MaxResults }
            : serverPage(params, total),
      });
      const cache: BillingPaygPageCache = {};
      if (cached) await load(api, { ...input, page: 1 }, cache);

      for (const page of [6, 11, 6])
        expect(await load(api, { ...input, page }, cache)).toEqual({ rows: [], totalCount: total });
      expect(await load(api, { ...input, page: 1 }, cache)).toEqual({
        rows: [row(0), row(1), row(2), row(3), row(4)],
        totalCount: total,
      });
      expect(calls(api).map((call) => call.params.CurrentPage)).toEqual(requested);
      for (const { params } of calls(api)) {
        expect(params).toMatchObject({
          Nbid: nbid,
          StartBillingDate: input.from,
          EndBillingDate: input.to,
          LineItemCategories: [input.feeType],
          MaxResults: input.pageSize,
        });
        expect(params).not.toHaveProperty('PrimaryKeys');
        expect(params).not.toHaveProperty('NextBatchToken');
      }
    },
  );

  it.each([100, 100000])('request count does not grow with TotalCount=%i', async (total) => {
    const api = fixture(total);
    expect((await load(api)).rows).toHaveLength(5);
    expect(calls(api)).toHaveLength(2);
    const batchApi = fixture(total);
    expect((await load(batchApi, { ...options, page: 6 })).rows).toHaveLength(5);
    expect(calls(batchApi)).toHaveLength(1);
  });

  it('keeps complete batch keys after target replies with only target keys and caches both loaded pages', async () => {
    const api = fixture();
    const cache: BillingPaygPageCache = {};
    await load(api, options, cache);
    const eighth = await load(api, { ...options, page: 8 }, cache);
    expect(eighth.rows).toEqual([row(35), row(36), row(37), row(38), row(39)]);
    expect(calls(api).map((call) => call.params.CurrentPage)).toEqual([6, 9, 8]);
    expect(calls(api)[2].params.PrimaryKeys).toEqual([key(35), key(36), key(37), key(38), key(39)]);
    await load(api, options, cache);
    await load(api, { ...options, page: 6 }, cache);
    expect(calls(api)).toHaveLength(3);
  });

  it.each([
    { pageSize: 7 },
    { from: '2026-11-02' },
    { to: '2026-11-02' },
    { workspaceId: 'other-workspace' },
    { service: 'other-service' },
    { model: 'other-model' },
    { apiKeyId: 'other-key' },
    { feeType: 'Other_Selector' },
    { productionStep: 'other-step' },
  ])('isolates cached batch/page scope for %j', async (change) => {
    const api = fixture();
    const cache: BillingPaygPageCache = {};
    await load(api, options, cache);
    const scopedApi = makeMockApiClient({
      flat: async ({ params }) => {
        const response = serverPage(params, 100);
        response.Data = response.Data.map((raw) => ({
          ...raw,
          ...(change.workspaceId ? { WorkSpaceId: change.workspaceId } : {}),
          ...(change.service ? { CommodityCode: change.service } : {}),
          ...(change.model ? { BaseModel: change.model } : {}),
          ...(change.apiKeyId ? { ApiKeyId: change.apiKeyId } : {}),
          ...(change.productionStep ? { MaasType: change.productionStep } : {}),
          BillingDate: change.to ?? change.from ?? '2026-11-03',
        }));
        return response;
      },
    });
    // Keep the same client identity while changing its external server handler.
    api.callFlatApi.mockImplementation(scopedApi.callFlatApi);
    await load(api, { ...options, ...change }, cache);
    expect(calls(api).map((call) => call.params.CurrentPage)).toEqual([6, 9, 6, 9]);
  });

  it('isolates account and API client identities when reusing a page cache', async () => {
    const api = fixture();
    const cache: BillingPaygPageCache = {};
    await load(api, options, cache);
    await load(api, options, cache, 'other-account');
    expect(calls(api)).toHaveLength(4);
    expect(calls(api)[2].params.Nbid).toBe('other-account');
    const other = fixture();
    await load(other, options, cache);
    expect(calls(other)).toHaveLength(2);
  });

  it('preserves backend row order rather than sorting by HashKey', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) => ({
        ...serverPage(params, 3),
        Data: [row(9), row(1), row(7)],
      }),
    });
    expect((await load(api, { ...options, page: 1, pageSize: 3 })).rows).toEqual([
      row(9),
      row(1),
      row(7),
    ]);
  });

  it('forwards every plural filter exactly, including opaque punctuation and fee selector/category differences', async () => {
    const input = {
      ...options,
      service: ['service+a,1', 'service:b'],
      model: ['base+a', 'base:b'],
      apiKeyId: ['key/a', 'deleted+key'],
      workspaceId: 'workspace/中文',
      feeType: ['Usage_UsageView', 'Future_Composite_Code'],
      productionStep: ['inference', 'training'],
    };
    const api = makeMockApiClient({
      flat: async ({ params }) => {
        const response = serverPage(params);
        response.Data = response.Data.map((raw) => ({
          ...raw,
          CommodityCode: 'service+a,1',
          BaseModel: 'base+a',
          ApiKeyId: 'deleted+key',
          WorkSpaceId: input.workspaceId,
          MaasType: 'inference',
          LineItemCategory: 'Usage',
        }));
        return response;
      },
    });
    const result = await load(api, input);
    expect(result.rows.map((item) => item.HashKey)).toEqual([
      'bill-40',
      'bill-41',
      'bill-42',
      'bill-43',
      'bill-44',
    ]);
    expect(result.rows.map((item) => item.LineItemCategory)).toEqual([
      'Usage',
      'Usage',
      'Usage',
      'Usage',
      'Usage',
    ]);
    for (const call of calls(api))
      expect(call.params).toMatchObject({
        CommodityCodes: input.service,
        CommodityCodeFilter: 'IN',
        BaseModels: input.model,
        ApiKeyIds: input.apiKeyId,
        WorkSpaceIds: [input.workspaceId],
        LineItemCategories: input.feeType,
        MaasTypes: input.productionStep,
      });
  });

  it.each([
    null,
    [],
    {},
    { Data: null, TotalCount: 53, MaxResults: 5 },
    { Data: [null], TotalCount: 1, MaxResults: 5 },
    { ...serverPage({ CurrentPage: 6, MaxResults: 5 }), Success: false },
    { ...serverPage({ CurrentPage: 6, MaxResults: 5 }), success: false },
    { ...serverPage({ CurrentPage: 6, MaxResults: 5 }), Code: '500' },
    ...[undefined, -1, 1.5, 'bad'].map((TotalCount) => ({
      ...serverPage({ CurrentPage: 6, MaxResults: 5 }),
      TotalCount,
    })),
    ...[undefined, 0, 100, 'bad'].map((MaxResults) => ({
      ...serverPage({ CurrentPage: 6, MaxResults: 5 }),
      MaxResults,
    })),
    ...[undefined, [], [key(25)], { bad: true }].map((PrimaryKeys) => ({
      ...serverPage({ CurrentPage: 6, MaxResults: 5 }),
      PrimaryKeys,
    })),
    { ...serverPage({ CurrentPage: 6, MaxResults: 5 }), Data: [row(25)] },
    {
      ...serverPage({ CurrentPage: 6, MaxResults: 5 }),
      Data: [row(25, { HashKey: null, OtsKey: null }), row(26), row(27), row(28), row(29)],
    },
  ])(
    'rejects malformed batch response without target request or cache pollution %#',
    async (response) => {
      let fail = true;
      const api = makeMockApiClient({
        flat: async ({ params }) => (fail ? response : serverPage(params)),
      });
      const cache: BillingPaygPageCache = {};
      await expect(load(api, options, cache)).rejects.toMatchObject({
        code: 'PROTOCOL_ERROR',
        exitCode: 1,
      });
      expect(calls(api)).toHaveLength(1);
      fail = false;
      expect((await load(api, options, cache)).rows[0]).toEqual(row(40));
      expect(calls(api).map((call) => call.params.CurrentPage)).toEqual([6, 6, 9]);
    },
  );

  it.each([
    'empty',
    'truncated',
    'total-change',
    'max-results',
    'identity-conflict',
    'alias-conflict',
    'out-of-range',
    'success',
  ])(
    'rejects target %s and retries the failed target without a successful cached page',
    async (fault) => {
      let fail = true;
      const api = makeMockApiClient({
        flat: async ({ params }) => {
          const response = serverPage(params);
          if (Number(params?.CurrentPage) !== 9 || !fail) return response;
          if (fault === 'empty') return { ...response, Data: [] };
          if (fault === 'truncated') return { ...response, Data: [row(40)] };
          if (fault === 'total-change') return { ...response, TotalCount: 54 };
          if (fault === 'max-results') return { ...response, MaxResults: 100 };
          if (fault === 'success') return { ...response, Success: false };
          const changed =
            fault === 'identity-conflict'
              ? row(25, { RequireAmount: '999' })
              : fault === 'alias-conflict'
                ? row(40, { OtsKey: 'ots-25' })
                : row(40, { BillingDate: '2026-10-01' });
          return { ...response, Data: [changed, row(41), row(42), row(43), row(44)] };
        },
      });
      const cache: BillingPaygPageCache = {};
      await expect(load(api, options, cache)).rejects.toMatchObject({
        code: 'PROTOCOL_ERROR',
        exitCode: 1,
      });
      fail = false;
      const result = await load(api, options, cache);
      expect(result.rows).toEqual([row(40), row(41), row(42), row(43), row(44)]);
      const before = calls(api).length;
      await load(api, options, cache);
      expect(calls(api)).toHaveLength(before);
    },
  );

  it.each(['batch', 'target'] as const)(
    'cancels a pending %s page and does not cache late success',
    async (stage) => {
      const controller = new AbortController();
      let resolveLate: ((response: unknown) => void) | undefined;
      let blocked = true;
      const api = makeMockApiClient({
        flat: async ({ params }) => {
          if (blocked && Number(params?.CurrentPage) === (stage === 'batch' ? 6 : 9))
            return new Promise((resolve) => {
              resolveLate = resolve;
            });
          return serverPage(params);
        },
      });
      const cache: BillingPaygPageCache = {};
      const pending = load(api, { ...options, signal: controller.signal }, cache);
      const assertion = expect(pending).rejects.toMatchObject({
        code: 'INTERRUPTED',
        exitCode: 130,
      });
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await assertion;
      resolveLate?.(serverPage({ CurrentPage: stage === 'batch' ? 6 : 9, MaxResults: 5 }));
      await vi.advanceTimersByTimeAsync(0);
      blocked = false;
      expect((await load(api, options, cache)).rows[0]).toEqual(row(40));
      expect(
        calls(api).filter((call) => call.params.CurrentPage === (stage === 'batch' ? 6 : 9)),
      ).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('uses one unchanged 30-second deadline for batch and target, not a fresh target timeout', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) =>
        Number(params?.CurrentPage) === 6
          ? new Promise((resolve) => setTimeout(() => resolve(serverPage(params)), 20_000))
          : new Promise(() => {}),
    });
    const pending = load(api);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'NETWORK_ERROR', exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    expect(calls(api)).toHaveLength(2);
    expect(calls(api)[0].signal).toBe(calls(api)[1].signal);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('PAYG day projection and monthly non-regression', () => {
  it('serializes only page data without totals/totalsScope, preserving precise signed/null fields', async () => {
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: nbid } } };
        const response = serverPage(params, 2);
        response.Data = [
          row(0, { RequireAmount: '9007199254740993.123456789012', Currency: null }),
          row(1, { RequireAmount: '-0.000000000001' }),
        ];
        return response;
      },
    });
    const result = await getPaygBreakdown(api, { granularity: 'day', pageSize: 2 }, undefined, now);
    const json = JSON.parse(JSON.stringify(result));
    expect(json).not.toHaveProperty('totals');
    expect(json).not.toHaveProperty('totalsScope');
    expect(json.collectionCompleteness).toBe('page');
    expect(json.items).toMatchObject([
      {
        payableAmount: '9007199254740993.123456789012',
        currency: null,
        subscriptionDeduction: null,
        listPrice: '0.30',
      },
      { payableAmount: '-0.000000000001', currency: 'CNY', subscriptionDeduction: null },
    ]);
    expect(json.pagination).toEqual({ page: 1, pageSize: 2, totalCount: 2, hasMore: false });
    expect(calls(api)).toHaveLength(1);
  });

  it('enriches only the target page and shares directory/name/page caches within the command collection', async () => {
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: nbid } } };
        if (action === 'MaasConsumeSummaryDimensionValues')
          return { Data: [{ Code: 'knowledge', Name: 'Knowledge' }] };
        const response = serverPage(params);
        response.Data = response.Data.map((raw) => ({
          ...raw,
          CommodityCode: 'knowledge',
          WorkSpaceId: 'ws',
          JobId: `object-${raw.HashKey}`,
        }));
        return response;
      },
      envelope: async ({ api: name, data }) =>
        name.includes('listWorkspaces')
          ? { data: [{ workspaceId: 'ws', tenantId: 1 }], totalCount: 1 }
          : { id: data?.knowledgeBaseId, name: `name-${data?.knowledgeBaseId}` },
    });
    const collection: BillingPaygCollectionCache = {};
    const metadata = { objectKinds: new Map([['knowledge', 'knowledgebase' as const]]) };
    const query = { ...options, service: 'knowledge' };
    const first = await getPaygBreakdown(api, query, metadata, now, collection);
    expect(first.items).toHaveLength(5);
    expect(first.items[0]).toMatchObject({
      billItemId: 'bill-40',
      taskOrLibraryName: 'name-object-bill-40',
    });
    expect(
      api.callEnvelopeApi.mock.calls
        .filter(([call]) => call.data?.knowledgeBaseId)
        .map(([call]) => call.data.knowledgeBaseId),
    ).toEqual([
      'object-bill-40',
      'object-bill-41',
      'object-bill-42',
      'object-bill-43',
      'object-bill-44',
    ]);
    const before = api.callFlatApi.mock.calls.length;
    await getPaygBreakdown(api, query, metadata, now, collection);
    expect(api.callFlatApi).toHaveBeenCalledTimes(before);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(6);
    await getPaygBreakdown(api, { ...query, page: 8 }, metadata, now, collection);
    expect(calls(api).map((call) => call.params.CurrentPage)).toEqual([6, 9, 8]);
    expect(
      api.callFlatApi.mock.calls.filter(
        ([call]) => call.action === 'MaasConsumeSummaryDimensionValues',
      ),
    ).toHaveLength(1);
    expect(
      api.callEnvelopeApi.mock.calls.filter(([call]) => call.api.includes('listWorkspaces')),
    ).toHaveLength(1);
    expect(collection.budget?.names).toBe(11);
    expect(collection.budget?.requests).toBe(16);
  });

  it('keeps complete monthly service+model grouping and precise row amounts across raw pages and local display pages', async () => {
    const records = [
      row(0, { RequireAmount: '0.123456789011' }),
      ...Array.from({ length: 99 }, (_, i) => row(i + 1, { RequireAmount: '0' })),
      row(100, { RequireAmount: '0.000000000001' }),
      row(101, {
        CommodityCode: 'service-b',
        CommodityName: 'Service B',
        BaseModel: 'base-b',
        RequireAmount: '0.20',
      }),
    ];
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: nbid } } };
        expect(params?.Granularity).toBe('MONTHLY');
        expect(params).not.toHaveProperty('SortName');
        const offset = (Number(params?.CurrentPage) - 1) * Number(params?.MaxResults);
        return {
          Data: records.slice(offset, offset + Number(params?.MaxResults)),
          TotalCount: 102,
          MaxResults: params?.MaxResults,
          PrimaryKeys: records.map((_, i) => key(i)),
          NextBatchToken: '',
        };
      },
    });
    const result = await getPaygBreakdown(api, { granularity: 'month' }, undefined, now);
    expect(result.collectionCompleteness).toBe('complete');
    expect(result.items).toMatchObject([
      { serviceName: 'Page service', model: 'base-page', payableAmount: '0.123456789012' },
      { serviceName: 'Service B', model: 'base-b', payableAmount: '0.20' },
    ]);
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
    expect(calls(api)).toHaveLength(2);
    const second = pageBillingPaygSnapshot(result, 2, 1);
    expect(second.items).toEqual([result.items[1]]);
    expect(second).not.toHaveProperty('totals');
    expect(second.collectionCompleteness).toBe('complete');
    expect(calls(api)).toHaveLength(2);
  });
});
