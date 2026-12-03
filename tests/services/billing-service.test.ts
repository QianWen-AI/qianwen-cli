/** Unit tests for BillingService. */
import { describe, it, expect, vi } from 'vitest';
import {
  BillingService,
  inferBillingUnit,
  computeUsageValue,
  parseBillingItem,
  splitIntoMonths,
  sumAmountStrings,
  SKIP_LINE_ITEM_CATEGORIES,
} from '../../src/services/billing-service.js';
import { makeMockApiClient, makeMockCachedFetcher } from '../helpers/service-mocks.js';
import type { ConsumeSummaryLineItem } from '../../src/types/api-models.js';

// inferBillingUnit

describe('inferBillingUnit', () => {
  it('detects unit from billingItemCode keywords', () => {
    expect(inferBillingUnit('', 'image_number')).toBe('images');
    expect(inferBillingUnit('', 'video_duration')).toBe('seconds');
    expect(inferBillingUnit('', 'char_number')).toBe('characters');
    expect(inferBillingUnit('', 'voice_count')).toBe('voices');
    expect(inferBillingUnit('', 'token_number')).toBe('tokens');
  });

  it('falls back to stepUnit when billingItemCode has no keyword', () => {
    expect(inferBillingUnit('1K tokens', '')).toBe('tokens');
    expect(inferBillingUnit('Per 1 image', '')).toBe('images');
    expect(inferBillingUnit('second', '')).toBe('seconds');
    expect(inferBillingUnit('characters', '')).toBe('characters');
    expect(inferBillingUnit('voice output', '')).toBe('voices');
  });

  it('extracts from "Per <N> <unit>" pattern', () => {
    expect(inferBillingUnit('Per 1000 requests', '')).toBe('requests');
  });

  it('preserves unknown units without guessing tokens', () => {
    expect(inferBillingUnit('', '')).toBe('unknown');
    expect(inferBillingUnit('unknown thing', '')).toBe('unknown thing');
    expect(inferBillingUnit('Piece')).toBe('piece');
  });
});

// computeUsageValue

describe('computeUsageValue', () => {
  it('returns 0 for zero billQuantity', () => {
    expect(computeUsageValue(0, '1K tokens')).toBe(0);
  });

  it('multiplies by 10_000 for tenthousand / 万字 units', () => {
    expect(computeUsageValue(5, 'Per tenthousand characters')).toBe(50_000);
    expect(computeUsageValue(2, '万字')).toBe(20_000);
  });

  it('detects numeric multiplier with K/M suffix', () => {
    expect(computeUsageValue(3, '1K tokens')).toBe(3_000);
    expect(computeUsageValue(2, 'Per 1M tokens')).toBe(2_000_000);
    expect(computeUsageValue(4, '500 tokens')).toBe(2_000);
  });

  it('returns billQuantity directly when multiplier=1', () => {
    expect(computeUsageValue(7, 'Per 1 image')).toBe(7);
  });

  it('passes through when no numeric pattern matches', () => {
    expect(computeUsageValue(42, 'items')).toBe(42);
  });
});

// parseBillingItem

