import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enrichBillingPaygPage,
  DEFAULT_BILLING_PAYG_NAME_METADATA,
  getPaygBreakdown,
  pageBillingPaygSnapshot,
  validateBillingPaygOptions,
  type BillingPaygCollectionCache,
} from '../../src/services/billing-payg-service.js';
import { BillingQueryContext } from '../../src/services/billing-query.js';
import type {
  BillingPaygDayItem,
  BillingPaygDiagnostic,
  BillingPaygOptions,
} from '../../src/types/billing-payg.js';
import {
  billingRowsFixture,
  makeBillingMockApiClient as makeMockApiClient,
} from '../helpers/billing-page-fixture.js';
import { collectBillingPaygRows } from '../../src/services/billing-payg-collection.js';
import { createApiClient } from '../../src/api/api-client.js';
import type { BaseClient, RequestOptions } from '../../src/api/base-client.js';
import {
  getBillingFilterOptions,
  loadBillingFilterOptions,
} from '../../src/services/billing-filter-options.js';
import { CliError } from '../../src/utils/errors.js';

const NBID = { Success: true, Data: { SellerInfoDto: { Nbid: 'nbid-fixture' } } };
const day: BillingPaygOptions = { granularity: 'day' };
async function collectRaw(
  api: ReturnType<typeof makeMockApiClient>,
  input: BillingPaygOptions = day,
  ctx = new BillingQueryContext(input.signal),
) {
  try {
    return await collectBillingPaygRows(api, ctx, validateBillingPaygOptions(input));
  } finally {
    ctx.close();
  }
}
const filterDiscoveryHint = (dimension: string) =>
  `Run: qianwen billing payg-breakdown --list-filter-values ${dimension} to view available codes and names.`;

