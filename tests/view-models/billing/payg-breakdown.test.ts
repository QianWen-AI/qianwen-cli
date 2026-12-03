import { describe, expect, it } from 'vitest';
import { buildBillingPaygBreakdownViewModel } from '../../../src/view-models/billing/payg-breakdown.js';
import type { BillingPaygBreakdown, BillingPaygDayItem } from '../../../src/types/billing-payg.js';

const data: BillingPaygBreakdown = {
  period: { from: '2026-11', to: '2026-11' },
  items: [
    {
      billingMonth: '2026-11',
      serviceName: 'Service',
      model: 'model',
      payableAmount: '9007199254740993.000000000001',
      currency: 'CNY',
    },
  ],
  pagination: { page: 1, pageSize: 20, totalCount: 1, hasMore: false },
  collectionCompleteness: 'complete',
};

describe('PAYG ViewModel', () => {
  it('prefers the fee name after a JSON round trip, treats explicit unknown as unknown, and supports legacy DTOs', () => {
    const common = {
      ...data.items[0]!,
      billDate: '2026-11-03',
      usageQuantity: '10',
      usageUnit: 'tokens',
    };
    const source = {
      ...data,
      items: [
        { ...common, feeType: 'Usage', feeTypeName: '使用量费用' },
        { ...common, feeType: 'Usage', feeTypeName: null },
        { ...common, feeType: 'Usage', feeTypeName: '' },
        { ...common, feeType: 'Usage', feeTypeName: ' ' },
        { ...common, feeType: 'LegacyFee' },
        { ...common, feeType: 'Usage', feeTypeName: 'WipeZero' },
      ],
    };
    const serialized = JSON.stringify(source);
    const restored: typeof source = JSON.parse(serialized);
    const vm = buildBillingPaygBreakdownViewModel(restored, 'day');
    expect(vm.rows.map((row) => row[9])).toEqual([
      '使用量费用',
      '—',
      '—',
      '—',
      'LegacyFee',
      'WipeZero',
    ]);
    expect(vm.rows[5]?.[5]).toBe('10 tokens');
    expect(vm.data).toBe(restored);
    expect(vm.data.items[0]).toMatchObject({ feeType: 'Usage', feeTypeName: '使用量费用' });
    expect(JSON.stringify(restored)).toBe(serialized);
  });

  it('prefers the new display name after a daily detail JSON round trip and preserves legacy names and input', () => {
    const source = {
      ...data,
      items: [
        { ...data.items[0]!, serviceName: 'Legacy prefix', serviceDisplayName: '大模型推理' },
        { ...data.items[0]!, serviceName: 'Unknown service', serviceDisplayName: null },
      ],
    };
    const serialized = JSON.stringify(source);
    const restored: typeof source = JSON.parse(serialized);
    const vm = buildBillingPaygBreakdownViewModel(restored, 'day');
    expect(vm.rows.map((row) => row[1])).toEqual(['大模型推理', 'Unknown service']);
    expect(vm.data).toBe(restored);
    expect(vm.data.items[0]).toMatchObject({
      serviceName: 'Legacy prefix',
      serviceDisplayName: '大模型推理',
    });
    expect(JSON.stringify(restored)).toBe(serialized);
  });

  it.each(['month', 'day'] as const)(
    'preserves the original API Agent name for China %s without an explicit console override',
    (granularity) => {
      const names = [
        'Agent Model Service',
        'agent_automodel_public_cn',
        'AutoModel',
        'agent_managedagent_public_cn',
        'Unknown service',
        'unknown_service_code',
        null,
      ];
      const source = {
        ...data,
        items: names.map((serviceName) => ({ ...data.items[0]!, serviceName })),
      };
      const before = JSON.stringify(source);
      const vm = buildBillingPaygBreakdownViewModel(source, granularity);
      expect(vm.rows.map((row) => row[1])).toEqual([
        'Agent Model Service',
        'agent_automodel_public_cn',
        'AutoModel',
        'agent_managedagent_public_cn',
        'Unknown service',
        'unknown_service_code',
        '—',
      ]);
      expect(vm.data).toBe(source);
      expect(JSON.stringify(source)).toBe(before);
      expect(vm.rows.map((row) => row[granularity === 'month' ? 3 : 11])).toEqual(
        names.map(() =>
          granularity === 'month'
            ? '9007199254740993.000000000001'
            : '¥9007199254740993.000000000001',
        ),
      );
    },
  );

  it.each(['month', 'day'] as const)(
    'uses Chinese console service names for China %s without changing JSON names or amounts',
    (granularity) => {
      const source = { ...data, items: [{ ...data.items[0]!, serviceName: 'Model Inference' }] };
      const before = JSON.stringify(source);
      const vm = buildBillingPaygBreakdownViewModel(source, granularity);
      expect(vm.rows[0]?.[1]).toBe('大模型推理');
      expect(vm.data.items[0]?.serviceName).toBe('Model Inference');
      expect(JSON.stringify(source)).toBe(before);
    },
  );

  it('prefers Token names and omits zero usage from daily display without changing machine values', () => {
    const item = {
      ...data.items[0],
      billDate: '2026-11-03',
      tokenType: 'INPUT_MACHINE',
      tokenTypeName: '输入',
      usageQuantity: '10',
      usageUnit: 'tokens',
      feeType: 'WipeZero',
      feeTypeName: '正常使用费用',
      workspaceName: null,
      apiKeyId: null,
      region: 'cn-beijing',
    } as BillingPaygDayItem;
    const vm = buildBillingPaygBreakdownViewModel({ ...data, items: [item] }, 'day');
    expect(vm.rows[0]?.[4]).toBe('输入');
    expect(vm.rows[0]?.[5]).toBe('');
    expect(vm.rows[0]?.[9]).toBe('正常使用费用');
    expect(vm.rows[0]?.[10]).toBe('cn-beijing');
    expect(item.tokenType).toBe('INPUT_MACHINE');
    expect(vm.headers).toEqual([
      'Bill Date',
      'Service',
      'Model',
      'Usage Type',
      'Token Type',
      'Usage',
      'Workspace Name',
      'API Key Description',
      'API Key ID',
      'Fee Type',
      'Region',
      'Payable Amount',
    ]);
  });
  it('preserves exact row amounts and the DTO', () => {
    const before = JSON.stringify(data);
    const vm = buildBillingPaygBreakdownViewModel(data, 'month', { model: 'model' });
    expect(vm.headers).toEqual(['Month', 'Service', 'Model', 'Payable Amount', 'Currency']);
    expect(vm.rows[0]?.[3]).toBe('9007199254740993.000000000001');
    expect(vm.filters).toBe('Filters: model=model');
    expect(JSON.stringify(data)).toBe(before);
  });

  it('distinguishes an empty collection from an out-of-range page', () => {
    const empty = buildBillingPaygBreakdownViewModel(
      { ...data, items: [], pagination: { ...data.pagination, totalCount: 0 } },
      'month',
    );
    expect(empty.emptyMessage).toBe('No billing items matched the selected filters.');
    const beyond = buildBillingPaygBreakdownViewModel(
      { ...data, items: [], pagination: { ...data.pagination, page: 9 } },
      'month',
    );
    expect(beyond.emptyMessage).toBe('No billing items on the requested page.');
  });

  it('displays unknown as a dash and preserves real zero and negative values', () => {
    const vm = buildBillingPaygBreakdownViewModel(
      {
        ...data,
        items: [
          { ...data.items[0]!, payableAmount: null },
          { ...data.items[0]!, payableAmount: '0.00' },
          { ...data.items[0]!, payableAmount: '-0.01' },
        ],
      },
      'month',
    );
    expect(vm.rows.map((row) => row[3])).toEqual(['—', '0.00', '-0.01']);
  });

  it('uses placeholders for missing values without extra notes or exposing raw diagnostics', () => {
    const vm = buildBillingPaygBreakdownViewModel(
      {
        ...data,
        items: [{ ...data.items[0]!, model: null, payableAmount: null, currency: null }],
        diagnostics: [
          'INCOMPLETE_AMOUNT',
          'INCOMPLETE_BILLING_MONTH',
          'INCOMPLETE_CURRENCY',
          'INCOMPLETE_MODEL',
        ].map((errorCode) => ({
          api: 'MaasListConsumeSummary',
          errorCode,
          errorMessage: 'RequireAmount / BaseModel / Currency unavailable',
        })),
      },
      'month',
    );
    expect(vm.notes).toEqual([]);
    expect(vm.rows[0]?.[3]).toBe('—');
  });

  it.each([
    'NAME_BUDGET',
    'NAME_IDENTITY_CONFLICT',
    'NAME_UNAVAILABLE',
    'NAME_IDENTITY_UNAVAILABLE',
    'NAME_PRODUCT_UNCLASSIFIED',
    'AUTH_REQUIRED',
    'NETWORK_ERROR',
    'PROTOCOL_ERROR',
    'SERVICE_UNAVAILABLE',
    'UNRECOGNIZED_DIAGNOSTIC',
  ])('does not surface optional name lookup failure %s as a billing failure', (errorCode) => {
    const vm = buildBillingPaygBreakdownViewModel(
      {
        ...data,
        diagnostics: [{ api: 'internal.name.lookup', errorCode, errorMessage: 'technical detail' }],
      },
      'month',
    );
    expect(vm.notes).toEqual([]);
  });

  it('reports reconciliation mismatches as deduplicated business notes', () => {
    const entry = {
      api: 'MaasListConsumeSummary',
      errorCode: 'AMOUNT_RECONCILIATION',
      errorMessage: 'technical reconciliation detail',
    };
    const vm = buildBillingPaygBreakdownViewModel(
      { ...data, diagnostics: [entry, entry] },
      'month',
    );
    expect(vm.notes).toEqual([
      'The price breakdown does not add up to the payable amount. Use the payable amount shown.',
    ]);
  });
});
