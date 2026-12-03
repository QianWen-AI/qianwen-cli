import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBillingFilterOptions } from '../../src/services/billing-filter-options.js';
import {
  DEFAULT_BILLING_PAYG_NAME_METADATA,
  getPaygBreakdown,
  type BillingPaygCollectionCache,
} from '../../src/services/billing-payg-service.js';
import { BillingQueryContext, type BillingQueryBudget } from '../../src/services/billing-query.js';
import type { BillingPaygOptions } from '../../src/types/billing-payg.js';
import type { Workspace } from '../../src/types/workspace.js';
import { CliError } from '../../src/utils/errors.js';
import {
  billingRowsFixture,
  makeBillingMockApiClient as makeMockApiClient,
} from '../helpers/billing-page-fixture.js';

const NBID = { Success: true, Data: { SellerInfoDto: { Nbid: 'nbid-fixture' } } };
const WORKSPACES = 'zeldaEasy.bailian-dash-workspace.space.listWorkspaces4Agent';
const API_KEYS = 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent';
const MEMORY = 'zeldaEasy.broadscope-bailian.memory-library.getLibrary';
const day: BillingPaygOptions = {
  granularity: 'day',
  from: '2026-11-01',
  to: '2026-11-03',
};

function row(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    HashKey: id,
    OtsKey: `ots-${id}`,
    BillingMonth: '2026-11',
    BillingDate: '2026-11-03',
    CommodityCode: 'service-test',
    CommodityName: 'Service',
    BaseModel: 'base-test',
    ModelName: 'custom-test',
    Currency: 'CNY',
    RequireAmount: '0.10',
    ListPrice: '0.30',
    SavingPlanDeductListPrice: '0.10',
    PromotionAmount: '0.05',
    CouponAmount: '0.05',
    BillQuantity: '10',
    StepQuantityUnit: 'tokens',
    ...extra,
  };
}

function page(rows: Record<string, unknown>[]): Record<string, unknown> {
  return billingRowsFixture(rows);
}

function workspaceRows(): Array<Pick<Workspace, 'tenantId'> & { workspaceId: Workspace['id'] }> {
  return Array.from({ length: 200 }, (_, index) => ({
    workspaceId: `workspace-${index}`,
    tenantId: index + 1,
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-03T08:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Exact fee directory codes and independent returned categories', () => {
  it.each(['Code', 'Value'] as const)(
    'presents Usage for a %s directory that only provides the composite code',
    async (field) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasConsumeSummaryDimensionValues')
            return { Data: [{ [field]: 'Usage_UsageView', Name: 'Pay-as-you-go charges' }] };
          throw new Error(`Unexpected flat action: ${action}`);
        },
      });
      await expect(getBillingFilterOptions(api, 'LINE_ITEM_CATEGORY')).resolves.toEqual({
        items: [{ code: 'Usage', name: 'Pay-as-you-go charges' }],
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
      expect(api.callFlatApi.mock.calls[1]?.[0].params).toEqual({
        DimField: 'LINE_ITEM_CATEGORY',
        ChargeTypes: ['postpaid'],
        Nbid: 'nbid-fixture',
      });
    },
  );

  it.each(['Code', 'Value'] as const)(
    'rejects an unlisted fee type with a %s directory before requesting bills',
    async (field) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasConsumeSummaryDimensionValues')
            return { Data: [{ [field]: 'Usage_UsageView', Name: 'Pay-as-you-go charges' }] };
          throw new Error(`Unexpected flat action: ${action}`);
        },
      });
      const failure = await getPaygBreakdown(api, { ...day, feeType: 'Unlisted' }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      expect(failure).toHaveProperty('hint', expect.stringContaining('"Usage"'));
      expect(failure).toHaveProperty('hint', expect.stringContaining('Pay-as-you-go charges'));
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it.each(['Code', 'Value'] as const)(
    'deduplicates the alias and exact %s code and preserves returned Usage',
    async (field) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasConsumeSummaryDimensionValues')
            return { Data: [{ [field]: 'Usage_UsageView', Name: 'Pay-as-you-go charges' }] };
          if (action === 'MaasListConsumeSummary')
            return page([row('fee-bill', { LineItemCategory: 'Usage' })]);
          throw new Error(`Unexpected flat action: ${action}`);
        },
      });
      const result = await getPaygBreakdown(api, {
        ...day,
        feeType: ['Usage', 'Usage_UsageView'],
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(api.callFlatApi.mock.calls[2]?.[0].params).toMatchObject({
        LineItemCategories: ['Usage_UsageView'],
        Granularity: 'DAILY',
      });
      expect(result.collectionCompleteness).toBe('page');
      expect(result.items).toEqual([
        expect.objectContaining({
          billItemId: 'fee-bill',
          feeType: 'Usage',
          payableAmount: '0.10',
        }),
      ]);
      expect(result.items[0]?.payableAmount).toBe('0.10');
      expect(result).not.toHaveProperty('totals');
    },
  );
});

