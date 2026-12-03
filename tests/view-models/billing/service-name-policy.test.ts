import { describe, expect, it } from 'vitest';
import type { BillingFilterOptions, BillingPaygOptions } from '../../../src/types/billing-payg.js';
import { billingFilterValueError } from '../../../src/services/billing-filter-options.js';
import { getPaygBreakdown } from '../../../src/services/billing-payg-service.js';
import { buildBillingFilterValuesViewModel } from '../../../src/view-models/billing/filter-options.js';
import { buildBillingPaygBreakdownViewModel } from '../../../src/view-models/billing/payg-breakdown.js';
import {
  billingRowsFixture,
  makeBillingMockApiClient as makeMockApiClient,
} from '../../helpers/billing-page-fixture.js';

const frontendOverrides = [
  ['sfm_ragserviceinstance_public_cn', '知识库（RAG）', 'Knowledge Base (RAG)'],
  ['agent_memory_public_cn', 'Agent记忆存取服务', 'Agent Memory Storage'],
  ['sfm_plugin_public_cn', 'MCP', 'MCP'],
  ['sfm_deployment_public_cn', '容量预留', 'Reserved Capacity'],
  ['sfm_cmaas_public_cn', '机密推理服务', 'Confidential Inference'],
  ['sfm_training_public_cn', '大模型训练', 'Model Training'],
  ['sfm_inference_public_cn', '大模型推理', 'Model Inference'],
  ['sfm_inferenceOmni_public_cn', '千问全模态模型', 'Qwen Omni Models'],
  ['sfm_inferenceQwenAudio_public_cn', '千问语音模型', 'Qwen Audio Models'],
  ['sfm_inferenceFunAudio_public_cn', '百聆语音模型', 'FunAudio Models'],
  ['sfm_inferenceWan_public_cn', '万相模型', 'Wan Models'],
  ['sfm_inferenceDomain_public_cn', '垂类模型', 'Domain Models'],
  ['sfm_inferenceVector_public_cn', '向量排序模型', 'Embedding and Reranking Models'],
  ['sfm_inferenceThirdParty_public_cn', '第三方模型', 'Third-party Models'],
  ['sfm_inferenceHH_public_cn', 'Happy系列', 'Happy Models'],
] as const;

const unoverriddenServices = [
  {
    code: 'agent_automodel_public_cn',
    rawName: 'Agent Model Service',
    legacyAlias: 'AutoModel',
    rawMachineName: 'Agent Model Service',
    fallbackMachineName: 'agent_automodel_public_cn',
    rawHint:
      'Available values for --service:\n  "agent_automodel_public_cn" ("Agent Model Service")',
    fallbackHint:
      'Available values for --service:\n  "agent_automodel_public_cn" ("agent_automodel_public_cn")',
  },
  {
    code: 'agent_managedagent_public_cn',
    rawName: 'API Runtime Name',
    legacyAlias: 'Agent运行时',
    rawMachineName: 'API Runtime Name',
    fallbackMachineName: 'agent_managedagent_public_cn',
    rawHint:
      'Available values for --service:\n  "agent_managedagent_public_cn" ("API Runtime Name")',
    fallbackHint:
      'Available values for --service:\n  "agent_managedagent_public_cn" ("agent_managedagent_public_cn")',
  },
  {
    code: 'sfm_tokenplanextrausage_public_cn',
    rawName: 'API Extra Usage Name',
    legacyAlias: 'Token Plan 按量付费',
    rawMachineName: 'API Extra Usage Name',
    fallbackMachineName: 'sfm_tokenplanextrausage_public_cn',
    rawHint:
      'Available values for --service:\n  "sfm_tokenplanextrausage_public_cn" ("API Extra Usage Name")',
    fallbackHint:
      'Available values for --service:\n  "sfm_tokenplanextrausage_public_cn" ("sfm_tokenplanextrausage_public_cn")',
  },
  {
    code: 'fc_session_public_cn',
    rawName: 'API Function Session Name',
    legacyAlias: 'Sandbox',
    rawMachineName: 'Sandbox',
    fallbackMachineName: 'Sandbox',
    rawHint:
      'Available values for --service:\n  "fc_session_public_cn" ("API Function Session Name")',
    fallbackHint:
      'Available values for --service:\n  "fc_session_public_cn" ("fc_session_public_cn")',
  },
] as const;

const queryModes = [
  {
    granularity: 'month',
    apiGranularity: 'MONTHLY',
    options: { granularity: 'month', from: '2026-11', to: '2026-11' },
  },
  {
    granularity: 'day',
    apiGranularity: 'DAILY',
    options: {
      granularity: 'day',
      from: '2026-11-03',
      to: '2026-11-03',
    },
  },
] as const;
const now = new Date('2026-11-20T12:00:00+08:00');