describe('parseBillingItem', () => {
  it('parses a standard line item', () => {
    const item: ConsumeSummaryLineItem = {
      LineItemCategory: 'LLM Token Consumption',
      BillingDate: '2026-06-01',
      BillingMonth: '2026-06',
      ModelName: 'qwen-plus',
      BillQuantity: 10,
      StepQuantityUnit: '1K tokens',
      BillingItemCode: 'token_number',
      RequireAmount: 1.5,
    };
    const out = parseBillingItem(item);
    expect(out).toEqual({
      lineItemCat: 'LLM Token Consumption',
      billingDate: '2026-06-01',
      billingMonth: '2026-06',
      modelId: 'qwen-plus',
      usageValue: 10_000,
      cost: 1.5,
      billingUnit: 'tokens',
      isFree: false,
    });
  });

  it('returns null for SKIP_LINE_ITEM_CATEGORIES', () => {
    expect(parseBillingItem({ LineItemCategory: 'Rounding Adjustment' })).toBeNull();
    expect(parseBillingItem({ LineItemCategory: 'Refund' })).toBeNull();
    expect(parseBillingItem({ LineItemCategory: 'Credit Adjustment' })).toBeNull();
  });

  it('marks isFree when category includes "free"', () => {
    const out = parseBillingItem({ LineItemCategory: 'Free Tier Image Generation' });
    expect(out?.isFree).toBe(true);
  });

  it('falls back modelId through BaseModel → ModelName → Model, without treating tasks as models', () => {
    expect(parseBillingItem({ BaseModel: 'B' })?.modelId).toBe('B');
    expect(parseBillingItem({ ModelName: 'MN' })?.modelId).toBe('MN');
    expect(parseBillingItem({ Model: 'M' })?.modelId).toBe('M');
    expect(parseBillingItem({ JobId: 'J' })?.modelId).toBe('');
    expect(parseBillingItem({})?.modelId).toBe('');
    expect(parseBillingItem({ BaseModel: 'DIMENSION_FILTER_NULL_VALUE' })?.modelId).toBe('');
  });

  it('respects costMode=minimal (RequireAmount → ListPrice, skip Amount/Cost)', () => {
    const item: ConsumeSummaryLineItem = {
      RequireAmount: undefined,
      Amount: 999,
      ListPrice: 3.5,
    };
    const out = parseBillingItem(item, 'minimal');
    expect(out?.cost).toBe(3.5);
  });
});

// splitIntoMonths

describe('splitIntoMonths', () => {
  it('returns single range when from and to are in the same month', () => {
    expect(splitIntoMonths('2026-06-01', '2026-06-15')).toEqual([['2026-06-01', '2026-06-15']]);
  });

  it('splits across multiple months', () => {
    const out = splitIntoMonths('2026-05-15', '2026-07-10');
    expect(out).toEqual([
      ['2026-05-15', '2026-05-31'],
      ['2026-06-01', '2026-06-30'],
      ['2026-07-01', '2026-07-10'],
    ]);
  });

  it('handles year boundary', () => {
    const out = splitIntoMonths('2025-12-20', '2026-01-05');
    expect(out).toEqual([
      ['2025-12-20', '2025-12-31'],
      ['2026-01-01', '2026-01-05'],
    ]);
  });

  it('handles February (non-leap year)', () => {
    const out = splitIntoMonths('2025-02-01', '2025-02-28');
    expect(out).toEqual([['2025-02-01', '2025-02-28']]);
  });
});

// sumAmountStrings

describe('sumAmountStrings', () => {
  it('returns "0" for empty input', () => {
    expect(sumAmountStrings([])).toBe('0');
  });

  it('sums decimal strings without IEEE-754 drift', () => {
    expect(sumAmountStrings(['0.1', '0.2'])).toBe('0.3');
  });

  it('sums a mix of positive and zero', () => {
    expect(sumAmountStrings(['1.23', '4.56', '0'])).toBe('5.79');
  });

  it('strips trailing zeros', () => {
    expect(sumAmountStrings(['1.500', '0.500'])).toBe('2');
  });
});

// BillingService class methods

const stubBillingAdapter = {
  toNormalizedItem: (item: ConsumeSummaryLineItem) => parseBillingItem(item),
};