function row(id = 'bill-1', extra: Record<string, unknown> = {}): Record<string, unknown> {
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

function page(rows: unknown[], total = rows.length, token = ''): Record<string, unknown> {
  if (!token && total === rows.length) return billingRowsFixture(rows);
  return {
    Data: rows,
    TotalCount: total,
    MaxResults: 100,
    NextBatchToken: token,
    ...(token ? { PrimaryKeys: rows.map((_, i) => `opaque-${token}-${i}`) } : {}),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-03T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PAYG dynamic filter options', () => {
  const automaticFilters = [
    {
      key: 'service',
      dimension: 'COMMODITY_CODE',
      parameter: 'CommodityCodes',
      field: 'CommodityCode',
    },
    { key: 'model', dimension: 'BASE_MODEL', parameter: 'BaseModels', field: 'BaseModel' },
    {
      key: 'feeType',
      dimension: 'LINE_ITEM_CATEGORY',
      parameter: 'LineItemCategories',
      field: 'LineItemCategory',
    },
    { key: 'productionStep', dimension: 'MAAS_TYPE', parameter: 'MaasTypes', field: 'MaasType' },
  ] as const;

  it.each(automaticFilters)(
    'sends exact deduplicated $key codes and only checks the directory when needed',
    async ({ key, dimension, parameter, field }) => {
      const code = 'dynamic+code,part:1';
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasConsumeSummaryDimensionValues') {
            expect(params).toEqual({
              DimField: dimension,
              ChargeTypes: ['postpaid'],
              Nbid: 'nbid-fixture',
            });
            return { Data: [{ Code: code, Name: 'Available dynamic value' }] };
          }
          return page([row('selected', { [field]: code })]);
        },
      });
      const result = await getPaygBreakdown(api, { ...day, [key]: [code, code] });
      expect(result.items).toHaveLength(1);
      const calls = api.callFlatApi.mock.calls.map(([call]) => call);
      expect(calls.map((call) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(calls[1]).toMatchObject({
        product: 'BssOpenAPI-V3',
        params: { DimField: dimension, ChargeTypes: ['postpaid'], Nbid: 'nbid-fixture' },
      });
      expect(calls.at(-1)!.params).toHaveProperty(parameter, [code]);
      expect(new Set(calls.map((call) => call.signal)).size).toBe(1);
    },
  );

  it.each(
    automaticFilters.flatMap((filter) =>
      (filter.key === 'service' || filter.key === 'model'
        ? (['day', 'month'] as const)
        : (['day'] as const)
      ).flatMap((granularity) =>
        ['both', 'first-only', 'empty'].map((result) => ({ ...filter, granularity, result })),
      ),
    ),
  )(
    '$granularity keeps both deduplicated $key selections in every request with $result results',
    async ({ key, dimension, parameter, field, granularity, result }) => {
      const codes = ['dynamic+a,part:1', 'dynamic+b,part:2'];
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasConsumeSummaryDimensionValues') {
            expect(params?.DimField).toBe(dimension);
            return { Data: codes.map((Code) => ({ Code, Name: Code })) };
          }
          if (result === 'empty') return page([]);
          if (granularity === 'day')
            return page([
              row('first', { [field]: key === 'feeType' ? 'RAW_CATEGORY' : codes[0] }),
              row('second', {
                [field]:
                  key === 'feeType' ? 'RAW_CATEGORY' : result === 'both' ? codes[1] : codes[0],
              }),
            ]);
          const second = !!params?.NextBatchToken;
          const selected = result === 'both' && second ? codes[1] : codes[0];
          return page(
            [
              row(second ? 'second' : 'first', {
                [field]: key === 'feeType' ? 'RAW_CATEGORY' : selected,
              }),
            ],
            2,
            second ? '' : 'next-fixture',
          );
        },
      });
      const output = await getPaygBreakdown(api, {
        granularity,
        [key]: [codes[0], codes[1], codes[0]],
        pageSize: 1,
      });
      const bills = api.callFlatApi.mock.calls
        .map(([call]) => call)
        .filter((call) => call.action === 'MaasListConsumeSummary');
      expect(bills).toHaveLength(result === 'empty' || granularity === 'day' ? 1 : 2);
      for (const bill of bills) {
        expect(bill.params).toHaveProperty(parameter, codes);
        expect(bill.params).toHaveProperty(
          'Granularity',
          granularity === 'day' ? 'DAILY' : 'MONTHLY',
        );
      }
      expect(output).not.toHaveProperty('totals');
      if (result !== 'empty') {
        const expectedAmount = granularity === 'month' && result === 'first-only' ? '0.20' : '0.10';
        expect(output.items.map((item) => item.payableAmount)).toEqual([expectedAmount]);
      }
      if (granularity === 'month' && key === 'model' && result !== 'empty')
        expect(output.items[0]).toHaveProperty('model', codes[0]);
      if (result === 'empty') expect(output.items).toEqual([]);
    },
  );

  it('combines monthly service and BaseModel selections without dropping repeated values across pages', async () => {
    const services = ['service-a', 'service-b'];
    const models = ['base-a', 'base-b'];
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return {
            Data: (params?.DimField === 'COMMODITY_CODE' ? services : models).map((Code) => ({
              Code,
              Name: Code,
            })),
          };
        const second = !!params?.NextBatchToken;
        return page(
          [
            row(second ? 'second' : 'first', {
              CommodityCode: services[second ? 1 : 0],
              BaseModel: models[second ? 0 : 1],
              ModelName: 'custom display name',
            }),
          ],
          2,
          second ? '' : 'next-fixture',
        );
      },
    });
    const output = await getPaygBreakdown(api, {
      granularity: 'month',
      service: [...services, services[0]],
      model: [...models, models[0]],
      pageSize: 10,
    });
    const bills = api.callFlatApi.mock.calls
      .map(([call]) => call)
      .filter((call) => call.action === 'MaasListConsumeSummary');
    expect(bills).toHaveLength(2);
    for (const bill of bills)
      expect(bill.params).toMatchObject({
        CommodityCodes: services,
        CommodityCodeFilter: 'IN',
        BaseModels: models,
        Granularity: 'MONTHLY',
      });
    expect(output.items).toEqual([
      expect.objectContaining({ model: 'base-b', payableAmount: '0.10' }),
      expect.objectContaining({ model: 'base-a', payableAmount: '0.10' }),
    ]);
    expect(output).not.toHaveProperty('totals');
  });

  it.each(automaticFilters)(
    'shows available codes and names for unlisted $key without requesting bills',
    async ({ key, dimension }) => {
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action === 'LoadHumanInfo') return NBID;
          expect(params?.DimField).toBe(dimension);
          return {
            Data: [
              { Code: 'available-code', Name: 'Available name' },
              { Code: 'second-code', Name: 'Second name' },
            ],
          };
        },
      });
      const failure = await getPaygBreakdown(api, { ...day, [key]: 'not-listed' }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      for (const text of ['available-code', 'Available name', 'second-code', 'Second name'])
        expect(failure).toHaveProperty('hint', expect.stringContaining(text));
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it.each(automaticFilters)(
    'reports no available options from a successful empty $dimension directory for $key without requesting bills',
    async ({ key }) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : { Data: [] }),
      });
      await expect(getPaygBreakdown(api, { ...day, [key]: 'not-listed' })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
        hint: expect.stringMatching(/no.*available|没有.*可用|暂无.*可用/i),
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it('returns a successful empty collection for an exact API key with no matching bill', async () => {
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues') {
          expect(params?.DimField).toBe('COMMODITY_CODE');
          return { Data: [{ Code: 'sfm_inference_public_cn', Name: '大模型推理' }] };
        }
        expect(params).toMatchObject({
          CommodityCodes: ['sfm_inference_public_cn'],
          ApiKeyIds: ['xxx'],
        });
        return page([]);
      },
    });
    const result = await getPaygBreakdown(api, { ...day, service: '大模型推理', apiKeyId: 'xxx' });
    expect(result.items).toEqual([]);
    expect(result.pagination.totalCount).toBe(0);
    expect(
      api.callFlatApi.mock.calls.map(([call]) => call.params?.DimField).filter(Boolean),
    ).toEqual(['COMMODITY_CODE']);
  });

  it('rejects the entire query without requesting bills when one model is unlisted even if the service is valid', async () => {
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return {
            Data:
              params?.DimField === 'COMMODITY_CODE'
                ? [{ Code: 'selected-service', Name: 'Available service' }]
                : [{ Code: 'selected-model', Name: 'Available model' }],
          };
        return page([]);
      },
    });
    const failure = await getPaygBreakdown(api, {
      ...day,
      service: 'selected-service',
      model: ['selected-model', 'unlisted-model'],
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    for (const text of ['selected-model', 'Available model'])
      expect(failure).toHaveProperty('hint', expect.stringContaining(text));
    const calls = api.callFlatApi.mock.calls.map(([call]) => call);
    expect(calls.filter((call) => call.action === 'MaasListConsumeSummary')).toHaveLength(0);
    expect(
      new Set(
        calls
          .filter((call) => call.action === 'MaasConsumeSummaryDimensionValues')
          .map((call) => call.params?.DimField),
      ),
    ).toEqual(new Set(['COMMODITY_CODE', 'BASE_MODEL']));
  });

  it('revalidates directories after the account changes on the same client and skips bills for an empty directory', async () => {
    let nbid = 'first-account';
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: nbid } } };
        if (action === 'MaasConsumeSummaryDimensionValues')
          return {
            Data:
              params?.Nbid === 'first-account'
                ? [{ Code: 'selected-model', Name: 'First account model' }]
                : [],
          };
        return page([row('first-account-bill', { BaseModel: 'selected-model' })]);
      },
    });
    await getPaygBreakdown(api, { ...day, model: 'selected-model' });
    nbid = 'second-account';
    await expect(getPaygBreakdown(api, { ...day, model: 'selected-model' })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      exitCode: 4,
    });
    expect(
      api.callFlatApi.mock.calls
        .filter(([call]) => call.action === 'MaasConsumeSummaryDimensionValues')
        .map(([call]) => call.params?.Nbid),
    ).toEqual(['first-account', 'second-account']);
    expect(
      api.callFlatApi.mock.calls.filter(([call]) => call.action === 'MaasListConsumeSummary'),
    ).toHaveLength(1);
  });

  it('requests bills only after validating discovered dimensions under the same account and deadline', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return { Data: [{ Code: 'selected', Name: 'Available selected value' }] };
        return page([
          row(
            'all-selected',
            Object.fromEntries(automaticFilters.map(({ field }) => [field, 'selected'])),
          ),
        ]);
      },
    });
    await getPaygBreakdown(api, {
      ...day,
      ...Object.fromEntries(automaticFilters.map(({ key }) => [key, 'selected'])),
    });
    const calls = api.callFlatApi.mock.calls.map(([call]) => call);
    const firstBill = calls.findIndex((call) => call.action === 'MaasListConsumeSummary');
    expect(firstBill).toBe(1 + automaticFilters.length);
    expect(new Set(calls.slice(1, firstBill).map((call) => call.params?.DimField))).toEqual(
      new Set(automaticFilters.map(({ dimension }) => dimension)),
    );
    expect(calls.filter((call) => call.action === 'LoadHumanInfo')).toHaveLength(1);
    expect(new Set(calls.map((call) => call.signal)).size).toBe(1);
    for (const { parameter } of automaticFilters)
      expect(calls[firstBill].params).toHaveProperty(parameter, ['selected']);
  });

  it.each(
    automaticFilters.flatMap(({ key, dimension }) =>
      (
        [
          { code: 'AUTH_REQUIRED', exitCode: 2 },
          { code: 'NETWORK_ERROR', exitCode: 3 },
          { code: 'PROTOCOL_ERROR', exitCode: 1 },
        ] as const
      ).map((error) => ({ ...error, key, dimension })),
    ),
  )(
    'preserves $key directory lookup error $code instead of returning a successful empty bill',
    async ({ code, exitCode, key, dimension }) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return NBID;
          throw new CliError({ code, exitCode, message: 'Directory query failed' });
        },
      });
      await expect(getPaygBreakdown(api, { ...day, [key]: 'selected' })).rejects.toMatchObject({
        code,
        exitCode,
      });
      expect(api.callFlatApi.mock.calls[1][0].params).toEqual({
        DimField: dimension,
        ChargeTypes: ['postpaid'],
        Nbid: 'nbid-fixture',
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it.each(
    automaticFilters.flatMap(({ key, dimension }) =>
      ['cancel', 'timeout'].map((stop) => ({ key, dimension, stop })),
    ),
  )(
    'stops the query on $key directory lookup failure $stop without requesting bills',
    async ({ key, dimension, stop }) => {
      const controller = new AbortController();
      const api = makeMockApiClient({
        flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : new Promise(() => {})),
      });
      const outcome = getPaygBreakdown(api, {
        ...day,
        [key]: 'selected',
        signal: controller.signal,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
      expect(api.callFlatApi.mock.calls[1][0].params).toEqual({
        DimField: dimension,
        ChargeTypes: ['postpaid'],
        Nbid: 'nbid-fixture',
      });
      if (stop === 'cancel') controller.abort();
      else await vi.advanceTimersByTimeAsync(30_000);
      await expect(outcome).resolves.toMatchObject({
        code: stop === 'cancel' ? 'INTERRUPTED' : 'NETWORK_ERROR',
        exitCode: stop === 'cancel' ? 130 : 3,
      });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('queries bills directly without looking up directories when no dimension is filtered', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : page([row()])),
    });
    await getPaygBreakdown(api, day);
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'LoadHumanInfo',
      'MaasListConsumeSummary',
    ]);
  });

  it('preserves the authentication error for missing identity instead of reporting no available options', async () => {
    const api = makeMockApiClient({
      flat: async () => ({ Success: true, Data: { SellerInfoDto: {} } }),
    });
    await expect(getPaygBreakdown(api, { ...day, model: 'selected' })).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
      exitCode: 2,
    });
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual(['LoadHumanInfo']);
  });

  it('preserves the directory selector independently from returned Usage categories', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return { Data: [{ Code: 'Usage_UsageView', Name: 'Pay-as-you-go charges' }] };
        return page([
          row('live-contract-fixture', {
            LineItemCategory: 'Usage',
            LineItemCategoryName: 'Pay-as-you-go charges',
          }),
          ...[undefined, null, '', ' '].map((LineItemCategoryName, index) =>
            row(`unknown-fee-${index}`, {
              LineItemCategory: 'Usage',
              LineItemCategoryName,
              BillingItemName: 'Decoy usage label',
              FeeTypeName: 'Decoy fee label',
              feeTypeName: 'Decoy DTO label',
              Name: 'Decoy generic label',
            }),
          ),
        ]);
      },
    });
    const choices = await getBillingFilterOptions(api, 'LINE_ITEM_CATEGORY');
    expect(choices.items).toEqual([{ code: 'Usage', name: 'Pay-as-you-go charges' }]);
    const result = await getPaygBreakdown(api, {
      ...day,
      feeType: [choices.items[0]!.code, 'Usage_UsageView'],
    });
    expect(result.items[0]).toHaveProperty('feeType', 'Usage');
    expect(result.items[0]).toHaveProperty('feeTypeName', 'Pay-as-you-go charges');
    expect(result.pagination.totalCount).toBe(5);
    expect(result.items.slice(1)).toMatchObject([
      { feeType: 'Usage', feeTypeName: null },
      { feeType: 'Usage', feeTypeName: null },
      { feeType: 'Usage', feeTypeName: null },
      { feeType: 'Usage', feeTypeName: null },
    ]);
    const calls = api.callFlatApi.mock.calls
      .map(([call]) => call)
      .filter((call) => call.action === 'MaasListConsumeSummary');
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toHaveProperty('LineItemCategories', ['Usage_UsageView']);
    expect(
      api.callFlatApi.mock.calls.filter(
        ([call]) => call.action === 'MaasConsumeSummaryDimensionValues',
      ),
    ).toHaveLength(2);
  });

  it('preserves compound fee codes across selections and pages with exact current-page amounts', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return {
            Data: [
              { Code: 'Usage_UsageView', Name: '使用量费用' },
              { Code: 'WipeZero', Name: '抹零费用' },
            ],
          };
        return page([
          row('usage', { LineItemCategory: 'Usage', LineItemCategoryName: '使用量费用' }),
          row('rounding', { LineItemCategory: 'WipeZero', LineItemCategoryName: '抹零费用' }),
        ]);
      },
    });
    const result = await getPaygBreakdown(api, {
      ...day,
      feeType: ['Usage_UsageView', 'WipeZero'],
      pageSize: 1,
      page: 2,
    });
    expect(result.pagination).toMatchObject({ page: 2, totalCount: 2 });
    expect(result.items[0]).toMatchObject({ feeType: 'WipeZero', payableAmount: '0.10' });
    expect(result).not.toHaveProperty('totals');
    const calls = api.callFlatApi.mock.calls
      .map(([call]) => call)
      .filter((call) => call.action === 'MaasListConsumeSummary');
    expect(calls).toHaveLength(2);
    for (const call of calls)
      expect(call.params).toHaveProperty('LineItemCategories', ['Usage_UsageView', 'WipeZero']);
  });

  it.each(['DifferentBackendCategory', undefined])(
    'keeps the fee filter independent of the returned category without rewriting the raw category %s',
    async (actual) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? NBID
            : action === 'MaasConsumeSummaryDimensionValues'
              ? { Data: [{ Code: 'BackendSelectorCode', Name: 'Backend selector' }] }
              : page([row('selected-by-backend', { LineItemCategory: actual })]),
      });
      const result = await getPaygBreakdown(api, { ...day, feeType: 'BackendSelectorCode' });
      expect(result.pagination.totalCount).toBe(1);
      expect(result.items[0]).toHaveProperty('feeType', actual ?? null);
      expect(result.items[0]).toHaveProperty('feeTypeName', null);
      const call = api.callFlatApi.mock.calls
        .map(([call]) => call)
        .find((call) => call.action === 'MaasListConsumeSummary');
      expect(call?.params).toHaveProperty('LineItemCategories', ['BackendSelectorCode']);
      expect(
        api.callFlatApi.mock.calls.some(
          ([call]) => call.action === 'MaasConsumeSummaryDimensionValues',
        ),
      ).toBe(true);
    },
  );

  it.each([
    { feeType: 'BackendFutureCode', expected: ['BackendFutureCode'] },
    {
      feeType: ['Usage', 'Usage_UsageView', 'Future_Composite_Code'],
      expected: ['Usage', 'Usage_UsageView', 'Future_Composite_Code'],
    },
  ])(
    'sends canonical fee selectors and accepts a successful empty bill: %j',
    async ({ feeType, expected }) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? NBID
            : action === 'MaasConsumeSummaryDimensionValues'
              ? {
                  Data: (typeof feeType === 'string' ? [feeType] : feeType).map((Code) => ({
                    Code,
                    Name: Code,
                  })),
                }
              : page([]),
      });
      const result = await getPaygBreakdown(api, { ...day, feeType });
      expect(result.items).toEqual([]);
      expect(result.pagination.totalCount).toBe(0);
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(api.callFlatApi.mock.calls[2]![0].params).toHaveProperty(
        'LineItemCategories',
        expected,
      );
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it.each([
    'LINE_ITEM_CATEGORY',
    'MAAS_TYPE',
    'COMMODITY_CODE',
    'BASE_MODEL',
    'API_KEY_ID',
  ] as const)(
    '%s sends the correct account and postpaid dimension without dates or bill requests',
    async (dimension) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? NBID
            : {
                Data: [
                  { Code: 'Usage', Name: '使用量', PrivateField: 'not-public' },
                  { Code: 'legacy', Value: 'NewBackendCode', Name: '新的类型' },
                  { Code: 'NoLabel', Name: null },
                  ...(['BASE_MODEL', 'API_KEY_ID'].includes(dimension)
                    ? [{ Code: 'DIMENSION_FILTER_NULL_VALUE', Name: '-' }]
                    : []),
                ],
              },
      });
      const result = await getBillingFilterOptions(api, dimension);
      expect(result).toEqual({
        items: [
          { code: 'Usage', name: '使用量' },
          { code: 'NewBackendCode', name: '新的类型' },
          { code: 'NoLabel', name: 'NoLabel' },
        ],
      });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
      const request = api.callFlatApi.mock.calls[1][0];
      expect(request).toMatchObject({
        product: 'BssOpenAPI-V3',
        action: 'MaasConsumeSummaryDimensionValues',
        params: { DimField: dimension, ChargeTypes: ['postpaid'], Nbid: 'nbid-fixture' },
      });
      expect(Object.keys(request.params).sort()).toEqual(['ChargeTypes', 'DimField', 'Nbid']);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('does not fall back to hardcoded options for a successful empty array', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : { Data: [] }),
    });
    await expect(getBillingFilterOptions(api, 'LINE_ITEM_CATEGORY')).resolves.toEqual({
      items: [],
    });
  });

  it.each([
    null,
    {},
    { Data: null },
    { Data: {} },
    { Success: false, Data: [] },
    { success: false, Data: [] },
    { Code: 500, Data: [] },
    { code: '500', Data: [] },
    { failed: true, Data: [] },
    { Data: [null] },
    { Data: [{ Name: 'Missing code' }] },
    { Data: [{ Code: ' Usage ' }] },
    { Data: [{ Code: 'Usage', Value: '' }] },
    { Data: [{ Code: 'Usage', Value: false }] },
    { Data: [{ Code: 'Usage', Value: 123 }] },
  ])('rejects protocol failures rather than reporting empty options %#', async (response) => {
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : response),
    });
    await expect(getBillingFilterOptions(api, 'LINE_ITEM_CATEGORY')).rejects.toMatchObject({
      code: 'PROTOCOL_ERROR',
      exitCode: 1,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops directory requests and clears timers on cancellation or shared timeout', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : new Promise(() => {})),
    });
    const controller = new AbortController();
    const pending = getBillingFilterOptions(api, 'LINE_ITEM_CATEGORY', controller.signal);
    const cancelled = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await cancelled;
    expect(vi.getTimerCount()).toBe(0);
    const deadline = expect(
      getBillingFilterOptions(api, 'LINE_ITEM_CATEGORY'),
    ).rejects.toMatchObject({
      exitCode: 3,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await deadline;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('PAYG collection name cache across display pages', () => {
  beforeEach(() => {
    const denied = () => {
      throw new Error('Collection caches must not write to disk');
    };
    vi.spyOn(fs, 'writeFileSync').mockImplementation(denied);
    vi.spyOn(fs, 'appendFileSync').mockImplementation(denied);
    vi.spyOn(fs, 'mkdirSync').mockImplementation(denied);
    vi.spyOn(fs, 'renameSync').mockImplementation(denied);
    vi.spyOn(fs.promises, 'writeFile').mockRejectedValue(new Error('Unexpected disk write'));
    vi.spyOn(fs.promises, 'appendFile').mockRejectedValue(new Error('Unexpected disk append'));
    vi.spyOn(fs.promises, 'mkdir').mockRejectedValue(new Error('Unexpected cache directory'));
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(new Error('Unexpected disk rename'));
  });
  afterEach(() => {
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(fs.appendFileSync).not.toHaveBeenCalled();
    expect(fs.mkdirSync).not.toHaveBeenCalled();
    expect(fs.renameSync).not.toHaveBeenCalled();
    expect(fs.promises.writeFile).not.toHaveBeenCalled();
    expect(fs.promises.appendFile).not.toHaveBeenCalled();
    expect(fs.promises.mkdir).not.toHaveBeenCalled();
    expect(fs.promises.rename).not.toHaveBeenCalled();
  });

  const metadata = { objectKinds: new Map([['knowledge', 'knowledgebase' as const]]) };

  it('retains unused workspace mappings and isolates complete key lists and objects by tenant', async () => {
    const raw = [
      row('a', { WorkSpaceId: 'w1', ApiKeyId: 'k1', JobId: 'a', CommodityCode: 'knowledge' }),
      row('b', { WorkSpaceId: 'w2', ApiKeyId: 'k1', JobId: 'a', CommodityCode: 'knowledge' }),
      row('c', { WorkSpaceId: 'w1', ApiKeyId: 'k1', JobId: 'a', CommodityCode: 'knowledge' }),
      row('d', { WorkSpaceId: 'w1', ApiKeyId: 'k2', JobId: 'b', CommodityCode: 'knowledge' }),
    ];
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : page(raw)),
      envelope: async (options) => {
        if (options.api.includes('listWorkspaces'))
          return {
            data: [
              { workspaceId: 'w1', tenantId: 1 },
              { workspaceId: 'w2', tenantId: 2 },
            ],
            totalCount: 2,
          };
        if (options.api.includes('listApiKeys'))
          return {
            data: [
              {
                id: 'k1',
                description: `key-${options.switchAgent}-1`,
                apiKey: 'secret-key-material',
              },
              {
                id: 'k2',
                description: `key-${options.switchAgent}-2`,
                apiKey: 'secret-key-material',
              },
            ],
            totalCount: 2,
          };
        return {
          id: options.data?.knowledgeBaseId,
          name: `object-${options.switchAgent}-${options.data?.knowledgeBaseId}`,
        };
      },
    });
    const cache: BillingPaygCollectionCache = {};
    const results = [];
    for (let current = 1; current <= 4; current++) {
      const result = await getPaygBreakdown(
        api,
        { ...day, pageSize: 1, page: current },
        metadata,
        new Date(),
        cache,
      );
      expect(result.collectionCompleteness).toBe('page');
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(result.pagination.totalCount).toBe(4);
      expect(result).not.toHaveProperty('totals');
      expect(result.items[0].payableAmount).toBe('0.10');
      results.push(result);
    }
    expect(results.map((result) => result.items[0])).toEqual([
      expect.objectContaining({ apiKeyDescription: 'key-1-1', taskOrLibraryName: 'object-1-a' }),
      expect.objectContaining({ apiKeyDescription: 'key-2-1', taskOrLibraryName: 'object-2-a' }),
      expect.objectContaining({ apiKeyDescription: 'key-1-1', taskOrLibraryName: 'object-1-a' }),
      expect.objectContaining({ apiKeyDescription: 'key-1-2', taskOrLibraryName: 'object-1-b' }),
    ]);
    const calls = api.callEnvelopeApi.mock.calls.map(([options]) => options);
    expect(calls.filter((options) => options.api.includes('listWorkspaces'))).toHaveLength(1);
    expect(
      calls
        .filter((options) => options.api.includes('listApiKeys'))
        .map((options) => options.switchAgent)
        .sort(),
    ).toEqual([1, 2]);
    expect(
      calls
        .filter((options) => options.data?.knowledgeBaseId)
        .map((options) => [options.switchAgent, options.data?.knowledgeBaseId]),
    ).toEqual([
      [1, 'a'],
      [2, 'a'],
      [1, 'b'],
    ]);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(6);
    expect(api.callFlatApi).toHaveBeenCalledTimes(5);
    expect(cache.budget).toMatchObject({ names: 6, requests: 11, records: 13 });
    expect(JSON.stringify(results)).not.toContain('secret-key-material');
    expect(JSON.stringify(cache)).not.toContain('secret-key-material');
    await vi.advanceTimersByTimeAsync(60_000);
    const expired = await getPaygBreakdown(
      api,
      { ...day, pageSize: 1, page: 2 },
      metadata,
      new Date(),
      cache,
    );
    expect(expired.items).toEqual(results[1].items);
    expect(expired).not.toHaveProperty('totals');
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(6);
    expect(api.callFlatApi).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('enriches the next fetched page after a reading pause using shared batch and workspace metadata', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('a', { WorkSpaceId: 'w1', JobId: 'a', CommodityCode: 'knowledge' }),
              row('b', { WorkSpaceId: 'w1', JobId: 'b', CommodityCode: 'knowledge' }),
            ]),
      envelope: async (options) =>
        options.api.includes('listWorkspaces')
          ? { data: [{ workspaceId: 'w1', tenantId: 1 }], totalCount: 1 }
          : {
              id: options.data?.knowledgeBaseId,
              name: `name-${options.data?.knowledgeBaseId}`,
            },
    });
    const cache: BillingPaygCollectionCache = {};
    const first = await getPaygBreakdown(api, { ...day, pageSize: 1 }, metadata, new Date(), cache);
    expect(first.items[0]).toMatchObject({ taskOrLibraryName: 'name-a' });
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(31_000);
    const next = await getPaygBreakdown(
      api,
      { ...day, page: 2, pageSize: 1 },
      metadata,
      new Date(),
      cache,
    );
    expect(next).toMatchObject({
      collectionCompleteness: 'page',
      pagination: { totalCount: 2 },
      items: [{ taskOrLibraryName: 'name-b', payableAmount: '0.10' }],
    });
    expect(first).not.toHaveProperty('totals');
    expect(next).not.toHaveProperty('totals');
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(3);
    expect(api.callFlatApi).toHaveBeenCalledTimes(3);
    const controller = new AbortController();
    controller.abort();
    await expect(
      getPaygBreakdown(
        api,
        { ...day, page: 2, pageSize: 1, signal: controller.signal },
        metadata,
        new Date(),
        cache,
      ),
    ).rejects.toMatchObject({ exitCode: 130 });
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retains the fifty-name limit across pages with different objects', async () => {
    const raw = Array.from({ length: 51 }, (_, index) =>
      row(`name-${String(index).padStart(2, '0')}`, {
        WorkSpaceId: 'w1',
        JobId: `object-${index}`,
        CommodityCode: 'knowledge',
      }),
    );
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : page(raw)),
      envelope: async (options) =>
        options.api.includes('listWorkspaces')
          ? { data: [{ workspaceId: 'w1', tenantId: 1 }], totalCount: 1 }
          : { id: options.data?.knowledgeBaseId, name: `name-${options.data?.knowledgeBaseId}` },
    });
    const cache: BillingPaygCollectionCache = {};
    const first = await getPaygBreakdown(
      api,
      { ...day, pageSize: 25 },
      metadata,
      new Date(),
      cache,
    );
    expect(first.items).toHaveLength(25);
    expect(
      first.items.every((item) => (item as BillingPaygDayItem).taskOrLibraryName !== null),
    ).toBe(true);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(26);
    const second = await getPaygBreakdown(
      api,
      { ...day, page: 2, pageSize: 25 },
      metadata,
      new Date(),
      cache,
    );
    expect(
      second.items.filter((item) => (item as BillingPaygDayItem).taskOrLibraryName !== null),
    ).toHaveLength(24);
    expect(second.items[24]).toMatchObject({ taskOrLibraryName: null, payableAmount: '0.10' });
    const third = await getPaygBreakdown(
      api,
      { ...day, page: 3, pageSize: 25 },
      metadata,
      new Date(),
      cache,
    );
    expect(third).toMatchObject({
      collectionCompleteness: 'page',
      pagination: { totalCount: 51 },
      items: [{ taskOrLibraryName: null, payableAmount: '0.10' }],
    });
    expect(third.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'NAME_BUDGET' })]),
    );
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(50);
    expect(api.callFlatApi).toHaveBeenCalledTimes(4);
    expect(cache.budget?.names).toBe(50);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['api', 'metadata', 'filter'] as const)(
    'invalidates names when the %s scope changes',
    async (scope) => {
      let label = 'old';
      const create = () =>
        makeMockApiClient({
          flat: async ({ action }) => {
            if (action === 'LoadHumanInfo') return NBID;
            if (action === 'MaasConsumeSummaryDimensionValues')
              return { Data: [{ Code: 'knowledge', Name: 'Knowledge' }] };
            return page([
              row('a', {
                WorkSpaceId: 'w1',
                ApiKeyId: 'k1',
                JobId: 'a',
                CommodityCode: 'knowledge',
              }),
            ]);
          },
          envelope: async (options) => {
            if (options.api.includes('listWorkspaces'))
              return { data: [{ workspaceId: 'w1', tenantId: 1 }], totalCount: 1 };
            if (options.api.includes('listApiKeys'))
              return { data: [{ id: 'k1', description: `${label}-key` }], totalCount: 1 };
            return { id: 'a', name: `${label}-object` };
          },
        });
      const api = create();
      const cache: BillingPaygCollectionCache = {};
      const first = await getPaygBreakdown(api, day, metadata, new Date(), cache);
      expect(first.items[0]).toMatchObject({
        apiKeyDescription: 'old-key',
        taskOrLibraryName: 'old-object',
      });
      label = 'new';
      const secondApi = scope === 'api' ? create() : api;
      const secondMetadata =
        scope === 'metadata'
          ? { objectKinds: new Map([['knowledge', 'knowledgebase' as const]]) }
          : metadata;
      const next = await getPaygBreakdown(
        secondApi,
        scope === 'filter' ? { ...day, service: 'knowledge' } : day,
        secondMetadata,
        new Date(),
        cache,
      );
      expect(next).toMatchObject({
        collectionCompleteness: 'page',
        items: [
          { apiKeyDescription: 'new-key', taskOrLibraryName: 'new-object', payableAmount: '0.10' },
        ],
      });
      expect(secondApi.callEnvelopeApi).toHaveBeenCalledTimes(scope === 'api' ? 3 : 6);
      expect(secondApi.callFlatApi).toHaveBeenCalledTimes(scope === 'api' ? 2 : 4);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe('PAYG mandatory history and optional enrichment boundaries', () => {
  it('sends historical and unlisted keys directly, independently of current metadata', async () => {
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo') return NBID;
        expect(action).toBe('MaasListConsumeSummary');
        expect(params?.ApiKeyIds).toEqual(['deleted-key', 'unlisted-key']);
        return page([row('historical', { ApiKeyId: 'deleted-key', WorkSpaceId: 'w1' })]);
      },
      envelope: async (options) =>
        options.api.includes('listWorkspaces')
          ? { data: [{ workspaceId: 'w1', tenantId: 1 }], totalCount: 1 }
          : {
              data: [
                { id: 'current-key', description: 'Current key', apiKey: 'private-current-key' },
              ],
              totalCount: 1,
            },
    });
    const result = await getPaygBreakdown(api, {
      ...day,
      apiKeyId: ['deleted-key', 'unlisted-key', 'deleted-key'],
    });
    expect(result).toMatchObject({
      collectionCompleteness: 'page',
      pagination: { totalCount: 1 },
      items: [{ apiKeyId: 'deleted-key', apiKeyDescription: null, payableAmount: '0.10' }],
    });
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result)).not.toContain('private-current-key');
  });

  it('still rejects deadline expiry while the initial bill collection is incomplete', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : new Promise(() => {})),
    });
    const pending = getPaygBreakdown(api, day);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'NETWORK_ERROR', exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('propagates Ctrl+C during optional name lookup instead of returning a completed bill', async () => {
    const controller = new AbortController();
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? NBID
          : page([row('a', { WorkSpaceId: 'w1', ApiKeyId: 'key' })]),
      envelope: async () => new Promise(() => {}),
    });
    const pending = getPaygBreakdown(api, { ...day, signal: controller.signal });
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(1);
    controller.abort();
    await assertion;
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['requests', 'records'] as const)(
    'does not reset the collection %s budget for optional names on the next page',
    async (limit) => {
      const metadata = { objectKinds: new Map([['knowledge', 'knowledgebase' as const]]) };
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? NBID
            : page([
                row('a', { WorkSpaceId: 'w1', JobId: 'a', CommodityCode: 'knowledge' }),
                row('b', { WorkSpaceId: 'w1', JobId: 'b', CommodityCode: 'knowledge' }),
                row('c', { WorkSpaceId: 'w1', JobId: 'c', CommodityCode: 'knowledge' }),
              ]),
        envelope: async (options) =>
          options.api.includes('listWorkspaces')
            ? { data: [{ workspaceId: 'w1', tenantId: 1 }], totalCount: 1 }
            : {
                id: options.data?.knowledgeBaseId,
                name: `object-${options.data?.knowledgeBaseId}`,
              },
      });
      const cache: BillingPaygCollectionCache = {};
      const first = await getPaygBreakdown(
        api,
        { ...day, pageSize: 1 },
        metadata,
        new Date(),
        cache,
      );
      expect(first.items[0]).toMatchObject({ taskOrLibraryName: 'object-a' });
      expect(cache.budget).toBeDefined();
      const shared = cache.budget!;
      const ctx = new BillingQueryContext(undefined, shared);
      try {
        if (limit === 'requests') {
          const request = vi.fn(async () => undefined);
          for (let remaining = 200 - shared.requests; remaining > 0; remaining--)
            await ctx.run(request);
          expect(shared.requests).toBe(200);
        } else {
          ctx.consumeRecords(20_000 - shared.records);
          expect(shared.records).toBe(20_000);
        }
      } finally {
        ctx.close();
      }
      const calls = api.callEnvelopeApi.mock.calls.length;
      await expect(
        getPaygBreakdown(api, { ...day, page: 2, pageSize: 1 }, metadata, new Date(), cache),
      ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
      expect(cache.budget).toBe(shared);
      expect(api.callEnvelopeApi).toHaveBeenCalledTimes(calls);
      expect(api.callFlatApi).toHaveBeenCalledTimes(limit === 'requests' ? 2 : 3);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('preserves Ctrl+C on a cached page after an optional name request actually timed out', async () => {
    const controller = new AbortController();
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('a', { WorkSpaceId: 'w1', ApiKeyId: 'k1' }),
              row('b', { WorkSpaceId: 'w1', ApiKeyId: 'k2' }),
            ]),
      envelope: async () => new Promise(() => {}),
    });
    const cache: BillingPaygCollectionCache = {};
    const pending = getPaygBreakdown(
      api,
      { ...day, pageSize: 1, signal: controller.signal },
      undefined,
      new Date(),
      cache,
    );
    const assertion = expect(pending).resolves.toMatchObject({
      collectionCompleteness: 'page',
      pagination: { totalCount: 2 },
      items: [{ apiKeyDescription: null }],
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    controller.abort();
    await expect(
      getPaygBreakdown(
        api,
        { ...day, page: 2, pageSize: 1, signal: controller.signal },
        undefined,
        new Date(),
        cache,
      ),
    ).rejects.toMatchObject({ code: 'INTERRUPTED', exitCode: 130 });
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sanitizes optional-name failures while preserving the completed amounts', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? NBID
          : page([row('a', { WorkSpaceId: 'w1', ApiKeyId: 'key' })]),
      envelope: async () => {
        throw new Error('Permission denied private-name-material bearer-secret');
      },
    });
    const result = await getPaygBreakdown(api, day);
    expect(result).toMatchObject({
      collectionCompleteness: 'page',
      items: [{ apiKeyDescription: null }],
    });
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          api: expect.any(String),
          errorCode: expect.any(String),
          errorMessage: expect.any(String),
        }),
      ]),
    );
    for (const diagnostic of result.diagnostics ?? []) {
      expect(diagnostic).toMatchObject({
        api: expect.any(String),
        errorCode: expect.any(String),
        errorMessage: expect.any(String),
      });
    }
    expect(JSON.stringify(result)).not.toContain('private-name-material');
    expect(JSON.stringify(result)).not.toContain('bearer-secret');
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(1);
  });
});