function bill(code: string, name: string | null, id = 'policy-01'): Record<string, unknown> {
  return {
    HashKey: id,
    OtsKey: `ots-${id}`,
    BillingMonth: '2026-11',
    BillingDate: '2026-11-03',
    CommodityCode: code,
    CommodityName: name,
    BaseModel: 'base-policy',
    ModelName: 'API Model Name',
    Currency: 'CNY',
    RequireAmount: '0.10',
    ListPrice: '0.30',
    SavingPlanDeductListPrice: '0.10',
    PromotionAmount: '0.05',
    CouponAmount: '0.05',
    BillQuantity: '10',
    StepQuantityUnit: 'tokens',
  };
}

function apiWithBills(
  records: Record<string, unknown>[],
  catalog?: Array<{ Code: string; Name: string }>,
) {
  return makeMockApiClient({
    flat: async ({ product, action, params }) => {
      if (action === 'LoadHumanInfo')
        return { Success: true, Data: { SellerInfoDto: { Nbid: 'nbid-policy-fixture' } } };
      expect(product).toBe('BssOpenAPI-V3');
      if (action === 'MaasConsumeSummaryDimensionValues') {
        if (!catalog) throw new Error('Unexpected service directory request');
        expect(params).toEqual({
          DimField: 'COMMODITY_CODE',
          ChargeTypes: ['postpaid'],
          Nbid: 'nbid-policy-fixture',
        });
        return { Data: catalog };
      }
      expect(action).toBe('MaasListConsumeSummary');
      expect(params).toMatchObject({
        Nbid: 'nbid-policy-fixture',
        ChargeTypes: ['postpaid'],
        Console: true,
        CurrentPage: 1,
        MaxResults: params?.Granularity === 'DAILY' ? 20 : 100,
      });
      return billingRowsFixture(records);
    },
  });
}