describe('BillingService.getUsageLimit', () => {
  it('issues DescribeUsageLimit and delegates to transformUsageLimit', async () => {
    const api = makeMockApiClient({
      flat: async (opts) => {
        expect(opts.action).toBe('DescribeUsageLimit');
        expect(opts.product).toBe('BssOpenAPI-V3');
        return {
          Status: 'NORMAL',
          LimitAmount: '500',
          Currency: 'CNY',
          AlertThreshold: '400',
          Receivers: ['admin@test.qianwenai.com'],
        };
      },
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const out = await svc.getUsageLimit();
    expect(out.status).toBe('NORMAL');
    expect(out.limitAmount).toBe('500');
    expect(out.currency).toBe('CNY');
  });
});

const paygBill = (id: number, extra: Record<string, unknown> = {}) => ({
  HashKey: `bill-${id}`,
  OtsKey: `ots-${id}`,
  BillingDate: '2026-10-29',
  BillingMonth: '2026-10',
  BaseModel: 'qwen-plus',
  ModelName: 'custom-label',
  CommodityCode: 'sfm_inference_public_cn',
  Currency: 'CNY',
  BillQuantity: 1,
  StepQuantityUnit: '1K tokens',
  RequireAmount: '0.10',
  ...extra,
});
const paygApi = (rows: Record<string, unknown>[], settlement = '0.10') =>
  makeMockApiClient({
    flat: async ({ action, params }) => {
      if (action === 'LoadHumanInfo')
        return { Success: true, Data: { SellerInfoDto: { Nbid: 'fixture-owner' } } };
      if (action === 'ListSettleBillTotalSummary')
        return {
          Data: [{ BillingCycle: '202610', TotalPricePostTaxFee: settlement, Currency: 'CNY' }],
        };
      if (action !== 'MaasListConsumeSummary')
        throw new Error('Unexpected chart or unrelated query');
      const start = (Number(params?.CurrentPage) - 1) * 100;
      const batchStart = Math.floor(start / 500) * 500;
      return {
        Data: rows.slice(start, start + 100),
        TotalCount: rows.length,
        MaxResults: 100,
        PrimaryKeys: rows.slice(batchStart, batchStart + 500).map((row) => row.OtsKey),
        NextBatchToken: batchStart + 500 < rows.length ? String(batchStart + 500) : '',
      };
    },
  });

describe('BillingService PAYG complete raw collection', () => {
  it.each([false, true])(
    'preserves exact source amounts in model and service aggregates and grand totals (object=%s)',
    async (object) => {
      const extra = object
        ? { CommodityCode: 'sfm_ragserviceinstance_public_cn', BaseModel: 'RAG' }
        : {};
      const api = paygApi([
        paygBill(1, { ...extra, RequireAmount: '123456.000000000001' }),
        paygBill(2, { ...extra, RequireAmount: '-123456' }),
      ]);
      const result = await new BillingService(
        api,
        stubBillingAdapter,
        makeMockCachedFetcher(),
      ).getPaygSummary({ from: '2026-10-29', to: '2026-10-29' });
      expect(result.total.cost).toBe(0.000000000001);
      expect(object ? result.services?.[0].cost : result.models[0].cost).toBe(0.000000000001);
      expect(JSON.stringify(result)).not.toContain('costAmount');
    },
  );

  it.each(['day', 'month', 'quarter'] as const)(
    'preserves cross-date source precision through %s and the grand total while keeping legacy numeric output',
    async (granularity) => {
      const api = paygApi([
        paygBill(1, { RequireAmount: '123456.000000000001' }),
        paygBill(2, { BillingDate: '2026-10-30', RequireAmount: '-123456' }),
      ]);
      const result = await new BillingService(
        api,
        stubBillingAdapter,
        makeMockCachedFetcher(),
      ).getPaygBreakdown({ from: '2026-10-29', to: '2026-10-30', granularity });
      expect(result.total.cost).toBe(0.000000000001);
      expect(result.rows.every((row) => typeof row.cost === 'number')).toBe(true);
      if (granularity !== 'day') expect(result.rows[0].cost).toBe(0.000000000001);
      expect(JSON.stringify(result)).not.toContain('costAmount');
    },
  );

  it('queries the exact single day, collects 267 rows, and never uses monthly charts or settlement', async () => {
    const rows = Array.from({ length: 267 }, (_, id) =>
      paygBill(id, { BaseModel: `model-${id % 69}` }),
    );
    const api = paygApi(rows);
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const result = await svc.getPaygSummary({ from: '2026-10-29', to: '2026-10-29' });
    expect(result.models).toHaveLength(69);
    expect(result.models.every((model) => model.cost > 0)).toBe(true);
    expect(result.models.reduce((sum, model) => sum + model.usage.tokens, 0)).toBe(267000);
    expect(result.total).toEqual({ cost: 26.7, currency: 'CNY' });
    expect(result.total_source).toBe('line_items');
    const calls = api.callFlatApi.mock.calls.map(([opts]) => opts);
    expect(calls.map((opts) => opts.action)).toEqual([
      'LoadHumanInfo',
      ...Array(3).fill('MaasListConsumeSummary'),
    ]);
    expect(calls[1]?.params).toMatchObject({
      Granularity: 'DAILY',
      StartBillingDate: '2026-10-29',
      EndBillingDate: '2026-10-29',
      Nbid: 'fixture-owner',
    });
    expect(calls[2]?.params?.PrimaryKeys).toEqual(rows.slice(100, 200).map((row) => row.OtsKey));
    expect(calls[3]?.params?.PrimaryKeys).toEqual(rows.slice(200).map((row) => row.OtsKey));
    expect(calls[1]?.params).toMatchObject({ Console: true, CurrentPage: 1 });
  });
  it('keeps an authoritative whole-month zero settlement separate from positive line-item costs', async () => {
    const api = paygApi([paygBill(1)], '0');
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const result = await svc.getPaygSummary({ from: '2026-10', to: '2026-10' });
    expect(result.total.cost).toBe(0);
    expect(result.line_item_total?.cost).toBe(0.1);
    expect(result.models[0]?.cost).toBe(0.1);
    expect(result.total_source).toBe('settlement');
    expect(api.callFlatApi.mock.calls[1]?.[0].params).toMatchObject({
      Granularity: 'MONTHLY',
      BillingMonth: '2026-10',
    });
  });
  it('does not use an incomplete multi-month settlement to replace complete bill items', async () => {
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: 'fixture-owner' } } };
        if (action === 'ListSettleBillTotalSummary')
          return { Data: [{ BillingCycle: '202610', TotalPricePostTaxFee: '0', Currency: 'CNY' }] };
        return {
          Data: [
            paygBill(params?.BillingMonth === '2026-10' ? 1 : 2, {
              BillingMonth: params?.BillingMonth,
            }),
          ],
          TotalCount: 1,
          MaxResults: 100,
          NextToken: '',
        };
      },
    });
    const result = await new BillingService(
      api,
      stubBillingAdapter,
      makeMockCachedFetcher(),
    ).getPaygSummary({ from: '2026-10', to: '2026-11' });
    expect(result.total_source).toBe('line_items');
    expect(result.total.cost).toBe(0.2);
  });

  it('uses exact daily boundaries across months and preserves legacy older-date queries', async () => {
    const api = paygApi([]);
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    await svc.getPaygSummary({ from: '2026-05-15', to: '2026-07-10' });
    expect(api.callFlatApi.mock.calls[1]?.[0].params).toMatchObject({
      Granularity: 'DAILY',
      StartBillingDate: '2026-05-15',
      EndBillingDate: '2026-07-10',
    });
  });
  it('keeps RAG, task-only and chart sentinel costs out of models, including negative adjustments', async () => {
    const api = paygApi([
      paygBill(1, {
        BaseModel: undefined,
        ModelName: undefined,
        JobId: 'task-fixture',
        CommodityCode: 'sfm_ragserviceinstance_public_cn',
        StepQuantityUnit: 'Piece',
        RequireAmount: '2',
      }),
      paygBill(2, {
        BaseModel: 'DIMENSION_FILTER_NULL_VALUE',
        ModelName: undefined,
        CommodityCode: 'unknown-service',
        StepQuantityUnit: 'Piece',
        RequireAmount: '3',
      }),
      paygBill(3, {
        LineItemCategory: 'Credit Adjustment',
        BaseModel: undefined,
        ModelName: undefined,
        RequireAmount: '-1',
        BillQuantity: undefined,
      }),
    ]);
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const result = await svc.getPaygSummary({ from: '2026-10-29', to: '2026-10-29' });
    expect(result.models).toEqual([]);
    expect(result.total.cost).toBe(4);
    expect(result.services).toContainEqual(
      expect.objectContaining({
        service_id: 'sfm_ragserviceinstance_public_cn',
        usage: { piece: 1 },
        cost: 2,
      }),
    );
    expect(result.services?.every((service) => !('tokens' in service.usage))).toBe(true);
  });
  it('does not invent a zero cost for invalid monetary values', async () => {
    const api = paygApi([paygBill(1, { RequireAmount: 'not-an-amount' })]);
    await expect(
      new BillingService(api, stubBillingAdapter, makeMockCachedFetcher()).getPaygSummary({
        from: '2026-10-29',
        to: '2026-10-29',
      }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });
  it('rejects a returned date outside the requested day instead of showing the whole month', async () => {
    const api = paygApi([paygBill(1, { BillingDate: '2026-10-28' })]);
    await expect(
      new BillingService(api, stubBillingAdapter, makeMockCachedFetcher()).getPaygSummary({
        from: '2026-10-29',
        to: '2026-10-29',
      }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });
  it('preserves complete daily totals through day/month/quarter breakdown and dynamic units', async () => {
    for (const granularity of ['day', 'month', 'quarter'] as const) {
      const api = paygApi(
        Array.from({ length: 101 }, (_, id) =>
          paygBill(id, { StepQuantityUnit: 'Per 1 requests', BillQuantity: 2 }),
        ),
      );
      const result = await new BillingService(
        api,
        stubBillingAdapter,
        makeMockCachedFetcher(),
      ).getPaygBreakdown({
        from: '2026-10-29',
        to: '2026-10-29',
        granularity,
        modelFilter: 'qwen-plus',
      });
      expect(result.total.cost).toBe(10.1);
      expect(result.total.usage).toEqual({ requests: 202 });
      expect(result.rows[0]?.usage).toEqual({ requests: 202 });
      expect(api.callFlatApi.mock.calls[1]?.[0].params?.BaseModels).toEqual(['qwen-plus']);
    }
  });
  it('filters verified dual-zero rows after full collection while retaining zero-usage charges', async () => {
    const api = paygApi([
      paygBill(1, { BaseModel: 'zero', BillQuantity: 0, RequireAmount: '0' }),
      paygBill(2, { BaseModel: 'charged', BillQuantity: 0, RequireAmount: '1' }),
      paygBill(3, { BaseModel: 'unknown-usage', BillQuantity: undefined, RequireAmount: '0' }),
    ]);
    const result = await new BillingService(
      api,
      stubBillingAdapter,
      makeMockCachedFetcher(),
    ).getPaygSummary({ from: '2026-10-29', to: '2026-10-29' });
    expect(result.models.map((model) => model.model_id)).toEqual(['charged', 'unknown-usage']);
    expect(result.models[1]?.usage).toEqual({});
    expect(result.total.cost).toBe(1);
  });

  it('filters free rows only after verifying the complete source count', async () => {
    const api = paygApi([
      paygBill(1, { LineItemCategory: 'Free Tier Token Consumption', RequireAmount: '0' }),
    ]);
    const result = await new BillingService(
      api,
      stubBillingAdapter,
      makeMockCachedFetcher(),
    ).getPaygSummary({ from: '2026-10-29', to: '2026-10-29' });
    expect(result.models).toEqual([]);
    expect(result.total.cost).toBe(0);
    expect(result.collectionCompleteness).toBe('complete');
  });
});

describe('BillingService.getConsumeBreakdown', () => {
  it('issues MaasDescribeCostAnalysis with DimField from groupBy map', async () => {
    const api = makeMockApiClient({
      flat: async (opts) => {
        expect(opts.action).toBe('MaasDescribeCostAnalysis');
        expect(opts.params).toMatchObject({
          BizType: 'MAAS_CONSUME_ANALYSIS',
          Granularity: 'DAY',
          GroupBy: [{ Code: 'API_KEY_ID', Type: 'Dimensions' }],
        });
        return {};
      },
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const out = await svc.getConsumeBreakdown({
      groupBy: 'api-key',
      from: '2026-06-01',
      to: '2026-06-30',
      chargeType: 'postpaid',
      top: 10,
      granularity: 'day',
    });
    expect(out.groupBy).toBe('api-key');
    expect(out.currency).toBe('CNY');
  });

  it('maps groupBy "api-key" to the API_KEY_ID dimension (not MODEL_NAME)', async () => {
    const api = makeMockApiClient({
      flat: async (opts) => {
        expect(opts.action).toBe('MaasDescribeCostAnalysis');
        expect(opts.params).toMatchObject({
          GroupBy: [{ Code: 'API_KEY_ID', Type: 'Dimensions' }],
        });
        return {};
      },
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const out = await svc.getConsumeBreakdown({
      groupBy: 'api-key',
      from: '2026-06-01',
      to: '2026-06-30',
      chargeType: 'all',
      top: 10,
      granularity: 'month',
    });
    expect(out.groupBy).toBe('api-key');
  });

  it('excludes TaxFee via Filter and returns only pretax rows', async () => {
    const api = makeMockApiClient({
      flat: async () => ({
        GroupByTotal: [
          { Key: 'qwen-plus', Name: 'qwen-plus', Amount: '10.00' },
          { Key: 'qwen-max', Name: 'qwen-max', Amount: '5.00' },
        ],
      }),
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const result = await svc.getConsumeBreakdown({
      from: '2026-04-01',
      to: '2026-04-30',
      groupBy: 'model',
      chargeType: 'all',
      top: 10,
      granularity: 'day',
    });
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].amount).toBe('10.00');
    expect(result.rows[1].amount).toBe('5.00');
    // Verify Filter param excludes TaxFee
    const call = (api.callFlatApi as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.params.Filter).toEqual({
      Dimensions: [{ Code: 'LINE_ITEM_CATEGORY', Values: ['TaxFee'], SelectType: 'NOT' }],
    });
  });

  it('month granularity uses single API call with YYYYMM format', async () => {
    const api = makeMockApiClient({
      flat: async () => ({
        GroupByTotal: [{ Key: 'qwen-plus', Name: 'qwen-plus', Amount: '50.00' }],
      }),
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const result = await svc.getConsumeBreakdown({
      from: '2026-01-01',
      to: '2026-06-30',
      groupBy: 'model',
      chargeType: 'all',
      top: 10,
      granularity: 'month',
    });
    // Single call (no paired tax call)
    expect(api.callFlatApi).toHaveBeenCalledTimes(1);
    const call = (api.callFlatApi as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.params.Granularity).toBe('MONTH');
    expect(call.params.TimePeriod).toEqual({ Start: '202601', End: '202606' });
    expect(result.rows).toHaveLength(1);
  });

  it('day granularity splits into monthly sub-ranges with single call per range (>30 days)', async () => {
    const api = makeMockApiClient({
      flat: async () => ({
        GroupByTotal: [{ Key: 'qwen-max', Name: 'qwen-max', Amount: '10.00' }],
      }),
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    await svc.getConsumeBreakdown({
      from: '2026-05-15',
      to: '2026-06-15',
      groupBy: 'model',
      chargeType: 'all',
      top: 10,
      granularity: 'day',
    });
    // 2 months * 1 call each = 2 (span is 32 days > 30)
    expect((api.callFlatApi as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
    const firstCall = (api.callFlatApi as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(firstCall.params.Granularity).toBe('DAY');
  });

  it('day granularity uses single call when span ≤ 30 days even across months', async () => {
    const api = makeMockApiClient({
      flat: async () => ({
        GroupByTotal: [{ Key: 'qwen-max', Name: 'qwen-max', Amount: '10.00' }],
      }),
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    await svc.getConsumeBreakdown({
      from: '2026-07-28',
      to: '2026-08-03',
      groupBy: 'model',
      chargeType: 'all',
      top: 10,
      granularity: 'day',
    });
    // 7 days ≤ 30 → single call even though it crosses July/August
    expect((api.callFlatApi as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    const call = (api.callFlatApi as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.params.Granularity).toBe('DAY');
    expect(call.params.TimePeriod).toEqual({ Start: '20260728', End: '20260803' });
  });

  it('appends Unlisted row when CostTotals.Amount exceeds sum of all API rows', async () => {
    const api = makeMockApiClient({
      flat: async () => ({
        GroupByTotal: [
          { Key: 'qwen-plus', Name: 'qwen-plus', Amount: '60.00' },
          { Key: 'qwen-max', Name: 'qwen-max', Amount: '30.00' },
        ],
        CostTotals: { Amount: '100.00', Currency: 'CNY' },
      }),
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const result = await svc.getConsumeBreakdown({
      from: '2026-06-01',
      to: '2026-06-30',
      groupBy: 'model',
      chargeType: 'all',
      top: 2,
      granularity: 'day',
    });
    expect(result.rows).toHaveLength(3);
    expect(result.rows[2]).toEqual({
      groupKey: 'UNLISTED',
      groupLabel: 'Unlisted',
      amount: '10',
    });
    expect(result.totalAmount).toBe('100');
  });

  it('does not append Unlisted row when CostTotals.Amount equals sum of all API rows', async () => {
    const api = makeMockApiClient({
      flat: async () => ({
        GroupByTotal: [
          { Key: 'qwen-plus', Name: 'qwen-plus', Amount: '50.00' },
          { Key: 'qwen-max', Name: 'qwen-max', Amount: '50.00' },
        ],
        CostTotals: { Amount: '100.00', Currency: 'CNY' },
      }),
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const result = await svc.getConsumeBreakdown({
      from: '2026-06-01',
      to: '2026-06-30',
      groupBy: 'model',
      chargeType: 'all',
      top: 10,
      granularity: 'day',
    });
    expect(result.rows).toHaveLength(2);
    expect(result.totalAmount).toBe('100');
  });

  it('falls back to displayed sum when CostTotals.Amount is absent', async () => {
    const api = makeMockApiClient({
      flat: async () => ({
        GroupByTotal: [
          { Key: 'qwen-plus', Name: 'qwen-plus', Amount: '10.00' },
          { Key: 'qwen-max', Name: 'qwen-max', Amount: '5.00' },
        ],
      }),
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const result = await svc.getConsumeBreakdown({
      from: '2026-04-01',
      to: '2026-04-30',
      groupBy: 'model',
      chargeType: 'all',
      top: 10,
      granularity: 'day',
    });
    expect(result.rows).toHaveLength(2);
    expect(result.totalAmount).toBe('15');
  });
});

describe('BillingService.getSettleBillSummary', () => {
  it('issues ListSettleBillTotalSummary with compact cycle dates', async () => {
    const api = makeMockApiClient({
      flat: async (opts) => {
        expect(opts.action).toBe('ListSettleBillTotalSummary');
        expect(opts.params).toMatchObject({
          StartBillingCycle: '202606',
          EndBillingCycle: '202606',
        });
        return {};
      },
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const out = await svc.getSettleBillSummary({
      from: '2026-06',
      to: '2026-06',
      chargeType: 'all',
    });
    expect(out.period).toEqual({ from: '2026-06', to: '2026-06' });
    expect(out.currency).toBeDefined();
  });

  it('fills missing months with settled=false while keeping returned months (incl. ¥0)', async () => {
    const api = makeMockApiClient({
      flat: async () => ({
        Data: [
          { BillingCycle: '202603', TotalPricePostTaxFee: '3.71' },
          // A genuine zero-amount settled bill must survive as ¥0, not "No bill".
          { BillingCycle: '202605', TotalPricePostTaxFee: '0' },
        ],
      }),
    });
    const svc = new BillingService(api, stubBillingAdapter, makeMockCachedFetcher());
    const out = await svc.getSettleBillSummary({
      from: '2026-01',
      to: '2026-06',
      chargeType: 'all',
    });

    // Continuous month coverage: Jan..Jun = 6 rows, in order.
    expect(out.cycles.map((c) => c.billingCycle)).toEqual([
      '202601',
      '202602',
      '202603',
      '202604',
      '202605',
      '202606',
    ]);

    const march = out.cycles.find((c) => c.billingCycle === '202603');
    expect(march).toMatchObject({ settled: true, aftertaxAmount: '3.71' });

    const may = out.cycles.find((c) => c.billingCycle === '202605');
    expect(may).toMatchObject({ settled: true, aftertaxAmount: '0' });

    const jan = out.cycles.find((c) => c.billingCycle === '202601');
    expect(jan?.settled).toBe(false);

    // Totals only count the two returned months (3.71 + 0).
    expect(out.totals.aftertaxAmount).toBe('3.71');
  });
});

// SKIP_LINE_ITEM_CATEGORIES export validation

describe('SKIP_LINE_ITEM_CATEGORIES', () => {
  it('contains the three expected skip labels', () => {
    expect(SKIP_LINE_ITEM_CATEGORIES.has('Rounding Adjustment')).toBe(true);
    expect(SKIP_LINE_ITEM_CATEGORIES.has('Refund')).toBe(true);
    expect(SKIP_LINE_ITEM_CATEGORIES.has('Credit Adjustment')).toBe(true);
  });
});
