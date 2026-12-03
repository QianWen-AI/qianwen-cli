import { describe, expect, it } from 'vitest';
import { buildRequest } from '../../src/api/request-adapter.js';
import { createApiClient } from '../../src/api/api-client.js';
import type { BaseClient, RequestOptions } from '../../src/api/base-client.js';
import {
  getPaygBreakdown,
  type BillingPaygCollectionCache,
} from '../../src/services/billing-payg-service.js';
import { buildBillingPaygBreakdownViewModel } from '../../src/view-models/billing/payg-breakdown.js';

const queryModes = [
  {
    granularity: 'month',
    apiGranularity: 'MONTHLY',
    options: { granularity: 'month', from: '2026-11', to: '2026-11' },
  },
  {
    granularity: 'day',
    apiGranularity: 'DAILY',
    options: { granularity: 'day', from: '2026-11-03', to: '2026-11-03' },
  },
] as const;
const now = new Date('2026-11-20T12:00:00+08:00');

interface FlatEnvelope {
  product: string;
  action: string;
  region: string;
  params: Record<string, string>;
}

function localeTransport(paginated = false) {
  const requests: RequestOptions[] = [];
  const baseClient: BaseClient = {
    request: async <T>(options: RequestOptions): Promise<T> => {
      requests.push(options);
      const body = JSON.parse(options.body ?? '{}') as FlatEnvelope;
      if (body.action === 'LoadHumanInfo') {
        return {
          code: '200',
          data: { Success: true, Data: { SellerInfoDto: { Nbid: 'nbid-locale-fixture' } } },
        } as T;
      }
      expect(body.product).toBe('BssOpenAPI-V3');
      expect(body.region).toBe('cn-beijing');
      if (body.action === 'MaasConsumeSummaryDimensionValues') {
        expect(body.params).toEqual({
          DimField: 'COMMODITY_CODE',
          ChargeTypes: '["postpaid"]',
          Nbid: 'nbid-locale-fixture',
        });
        return {
          code: '200',
          data: { Data: [{ Code: 'agent_automodel_public_cn', Name: 'AutoModel' }] },
        } as T;
      }
      expect(body.action).toBe('MaasListConsumeSummary');
      const chinese =
        options.headers?.Cookie === 'lang=zh' && options.headers?.['Accept-Language'] === 'zh-CN';
      const records = [
        {
          HashKey: '01-runtime',
          OtsKey: 'ots-01-runtime',
          BillingMonth: '2026-11',
          BillingDate: '2026-11-03',
          CommodityCode: 'agent_managedagent_public_cn',
          CommodityName: chinese ? 'Agent运行时' : 'agent_managedagent_public_cn',
          BaseModel: 'base-runtime',
          ModelName: 'Runtime model',
          Currency: 'CNY',
          RequireAmount: '0.10',
          ListPrice: '0.10',
          SavingPlanDeductListPrice: '0',
          PromotionAmount: '0',
          CouponAmount: '0',
          BillQuantity: '10',
          StepQuantityUnit: 'tokens',
        },
        {
          HashKey: '02-auto',
          OtsKey: 'ots-02-auto',
          BillingMonth: '2026-11',
          BillingDate: '2026-11-03',
          CommodityCode: 'agent_automodel_public_cn',
          CommodityName: chinese ? 'AutoModel' : 'Agent Model Service',
          BaseModel: 'base-auto',
          ModelName: 'Auto model',
          Currency: 'CNY',
          RequireAmount: '0.20',
          ListPrice: '0.20',
          SavingPlanDeductListPrice: '0',
          PromotionAmount: '0',
          CouponAmount: '0',
          BillQuantity: '20',
          StepQuantityUnit: 'tokens',
        },
      ];
      const data = body.params.CommodityCodes ? [records[1]] : records;
      if (body.params.CommodityCodes)
        expect(body.params.CommodityCodes).toBe('["agent_automodel_public_cn"]');
      if (paginated) {
        const allRecords = Array.from({ length: 101 }, (_, index) => ({
          ...records[index % 2]!,
          HashKey: `page-${String(index).padStart(3, '0')}`,
          OtsKey: `ots-page-${String(index).padStart(3, '0')}`,
        }));
        const page = Number(body.params.CurrentPage);
        const size = Number(body.params.MaxResults);
        const batchOffset = Math.floor((page - 1) / 5) * 5 * size;
        expect(['1', '2']).toContain(body.params.CurrentPage);
        if (page === 1) expect(body.params).not.toHaveProperty('PrimaryKeys');
        else
          expect(body.params.PrimaryKeys).toBe(
            size === 100 ? '["opaque-100"]' : '["opaque-2","opaque-3"]',
          );
        return {
          code: '200',
          data: {
            Data: allRecords.slice((page - 1) * size, page * size),
            TotalCount: 101,
            MaxResults: size,
            PrimaryKeys: body.params.PrimaryKeys
              ? JSON.parse(body.params.PrimaryKeys)
              : allRecords
                  .slice(batchOffset, batchOffset + 5 * size)
                  .map((_, index) => `opaque-${batchOffset + index}`),
            NextBatchToken: '',
          },
        } as T;
      }
      return {
        code: '200',
        data: {
          Data: data,
          TotalCount: data.length,
          MaxResults: Number(body.params.MaxResults),
          PrimaryKeys: data.map((_, index) => `opaque-${index}`),
          NextBatchToken: '',
        },
      } as T;
    },
  };
  return { client: createApiClient({ baseClient }), requests };
}