describe('China service display overrides', () => {
  it.each(['code', 'name'])(
    'overrides %s names only for the fifteen confirmed console entries and keeps directory and hint order aligned',
    (source) => {
      const available: BillingFilterOptions = {
        items: frontendOverrides.map(([code]) => ({
          code,
          name: source === 'code' ? code : 'API supplied service name',
        })),
      };
      const before = structuredClone(available);
      expect(buildBillingFilterValuesViewModel(available, 'service').rows).toEqual([
        ['sfm_ragserviceinstance_public_cn', '知识库（RAG）'],
        ['agent_memory_public_cn', 'Agent记忆存取服务'],
        ['sfm_plugin_public_cn', 'MCP'],
        ['sfm_deployment_public_cn', '容量预留'],
        ['sfm_cmaas_public_cn', '机密推理服务'],
        ['sfm_training_public_cn', '大模型训练'],
        ['sfm_inference_public_cn', '大模型推理'],
        ['sfm_inferenceOmni_public_cn', '千问全模态模型'],
        ['sfm_inferenceQwenAudio_public_cn', '千问语音模型'],
        ['sfm_inferenceFunAudio_public_cn', '百聆语音模型'],
        ['sfm_inferenceWan_public_cn', '万相模型'],
        ['sfm_inferenceDomain_public_cn', '垂类模型'],
        ['sfm_inferenceVector_public_cn', '向量排序模型'],
        ['sfm_inferenceThirdParty_public_cn', '第三方模型'],
        ['sfm_inferenceHH_public_cn', 'Happy系列'],
      ]);
      expect(billingFilterValueError('--service', ['invalid'], available).hint).toBe(
        [
          'Available values for --service:',
          '  "sfm_ragserviceinstance_public_cn" ("知识库（RAG）")',
          '  "agent_memory_public_cn" ("Agent记忆存取服务")',
          '  "sfm_plugin_public_cn" ("MCP")',
          '  "sfm_deployment_public_cn" ("容量预留")',
          '  "sfm_cmaas_public_cn" ("机密推理服务")',
          '  "sfm_training_public_cn" ("大模型训练")',
          '  "sfm_inference_public_cn" ("大模型推理")',
          '  "sfm_inferenceOmni_public_cn" ("千问全模态模型")',
          '  "sfm_inferenceQwenAudio_public_cn" ("千问语音模型")',
          '  "sfm_inferenceFunAudio_public_cn" ("百聆语音模型")',
          '  "sfm_inferenceWan_public_cn" ("万相模型")',
          '  "sfm_inferenceDomain_public_cn" ("垂类模型")',
          '  "sfm_inferenceVector_public_cn" ("向量排序模型")',
          '  "sfm_inferenceThirdParty_public_cn" ("第三方模型")',
          '  "sfm_inferenceHH_public_cn" ("Happy系列")',
        ].join('\n'),
      );
      expect(available).toEqual(before);
    },
  );

  it.each(unoverriddenServices)(
    'preserves the API name for $code instead of using a legacy input alias for display',
    ({ code, rawName, rawHint }) => {
      const available: BillingFilterOptions = { items: [{ code, name: rawName }] };
      const before = structuredClone(available);
      expect(buildBillingFilterValuesViewModel(available, 'service').rows).toEqual([
        [code, rawName],
      ]);
      expect(billingFilterValueError('--service', ['invalid'], available).hint).toBe(rawHint);
      expect(available).toEqual(before);
    },
  );

  it.each(unoverriddenServices)(
    'uses the code for $code without a readable name instead of supplying a legacy display name',
    ({ code, fallbackHint }) => {
      const available: BillingFilterOptions = { items: [{ code, name: code }] };
      Object.freeze(available.items[0]);
      Object.freeze(available.items);
      Object.freeze(available);
      expect(buildBillingFilterValuesViewModel(available, 'service').rows).toEqual([[code, code]]);
      expect(billingFilterValueError('--service', ['invalid'], available).hint).toBe(fallbackHint);
      expect(available).toEqual({ items: [{ code, name: code }] });
    },
  );

  it.each(['model', 'api-key', 'fee-type', 'production-step'] as const)(
    'does not apply the service display rules to %s',
    (dimension) => {
      const available: BillingFilterOptions = {
        items: [
          { code: 'sfm_inference_public_cn', name: 'Original dimension name' },
          { code: 'agent_automodel_public_cn', name: 'Agent Model Service' },
        ],
      };
      const before = structuredClone(available);
      expect(buildBillingFilterValuesViewModel(available, dimension).rows).toEqual([
        ['sfm_inference_public_cn', dimension === 'api-key' ? '—' : 'Original dimension name'],
        ['agent_automodel_public_cn', dimension === 'api-key' ? '—' : 'Agent Model Service'],
      ]);
      expect(available).toEqual(before);
    },
  );

  it('preserves names and codes for unknown products without inferring overrides from code structure', () => {
    const available: BillingFilterOptions = {
      items: [
        { code: 'sfm_futuremodel_public_cn', name: 'API Future Service Name' },
        { code: 'sfm_futurestorage_public_cn', name: 'sfm_futurestorage_public_cn' },
      ],
    };
    const before = structuredClone(available);
    expect(buildBillingFilterValuesViewModel(available, 'service').rows).toEqual([
      ['sfm_futuremodel_public_cn', 'API Future Service Name'],
      ['sfm_futurestorage_public_cn', 'sfm_futurestorage_public_cn'],
    ]);
    expect(billingFilterValueError('--service', ['invalid'], available).hint).toBe(
      [
        'Available values for --service:',
        '  "sfm_futuremodel_public_cn" ("API Future Service Name")',
        '  "sfm_futurestorage_public_cn" ("sfm_futurestorage_public_cn")',
      ].join('\n'),
    );
    expect(available).toEqual(before);
  });
});