describe('Optional requests queued behind the shared record budget', () => {
  it('does not dispatch or charge a queued request after optional record exhaustion', async () => {
    const budget: BillingQueryBudget = {
      requests: 0,
      records: 20_000,
      names: 0,
    };
    const ctx = new BillingQueryContext(undefined, budget);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const activeRequest = vi.fn(async () => {
      await gate;
      return 'active complete';
    });
    const queuedRequest = vi.fn(async () => 'must not dispatch');
    const active = Array.from({ length: 4 }, () => ctx.runOptional(activeRequest));
    const queued = ctx.runOptional(queuedRequest);
    // Register rejection handlers before any budget change or waiter wake-up.
    const settled = Promise.allSettled([...active, queued]);
    try {
      await Promise.resolve();
      expect(activeRequest).toHaveBeenCalledTimes(4);
      expect(queuedRequest).not.toHaveBeenCalled();
      expect(budget.requests).toBe(4);
      expect(() => ctx.consumeRecords(1, { optional: true })).toThrow();
      expect(budget.namesStopped).toBe(true);
      expect(budget.records).toBe(20_000);
      expect(ctx.signal.aborted).toBe(false);
      release();
      const results = await settled;
      expect(results.slice(0, 4)).toEqual([
        { status: 'fulfilled', value: 'active complete' },
        { status: 'fulfilled', value: 'active complete' },
        { status: 'fulfilled', value: 'active complete' },
        { status: 'fulfilled', value: 'active complete' },
      ]);
      expect(results[4]).toMatchObject({
        status: 'rejected',
        reason: { code: 'PROTOCOL_ERROR', exitCode: 1 },
      });
      expect(queuedRequest).not.toHaveBeenCalled();
      expect(budget.requests).toBe(4);
    } finally {
      release();
      ctx.close();
      await settled;
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('Only complete identity metadata may enrich complete bills', () => {
  it.each(['second-page-failure', 'no-progress', 'no-progress-at-total', 'empty-tail'] as const)(
    'discards first-page workspace mappings and never reuses them on a later display page: %s',
    async (fault) => {
      const firstWorkspaces = workspaceRows();
      const total = fault === 'no-progress' ? 600 : 400;
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasListConsumeSummary')
            return page([
              row('a', {
                WorkSpaceId: 'workspace-0',
                ApiKeyId: '1',
                JobId: 'memory-a',
                CommodityCode: 'agent_memory_public_cn',
              }),
              row('b', {
                WorkSpaceId: 'workspace-1',
                ApiKeyId: '2',
                JobId: 'memory-b',
                CommodityCode: 'agent_memory_public_cn',
              }),
            ]);
          throw new Error(`Unexpected flat action: ${action}`);
        },
        envelope: async ({ api: name, data }) => {
          if (name === WORKSPACES) {
            if (data.pageNo === 1) return { data: firstWorkspaces, totalCount: total };
            if (fault === 'second-page-failure')
              throw new CliError({
                code: 'NETWORK_ERROR',
                message: 'Offline page failure.',
                exitCode: 3,
              });
            return {
              data:
                fault === 'no-progress' || fault === 'no-progress-at-total' ? firstWorkspaces : [],
              totalCount: total,
            };
          }
          if (name === API_KEYS)
            return {
              items: [
                { id: 1, description: 'untrusted key A' },
                { id: 2, description: 'untrusted key B' },
              ],
              total: 2,
            };
          if (name === MEMORY) return { name: 'untrusted memory name' };
          throw new Error(`Unexpected envelope API: ${name}`);
        },
      });
      const collection: BillingPaygCollectionCache = {};
      for (const displayPage of [1, 2]) {
        const result = await getPaygBreakdown(
          api,
          { ...day, page: displayPage, pageSize: 1 },
          DEFAULT_BILLING_PAYG_NAME_METADATA,
          new Date(),
          collection,
        );
        expect(result.collectionCompleteness).toBe('page');
        expect(result.items).toEqual([
          expect.objectContaining({
            billItemId: displayPage === 1 ? 'a' : 'b',
            apiKeyDescription: null,
            taskOrLibraryName: null,
            jobName: null,
            payableAmount: '0.10',
          }),
        ]);
        expect(result).not.toHaveProperty('totals');
        expect(result).not.toHaveProperty('totalsScope');
        expect(result.pagination).toEqual({
          page: displayPage,
          pageSize: 1,
          totalCount: 2,
          hasMore: displayPage === 1,
        });
        expect(result.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ api: WORKSPACES, errorCode: 'NAME_UNAVAILABLE' }),
            expect.objectContaining({ errorCode: 'NAME_IDENTITY_UNAVAILABLE' }),
          ]),
        );
      }
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasListConsumeSummary',
        'MaasListConsumeSummary',
      ]);
      expect(
        api.callEnvelopeApi.mock.calls.map(([call]) => [
          call.api,
          call.data.pageNo,
          call.data.pageSize,
        ]),
      ).toEqual([
        [WORKSPACES, 1, 200],
        [WORKSPACES, 2, 200],
      ]);
    },
  );

  it.each(['transport', 'business'] as const)(
    'does not adopt first-page API Key descriptions after the second 100/200 page fails: %s',
    async (fault) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasListConsumeSummary')
            return page([
              row('a', { WorkSpaceId: 'workspace-0', ApiKeyId: '1' }),
              row('b', { WorkSpaceId: 'workspace-0', ApiKeyId: '2' }),
            ]);
          throw new Error(`Unexpected flat action: ${action}`);
        },
        envelope: async ({ api: name, data }) => {
          if (name === WORKSPACES)
            return { data: [{ workspaceId: 'workspace-0', tenantId: 1 }], totalCount: 1 };
          if (name === API_KEYS) {
            if (data.pageNo === 1)
              return {
                items: Array.from({ length: 100 }, (_, index) => ({
                  id: index + 1,
                  description: `untrusted description ${index + 1}`,
                })),
                total: 200,
              };
            if (fault === 'transport')
              throw new CliError({
                code: 'NETWORK_ERROR',
                message: 'Offline page failure.',
                exitCode: 3,
              });
            return { success: false, items: [], total: 200 };
          }
          throw new Error(`Unexpected envelope API: ${name}`);
        },
      });
      const collection: BillingPaygCollectionCache = {};
      for (const displayPage of [1, 2]) {
        const result = await getPaygBreakdown(
          api,
          { ...day, page: displayPage, pageSize: 1 },
          DEFAULT_BILLING_PAYG_NAME_METADATA,
          new Date(),
          collection,
        );
        expect(result.collectionCompleteness).toBe('page');
        expect(result.items).toEqual([
          expect.objectContaining({
            billItemId: displayPage === 1 ? 'a' : 'b',
            apiKeyDescription: null,
            payableAmount: '0.10',
          }),
        ]);
        expect(result).not.toHaveProperty('totals');
        expect(result).not.toHaveProperty('totalsScope');
        expect(result.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ api: API_KEYS, errorCode: 'NAME_UNAVAILABLE' }),
          ]),
        );
      }
      expect(
        api.callEnvelopeApi.mock.calls.map(([call]) => [
          call.api,
          call.data.pageNo,
          call.data.pageSize,
          call.switchAgent,
        ]),
      ).toEqual([
        [WORKSPACES, 1, 200, undefined],
        [API_KEYS, 1, 100, 1],
        [API_KEYS, 2, 100, 1],
      ]);
      expect(api.callFlatApi).toHaveBeenCalledTimes(3);
    },
  );
});