describe('PAYG raw directory and bill budget', () => {
  it.each([20_000, 20_001])(
    'uses the shared 20k limit for a single %i-entry directory',
    async (total) => {
      const api = makeMockApiClient({
        flat: async () => ({
          Data: Array.from({ length: total }, () => ({
            Code: 'historical-key',
            Name: 'Historical key',
          })),
        }),
      });
      const ctx = new BillingQueryContext();
      try {
        const pending = loadBillingFilterOptions(api, 'API_KEY_ID', ctx, 'nbid-fixture');
        if (total === 20_001)
          await expect(pending).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
        else {
          const result = await pending;
          expect(result.items).toHaveLength(20_000);
          expect(
            result.items.every(
              (item) => item.code === 'historical-key' && item.name === 'Historical key',
            ),
          ).toBe(true);
          expect(() => ctx.consumeRecords(1)).toThrow();
        }
        expect(api.callFlatApi).toHaveBeenCalledTimes(1);
      } finally {
        ctx.close();
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['BASE_MODEL', 'API_KEY_ID'] as const)(
    'counts sentinel and duplicate raw entries before projecting %s',
    async (dimension) => {
      const api = makeMockApiClient({
        flat: async () => ({
          Data: [
            { Code: 'DIMENSION_FILTER_NULL_VALUE', Name: '-' },
            { Code: 'historical', Name: 'Historical value' },
            { Code: 'historical', Name: 'Historical value' },
          ],
        }),
      });
      const ctx = new BillingQueryContext();
      try {
        ctx.consumeRecords(19_997);
        await expect(
          loadBillingFilterOptions(api, dimension, ctx, 'nbid-fixture'),
        ).resolves.toEqual({
          items: [
            { code: 'historical', name: 'Historical value' },
            { code: 'historical', name: 'Historical value' },
          ],
        });
        expect(() => ctx.consumeRecords(1)).toThrow();
        expect(api.callFlatApi).toHaveBeenCalledTimes(1);
        expect(api.callFlatApi.mock.calls[0][0].params).toEqual({
          DimField: dimension,
          ChargeTypes: ['postpaid'],
          Nbid: 'nbid-fixture',
        });
      } finally {
        ctx.close();
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([19_600, 19_601])(
    'shares 400 raw directory records with %i bill records',
    async (total) => {
      const rows = Array.from({ length: total }, (_, index) =>
        row(`raw-${String(index).padStart(5, '0')}`, {
          ApiKeyId: 'historical-key',
          BaseModel: 'historical-model',
          ApiKeyDescription: 'inline',
        }),
      );
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasConsumeSummaryDimensionValues') {
            expect(params).toEqual({
              DimField: 'BASE_MODEL',
              ChargeTypes: ['postpaid'],
              Nbid: 'nbid-fixture',
            });
            return {
              Data: [
                ...Array.from({ length: 200 }, () => ({
                  Code: 'DIMENSION_FILTER_NULL_VALUE',
                  Name: '-',
                })),
                ...Array.from({ length: 200 }, () => ({
                  Code: 'historical-model',
                  Name: 'Historical model',
                })),
              ],
            };
          }
          const offset = (Number(params?.CurrentPage) - 1) * 100;
          const start = Math.floor(offset / 500) * 500;
          return {
            Data: rows.slice(offset, offset + 100),
            TotalCount: total,
            MaxResults: 100,
            PrimaryKeys: rows
              .slice(start, start + 500)
              .map((_, index) => `address-${start + index}`),
            NextBatchToken: start + 500 < total ? `batch-${start + 500}` : '',
          };
        },
      });
      const budget = { names: 0, records: 0, requests: 0 };
      const ctx = new BillingQueryContext(undefined, budget);
      await loadBillingFilterOptions(api, 'BASE_MODEL', ctx, 'nbid-fixture');
      const pending = collectRaw(
        api,
        { ...day, model: ['historical-model', 'historical-model'] },
        ctx,
      );
      if (total === 19_601) {
        await expect(pending).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
      } else {
        const result = await pending;
        expect(result).toHaveLength(19_600);
        expect(result[1]).toMatchObject({ HashKey: 'raw-00001', RequireAmount: '0.10' });
        expect(result[19_599]).toMatchObject({ HashKey: 'raw-19599', RequireAmount: '0.10' });
        expect(budget.records).toBe(20_000);
        expect(budget.requests).toBe(198);
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe('PAYG API service name resolution', () => {
  const name = 'Model Studio Model Inference';
  const code = 'sfm_inference_public_cn';
  const catalog = [
    { Code: code, Name: name },
    { Code: code, Name: 'Model Studio Inference' },
    { Code: code, Name: 'Aurora' },
    { Code: code, Name: 'Aurora2' },
    { Code: code, Name: 'Foo-Bar' },
  ];
  const apiWithCatalog = (entries = catalog, billedCode = code) =>
    makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues') {
          expect(params).toEqual({
            DimField: 'COMMODITY_CODE',
            ChargeTypes: ['postpaid'],
            Nbid: 'nbid-fixture',
          });
          return { Data: entries };
        }
        return page([
          row('one', { CommodityCode: billedCode }),
          row('two', { CommodityCode: billedCode }),
        ]);
      },
    });

  it.each([code, 'Model Inference'])(
    'rejects unlisted static service code or name %s and shows currently available values',
    async (service) => {
      const api = apiWithCatalog([{ Code: 'available-service', Name: 'Available service' }]);
      await expect(getPaygBreakdown(api, { ...day, service })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
        hint: expect.stringContaining('available-service'),
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it('prefers an exact directory code over a conflicting static service alias', async () => {
    const exact = 'Model Inference';
    const api = apiWithCatalog(
      [
        { Code: exact, Name: 'Literal directory code' },
        { Code: code, Name: 'Other service' },
      ],
      exact,
    );
    await getPaygBreakdown(api, { ...day, service: exact });
    expect(
      api.callFlatApi.mock.calls.find(([call]) => call.action === 'MaasListConsumeSummary')?.[0]
        .params?.CommodityCodes,
    ).toEqual([exact]);
  });

  it('revalidates the account directory after switching API clients instead of reusing another account snapshot', async () => {
    const cache: BillingPaygCollectionCache = {};
    const firstApi = apiWithCatalog();
    await getPaygBreakdown(
      firstApi,
      { ...day, service: code, pageSize: 1 },
      undefined,
      new Date(),
      cache,
    );
    const secondApi = apiWithCatalog([]);
    await expect(
      getPaygBreakdown(
        secondApi,
        { ...day, service: code, pageSize: 1 },
        undefined,
        new Date(),
        cache,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(secondApi.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'LoadHumanInfo',
      'MaasConsumeSummaryDimensionValues',
    ]);
  });

  it('invalidates the directory cache when name metadata changes even if the code is unchanged', async () => {
    let entries = [{ Code: code, Name: 'Available service' }];
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? NBID
          : action === 'MaasConsumeSummaryDimensionValues'
            ? { Data: entries }
            : page([row('one', { CommodityCode: code })]),
    });
    const cache: BillingPaygCollectionCache = {};
    const firstMetadata = { serviceAliases: new Map([[code, 'Same alias']]) };
    const secondMetadata = { serviceAliases: new Map([[code, 'Same alias']]) };
    await getPaygBreakdown(api, { ...day, service: code }, firstMetadata, new Date(), cache);
    entries = [];
    await expect(
      getPaygBreakdown(api, { ...day, service: code }, secondMetadata, new Date(), cache),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(
      api.callFlatApi.mock.calls.filter(
        ([call]) => call.action === 'MaasConsumeSummaryDimensionValues',
      ),
    ).toHaveLength(2);
    expect(
      api.callFlatApi.mock.calls.filter(([call]) => call.action === 'MaasListConsumeSummary'),
    ).toHaveLength(1);
  });

  it.each([name, name.toLowerCase(), 'Aurora', 'Aurora2', 'Foo-Bar'])(
    'API name %s and direct code produce the same request and result',
    async (service) => {
      const named = apiWithCatalog();
      const direct = apiWithCatalog();
      const result = await getPaygBreakdown(named, { ...day, service });
      expect(result).toEqual(await getPaygBreakdown(direct, { ...day, service: code }));
      const billRequests = (api: typeof named) =>
        api.callFlatApi.mock.calls
          .filter(([call]) => call.action === 'MaasListConsumeSummary')
          .map(([{ product, action, params }]) => ({ product, action, params }));
      expect(billRequests(named)).toEqual(billRequests(direct));
      expect(billRequests(named)[0].params?.CommodityCodes).toEqual([code]);
      expect(
        named.callFlatApi.mock.calls.filter(
          ([call]) => call.action === 'MaasConsumeSummaryDimensionValues',
        ),
      ).toHaveLength(1);
      expect(
        direct.callFlatApi.mock.calls.some(
          ([call]) => call.action === 'MaasConsumeSummaryDimensionValues',
        ),
      ).toBe(true);
    },
  );

  it('requires even known exact codes and static aliases to be listed in the account directory', async () => {
    for (const [service, expected] of [
      [code, code],
      ['Sandbox', 'fc_session_public_cn'],
      ['AutoModel', 'agent_automodel_public_cn'],
    ]) {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (action === 'MaasConsumeSummaryDimensionValues')
            return { Data: [{ Code: expected, Name: 'Available service' }] };
          return page([row('one', { CommodityCode: expected })]);
        },
      });
      await getPaygBreakdown(api, { ...day, service });
      expect(
        api.callFlatApi.mock.calls.find(([call]) => call.action === 'MaasListConsumeSummary')?.[0]
          .params?.CommodityCodes,
      ).toEqual([expected]);
      expect(api.callFlatApi).toHaveBeenCalledTimes(3);
    }
  });

  it('rejects unknown codes with an empty directory and prefers a listed exact code over the same name for another code', async () => {
    const newCode = 'NewVendor.code-cn';
    for (const entries of [
      [],
      [
        { Code: newCode, Name: 'Future Service' },
        { Code: 'another-code', Name: newCode },
      ],
    ]) {
      const api = apiWithCatalog(entries, newCode);
      if (entries.length === 0) {
        await expect(getPaygBreakdown(api, { ...day, service: newCode })).rejects.toMatchObject({
          code: 'INVALID_ARGUMENT',
          exitCode: 4,
          hint: expect.stringMatching(/no.*available|没有.*可用|暂无.*可用/i),
        });
        expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
          'LoadHumanInfo',
          'MaasConsumeSummaryDimensionValues',
        ]);
        continue;
      }
      const result = await getPaygBreakdown(api, { ...day, service: newCode });
      expect(result.items).toHaveLength(2);
      const calls = api.callFlatApi.mock.calls.map(([call]) => call);
      expect(calls.map((call) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(calls[2].params?.CommodityCodes).toEqual([newCode]);
    }
  });

  it('resolves multiple names for one code, deduplicates aliases and codes, and reuses the resolution across pages', async () => {
    const api = apiWithCatalog();
    const cache: BillingPaygCollectionCache = {};
    const query = {
      ...day,
      service: ['Model Inference', name.toLowerCase(), 'Model Studio Inference', code],
      pageSize: 1,
    };
    const first = await getPaygBreakdown(api, query, undefined, undefined, cache);
    const calls = api.callFlatApi.mock.calls.length;
    const second = await getPaygBreakdown(api, { ...query, page: 2 }, undefined, undefined, cache);
    expect(first.items).toHaveLength(1);
    expect(second.items).toHaveLength(1);
    expect(second.items[0]).not.toEqual(first.items[0]);
    expect(first).not.toHaveProperty('totals');
    expect(second).not.toHaveProperty('totals');
    expect(api.callFlatApi).toHaveBeenCalledTimes(calls + 1);
    expect(
      api.callFlatApi.mock.calls.find(([call]) => call.action === 'MaasListConsumeSummary')?.[0]
        .params?.CommodityCodes,
    ).toEqual([code]);
  });

  it('rejects ambiguous names with exit 4 and a discovery hint without requesting bills', async () => {
    const api = apiWithCatalog([
      { Code: 'first-code', Name: name },
      { Code: 'second-code', Name: name.toLowerCase() },
    ]);
    const request = getPaygBreakdown(api, { ...day, service: name });
    await expect(request).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      exitCode: 4,
      message: expect.stringContaining('matches multiple services'),
      hint: expect.stringContaining('first-code'),
    });
    await expect(request).rejects.toHaveProperty('hint', expect.stringContaining('second-code'));
    expect(
      api.callFlatApi.mock.calls.every(([call]) => call.action !== 'MaasListConsumeSummary'),
    ).toBe(true);
  });

  it.each(['request', 'malformed'])(
    'does not present directory failure %s as empty options or unfiltered bills',
    async (failure) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (failure === 'request') throw new Error('Catalog unavailable');
          return { Data: {} };
        },
      });
      const request = getPaygBreakdown(api, { ...day, service: name });
      await expect(request).rejects.toBeTruthy();
      await expect(request).rejects.not.toMatchObject({ code: 'INVALID_ARGUMENT' });
      if (failure === 'malformed')
        await expect(request).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('checks blank values and invalid parameters before authenticating even when resolving dynamic names', async () => {
    for (const invalid of [
      { service: ` ${name} ` },
      { service: '' },
      { service: name, model: ' padded ' },
    ]) {
      const api = apiWithCatalog();
      await expect(getPaygBreakdown(api, { ...day, ...invalid })).rejects.toMatchObject({
        exitCode: 4,
      });
      expect(api.callFlatApi).not.toHaveBeenCalled();
    }
  });

  it('shares one 30-second deadline across name resolution and bill requests', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return new Promise((resolve) => setTimeout(() => resolve({ Data: catalog }), 20_000));
        return new Promise(() => {});
      },
    });
    let settled = false;
    let outcome: unknown;
    const pending = getPaygBreakdown(api, { ...day, service: name }).then(
      (result) => {
        settled = true;
        outcome = result;
      },
      (error: unknown) => {
        settled = true;
        outcome = error;
      },
    );
    await vi.advanceTimersByTimeAsync(29_999);
    const settledBeforeDeadline = settled;
    await vi.advanceTimersByTimeAsync(1);
    expect(settledBeforeDeadline).toBe(false);
    expect(settled).toBe(true);
    await pending;
    expect(outcome).toMatchObject({ exitCode: 3 });
    expect(
      api.callFlatApi.mock.calls.filter(([call]) => call.action === 'MaasListConsumeSummary'),
    ).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('PAYG parameters, dates, and identity', () => {
  it('reuses loaded billing pages and batch keys and invalidates a changed filter', async () => {
    const cache: BillingPaygCollectionCache = {};
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'LoadHumanInfo') return NBID;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return { Data: [{ Code: 'service-test', Name: 'Service' }] };
        return page([row('a'), row('b')]);
      },
    });
    const initial = await getPaygBreakdown(
      api,
      { ...day, pageSize: 1 },
      undefined,
      new Date(),
      cache,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    const next = await getPaygBreakdown(
      api,
      { ...day, page: 2, pageSize: 1 },
      undefined,
      new Date(),
      cache,
    );
    expect(initial.items[0]).toMatchObject({ billItemId: 'a' });
    expect(next.items[0]).toMatchObject({ billItemId: 'b' });
    expect(initial).not.toHaveProperty('totals');
    expect(next).not.toHaveProperty('totals');
    expect(
      api.callFlatApi.mock.calls.filter(([call]) => call.action === 'MaasListConsumeSummary'),
    ).toHaveLength(2);
    await getPaygBreakdown(
      api,
      { ...day, service: 'service-test', pageSize: 1 },
      undefined,
      new Date(),
      cache,
    );
    expect(
      api.callFlatApi.mock.calls.filter(([call]) => call.action === 'MaasListConsumeSummary'),
    ).toHaveLength(3);
    const controller = new AbortController();
    controller.abort();
    await expect(
      getPaygBreakdown(
        api,
        { ...day, service: 'service-test', signal: controller.signal },
        undefined,
        new Date(),
        cache,
      ),
    ).rejects.toMatchObject({ exitCode: 130 });
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([false, true])(
    'keeps HashKey and OtsKey namespaces distinct while preserving public IDs and name identity (reverse=%s)',
    async (reverse) => {
      const rows = [
        row('same', {
          OtsKey: undefined,
          WorkSpaceId: 'ws-a',
          ApiKeyId: 'key',
          RequireAmount: '1',
        }),
        row('other', {
          HashKey: undefined,
          OtsKey: 'same',
          WorkSpaceId: 'ws-b',
          ApiKeyId: 'key',
          RequireAmount: '2',
        }),
      ];
      if (reverse) rows.reverse();
      const api = makeMockApiClient({
        flat: async (request) => (request.action === 'LoadHumanInfo' ? NBID : page(rows)),
        envelope: async (request) =>
          request.api.includes('listWorkspaces')
            ? {
                data: [
                  { id: 'ws-a', tenantId: 1 },
                  { id: 'ws-b', tenantId: 2 },
                ],
                totalCount: 2,
              }
            : {
                data: [{ id: 'key', description: `tenant-${request.switchAgent}` }],
                totalCount: 1,
              },
      });
      const result = await getPaygBreakdown(api, day);
      expect(result.pagination.totalCount).toBe(2);
      expect(result.collectionCompleteness).toBe('page');
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(
        result.items.map((item) => {
          if (!('billItemId' in item)) throw new Error('Expected a daily billing item');
          return [item.billItemId, item.apiKeyDescription];
        }),
      ).toEqual(
        reverse
          ? [
              ['same', 'tenant-2'],
              ['same', 'tenant-1'],
            ]
          : [
              ['same', 'tenant-1'],
              ['same', 'tenant-2'],
            ],
      );
      expect(result.items.map((item) => item.payableAmount)).toEqual(
        reverse ? ['2.00', '1.00'] : ['1.00', '2.00'],
      );
      expect(
        api.callEnvelopeApi.mock.calls
          .filter(([request]) => !request.api.includes('listWorkspaces'))
          .map(([request]) => request.switchAgent)
          .sort(),
      ).toEqual([1, 2]);
    },
  );
  it.each([false, true])(
    'preserves backend order across pages while keeping same-ID namespaces distinct (reverse=%s)',
    async (reverse) => {
      const bill = (id: string, amount: string, extra: Record<string, unknown> = {}) =>
        row(id, {
          RequireAmount: amount,
          ListPrice: amount,
          SavingPlanDeductListPrice: '0',
          PromotionAmount: '0',
          CouponAmount: '0',
          ...extra,
        });
      const rows = [
        bill('same', '2', { HashKey: undefined, OtsKey: 'same' }),
        bill('z', '4'),
        bill('older', '5', { BillingDate: '2026-11-02' }),
        bill('same', '1', { OtsKey: undefined }),
        bill('a', '3'),
      ];
      if (reverse) rows.reverse();
      const api = makeMockApiClient({
        flat: async (request) => (request.action === 'LoadHumanInfo' ? NBID : page(rows)),
      });
      const expected = reverse
        ? [
            [
              ['a', '3.00'],
              ['same', '1.00'],
            ],
            [
              ['older', '5.00'],
              ['z', '4.00'],
            ],
            [['same', '2.00']],
          ]
        : [
            [
              ['same', '2.00'],
              ['z', '4.00'],
            ],
            [
              ['older', '5.00'],
              ['same', '1.00'],
            ],
            [['a', '3.00']],
          ];
      for (let index = 0; index < expected.length; index++) {
        const result = await getPaygBreakdown(api, { ...day, page: index + 1, pageSize: 2 });
        expect(
          result.items.map((item) => {
            if (!('billItemId' in item)) throw new Error('Expected a daily billing item');
            return [item.billItemId, item.payableAmount];
          }),
        ).toEqual(expected[index]);
        expect(result.pagination).toMatchObject({
          page: index + 1,
          totalCount: 5,
          hasMore: index < 2,
        });
        expect(result.collectionCompleteness).toBe('page');
        expect(result).not.toHaveProperty('totals');
        expect(result).not.toHaveProperty('totalsScope');
        expect(result).not.toHaveProperty('totals');
        expect(result).not.toHaveProperty('diagnostics');
      }
    },
  );
  it.each([false, true])(
    'totals scope distinguishes unknown currency from complete collection (all unknown=%s)',
    async (allUnknown) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? NBID
            : page([
                row('known', { Currency: allUnknown ? null : 'CNY' }),
                row('unknown', { Currency: null }),
              ]),
      });
      const result = await getPaygBreakdown(api, { ...day, pageSize: 2 });
      expect(result.collectionCompleteness).toBe('page');
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(result.pagination.totalCount).toBe(2);
      expect(result.items).toMatchObject([
        { currency: allUnknown ? null : 'CNY', payableAmount: '0.10' },
        { currency: null, payableAmount: '0.10' },
      ]);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ errorCode: 'INCOMPLETE_CURRENCY' }),
      );
    },
  );
  it('resolves each selected service display name and deduplicates codes while keeping single values as strings', () => {
    expect(
      validateBillingPaygOptions({
        ...day,
        service: ['Model Inference', 'sfm_inference_public_cn', 'Model Training'],
      }).service,
    ).toEqual(['sfm_inference_public_cn', 'sfm_training_public_cn']);
    expect(validateBillingPaygOptions({ ...day, model: 'base-a' }).model).toBe('base-a');
  });

  it.each([
    { key: 'service', dimension: 'service' },
    { key: 'model', dimension: 'model' },
    { key: 'apiKeyId', dimension: 'api-key' },
    { key: 'feeType', dimension: 'fee-type' },
    { key: 'productionStep', dimension: 'production-step' },
  ] as const)(
    'rejects empty arrays, blank values, and surrounding whitespace in $key before loading identity',
    async ({ key, dimension }) => {
      for (const values of [[], [''], ['ok', ' '], ['ok', ' padded ']]) {
        const api = makeMockApiClient();
        await expect(getPaygBreakdown(api, { ...day, [key]: values })).rejects.toMatchObject({
          code: 'INVALID_ARGUMENT',
          exitCode: 4,
          hint: filterDiscoveryHint(dimension),
        });
        expect(api.callFlatApi).not.toHaveBeenCalled();
        expect(api.callEnvelopeApi).not.toHaveBeenCalled();
      }
    },
  );

  it('ORs filters within a dimension, combines dimensions, and preserves all filter values and page amounts', async () => {
    const api = makeMockApiClient({
      flat: async (options) => {
        if (options.action === 'LoadHumanInfo') return NBID;
        if (options.action === 'MaasConsumeSummaryDimensionValues') {
          const values: Record<string, string[]> = {
            COMMODITY_CODE: ['service-a', 'service-b'],
            BASE_MODEL: ['base-a', 'base-b'],
            API_KEY_ID: ['key-a', 'key-b'],
            LINE_ITEM_CATEGORY: ['Usage', 'Coupon'],
            MAAS_TYPE: ['inference', 'training'],
          };
          return {
            Data: values[String(options.params?.DimField)].map((Code) => ({ Code, Name: Code })),
          };
        }
        return page([
          row('one', {
            CommodityCode: 'service-a',
            BaseModel: 'base-a',
            ApiKeyId: 'key-a',
            LineItemCategory: 'Usage',
            MaasType: 'inference',
          }),
          row('two', {
            CommodityCode: 'service-b',
            BaseModel: 'base-b',
            ApiKeyId: 'key-b',
            LineItemCategory: 'Coupon',
            MaasType: 'training',
          }),
        ]);
      },
    });
    const result = await getPaygBreakdown(api, {
      ...day,
      service: ['service-a', 'service-b', 'service-a'],
      model: ['base-a', 'base-b', 'base-a'],
      apiKeyId: ['key-a', 'key-b', 'key-a'],
      feeType: ['Usage', 'Coupon', 'Usage'],
      productionStep: ['inference', 'training', 'inference'],
      pageSize: 1,
    });
    expect(result.pagination).toMatchObject({ totalCount: 2, hasMore: true });
    expect(result.items[0]?.payableAmount).toBe('0.10');
    expect(result).not.toHaveProperty('totals');
    expect(result.items[0]).toHaveProperty('productionStepCode', 'inference');
    const calls = api.callFlatApi.mock.calls
      .map(([call]) => call)
      .filter((call) => call.action === 'MaasListConsumeSummary');
    expect(calls).toHaveLength(1);
    for (const call of calls)
      expect(call.params).toMatchObject({
        CommodityCodes: ['service-a', 'service-b'],
        CommodityCodeFilter: 'IN',
        BaseModels: ['base-a', 'base-b'],
        ApiKeyIds: ['key-a', 'key-b'],
        LineItemCategories: ['Usage', 'Coupon'],
        MaasTypes: ['inference', 'training'],
      });
  });

  it.each([
    ['service', 'CommodityCode'],
    ['model', 'BaseModel'],
    ['apiKeyId', 'ApiKeyId'],
    ['productionStep', 'MaasType'],
  ] as const)(
    'does not fall back to account-wide data when multiselect %s returns missing or unexpected identities',
    async (key, field) => {
      for (const actual of [undefined, 'outside-fixture']) {
        const api = makeMockApiClient({
          flat: async (options) =>
            options.action === 'LoadHumanInfo'
              ? NBID
              : options.action === 'MaasConsumeSummaryDimensionValues'
                ? {
                    Data: [
                      { Code: 'a-fixture', Name: 'First' },
                      { Code: 'b-fixture', Name: 'Second' },
                    ],
                  }
                : page([
                    row('one', {
                      [field]: actual,
                      ...(key === 'service' ? { ProductCode: undefined } : {}),
                    }),
                  ]),
        });
        await expect(
          getPaygBreakdown(api, { ...day, [key]: ['a-fixture', 'b-fixture'] }),
        ).rejects.toMatchObject({
          code: 'PROTOCOL_ERROR',
        });
      }
    },
  );

  it.each(
    [...(DEFAULT_BILLING_PAYG_NAME_METADATA.serviceAliases ?? [])].flatMap(([code, name]) =>
      [name, name.toLowerCase()].map((value) => ({ code, value })),
    ),
  )('resolves service display name $value to filter code $code', ({ code, value }) => {
    expect(validateBillingPaygOptions({ granularity: 'month', service: value }).service).toBe(code);
  });

  it.each(['Sandbox', 'sandbox', 'fc_session_public_cn'])(
    'Sandbox name and exact code %s resolve to the same product code',
    (service) => {
      expect(validateBillingPaygOptions({ granularity: 'month', service }).service).toBe(
        'fc_session_public_cn',
      );
    },
  );

  it.each([
    ['2026-11-17T15:59:59Z', '2026-11-01', '2026-11-17'],
    ['2026-11-30T16:00:00Z', '2026-12-01', '2026-12-01'],
    ['2026-12-31T16:00:00Z', '2027-01-01', '2027-01-01'],
    ['2028-02-29T04:00:00Z', '2028-02-01', '2028-02-29'],
    ['2026-03-31T04:00:00Z', '2026-03-01', '2026-03-31'],
  ])('defaults daily details in %s to the Shanghai month through today', (now, from, to) => {
    expect(validateBillingPaygOptions({ granularity: 'day' }, new Date(now))).toMatchObject({
      from,
      to,
    });
  });

  it.each(['大模型推理', 'Model Inference'])(
    'accepts Chinese display names and legacy English aliases %s as filters',
    (service) => {
      expect(validateBillingPaygOptions({ granularity: 'month', service }).service).toBe(
        'sfm_inference_public_cn',
      );
    },
  );

  it('preserves unknown product codes, casing, and special characters without a static catalog', () => {
    for (const service of ['new_service.code-cn', 'NEW_SERVICE_CN', 'vendor:service'])
      expect(validateBillingPaygOptions({ granularity: 'month', service }).service).toBe(service);
  });

  it.each(['Model Inferenc', 'Unknown Service', ' Model Inference '])(
    'rejects unknown multiword names after directory lookup and surrounding whitespace before auth: %s',
    async (service) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : { Data: [] }),
      });
      const request = getPaygBreakdown(api, { granularity: 'month', service });
      await expect(request).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
        hint:
          service === service.trim()
            ? expect.stringMatching(/no.*available|没有.*可用|暂无.*可用/i)
            : filterDiscoveryHint('service'),
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual(
        service === service.trim() ? ['LoadHumanInfo', 'MaasConsumeSummaryDimensionValues'] : [],
      );
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it('requires a product code for ambiguous names and trims names consistently with display', async () => {
    const metadata = {
      serviceAliases: new Map([
        ['service-a', '  Shared Service  '],
        ['service-b', 'Shared Service'],
      ]),
    };
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? NBID
          : {
              Data: [
                { Code: 'service-a', Name: 'Shared Service' },
                { Code: 'service-b', Name: 'Shared Service' },
              ],
            },
    });
    await expect(
      getPaygBreakdown(
        api,
        { granularity: 'month', service: 'Shared Service' },
        metadata,
        new Date(),
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      exitCode: 4,
      message: expect.stringContaining('matches multiple services'),
      hint: expect.stringContaining('service-a'),
    });
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'LoadHumanInfo',
      'MaasConsumeSummaryDimensionValues',
    ]);
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    expect(
      validateBillingPaygOptions(
        { granularity: 'month', service: 'service-a' },
        new Date(),
        metadata,
      ).service,
    ).toBe('service-a');
  });

  it.each([
    {
      options: { ...day, from: '2026-10-01', to: '2026-10-30' },
      message:
        'Daily queries support the last 30 days or the current month (2026-10-05 to 2026-11-03, inclusive; Asia/Shanghai).',
    },
    {
      options: { ...day, from: '2026-11-04' },
      message:
        'Daily queries support the last 30 days or the current month (2026-10-05 to 2026-11-03, inclusive; Asia/Shanghai).',
    },
    {
      options: { ...day, from: '2026-10-07', to: '2026-10-06' },
      message: '--from must not be later than --to.',
    },
    {
      options: { granularity: 'month', from: '2025-11' },
      message:
        'Monthly queries only support the last 12 months, including this month (2025-12 to 2026-11).',
    },
    {
      options: { granularity: 'month', from: '2026-11', to: '2026-10' },
      message: '--from must not be later than --to.',
    },
  ] satisfies { options: BillingPaygOptions; message: string }[])(
    'distinguishes out-of-range and reversed dates without requests: $options',
    async ({ options, message }) => {
      const api = makeMockApiClient();
      await expect(getPaygBreakdown(api, options)).rejects.toMatchObject({
        message,
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
      });
      expect(api.callFlatApi).not.toHaveBeenCalled();
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it('includes both boundaries of the past 30 days and 12 months', () => {
    expect(
      validateBillingPaygOptions({ ...day, from: '2026-10-05', to: '2026-11-03' }),
    ).toMatchObject({ from: '2026-10-05', to: '2026-11-03' });
    expect(
      validateBillingPaygOptions({ granularity: 'month', from: '2025-12', to: '2026-11' }),
    ).toMatchObject({ from: '2025-12', to: '2026-11' });
  });

  it('defaults monthly and daily billing to the Shanghai month and accepts explicit one-sided ranges', () => {
    expect(validateBillingPaygOptions({ granularity: 'month' })).toMatchObject({
      from: '2026-11',
      to: '2026-11',
      page: 1,
      pageSize: 20,
    });
    expect(validateBillingPaygOptions(day)).toMatchObject({ from: '2026-11-01', to: '2026-11-03' });
    expect(validateBillingPaygOptions({ ...day, from: '2026-10-05' })).toMatchObject({
      from: '2026-10-05',
      to: '2026-11-03',
    });
    expect(validateBillingPaygOptions({ granularity: 'month', from: '2025-12' })).toMatchObject({
      from: '2025-12',
    });
    expect(validateBillingPaygOptions(day, new Date('2026-11-02T16:00:00Z')).to).toBe('2026-11-03');
  });

  it.each([
    { granularity: 'month', workspaceId: 'ws' },
    { ...day, from: '2026-10-04' },
    { ...day, to: '2026-11-04' },
    { ...day, from: '2026-11-31' },
    { granularity: 'month', from: '2025-11' },
    { granularity: 'month', from: '2026-12' },
    { ...day, page: 1.5 },
    { ...day, page: 10001 },
    { ...day, pageSize: 101 },
    { ...day, service: '' },
  ] as BillingPaygOptions[])(
    'rejects invalid parameters before identity and bill requests %#',
    async (options) => {
      const api = makeMockApiClient();
      const request = getPaygBreakdown(api, options);
      await expect(request).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      if (!Object.hasOwn(options, 'service'))
        await expect(request).rejects.not.toHaveProperty(
          'hint',
          expect.stringContaining('--list-filter-values'),
        );
      expect(api.callFlatApi).not.toHaveBeenCalled();
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it('returns an empty page and the actual total when a valid maximum page number exceeds the collection', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : page([row('one')])),
    });
    const result = await getPaygBreakdown(api, { ...day, page: 10000, pageSize: 100 });
    expect(result.items).toEqual([]);
    expect(result.pagination).toEqual({
      page: 10000,
      pageSize: 100,
      totalCount: 1,
      hasMore: false,
    });
    expect(result.collectionCompleteness).toBe('page');
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
  });

  it('does not guess the account or request bills when the billing identity is missing', async () => {
    const api = makeMockApiClient({
      flat: async () => ({ Success: true, Data: { SellerInfoDto: {} } }),
    });
    await expect(getPaygBreakdown(api, day)).rejects.toMatchObject({ exitCode: 2 });
    expect(api.callFlatApi).toHaveBeenCalledTimes(1);
  });
});