describe('Filter input compatibility with scoped display overrides', () => {
  it.each(unoverriddenServices)(
    'resolves the legacy alias, current API name, and exact code for $code to the same directory code',
    async ({ code, legacyAlias, rawName }) => {
      const options: BillingPaygOptions = {
        ...queryModes[1].options,
        service: [legacyAlias, rawName, code, legacyAlias.toLowerCase()],
      };
      const before = structuredClone(options);
      const api = apiWithBills([bill(code, rawName)], [{ Code: code, Name: rawName }]);
      const result = await getPaygBreakdown(api, options, undefined, now);
      expect(result.items).toHaveLength(1);
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(api.callFlatApi.mock.calls[2]?.[0].params?.CommodityCodes).toEqual([code]);
      expect(result.items[0]).toMatchObject({ serviceDisplayName: rawName, payableAmount: '0.10' });
      expect(options).toEqual(before);
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it.each(unoverriddenServices)(
    'accepts legacy aliases and exact codes for $code when the directory has only codes without inventing display names',
    async ({ code, legacyAlias }) => {
      const api = apiWithBills([bill(code, null)], [{ Code: code, Name: code }]);
      const result = await getPaygBreakdown(
        api,
        { ...queryModes[1].options, service: [legacyAlias, code, code] },
        undefined,
        now,
      );
      expect(result.items[0]).toMatchObject({ serviceDisplayName: code, payableAmount: '0.10' });
      expect(api.callFlatApi.mock.calls[2]?.[0].params?.CommodityCodes).toEqual([code]);
      expect(api.callFlatApi).toHaveBeenCalledTimes(3);
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it('sends only exact codes for confirmed Chinese overrides, legacy English aliases, and current API names', async () => {
    const code = 'sfm_inference_public_cn';
    const api = apiWithBills(
      [bill(code, 'API Inference Name')],
      [{ Code: code, Name: 'API Inference Name' }],
    );
    const result = await getPaygBreakdown(
      api,
      {
        ...queryModes[1].options,
        service: ['大模型推理', 'Model Inference', 'API Inference Name', code],
      },
      undefined,
      now,
    );
    expect(result.items[0]).toMatchObject({
      serviceName: 'Model Inference',
      serviceDisplayName: '大模型推理',
      payableAmount: '0.10',
    });
    expect(api.callFlatApi.mock.calls[2]?.[0].params?.CommodityCodes).toEqual([code]);
    expect(api.callFlatApi).toHaveBeenCalledTimes(3);
  });

  it('prefers an exact directory code over a matching legacy alias', async () => {
    const api = apiWithBills(
      [bill('AutoModel', 'Literal directory service')],
      [
        { Code: 'AutoModel', Name: 'Literal directory service' },
        { Code: 'agent_automodel_public_cn', Name: 'Agent Model Service' },
      ],
    );
    await getPaygBreakdown(api, { ...queryModes[1].options, service: 'AutoModel' }, undefined, now);
    expect(api.callFlatApi.mock.calls[2]?.[0].params?.CommodityCodes).toEqual(['AutoModel']);
    expect(api.callFlatApi).toHaveBeenCalledTimes(3);
  });

  it('rejects the same API name for two codes as ambiguous without requesting bills', async () => {
    const api = apiWithBills(
      [],
      [
        { Code: 'agent_automodel_public_cn', Name: 'Shared API Service' },
        { Code: 'another-service', Name: 'Shared API Service' },
      ],
    );
    await expect(
      getPaygBreakdown(
        api,
        { ...queryModes[1].options, service: 'Shared API Service' },
        undefined,
        now,
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      exitCode: 4,
      hint: [
        'Available values for --service:',
        '  "agent_automodel_public_cn" ("Shared API Service")',
        '  "another-service" ("Shared API Service")',
      ].join('\n'),
    });
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'LoadHumanInfo',
      'MaasConsumeSummaryDimensionValues',
    ]);
  });

  it('rejects unlisted legacy aliases even when display rules change', async () => {
    const api = apiWithBills([], [{ Code: 'available-service', Name: 'Available service name' }]);
    await expect(
      getPaygBreakdown(api, { ...queryModes[1].options, service: 'Agent运行时' }, undefined, now),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'LoadHumanInfo',
      'MaasConsumeSummaryDimensionValues',
    ]);
  });
});

describe('Separate service names for display and machine output', () => {
  it.each(queryModes)(
    '$granularity retains fifteen machine aliases and adds confirmed display names without changing amounts or order',
    async ({ granularity, apiGranularity, options }) => {
      const records = frontendOverrides.map(([code], index) =>
        bill(code, 'API supplied service name', `policy-${String(index + 1).padStart(2, '0')}`),
      );
      const before = structuredClone(records);
      const api = apiWithBills(records);
      const result = await getPaygBreakdown(api, options, undefined, now);
      const beforeView = JSON.stringify(result);
      const vm = buildBillingPaygBreakdownViewModel(result, granularity);
      expect(result.items).toHaveLength(15);
      for (const [index, [, displayName, machineName]] of frontendOverrides.entries()) {
        expect(result.items[index]).toMatchObject({
          serviceName: machineName,
          serviceDisplayName: displayName,
          payableAmount: '0.10',
          currency: 'CNY',
        });
        expect(vm.rows[index]?.[1]).toBe(displayName);
      }
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(result.collectionCompleteness).toBe(granularity === 'month' ? 'complete' : 'page');
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasListConsumeSummary',
      ]);
      expect(api.callFlatApi.mock.calls[1]?.[0].params?.Granularity).toBe(apiGranularity);
      expect(api.callFlatApi.mock.calls[1]?.[0].params).not.toHaveProperty('CommodityCodes');
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
      expect(records).toEqual(before);
      expect(vm.data).toBe(result);
      expect(JSON.stringify(result)).toBe(beforeView);
    },
  );

  for (const mode of queryModes) {
    it.each(unoverriddenServices)(
      `${mode.granularity} uses the original API name for $code rather than a machine alias or legacy special case`,
      async ({ code, rawName, rawMachineName }) => {
        const records = [bill(code, rawName)];
        const before = structuredClone(records);
        const api = apiWithBills(records);
        const result = await getPaygBreakdown(api, mode.options, undefined, now);
        const beforeView = JSON.stringify(result);
        const vm = buildBillingPaygBreakdownViewModel(result, mode.granularity);
        expect(result.items[0]).toMatchObject({
          serviceName: rawMachineName,
          serviceDisplayName: rawName,
          payableAmount: '0.10',
          currency: 'CNY',
        });
        expect(vm.rows[0]?.[1]).toBe(rawName);
        expect(vm.rows[0]?.[mode.granularity === 'month' ? 3 : 11]).toBe(
          mode.granularity === 'month' ? '0.10' : '¥0.10',
        );
        expect(result).not.toHaveProperty('totals');
        expect(result).not.toHaveProperty('totalsScope');
        expect(result.collectionCompleteness).toBe(
          mode.granularity === 'month' ? 'complete' : 'page',
        );
        expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
          'LoadHumanInfo',
          'MaasListConsumeSummary',
        ]);
        expect(api.callFlatApi.mock.calls[1]?.[0].params?.Granularity).toBe(mode.apiGranularity);
        expect(api.callEnvelopeApi).not.toHaveBeenCalled();
        expect(records).toEqual(before);
        expect(vm.data).toBe(result);
        expect(JSON.stringify(result)).toBe(beforeView);
      },
    );

    it.each(unoverriddenServices)(
      `${mode.granularity} falls back to the code for unnamed $code and keeps the Sandbox machine alias separate`,
      async ({ code, fallbackMachineName }) => {
        const records = [bill(code, null)];
        const before = structuredClone(records);
        const api = apiWithBills(records);
        const result = await getPaygBreakdown(api, mode.options, undefined, now);
        expect(result.items[0]).toMatchObject({
          serviceName: fallbackMachineName,
          serviceDisplayName: code,
          payableAmount: '0.10',
        });
        expect(buildBillingPaygBreakdownViewModel(result, mode.granularity).rows[0]?.[1]).toBe(
          code,
        );
        expect(api.callFlatApi).toHaveBeenCalledTimes(2);
        expect(api.callEnvelopeApi).not.toHaveBeenCalled();
        expect(records).toEqual(before);
      },
    );
  }

  it.each(queryModes)(
    '$granularity retains original names, codes, and confirmed aliases when a legacy DTO omits display fields',
    ({ granularity }) => {
      const base = {
        billingMonth: '2026-11',
        serviceName: 'Agent Model Service',
        model: 'model-policy',
        payableAmount: '0.10',
        currency: 'CNY',
      };
      const data = {
        period: { from: '2026-11', to: '2026-11' },
        items: [
          base,
          { ...base, serviceName: 'agent_managedagent_public_cn' },
          { ...base, serviceName: 'Sandbox' },
          { ...base, serviceName: 'Model Inference' },
          { ...base, serviceName: null },
        ],
        pagination: { page: 1, pageSize: 20, totalCount: 5, hasMore: false },
        collectionCompleteness: 'complete' as const,
      };
      const before = JSON.stringify(data);
      expect(
        buildBillingPaygBreakdownViewModel(data, granularity).rows.map((row) => row[1]),
      ).toEqual([
        'Agent Model Service',
        'agent_managedagent_public_cn',
        'Sandbox',
        '大模型推理',
        '—',
      ]);
      expect(JSON.stringify(data)).toBe(before);
    },
  );

  it.each(
    queryModes.flatMap((mode) => [
      { ...mode, code: 'custom-service', displayName: 'Explicit custom alias' },
      { ...mode, code: 'sfm_inference_public_cn', displayName: '大模型推理' },
    ]),
  )(
    '$granularity with custom metadata keeps existing console overrides and unknown-product alias fallback for $code',
    async ({ granularity, options, code, displayName }) => {
      const api = apiWithBills([bill(code, 'API Raw Name')]);
      const metadata = { serviceAliases: new Map([[code, 'Explicit custom alias']]) };
      const before = structuredClone(metadata);
      const result = await getPaygBreakdown(api, options, metadata, now);
      expect(result.items[0]).toMatchObject({
        serviceName: 'Explicit custom alias',
        serviceDisplayName: displayName,
        payableAmount: '0.10',
      });
      expect(buildBillingPaygBreakdownViewModel(result, granularity).rows[0]?.[1]).toBe(
        displayName,
      );
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasListConsumeSummary',
      ]);
      expect(api.callEnvelopeApi).not.toHaveBeenCalled();
      expect(metadata).toEqual(before);
    },
  );
});