describe('China billing summary request locale', () => {
  it.each(queryModes.flatMap((mode) => [1, 2].map((page) => ({ ...mode, page }))))(
    '$granularity sends Chinese locale headers on page $page and preserves parameter case and pagination',
    ({ apiGranularity, page }) => {
      const options: Parameters<typeof buildRequest>[1] = {
        product: 'BssOpenAPI-V3',
        action: 'MaasListConsumeSummary',
        version: '2026-11-20',
        params: {
          Nbid: 'nbid-locale-fixture',
          ChargeTypes: ['postpaid'],
          Granularity: apiGranularity,
          Console: true,
          CurrentPage: page,
          MaxResults: 100,
          CommodityCodes: ['agent_managedagent_public_cn', 'agent_automodel_public_cn'],
          Case: 'MiXeD Value',
        },
      };
      const before = structuredClone(options);
      Object.freeze(options.params);
      Object.freeze(options);

      const out = buildRequest('A', options);

      expect(out.headers).toEqual({
        'Content-Type': 'application/json',
        Cookie: 'lang=zh',
        'Accept-Language': 'zh-CN',
      });
      expect(out.headers).not.toHaveProperty('Authorization');
      expect(out.authMode).toBe('required');
      expect(JSON.parse(out.body)).toEqual({
        product: 'BssOpenAPI-V3',
        action: 'MaasListConsumeSummary',
        region: 'cn-beijing',
        version: '2026-11-20',
        params: {
          Nbid: 'nbid-locale-fixture',
          ChargeTypes: '["postpaid"]',
          Granularity: apiGranularity,
          Console: 'true',
          CurrentPage: String(page),
          MaxResults: '100',
          CommodityCodes: '["agent_managedagent_public_cn","agent_automodel_public_cn"]',
          Case: 'MiXeD Value',
        },
      });
      expect(options).toEqual(before);
    },
  );

  it.each([
    { authOptional: undefined, authMode: 'required' },
    { authOptional: false, authMode: 'required' },
    { authOptional: true, authMode: 'optional' },
  ])(
    'preserves authOptional=$authOptional and auth mode $authMode when adding summary locale headers',
    ({ authOptional, authMode }) => {
      const out = buildRequest('A', {
        product: 'BssOpenAPI-V3',
        action: 'MaasListConsumeSummary',
        authOptional,
        params: { Granularity: 'MONTHLY', CurrentPage: 1 },
      });
      expect(out.headers).toEqual({
        'Content-Type': 'application/json',
        Cookie: 'lang=zh',
        'Accept-Language': 'zh-CN',
      });
      expect(out.headers).not.toHaveProperty('Authorization');
      expect(out.authMode).toBe(authMode);
    },
  );

  it('uses the same Chinese locale conventions for existing dimension directories', () => {
    const out = buildRequest('A', {
      product: 'BssOpenAPI-V3',
      action: 'MaasConsumeSummaryDimensionValues',
      params: { DimField: 'COMMODITY_CODE', Nbid: 'nbid-locale-fixture' },
    });
    expect(out.headers).toEqual({
      'Content-Type': 'application/json',
      Cookie: 'lang=zh',
      'Accept-Language': 'zh-CN',
    });
    expect(out.authMode).toBe('required');
  });
});