describe('PAYG full batches and filtering', () => {
  it('retains the legacy complete collector across three batches and all 1103 precise raw rows', async () => {
    const records = Array.from({ length: 1103 }, (_, index) =>
      row(`bill-${String(index).padStart(3, '0')}`),
    );
    let calls = 0;
    const api = makeMockApiClient({
      flat: async (options) => {
        if (options.action === 'LoadHumanInfo') return NBID;
        const offset = (Number(options.params?.CurrentPage) - 1) * 100;
        const batchStart = Math.floor(offset / 500) * 500;
        calls++;
        expect(options.params).toMatchObject({
          Granularity: 'DAILY',
          Nbid: 'nbid-fixture',
          ChargeTypes: ['postpaid'],
          Console: true,
          MaxResults: 100,
          SortName: 'BillingDate',
          SortOrder: 'DESC',
        });
        expect(options.params).not.toHaveProperty('ZeroFilter');
        expect(options.params).not.toHaveProperty('NextToken');
        if (offset % 500 === 0) expect(options.params).not.toHaveProperty('PrimaryKeys');
        else
          expect(options.params?.PrimaryKeys).toEqual(
            records.slice(offset, offset + 100).map((_, i) => `opaque/中文+${offset + i}=%`),
          );
        if (batchStart === 0) expect(options.params).not.toHaveProperty('NextBatchToken');
        else expect(options.params?.NextBatchToken).toBe(`batch-${batchStart}`);
        expect(options.params).not.toHaveProperty('GroupBy');
        return {
          Data: records.slice(offset, offset + 100),
          TotalCount: 1103,
          MaxResults: 100,
          PrimaryKeys: records
            .slice(batchStart, batchStart + 500)
            .map((_, i) => `opaque/中文+${batchStart + i}=%`),
          NextBatchToken: batchStart + 500 < 1103 ? `batch-${batchStart + 500}` : '',
          NextToken: offset % 500 === 0 ? '' : 'ignored-addressed-page-cursor',
        };
      },
    });
    const result = await collectRaw(api);
    expect(calls).toBe(12);
    expect(result).toHaveLength(1103);
    expect(result[20]).toMatchObject({ HashKey: 'bill-020', RequireAmount: '0.10' });
    expect(result[1102]).toMatchObject({ HashKey: 'bill-1102', RequireAmount: '0.10' });
  });

  it.each(['empty', 'short', 'total-change', 'identity-conflict', 'invalid-keys', 'cancel'])(
    'the legacy complete collector rejects a later batch page failure with %s',
    async (fault) => {
      const controller = new AbortController();
      let calls = 0;
      const records = Array.from({ length: 101 }, (_, index) => row(`bill-${index}`));
      const api = makeMockApiClient({
        flat: async ({ action, params, signal }) => {
          if (action === 'LoadHumanInfo') return NBID;
          if (++calls === 1)
            return {
              Data: records.slice(0, 100),
              TotalCount: 101,
              MaxResults: 100,
              PrimaryKeys: records.map((_, i) => `opaque-${i}`),
              NextBatchToken: '',
            };
          expect(params).toMatchObject({ CurrentPage: 2, PrimaryKeys: ['opaque-100'] });
          if (fault === 'cancel') {
            controller.abort();
            expect(signal?.aborted).toBe(true);
            return page([records[100]], 101);
          }
          if (fault === 'total-change') return page([records[100]], 102);
          if (fault === 'identity-conflict')
            return page([row('bill-0', { RequireAmount: '999' })], 101);
          if (fault === 'empty') return page([], 101);
          if (fault === 'short') return page([records[99]], 101);
          return { ...page([records[100]], 101), PrimaryKeys: { bad: true } };
        },
      });
      await expect(collectRaw(api, { ...day, signal: controller.signal })).rejects.toMatchObject({
        exitCode: fault === 'cancel' ? 130 : 1,
      });
      expect(calls).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('sends only plural server-side filters and validates the model against BaseModel', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : options.action === 'MaasConsumeSummaryDimensionValues'
            ? {
                Data: [
                  {
                    Code:
                      options.params?.DimField === 'COMMODITY_CODE'
                        ? 'service-test'
                        : options.params?.DimField === 'BASE_MODEL'
                          ? 'base-test'
                          : options.params?.DimField === 'API_KEY_ID'
                            ? 'key'
                            : 'fee',
                    Name: 'Available filter',
                  },
                ],
              }
            : page([
                row('one', {
                  ApiKeyId: 'key',
                  ApiKeyDescription: 'inline',
                  WorkSpaceId: 'ws',
                  LineItemCategory: 'fee',
                }),
              ]),
    });
    await getPaygBreakdown(api, {
      ...day,
      service: 'service-test',
      model: 'base-test',
      workspaceId: 'ws',
      apiKeyId: 'key',
      feeType: 'fee',
    });
    expect(
      api.callFlatApi.mock.calls.find(([call]) => call.action === 'MaasListConsumeSummary')?.[0],
    ).toMatchObject({
      params: {
        CommodityCodes: ['service-test'],
        CommodityCodeFilter: 'IN',
        BaseModels: ['base-test'],
        WorkSpaceIds: ['ws'],
        ApiKeyIds: ['key'],
        LineItemCategories: ['fee'],
        Console: true,
      },
    });
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
  });

  it.each([undefined, 'other'])(
    'does not accept account-wide data or report no matches for workspace identity %s',
    async (value) => {
      const api = makeMockApiClient({
        flat: async (options) =>
          options.action === 'LoadHumanInfo' ? NBID : page([row('one', { WorkSpaceId: value })]),
      });
      await expect(
        getPaygBreakdown(api, { ...day, workspaceId: 'expected' }),
      ).rejects.toMatchObject({ exitCode: 1 });
    },
  );

  it('accepts an empty result for a missing workspace without inventing zero totals', async () => {
    const api = makeMockApiClient({
      flat: async (options) => (options.action === 'LoadHumanInfo' ? NBID : page([])),
    });
    expect(await getPaygBreakdown(api, { ...day, workspaceId: 'not-found' })).toMatchObject({
      items: [],
      pagination: { totalCount: 0 },
    });
  });

  it('omits ZeroFilter and retains zero amounts with zero, known, or unknown usage', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('dual-zero', { BillQuantity: 0, RequireAmount: '0.00' }),
              row('usage-zero-pay', { BillQuantity: 1, RequireAmount: '0' }),
              row('unknown-usage', { BillQuantity: null, RequireAmount: '0' }),
            ]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items.map((item) => (item as BillingPaygDayItem).billItemId)).toEqual([
      'dual-zero',
      'usage-zero-pay',
      'unknown-usage',
    ]);
    expect(result.pagination.totalCount).toBe(3);
    expect(result.items.map((item) => item.payableAmount)).toEqual(['0.00', '0.00', '0.00']);
    expect(result).not.toHaveProperty('totals');
    expect(api.callFlatApi.mock.calls[1][0].params).not.toHaveProperty('ZeroFilter');
  });

  it.each([
    { Data: [], TotalCount: 1, MaxResults: 100, NextToken: '' },
    { Data: [], TotalCount: 1, MaxResults: 100, NextToken: 'next' },
    {
      Data: [row()],
      TotalCount: 1,
      MaxResults: 100,
      NextBatchToken: 123,
      PrimaryKeys: ['opaque'],
    },
    { Data: [row()], TotalCount: 1, MaxResults: 100, NextToken: 123 },
    { Data: [row()], TotalCount: 1, MaxResults: 100, Success: false },
    {
      Data: [row('bad', { HashKey: undefined, OtsKey: undefined })],
      TotalCount: 1,
      MaxResults: 100,
    },
    { Data: [row()], TotalCount: 2, MaxResults: 100, PrimaryKeys: ['a', 'b'] },
    { Data: [row()], TotalCount: 1, MaxResults: 100, PrimaryKeys: ['a', 'a'] },
    { Data: [row()], TotalCount: 1, MaxResults: 100, NextToken: 'legacy' },
    { Data: [row()], TotalCount: 2, MaxResults: 100, NextBatchToken: 'missing-keys' },
  ])(
    'does not print a success page on protocol errors, wrong batch addresses, or early termination %#',
    async (response) => {
      const api = makeMockApiClient({
        flat: async (options) => (options.action === 'LoadHumanInfo' ? NBID : response),
      });
      await expect(collectRaw(api)).rejects.toMatchObject({ exitCode: 1 });
    },
  );

  it.each(['repeat-token', 'content-conflict', 'alias-conflict', 'total-change', 'no-progress'])(
    'rejects false completeness on cross-page %s',
    async (fault) => {
      let count = 0;
      const first = row('first');
      const api = makeMockApiClient({
        flat: async (options) => {
          if (options.action === 'LoadHumanInfo') return NBID;
          if (++count === 1) return page([first], 2, 'next');
          if (fault === 'repeat-token') return page([row('second')], 2, 'next');
          if (fault === 'content-conflict')
            return page([row('first', { RequireAmount: '999' })], 2);
          if (fault === 'alias-conflict') return page([row('second', { OtsKey: 'ots-first' })], 2);
          if (fault === 'total-change') return page([row('second')], 3);
          return page([first], 2, 'next-two');
        },
      });
      await expect(collectRaw(api)).rejects.toMatchObject({ exitCode: 1 });
    },
  );

  it('deduplicates identical rows with the same identity without double counting', async () => {
    let count = 0;
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : ++count === 1
            ? page([row('first')], 2, 'next')
            : {
                Data: [row('first'), row('second')],
                TotalCount: 2,
                MaxResults: 100,
                NextBatchToken: '',
              },
    });
    const result = await collectRaw(api);
    expect(result).toHaveLength(2);
    expect(result.map((item) => item.HashKey)).toEqual(['first', 'second']);
    expect(result.map((item) => item.RequireAmount)).toEqual(['0.10', '0.10']);
  });
});

describe('PAYG aggregation, 30 detail fields, and amounts', () => {
  it.each([
    ['Returned Region', 'Returned Region', 'Returned Region'],
    ['Returned Region', 'Other Region', null],
    ['Returned Region', undefined, null],
    [undefined, undefined, null],
  ])(
    'preserves RegionName %s / %s across monthly and daily pages without falling back to configuration',
    async (first, second, expected) => {
      for (const granularity of ['month', 'day'] as const) {
        const api = makeMockApiClient({
          flat: async ({ action }) =>
            action === 'LoadHumanInfo'
              ? NBID
              : page([
                  row('region-1', { RegionName: first }),
                  row('region-2', { RegionName: second }),
                ]),
        });
        const result = await getPaygBreakdown(api, granularity === 'day' ? day : { granularity });
        expect(result.region).toBe(expected);
        if (granularity === 'month') {
          expect(pageBillingPaygSnapshot(result, 2, 1).region).toBe(expected);
        } else {
          expect(() => pageBillingPaygSnapshot(result, 2, 1)).toThrow();
        }
        expect(result).not.toHaveProperty('totals');
        expect(result.pagination.totalCount).toBe(granularity === 'month' ? 1 : 2);
        if (granularity === 'day')
          expect(result.items.map((item) => (item as BillingPaygDayItem).region)).toEqual([
            first ?? null,
            second ?? null,
          ]);
      }
    },
  );

  it.each(
    [
      { name: 'Model Inference', code: 'sfm_inference_public_cn' },
      { name: 'Wan Models', code: 'sfm_inferenceWan_public_cn' },
      { name: 'Knowledge Base (RAG)', code: 'sfm_ragserviceinstance_public_cn' },
    ].flatMap((item) =>
      (['month', 'day'] as const).map((granularity) => ({ ...item, granularity })),
    ),
  )(
    '$granularity sends the same request and returns the same DTO for service name $name and code $code',
    async ({ name, code, granularity }) => {
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return NBID;
          if (request.action === 'MaasConsumeSummaryDimensionValues')
            return {
              Data: [
                {
                  Code: request.params?.DimField === 'COMMODITY_CODE' ? code : 'base-test',
                  Name: 'Available value',
                },
              ],
            };
          expect(request.params?.CommodityCodes).toEqual([code]);
          expect(request.params?.BaseModels).toEqual(['base-test']);
          return page([row('a', { CommodityCode: code }), row('b', { CommodityCode: code })]);
        },
      });
      const options: BillingPaygOptions = {
        granularity,
        model: 'base-test',
      };
      const named = await getPaygBreakdown(api, { ...options, service: name });
      const coded = await getPaygBreakdown(api, { ...options, service: code });
      expect(named).toEqual(coded);
      expect(named.items.every((item) => item.serviceName === name)).toBe(true);
      expect(named.items.map((item) => item.payableAmount)).toEqual(
        granularity === 'month' ? ['0.20'] : ['0.10', '0.10'],
      );
      expect(named).not.toHaveProperty('totals');
      expect(api.callFlatApi).toHaveBeenCalledTimes(8);
    },
  );
  it.each([
    { service: 'service-a' },
    { model: 'model-a' },
    { service: 'service-a', model: 'model-a' },
  ])(
    'groups monthly bills by service and model with separate or combined filters: $service $model',
    async (filters) => {
      const records = [
        row('a', { CommodityCode: 'service-a', CommodityName: 'Service A', BaseModel: 'model-a' }),
        row('b', {
          CommodityCode: 'service-a',
          CommodityName: 'Service A',
          BaseModel: 'model-a',
          RequireAmount: '0.20',
        }),
        row('c', {
          CommodityCode: 'service-a',
          CommodityName: 'Service A',
          BaseModel: 'model-b',
          RequireAmount: '0.30',
        }),
        row('d', {
          CommodityCode: 'service-b',
          CommodityName: 'Service B',
          BaseModel: 'model-a',
          RequireAmount: '0.40',
        }),
      ];
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return NBID;
          if (request.action === 'MaasConsumeSummaryDimensionValues')
            return {
              Data: [
                {
                  Code: request.params?.DimField === 'COMMODITY_CODE' ? 'service-a' : 'model-a',
                  Name: 'Available value',
                },
              ],
            };
          if (filters.service) {
            expect(request.params?.CommodityCodes).toEqual([filters.service]);
            expect(request.params?.CommodityCodeFilter).toBe('IN');
          } else expect(request.params).not.toHaveProperty('CommodityCodes');
          if (filters.model) expect(request.params?.BaseModels).toEqual([filters.model]);
          else expect(request.params).not.toHaveProperty('BaseModels');
          expect(request.params).not.toHaveProperty('GroupBy');
          return page(
            records.filter(
              (item) =>
                (!filters.service || item.CommodityCode === filters.service) &&
                (!filters.model || item.BaseModel === filters.model),
            ),
          );
        },
      });
      const options: BillingPaygOptions = { granularity: 'month', ...filters };
      const result = await getPaygBreakdown(api, options);
      const expected = [
        {
          billingMonth: '2026-11',
          serviceName: 'Service A',
          serviceDisplayName: 'Service A',
          model: 'model-a',
          currency: 'CNY',
          payableAmount: '0.30',
        },
        ...(!filters.model
          ? [
              {
                billingMonth: '2026-11',
                serviceName: 'Service A',
                serviceDisplayName: 'Service A',
                model: 'model-b',
                currency: 'CNY',
                payableAmount: '0.30',
              },
            ]
          : []),
        ...(!filters.service
          ? [
              {
                billingMonth: '2026-11',
                serviceName: 'Service B',
                serviceDisplayName: 'Service B',
                model: 'model-a',
                currency: 'CNY',
                payableAmount: '0.40',
              },
            ]
          : []),
      ];
      expect(result.items).toEqual(expected);
      expect(result).not.toHaveProperty('totals');
      const first = await getPaygBreakdown(api, { ...options, pageSize: 1 });
      expect(first.items).toEqual([expected[0]]);
      expect(first).not.toHaveProperty('totals');
      expect(first.pagination.totalCount).toBe(expected.length);
      expect(first.pagination.hasMore).toBe(expected.length > 1);
    },
  );

  it('keeps first-seen group order and sums across fetched pages without mixing models or currencies', async () => {
    const runtime = {
      CommodityCode: 'agent_managedagent_public_cn',
      CommodityName: 'agent_managedagent_public_cn',
      BaseModel: 'z-model',
      Currency: 'USD',
    };
    const records = [
      row('runtime-first', { ...runtime, RequireAmount: '0.123456789011' }),
      row('automodel', {
        CommodityCode: 'agent_automodel_public_cn',
        CommodityName: 'Agent Model Service',
      }),
      ...Array.from({ length: 98 }, (_, i) =>
        row(`runtime-zero-${i}`, { ...runtime, RequireAmount: '0' }),
      ),
      row('runtime-later', { ...runtime, RequireAmount: '0.000000000001' }),
      row('runtime-model', {
        ...runtime,
        BaseModel: 'a-model',
        Currency: 'CNY',
        RequireAmount: '0.20',
      }),
      row('runtime-cny', { ...runtime, Currency: 'CNY', RequireAmount: '0.30' }),
    ];
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo') return NBID;
        expect(params).toMatchObject({ Console: true, Granularity: 'MONTHLY' });
        expect(params).not.toHaveProperty('SortName');
        expect(params).not.toHaveProperty('SortOrder');
        const offset = (Number(params?.CurrentPage) - 1) * 100;
        return {
          ...page(records.slice(offset, offset + 100), records.length),
          PrimaryKeys: records.map((_, i) => `opaque-${i}`),
        };
      },
    });
    const collection: BillingPaygCollectionCache = {};
    const result = await getPaygBreakdown(
      api,
      { granularity: 'month' },
      undefined,
      undefined,
      collection,
    );
    expect(result.items).toEqual([
      {
        billingMonth: '2026-11',
        serviceName: runtime.CommodityName,
        serviceDisplayName: runtime.CommodityName,
        model: 'z-model',
        currency: 'USD',
        payableAmount: '0.123456789012',
      },
      {
        billingMonth: '2026-11',
        serviceName: 'Agent Model Service',
        serviceDisplayName: 'Agent Model Service',
        model: 'base-test',
        currency: 'CNY',
        payableAmount: '0.10',
      },
      {
        billingMonth: '2026-11',
        serviceName: runtime.CommodityName,
        serviceDisplayName: runtime.CommodityName,
        model: 'a-model',
        currency: 'CNY',
        payableAmount: '0.20',
      },
      {
        billingMonth: '2026-11',
        serviceName: runtime.CommodityName,
        serviceDisplayName: runtime.CommodityName,
        model: 'z-model',
        currency: 'CNY',
        payableAmount: '0.30',
      },
    ]);
    expect(result).not.toHaveProperty('totals');
    const calls = api.callFlatApi.mock.calls.length;
    const second = await getPaygBreakdown(
      api,
      { granularity: 'month', page: 2, pageSize: 2 },
      undefined,
      undefined,
      collection,
    );
    expect(second.items).toEqual(result.items.slice(2));
    expect(second).not.toHaveProperty('totals');
    expect(second.pagination).toEqual({ page: 2, pageSize: 2, totalCount: 4, hasMore: false });
    expect(api.callFlatApi.mock.calls).toHaveLength(calls);
  });

  it('sorts months descending, preserves first-seen order within a month, and keeps same-name codes separate', async () => {
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo') return NBID;
        const month = String(params?.BillingMonth);
        return page([
          row(`${month}-z`, {
            BillingMonth: month,
            CommodityCode: 'z-service',
            CommodityName: 'Same name',
            RequireAmount: '0.20',
          }),
          row(`${month}-a`, {
            BillingMonth: month,
            CommodityCode: 'a-service',
            CommodityName: 'Same name',
            RequireAmount: '0.10',
          }),
          row(`${month}-z-later`, {
            BillingMonth: month,
            CommodityCode: 'z-service',
            CommodityName: 'Same name',
            RequireAmount: '0.30',
          }),
        ]);
      },
    });
    const result = await getPaygBreakdown(api, {
      granularity: 'month',
      from: '2026-10',
      to: '2026-11',
    });
    expect(
      result.items.map(({ billingMonth, serviceName, payableAmount }) => [
        billingMonth,
        serviceName,
        payableAmount,
      ]),
    ).toEqual([
      ['2026-11', 'Same name', '0.50'],
      ['2026-11', 'Same name', '0.10'],
      ['2026-10', 'Same name', '0.50'],
      ['2026-10', 'Same name', '0.10'],
    ]);
    expect(result.pagination.totalCount).toBe(4);
  });

  it.each([
    ['AutoModel', 'agent_automodel_public_cn'],
    ['Agent运行时', 'agent_managedagent_public_cn'],
  ])('filters by service display name %s using product code %s', (name, code) => {
    expect(validateBillingPaygOptions({ granularity: 'month', service: name }).service).toBe(code);
  });

  it('uses model labels consistent with BaseModel filters regardless of custom name order', async () => {
    const records = [
      row('a', { ModelName: 'custom-A', RequireAmount: '1' }),
      row('b', { ModelName: 'custom-B', RequireAmount: '1' }),
    ];
    const query = async (rows: Record<string, unknown>[]) => {
      const api = makeMockApiClient({
        flat: async (options) => {
          if (options.action === 'LoadHumanInfo') return NBID;
          if (options.action === 'MaasConsumeSummaryDimensionValues') {
            expect(options.params).toEqual({
              DimField: 'BASE_MODEL',
              ChargeTypes: ['postpaid'],
              Nbid: 'nbid-fixture',
            });
            return { Data: [{ Code: 'base-test', Name: 'Base test' }] };
          }
          expect(options.params?.BaseModels).toEqual(['base-test']);
          return page(rows);
        },
      });
      return getPaygBreakdown(api, { granularity: 'month', model: 'base-test' });
    };
    const forward = await query(records);
    const reversed = await query([...records].reverse());
    expect(forward).toEqual(reversed);
    expect(forward.items).toEqual([
      expect.objectContaining({ model: 'base-test', payableAmount: '2.00' }),
    ]);
  });

  it.each([
    ['sfm_ragserviceinstance_public_cn', 'Knowledge Base (RAG)'],
    ['agent_memory_public_cn', 'Agent Memory Storage'],
    ['sfm_plugin_public_cn', 'MCP'],
    ['sfm_deployment_public_cn', 'Reserved Capacity'],
    ['sfm_cmaas_public_cn', 'Confidential Inference'],
    ['sfm_training_public_cn', 'Model Training'],
    ['sfm_inference_public_cn', 'Model Inference'],
    ['sfm_inferenceOmni_public_cn', 'Qwen Omni Models'],
    ['sfm_inferenceQwenAudio_public_cn', 'Qwen Audio Models'],
    ['sfm_inferenceFunAudio_public_cn', 'FunAudio Models'],
    ['sfm_inferenceWan_public_cn', 'Wan Models'],
    ['sfm_inferenceDomain_public_cn', 'Domain Models'],
    ['sfm_inferenceVector_public_cn', 'Embedding and Reranking Models'],
    ['sfm_inferenceThirdParty_public_cn', 'Third-party Models'],
    ['sfm_inferenceHH_public_cn', 'Happy Models'],
  ])('uses default alias %s for %s without injected metadata', async (code, alias) => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([row('one', { CommodityCode: code, CommodityName: 'backend-name' })]),
    });
    const result = await getPaygBreakdown(api, { granularity: 'month' });
    expect(result.items[0]?.serviceName).toBe(alias);
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
  });

  it('adds display names to daily details by exact product code without overwriting names or making extra requests', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('a-model', {
                CommodityCode: 'sfm_inference_public_cn',
                CommodityName: 'Raw prefix',
              }),
              row('b-agent', {
                CommodityCode: 'agent_automodel_public_cn',
                CommodityName: 'Agent Model Service',
              }),
              row('c-runtime', {
                CommodityCode: 'agent_managedagent_public_cn',
                CommodityName: 'Raw runtime',
              }),
            ]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items).toMatchObject([
      { serviceName: 'Model Inference', serviceDisplayName: '大模型推理' },
      { serviceName: 'Agent Model Service', serviceDisplayName: 'Agent Model Service' },
      { serviceName: 'Raw runtime', serviceDisplayName: 'Raw runtime' },
    ]);
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
  });

  it('preserves dynamic legacy service aliases and uses them as a display fallback', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? NBID : page([row('dynamic')])),
    });
    const result = await getPaygBreakdown(api, day, {
      serviceAliases: new Map([['service-test', 'Verified Alias']]),
    });
    expect(result.items[0]).toMatchObject({
      serviceName: 'Verified Alias',
      serviceDisplayName: 'Verified Alias',
    });
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
  });

  it('uses nonblank names then codes for unknown services and display aliases for known ProductCode values', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('a', { CommodityName: '  原始服务  ' }),
              row('b', { CommodityName: ' ', ProductName: '  产品服务  ' }),
              row('c', { CommodityName: null }),
              row('d', {
                CommodityCode: null,
                CommodityName: null,
                ProductCode: 'sfm_plugin_public_cn',
              }),
              row('e', {
                CommodityCode: null,
                CommodityName: null,
                ProductCode: null,
                ProductName: null,
              }),
            ]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items.map((item) => item.serviceName)).toEqual([
      '原始服务',
      '产品服务',
      'service-test',
      'MCP',
      null,
    ]);
    expect(result.items).toMatchObject([
      { serviceDisplayName: '原始服务' },
      { serviceDisplayName: '产品服务' },
      { serviceDisplayName: 'service-test' },
      { serviceDisplayName: 'MCP' },
      { serviceDisplayName: null },
    ]);
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
  });

  it('preserves precise daily row amounts beyond Number range without inventing totals', async () => {
    const large = `1${'0'.repeat(310)}.00`;
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('one', {
                RequireAmount: large,
                ListPrice: large,
                SavingPlanDeductListPrice: '0',
                PromotionAmount: '0',
                CouponAmount: '0',
              }),
            ]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(result).not.toHaveProperty('totals');
    expect(result.items[0]?.payableAmount).toBe(large);
  });
  it('uses Token names only for display and keeps a missing month unknown without invalidating the collection', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('one', {
                MaasTokenType: 'INPUT_MACHINE',
                MaasTokenTypeName: '输入',
                BillingMonth: 'invalid-month',
              }),
            ]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items[0]).toMatchObject({
      tokenType: 'INPUT_MACHINE',
      tokenTypeName: '输入',
      billingMonth: null,
    });
    expect(result.collectionCompleteness).toBe('page');
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
  });
  it('keeps model-free knowledge and memory charges separate and verifies exact model filters', async () => {
    const rows = [
      row('rag-1', {
        CommodityCode: 'sfm_ragserviceinstance_public_cn',
        BaseModel: undefined,
        ModelName: undefined,
      }),
      row('rag-2', {
        CommodityCode: 'sfm_ragserviceinstance_public_cn',
        BaseModel: '',
        ModelName: '',
      }),
      row('memory', {
        CommodityCode: 'agent_memory_public_cn',
        BaseModel: undefined,
        ModelName: undefined,
      }),
      row('model', { CommodityCode: 'sfm_inference_public_cn' }),
    ];
    const api = makeMockApiClient({
      flat: async (request) => (request.action === 'LoadHumanInfo' ? NBID : page(rows)),
    });
    const result = await getPaygBreakdown(api, { granularity: 'month' });
    expect(result.items).toHaveLength(3);
    expect(
      result.items
        .filter((item) => item.model === null)
        .map((item) => item.payableAmount)
        .sort(),
    ).toEqual(['0.10', '0.20']);
    expect(result.items.find((item) => item.model === 'base-test')?.payableAmount).toBe('0.10');
    expect(result.collectionCompleteness).toBe('complete');
    await expect(
      getPaygBreakdown(api, { granularity: 'month', model: 'base-test' }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    const unknown = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('unknown', { BaseModel: undefined }),
              row('another-unknown', { BaseModel: undefined, ModelName: 'Different name' }),
            ]),
    });
    const unknownGroup = await getPaygBreakdown(unknown, { granularity: 'month' });
    expect(unknownGroup.items[0]).toMatchObject({ model: null, payableAmount: '0.20' });
    expect(unknownGroup).not.toHaveProperty('diagnostics');
  });

  it('scans every month completely, uses BaseModel as the key, and keeps display aliases and currencies separate', async () => {
    const api = makeMockApiClient({
      flat: async (options) => {
        if (options.action === 'LoadHumanInfo') return NBID;
        const month = options.params?.BillingMonth;
        return page([
          row(`${month}-1`, { BillingMonth: month, ModelName: 'custom-A' }),
          row(`${month}-2`, { BillingMonth: month, ModelName: 'custom-B', RequireAmount: '0.20' }),
          row(`${month}-3`, { BillingMonth: month, Currency: 'USD' }),
        ]);
      },
    });
    const result = await getPaygBreakdown(
      api,
      { granularity: 'month', from: '2026-10', to: '2026-11' },
      { serviceAliases: new Map([['service-test', 'Verified Alias']]) },
    );
    expect(api.callFlatApi.mock.calls.slice(1).map((call) => call[0].params.BillingMonth)).toEqual([
      '2026-10',
      '2026-11',
    ]);
    expect(result.items).toHaveLength(4);
    expect(result.items[0]).toMatchObject({
      billingMonth: '2026-11',
      serviceName: 'Verified Alias',
      model: 'base-test',
      payableAmount: '0.30',
      currency: 'CNY',
    });
    expect(result.items.every((item) => item.serviceDisplayName === 'Verified Alias')).toBe(true);
    expect(result.items.every((item) => !Object.hasOwn(item, 'feeTypeName'))).toBe(true);
    expect(result).not.toHaveProperty('totals');
  });

  it.each(['CommodityCode', 'Currency'])(
    'rejects unverifiable monthly groups missing %s',
    async (field) => {
      const api = makeMockApiClient({
        flat: async (options) =>
          options.action === 'LoadHumanInfo' ? NBID : page([row('one', { [field]: null })]),
      });
      await expect(getPaygBreakdown(api, { granularity: 'month' })).rejects.toMatchObject({
        exitCode: 1,
      });
    },
  );

  it.each([
    { label: 'Model Inference', expected: 'Model Inference' },
    { label: undefined, expected: null },
    { label: ' ', expected: null },
  ])(
    'uses MaasTypeName=$label for the processing step without falling back to the job ID',
    async ({ label, expected }) => {
      const api = makeMockApiClient({
        flat: async (options) =>
          options.action === 'LoadHumanInfo'
            ? NBID
            : page([
                row('one', { MaasTypeName: label, MaasType: 'inference', JobId: 'job-fixture' }),
              ]),
      });
      const result = await getPaygBreakdown(api, day);
      expect(result.items[0]).toMatchObject({
        productionSteps: expected,
        taskOrLibraryId: 'job-fixture',
      });
    },
  );

  it('exposes allowlisted daily fields, prefers nonblank model names, and omits raw credentials and account fields', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('one', { UserId: 'private-user', ApiKey: 'private-material' }),
              row('two', { ModelName: ' ' }),
            ]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(Object.keys(result.items[0]!).sort()).toEqual(
      'billItemId billingMonth billDate model tokenType usageQuantity usageUnit workspaceName apiKeyDescription apiKeyId feeType feeTypeName contextLength thinkingEnable inferenceType jobName productionSteps region listPrice subscriptionDeduction discountAmount couponAmount payableAmount currency serviceName serviceDisplayName usageType taskOrLibraryId taskOrLibraryName autoModelMode duration durationUnit'
        .split(' ')
        .sort(),
    );
    expect(result.items[0]?.model).toBe('custom-test');
    expect(result.items[1]?.model).toBe('base-test');
    expect(JSON.stringify(result)).not.toMatch(/private-user|private-material|ApiKey"/);
  });

  it('keeps missing deductions unknown and preserves exact signed daily row amounts and page completeness', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('one', {
                RequireAmount: '9007199254740993.123456789012',
                SavingPlanDeductListPrice: undefined,
              }),
              row('two', { RequireAmount: '-0.000000000001' }),
            ]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items).toMatchObject([
      {
        payableAmount: '9007199254740993.123456789012',
        subscriptionDeduction: null,
        listPrice: '0.30',
      },
      { payableAmount: '-0.000000000001', subscriptionDeduction: '0.10', listPrice: '0.30' },
    ]);
    expect(result).not.toHaveProperty('totals');
    expect(result.collectionCompleteness).toBe('page');
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
    expect(result.diagnostics).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'INCOMPLETE_AMOUNT' })]),
    );
  });

  it.each([undefined, null, '', ' '])(
    'keeps omitted optional deduction %j null without diagnostics',
    async (deduction) => {
      const api = makeMockApiClient({
        flat: async (options) =>
          options.action === 'LoadHumanInfo'
            ? NBID
            : page([row('one', { SavingPlanDeductListPrice: deduction })]),
      });
      const result = await getPaygBreakdown(api, day);
      expect(result.items[0]).toMatchObject({ subscriptionDeduction: null, payableAmount: '0.10' });
      expect(result.items[0]).toMatchObject({ subscriptionDeduction: null, payableAmount: '0.10' });
      expect(result).not.toHaveProperty('totals');
      expect(result.collectionCompleteness).toBe('page');
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(result).not.toHaveProperty('diagnostics');
    },
  );

  it('does not report diagnostics for omitted deductions or present known rows as a complete total', async () => {
    const absent = row('one');
    delete absent.SavingPlanDeductListPrice;
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo' ? NBID : page([absent, row('two')]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items[0]).toMatchObject({ subscriptionDeduction: null });
    expect(result.items[1]).toMatchObject({ subscriptionDeduction: '0.10' });
    expect(result.items.map((item) => item.payableAmount)).toEqual(['0.10', '0.10']);
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('diagnostics');
  });

  it.each(['0', 0])(
    'preserves real zero deduction %j without a missing-value diagnostic',
    async (deduction) => {
      const api = makeMockApiClient({
        flat: async (options) =>
          options.action === 'LoadHumanInfo'
            ? NBID
            : page([row('one', { SavingPlanDeductListPrice: deduction, RequireAmount: '0.20' })]),
      });
      const result = await getPaygBreakdown(api, day);
      expect(result.items[0]).toMatchObject({ subscriptionDeduction: '0.00' });
      expect(result.items[0]).toMatchObject({
        subscriptionDeduction: '0.00',
        payableAmount: '0.20',
      });
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('diagnostics');
    },
  );

  it.each(['bad', false, {}, [], NaN, Infinity, '0.0000000000001'])(
    'reports invalid supplied deduction %j without replacing it with zero',
    async (deduction) => {
      const api = makeMockApiClient({
        flat: async (options) =>
          options.action === 'LoadHumanInfo'
            ? NBID
            : page([row('one', { SavingPlanDeductListPrice: deduction })]),
      });
      const result = await getPaygBreakdown(api, day);
      expect(result.items[0]).toMatchObject({ subscriptionDeduction: null });
      expect(result.items[0]).toMatchObject({ subscriptionDeduction: null, payableAmount: '0.10' });
      expect(result).not.toHaveProperty('totals');
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          api: 'MaasListConsumeSummary',
          errorCode: 'INCOMPLETE_AMOUNT',
          errorMessage: expect.stringContaining('SavingPlanDeductListPrice'),
        }),
      ]);
    },
  );

  it('reports missing required payable amounts even when deductions are optional', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([row('one', { RequireAmount: undefined, SavingPlanDeductListPrice: undefined })]),
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items[0]).toMatchObject({ payableAmount: null, subscriptionDeduction: null });
    expect(result).not.toHaveProperty('totals');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        errorCode: 'INCOMPLETE_AMOUNT',
        errorMessage: expect.stringContaining('RequireAmount'),
      }),
    ]);
  });

  it('keeps invalid visible payable amounts unknown and retains TotalCount without totals or off-page diagnostics', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([row('one', { RequireAmount: '0.11' }), row('two', { RequireAmount: 'bad' })]),
    });
    const result = await getPaygBreakdown(api, { ...day, page: 8, pageSize: 1 });
    expect(result.items).toEqual([]);
    expect(result.pagination).toEqual({ page: 8, pageSize: 1, totalCount: 2, hasMore: false });
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
    expect(result).not.toHaveProperty('diagnostics');
    const visible = await getPaygBreakdown(api, { ...day, page: 1, pageSize: 2 });
    expect(visible.items).toMatchObject([{ payableAmount: '0.11' }, { payableAmount: null }]);
    expect(visible.diagnostics).toContainEqual(
      expect.objectContaining({ errorCode: 'INCOMPLETE_AMOUNT' }),
    );
    expect(visible.diagnostics).toContainEqual(
      expect.objectContaining({ errorCode: 'AMOUNT_RECONCILIATION' }),
    );
  });

  it('fetches daily pages through a shared collection and reuses cached page and fee names', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('one', {
                CommodityCode: 'sfm_inference_public_cn',
                CommodityName: 'Raw prefix',
                LineItemCategory: 'Usage',
                LineItemCategoryName: '使用量费用',
              }),
              row('two', { CommodityName: 'Unknown service', LineItemCategory: 'NewCategory' }),
            ]),
    });
    const collection: BillingPaygCollectionCache = {};
    const first = await getPaygBreakdown(
      api,
      { ...day, page: 1, pageSize: 1 },
      undefined,
      new Date(),
      collection,
    );
    const second = await getPaygBreakdown(
      api,
      { ...day, page: 2, pageSize: 1 },
      undefined,
      new Date(),
      collection,
    );
    expect(first.items).toHaveLength(1);
    expect(second.items).toHaveLength(1);
    expect(first).not.toHaveProperty('totals');
    expect(second).not.toHaveProperty('totals');
    expect(first.pagination.hasMore).toBe(true);
    expect(second.pagination.hasMore).toBe(false);
    expect(first.items[0]).toMatchObject({
      serviceName: 'Model Inference',
      serviceDisplayName: '大模型推理',
      feeType: 'Usage',
      feeTypeName: '使用量费用',
    });
    expect(second.items[0]).toMatchObject({
      serviceName: 'Unknown service',
      serviceDisplayName: 'Unknown service',
      feeType: 'NewCategory',
      feeTypeName: null,
    });
    const again = await getPaygBreakdown(
      api,
      { ...day, page: 1, pageSize: 1 },
      undefined,
      new Date(),
      collection,
    );
    expect(again.items).toEqual(first.items);
    expect(api.callFlatApi).toHaveBeenCalledTimes(3);
  });
});