describe('Summary locale header scope', () => {
  it.each([
    { product: 'BssOpenAPI-V3', action: 'QueryAccountInfoOverview' },
    { product: 'AccountCenter', action: 'MaasListConsumeSummary' },
    { product: 'BssOpenAPI-V30', action: 'MaasListConsumeSummary' },
    { product: 'BssOpenAPI-V3', action: 'MaasListConsumeSummaryExtended' },
  ])('unrelated Type A $product/$action receives no locale headers', ({ product, action }) => {
    const out = buildRequest('A', { product, action, params: { Case: 'MiXeD Value' } });
    expect(out.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(out.authMode).toBe('required');
    expect(JSON.parse(out.body)).toEqual({
      product,
      action,
      region: 'cn-beijing',
      params: { Case: 'MiXeD Value' },
    });
  });

  it.each([
    { product: 'BssOpenAPI-V3', action: 'MaasListConsumeSummary', gatewayApi: 'other.gateway.api' },
    { product: '', action: '', gatewayApi: 'MaasListConsumeSummary' },
    {
      product: 'BssOpenAPI-V3',
      action: 'MaasListConsumeSummary',
      gatewayApi: 'MaasListConsumeSummary',
    },
    { product: 'BssOpenAPI-V3', action: 'MaasListConsumeSummary', gatewayApi: undefined },
  ])(
    'Type B receives no locale headers even when options or the gateway API match: $product/$action/$gatewayApi',
    ({ product, action, gatewayApi }) => {
      const out = buildRequest('B', {
        product,
        action,
        gatewayApi,
        gatewayData: { Case: 'MiXeD Value' },
      });
      expect(out.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(out.authMode).toBe('required');
      expect(JSON.parse(out.body)).toEqual({
        product: 'sfm_bailian',
        action: 'BroadScopeAspnGateway',
        region: 'cn-beijing',
        params: { Api: gatewayApi ?? action, Data: '{"Case":"MiXeD Value"}', V: '1.0' },
      });
    },
  );
});

describe('Console service display names', () => {
  it.each(queryModes)(
    '$granularity carries the localized Agent Runtime name and AutoModel through API, service, and view model',
    async ({ granularity, apiGranularity, options }) => {
      const { client, requests } = localeTransport();
      const result = await getPaygBreakdown(client, options, undefined, now);
      const beforeView = JSON.stringify(result);
      const vm = buildBillingPaygBreakdownViewModel(result, granularity);

      expect(vm.rows.map((row) => row[1])).toEqual(['Agent运行时', 'AutoModel']);
      expect(result.items).toMatchObject([
        { serviceName: 'Agent运行时', serviceDisplayName: 'Agent运行时', payableAmount: '0.10' },
        { serviceName: 'AutoModel', serviceDisplayName: 'AutoModel', payableAmount: '0.20' },
      ]);
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(result.pagination).toEqual({ page: 1, pageSize: 20, totalCount: 2, hasMore: false });
      expect(result.collectionCompleteness).toBe(granularity === 'month' ? 'complete' : 'page');
      expect(
        requests.map((request) => (JSON.parse(request.body ?? '{}') as FlatEnvelope).action),
      ).toEqual(['LoadHumanInfo', 'MaasListConsumeSummary']);
      expect(requests[1]?.headers).toEqual({
        'Content-Type': 'application/json',
        Cookie: 'lang=zh',
        'Accept-Language': 'zh-CN',
      });
      expect(requests[1]?.authMode).toBe('required');
      expect(requests[1]?.headers).not.toHaveProperty('Authorization');
      const body = JSON.parse(requests[1]?.body ?? '{}') as FlatEnvelope;
      expect(body.params).toMatchObject({
        Nbid: 'nbid-locale-fixture',
        Granularity: apiGranularity,
        ChargeTypes: '["postpaid"]',
        CurrentPage: '1',
        MaxResults: granularity === 'month' ? '100' : '20',
        Console: 'true',
      });
      expect(body.params).not.toHaveProperty('CommodityCodes');
      expect(body.params).not.toHaveProperty('Language');
      expect(body.params).not.toHaveProperty('Lang');
      expect(body.params).not.toHaveProperty('cornerstoneParam');
      expect(JSON.stringify(result)).toBe(beforeView);
      expect(vm.data).toBe(result);
    },
  );

  it.each([
    {
      ...queryModes[0],
      runtimeAmount: '5.10',
      autoAmount: '10.00',
      totalCount: 2,
      hasMore: false,
    },
    {
      ...queryModes[1],
      runtimeAmount: '0.10',
      autoAmount: '0.20',
      totalCount: 101,
      hasMore: true,
    },
  ])(
    '$granularity sends Chinese locale headers on both fetched pages and preserves display names and exact amounts',
    async ({
      granularity,
      apiGranularity,
      options,
      runtimeAmount,
      autoAmount,
      totalCount,
      hasMore,
    }) => {
      const { client, requests } = localeTransport(true);
      const collection: BillingPaygCollectionCache = {};
      const result = await getPaygBreakdown(
        client,
        { ...options, pageSize: 2 },
        undefined,
        now,
        collection,
      );
      if (granularity === 'day') {
        const next = await getPaygBreakdown(
          client,
          { ...options, page: 2, pageSize: 2 },
          undefined,
          now,
          collection,
        );
        expect(next.items.map((item) => item.payableAmount)).toEqual(['0.10', '0.20']);
        expect(next.pagination).toEqual({ page: 2, pageSize: 2, totalCount: 101, hasMore: true });
        expect(next.collectionCompleteness).toBe('page');
        expect(next).not.toHaveProperty('totals');
        expect(next).not.toHaveProperty('totalsScope');
        expect(buildBillingPaygBreakdownViewModel(next, 'day').rows.map((row) => row[1])).toEqual([
          'Agent运行时',
          'AutoModel',
        ]);
      }
      const vm = buildBillingPaygBreakdownViewModel(result, granularity);

      expect(vm.rows.map((row) => row[1])).toEqual(['Agent运行时', 'AutoModel']);
      expect(result.items).toMatchObject([
        {
          serviceName: 'Agent运行时',
          serviceDisplayName: 'Agent运行时',
          payableAmount: runtimeAmount,
        },
        { serviceName: 'AutoModel', serviceDisplayName: 'AutoModel', payableAmount: autoAmount },
      ]);
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(result.pagination).toEqual({ page: 1, pageSize: 2, totalCount, hasMore });
      expect(result.collectionCompleteness).toBe(granularity === 'month' ? 'complete' : 'page');
      expect(
        requests.map((request) => (JSON.parse(request.body ?? '{}') as FlatEnvelope).action),
      ).toEqual(['LoadHumanInfo', 'MaasListConsumeSummary', 'MaasListConsumeSummary']);
      const summaryRequests = requests.slice(1);
      expect(summaryRequests).toHaveLength(2);
      for (const [index, request] of summaryRequests.entries()) {
        expect(request.headers).toEqual({
          'Content-Type': 'application/json',
          Cookie: 'lang=zh',
          'Accept-Language': 'zh-CN',
        });
        expect(request.authMode).toBe('required');
        expect(request.headers).not.toHaveProperty('Authorization');
        const body = JSON.parse(request.body ?? '{}') as FlatEnvelope;
        expect(body).toMatchObject({
          product: 'BssOpenAPI-V3',
          action: 'MaasListConsumeSummary',
          region: 'cn-beijing',
          params: {
            Nbid: 'nbid-locale-fixture',
            Granularity: apiGranularity,
            ChargeTypes: '["postpaid"]',
            Console: 'true',
            CurrentPage: ['1', '2'][index],
            MaxResults: granularity === 'month' ? '100' : '2',
          },
        });
        if (index === 0) expect(body.params).not.toHaveProperty('PrimaryKeys');
        else
          expect(body.params.PrimaryKeys).toBe(
            granularity === 'month' ? '["opaque-100"]' : '["opaque-2","opaque-3"]',
          );
        expect(body.params).not.toHaveProperty('CommodityCodes');
        expect(body.params).not.toHaveProperty('NextBatchToken');
        expect(body.params).not.toHaveProperty('Language');
        expect(body.params).not.toHaveProperty('Lang');
      }
    },
  );

  it('resolves the historical Agent Model Service name to the code listed as AutoModel', async () => {
    const { client, requests } = localeTransport();
    const options = { ...queryModes[1].options, service: 'Agent Model Service' };
    const before = structuredClone(options);
    const result = await getPaygBreakdown(client, options, undefined, now);

    expect(buildBillingPaygBreakdownViewModel(result, 'day').rows.map((row) => row[1])).toEqual([
      'AutoModel',
    ]);
    expect(result.items).toMatchObject([
      { serviceName: 'AutoModel', serviceDisplayName: 'AutoModel', payableAmount: '0.20' },
    ]);
    expect(
      requests.map((request) => (JSON.parse(request.body ?? '{}') as FlatEnvelope).action),
    ).toEqual(['LoadHumanInfo', 'MaasConsumeSummaryDimensionValues', 'MaasListConsumeSummary']);
    expect(requests[1]?.headers).toMatchObject({ Cookie: 'lang=zh', 'Accept-Language': 'zh-CN' });
    expect(requests[2]?.headers).toMatchObject({ Cookie: 'lang=zh', 'Accept-Language': 'zh-CN' });
    expect(requests[2]?.authMode).toBe('required');
    expect((JSON.parse(requests[2]?.body ?? '{}') as FlatEnvelope).params.CommodityCodes).toBe(
      '["agent_automodel_public_cn"]',
    );
    expect(options).toEqual(before);
  });
});