describe('PAYG name lookups, deadlines, and cancellation', () => {
  it.each(['memory', 'finetune'])(
    'keeps exact amounts and completeness when the real client rejects name lookup failure %s',
    async (kind) => {
      const raw = [
        row('failed-name', {
          WorkSpaceId: 'ws',
          JobId: 'object',
          CommodityCode: kind === 'memory' ? 'agent_memory_public_cn' : 'sfm_training_public_cn',
        }),
      ];
      const envelope = (payload: unknown, failed = false) => ({
        code: '200',
        data: {
          DataV2: {
            ret: ['SUCCESS::ok'],
            data: { code: failed ? 'FAILED' : 200, success: !failed, data: payload },
          },
        },
      });
      const base: BaseClient = {
        request: async <T>(options: RequestOptions): Promise<T> => {
          const body = JSON.parse(options.body ?? '{}') as {
            action: string;
            params: { Api?: string; MaxResults?: string };
          };
          if (body.action === 'LoadHumanInfo') return { code: '200', data: NBID } as T;
          if (body.action === 'MaasListConsumeSummary')
            return {
              code: '200',
              data: {
                Data: raw,
                TotalCount: raw.length,
                MaxResults: Number(body.params.MaxResults),
                PrimaryKeys: ['opaque-fixture'],
              },
            } as T;
          if (body.params.Api?.includes('listWorkspaces'))
            return envelope({ data: [{ workspaceId: 'ws', tenantId: 2 }] }) as T;
          return envelope(
            kind === 'memory'
              ? { name: 'failed-name' }
              : { records: [{ jobId: 'object', jobName: 'failed-name' }] },
            true,
          ) as T;
        },
      };
      const result = await getPaygBreakdown(createApiClient({ baseClient: base }), day);
      expect(result.items[0]).toMatchObject({
        taskOrLibraryName: null,
        jobName: null,
        payableAmount: '0.10',
      });
      expect(result.collectionCompleteness).toBe('page');
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(result.items[0]?.payableAmount).toBe('0.10');
      expect(result).not.toHaveProperty('totals');
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([expect.objectContaining({ errorCode: 'NAME_UNAVAILABLE' })]),
      );
      expect(JSON.stringify(result)).not.toContain('"taskOrLibraryName":"failed-name"');
    },
  );

  it('uses default fine-tuning prefixes and exact RAG and Memory matches while respecting payload shapes and inline names', async () => {
    const raw = [
      row('a', { WorkSpaceId: 'ws', JobId: 'fine', CommodityCode: 'sfm_training_custom_cn' }),
      row('b', {
        WorkSpaceId: 'ws',
        JobId: 'rag',
        CommodityCode: 'sfm_ragserviceinstance_public_cn',
      }),
      row('c', { WorkSpaceId: 'ws', JobId: 'memory', CommodityCode: 'agent_memory_public_cn' }),
      row('d', {
        WorkSpaceId: 'ws',
        JobId: 'inline',
        JobName: ' inline-name ',
        CommodityCode: 'sfm_training_public_cn',
      }),
      row('e', {
        WorkSpaceId: 'ws',
        JobId: 'unknown',
        CommodityCode: 'sfm_ragserviceinstance_public_cn_extra',
      }),
      row('f', {
        WorkSpaceId: 'ws',
        JobId: 'product-only',
        CommodityCode: null,
        ProductCode: 'agent_memory_public_cn',
      }),
    ];
    const api = makeMockApiClient({
      flat: async (options) => (options.action === 'LoadHumanInfo' ? NBID : page(raw)),
      envelope: async (options) => {
        if (options.api.includes('listWorkspaces'))
          return { data: [{ workspaceId: 'ws', tenantId: '2' }] };
        if (options.dataMode === 'input')
          return { data: { records: [{ jobId: 'fine', jobName: 'fine-name' }] } };
        if (options.dataMode === 'request') return { name: 'memory-name' };
        return { data: { name: 'rag-name' } };
      },
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items.map((item) => (item as BillingPaygDayItem).taskOrLibraryName)).toEqual([
      'fine-name',
      'rag-name',
      'memory-name',
      'inline-name',
      null,
      null,
    ]);
    expect(result.items[0]).toMatchObject({ jobName: 'fine-name' });
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(4);
    expect(api.callEnvelopeApi.mock.calls).toEqual(
      expect.arrayContaining([
        [expect.objectContaining({ data: { pageNo: 1, pageSize: 200 } })],
        [
          expect.objectContaining({
            dataMode: 'input',
            data: { jobId: 'fine', page: 1, itemsPerPage: 1 },
            switchAgent: 2,
          }),
        ],
        [expect.objectContaining({ data: { knowledgeBaseId: 'rag' }, switchAgent: 2 })],
        [
          expect.objectContaining({
            dataMode: 'request',
            data: { memoryLibraryId: 'memory' },
            switchAgent: 2,
          }),
        ],
      ]),
    );
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'NAME_PRODUCT_UNCLASSIFIED' })]),
    );
  });

  it.each(['empty', 'wrong-id', 'business-failure'])(
    'keeps names unknown and amounts unchanged on known-category lookup failure %s',
    async (fault) => {
      const api = makeMockApiClient({
        flat: async (options) =>
          options.action === 'LoadHumanInfo'
            ? NBID
            : page([
                row('one', {
                  WorkSpaceId: 'ws',
                  JobId: 'rag',
                  CommodityCode: 'sfm_ragserviceinstance_public_cn',
                }),
              ]),
        envelope: async (options) =>
          options.api.includes('listWorkspaces')
            ? { data: [{ workspaceId: 'ws', tenantId: 2 }] }
            : fault === 'empty'
              ? { name: ' ' }
              : fault === 'wrong-id'
                ? { knowledgeBaseId: 'other', name: 'wrong-name' }
                : { success: false, name: 'failure-name' },
      });
      const result = await getPaygBreakdown(api, day);
      expect(result.items[0]).toMatchObject({ taskOrLibraryName: null, payableAmount: '0.10' });
      expect(result.collectionCompleteness).toBe('page');
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(result.items[0]?.payableAmount).toBe('0.10');
      expect(result).not.toHaveProperty('totals');
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([expect.objectContaining({ errorCode: 'NAME_UNAVAILABLE' })]),
      );
    },
  );

  it('paginates full key results without totals and shares same-tenant lookups for numeric key IDs without caching secrets', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('a', { WorkSpaceId: 'ws', ApiKeyId: '1' }),
              row('b', { WorkSpaceId: 'ws', ApiKeyId: '101' }),
            ]),
      envelope: async (options) => {
        if (options.api.includes('listWorkspaces'))
          return { data: [{ workspaceId: 'ws', tenantId: 2 }] };
        return options.data.pageNo === 1
          ? {
              items: Array.from({ length: 100 }, (_, index) => ({
                id: index + 1,
                description: `desc-${index + 1}`,
                apiKey: 'private-key',
              })),
            }
          : { items: [{ id: 101, description: 'last-page', apiKey: 'private-key' }] };
      },
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items.map((item) => (item as BillingPaygDayItem).apiKeyDescription)).toEqual([
      'desc-1',
      'last-page',
    ]);
    const keyCalls = api.callEnvelopeApi.mock.calls.filter(([options]) =>
      options.api.includes('listApiKeys'),
    );
    expect(keyCalls.map(([options]) => options.data.pageNo)).toEqual([1, 2]);
    expect(keyCalls.every(([options]) => options.switchAgent === 2)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-key');
  });

  it('isolates descriptions for identical numeric key IDs across workspaces and tenants', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('a', { WorkSpaceId: 'ws-A', ApiKeyId: '101' }),
              row('b', { WorkSpaceId: 'ws-B', ApiKeyId: '101' }),
            ]),
      envelope: async (options) =>
        options.api.includes('listWorkspaces')
          ? {
              data: [
                { workspaceId: 'ws-A', tenantId: 1 },
                { workspaceId: 'ws-B', tenantId: 2 },
              ],
            }
          : { items: [{ id: 101, description: `tenant-${options.switchAgent}` }], total: 1 },
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items.map((item) => (item as BillingPaygDayItem).apiKeyDescription)).toEqual([
      'tenant-1',
      'tenant-2',
    ]);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(3);
  });

  it('does not invent names for unsafe numeric key IDs or conflicting or empty descriptions', async () => {
    const unsafe = Number.MAX_SAFE_INTEGER + 1;
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('a', { WorkSpaceId: 'ws', ApiKeyId: String(unsafe) }),
              row('b', { WorkSpaceId: 'ws', ApiKeyId: '101' }),
              row('c', { WorkSpaceId: 'ws', ApiKeyId: '102' }),
            ]),
      envelope: async (options) =>
        options.api.includes('listWorkspaces')
          ? { data: [{ workspaceId: 'ws', tenantId: 2 }] }
          : {
              items: [
                { id: unsafe, description: 'rounded' },
                { id: 101, description: 'first' },
                { id: '101', description: 'conflict' },
                { id: 102, description: ' ' },
              ],
              total: 4,
            },
    });
    const result = await getPaygBreakdown(api, day);
    expect(
      result.items.every((item) => (item as BillingPaygDayItem).apiKeyDescription === null),
    ).toBe(true);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(2);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'NAME_IDENTITY_CONFLICT' })]),
    );
  });

  it('fetches after a full 200-row workspace page without a total and matches workspaceId rather than a legacy ID', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([row('one', { WorkSpaceId: 'ws-later', ApiKeyId: '101' })]),
      envelope: async (options) =>
        options.api.includes('listWorkspaces')
          ? options.data.pageNo === 1
            ? {
                data: Array.from({ length: 200 }, (_, index) => ({
                  workspaceId: `ws-${index}`,
                  tenantId: index + 1,
                })),
              }
            : { data: [{ workspaceId: 'ws-later', id: 'legacy-id', tenantId: 999 }] }
          : { items: [{ id: 101, description: 'later-key' }], total: 1 },
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items[0]).toMatchObject({ apiKeyDescription: 'later-key' });
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(3);
    expect(api.callEnvelopeApi.mock.calls[2]?.[0]).toMatchObject({ switchAgent: 999 });
  });

  it.each(['workspace', 'key'])(
    'stops repeated %s pages with no identity progress and degrades only name resolution',
    async (fault) => {
      const api = makeMockApiClient({
        flat: async (options) =>
          options.action === 'LoadHumanInfo'
            ? NBID
            : page([row('one', { WorkSpaceId: 'ws', ApiKeyId: 'target' })]),
        envelope: async (options) => {
          if (options.api.includes('listWorkspaces'))
            return fault === 'workspace'
              ? {
                  data: Array.from({ length: 200 }, (_, index) => ({
                    workspaceId: `wrong-${index}`,
                    tenantId: index + 1,
                  })),
                }
              : { data: [{ workspaceId: 'ws', tenantId: 2 }] };
          return {
            items: Array.from({ length: 100 }, (_, index) => ({
              id: index + 1,
              description: 'other',
            })),
          };
        },
      });
      const result = await getPaygBreakdown(api, day);
      expect(api.callEnvelopeApi).toHaveBeenCalledTimes(fault === 'workspace' ? 2 : 3);
      expect(result.items[0]).toMatchObject({ apiKeyDescription: null, payableAmount: '0.10' });
      expect(result.collectionCompleteness).toBe('page');
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
    },
  );

  it('prefers nonblank inline names and enriches only the displayed page without guessing unknown product types', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([
              row('a', {
                WorkSpaceId: 'ws',
                ApiKeyId: 'key',
                ApiKeyDescription: 'inline',
                JobId: 'job',
                JobName: 'inline-job',
              }),
              row('b', { WorkSpaceId: 'ws', ApiKeyId: 'other-key', JobId: 'other-job' }),
            ]),
      envelope: async () => {
        throw new Error('lookup must not run');
      },
    });
    const result = await getPaygBreakdown(api, { ...day, pageSize: 1 });
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    expect(result.items[0]).toMatchObject({
      apiKeyDescription: 'inline',
      taskOrLibraryName: 'inline-job',
    });
  });

  it('keeps names unknown when the trusted tenant is missing instead of using the current workspace', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([row('one', { WorkSpaceId: 'historical-ws', ApiKeyId: 'key' })]),
      envelope: async () => ({ data: [{ id: 'current-ws', tenantId: 9 }], totalCount: 1 }),
    });
    const result = await getPaygBreakdown(api, day);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(1);
    expect(result.items[0]).toMatchObject({ apiKeyDescription: null });
    expect(result.collectionCompleteness).toBe('page');
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'NAME_IDENTITY_UNAVAILABLE' })]),
    );
  });

  it('isolates caches by tenant and object kind, deduplicates identical lookups, and uses each request shape', async () => {
    const raw = [
      row('a', { WorkSpaceId: 'ws-A', JobId: 'same', CommodityCode: 'fine' }),
      row('b', { WorkSpaceId: 'ws-B', JobId: 'same', CommodityCode: 'fine' }),
      row('c', { WorkSpaceId: 'ws-A', JobId: 'same', CommodityCode: 'memory' }),
      row('d', { WorkSpaceId: 'ws-A', JobId: 'same', CommodityCode: 'knowledge' }),
      row('e', { WorkSpaceId: 'ws-A', JobId: 'same', CommodityCode: 'fine' }),
    ];
    const api = makeMockApiClient({
      flat: async (options) => (options.action === 'LoadHumanInfo' ? NBID : page(raw)),
      envelope: async (options) => {
        if (options.api.includes('listWorkspaces'))
          return {
            data: [
              { id: 'ws-A', tenantId: 1 },
              { id: 'ws-B', tenantId: 2 },
            ],
            totalCount: 2,
          };
        if (options.dataMode === 'input')
          return { records: [{ jobId: 'same', jobName: `fine-${options.switchAgent}` }] };
        return {
          id: 'same',
          name: options.dataMode === 'request' ? 'memory-name' : 'knowledge-name',
        };
      },
    });
    const result = await getPaygBreakdown(api, day, {
      objectKinds: new Map([
        ['fine', 'finetune'],
        ['memory', 'memory'],
        ['knowledge', 'knowledgebase'],
      ]),
    });
    expect(result.items.map((item) => (item as BillingPaygDayItem).taskOrLibraryName)).toEqual([
      'fine-1',
      'fine-2',
      'memory-name',
      'knowledge-name',
      'fine-1',
    ]);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(5);
    expect(api.callEnvelopeApi.mock.calls).toEqual(
      expect.arrayContaining([
        [
          expect.objectContaining({
            dataMode: 'input',
            data: { jobId: 'same', page: 1, itemsPerPage: 1 },
            switchAgent: 1,
          }),
        ],
        [
          expect.objectContaining({
            dataMode: 'request',
            data: { memoryLibraryId: 'same' },
            switchAgent: 1,
          }),
        ],
        [expect.objectContaining({ data: { knowledgeBaseId: 'same' }, switchAgent: 1 })],
      ]),
    );
  });

  it('matches by key ID and exposes only the description without leaking keys', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([row('one', { WorkSpaceId: 'ws', ApiKeyId: 'target' })]),
      envelope: async (options) =>
        options.api.includes('listWorkspaces')
          ? { data: [{ id: 'ws', tenantId: 2 }], totalCount: 1 }
          : {
              data: [
                { id: 'wrong', description: 'other' },
                { id: 'target', description: 'target description', apiKey: 'private-key' },
              ],
              totalCount: 2,
            },
    });
    const result = await getPaygBreakdown(api, day);
    expect(result.items[0]).toMatchObject({ apiKeyDescription: 'target description' });
    expect(JSON.stringify(result)).not.toContain('private-key');
  });

  it('degrades name lookups after the 50-lookup budget without changing amounts or completeness', async () => {
    const api = makeMockApiClient({
      envelope: async () => ({ data: [{ id: 'ws', tenantId: 1 }], totalCount: 1 }),
    });
    const ctx = new BillingQueryContext();
    const diagnostics: BillingPaygDiagnostic[] = [];
    for (let index = 0; index < 50; index++) expect(ctx.reserveNameRequest()).toBe(true);
    const item = {
      billItemId: 'id',
      apiKeyId: 'key',
      apiKeyDescription: null,
      taskOrLibraryId: null,
    } as BillingPaygDayItem;
    try {
      await enrichBillingPaygPage(
        api,
        ctx,
        [item],
        [row('id', { WorkSpaceId: 'ws' })],
        diagnostics,
      );
    } finally {
      ctx.close();
    }
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    expect(diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'NAME_BUDGET' })]),
    );
  });

  it('caps unbounded scans at 200 requests', async () => {
    let index = 0;
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([row(`id-${++index}`)], 300, `next-${index}`),
    });
    await expect(collectRaw(api)).rejects.toMatchObject({ exitCode: 1 });
    expect(api.callFlatApi).toHaveBeenCalledTimes(200);
  });

  it('stops a pending request on Ctrl+C, exits 130, and clears the deadline timer', async () => {
    const controller = new AbortController();
    const api = makeMockApiClient({
      flat: async (options) => (options.action === 'LoadHumanInfo' ? NBID : new Promise(() => {})),
    });
    const pending = getPaygBreakdown(api, { ...day, signal: controller.signal });
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it('degrades an optional name deadline without discarding the completed billing collection', async () => {
    const api = makeMockApiClient({
      flat: async (options) =>
        options.action === 'LoadHumanInfo'
          ? NBID
          : page([row('one', { WorkSpaceId: 'ws', ApiKeyId: 'key' })]),
      envelope: async () => new Promise(() => {}),
    });
    const pending = getPaygBreakdown(api, day);
    const assertion = expect(pending).resolves.toMatchObject({
      collectionCompleteness: 'page',
      pagination: { totalCount: 1 },
      items: [{ apiKeyDescription: null, payableAmount: '0.10' }],
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ api: expect.any(String), errorCode: expect.any(String) }),
      ]),
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
    expect(api.callEnvelopeApi).toHaveBeenCalledTimes(1);
  });
});
