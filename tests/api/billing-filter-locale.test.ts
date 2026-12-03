import { describe, expect, it } from 'vitest';
import { buildRequest } from '../../src/api/request-adapter.js';

describe('China billing filter directory request locale', () => {
  it.each(['COMMODITY_CODE', 'BASE_MODEL', 'API_KEY_ID', 'LINE_ITEM_CATEGORY', 'MAAS_TYPE'])(
    '%s sends a Chinese locale cookie and Accept-Language without changing the request body',
    (dimension) => {
      const out = buildRequest('A', {
        product: 'BssOpenAPI-V3',
        action: 'MaasConsumeSummaryDimensionValues',
        params: {
          DimField: dimension,
          ChargeTypes: ['postpaid'],
          Nbid: 'mock-nbid-locale',
        },
      });

      expect(out.headers).toEqual({
        'Content-Type': 'application/json',
        Cookie: 'lang=zh',
        'Accept-Language': 'zh-CN',
      });
      expect(out.routeType).toBe('A');
      expect(out.authMode).toBe('required');
      expect(JSON.parse(out.body)).toEqual({
        product: 'BssOpenAPI-V3',
        action: 'MaasConsumeSummaryDimensionValues',
        region: 'cn-beijing',
        params: {
          DimField: dimension,
          ChargeTypes: '["postpaid"]',
          Nbid: 'mock-nbid-locale',
        },
      });
    },
  );

  it.each([
    { authOptional: undefined, authMode: 'required' },
    { authOptional: false, authMode: 'required' },
    { authOptional: true, authMode: 'optional' },
  ])(
    'authOptional=$authOptional retains the original auth mode $authMode',
    ({ authOptional, authMode }) => {
      const out = buildRequest('A', {
        product: 'BssOpenAPI-V3',
        action: 'MaasConsumeSummaryDimensionValues',
        params: { DimField: 'COMMODITY_CODE', Nbid: 'mock-nbid-locale' },
        authOptional,
      });

      expect(out.authMode).toBe(authMode);
      expect(out.headers).toEqual({
        'Content-Type': 'application/json',
        Cookie: 'lang=zh',
        'Accept-Language': 'zh-CN',
      });
    },
  );

  it('preserves the Type A root version and parameter serialization without extra locale parameters', () => {
    const out = buildRequest('A', {
      product: 'BssOpenAPI-V3',
      action: 'MaasConsumeSummaryDimensionValues',
      version: '2026-11-20',
      params: {
        DimField: 'BASE_MODEL',
        ChargeTypes: ['postpaid'],
        Nbid: 'mock-nbid-locale',
        page: 2,
        includeNames: false,
        metadata: { owner: 'mock-account' },
        empty: null,
        missing: undefined,
      },
    });

    expect(out.headers).toEqual({
      'Content-Type': 'application/json',
      Cookie: 'lang=zh',
      'Accept-Language': 'zh-CN',
    });
    expect(JSON.parse(out.body)).toEqual({
      product: 'BssOpenAPI-V3',
      action: 'MaasConsumeSummaryDimensionValues',
      region: 'cn-beijing',
      version: '2026-11-20',
      params: {
        DimField: 'BASE_MODEL',
        ChargeTypes: '["postpaid"]',
        Nbid: 'mock-nbid-locale',
        page: '2',
        includeNames: 'false',
        metadata: '{"owner":"mock-account"}',
        empty: 'null',
        missing: 'undefined',
      },
    });
  });

  it('adds locale headers without mutating frozen call options', () => {
    const params = {
      DimField: 'API_KEY_ID',
      ChargeTypes: ['postpaid'],
      Nbid: 'mock-nbid-locale',
    };
    const options: Parameters<typeof buildRequest>[1] = {
      product: 'BssOpenAPI-V3',
      action: 'MaasConsumeSummaryDimensionValues',
      version: '2026-11-20',
      authOptional: false,
      params,
    };
    const before = structuredClone(options);
    Object.freeze(params.ChargeTypes);
    Object.freeze(params);
    Object.freeze(options);

    const out = buildRequest('A', options);

    expect(out.headers).toEqual({
      'Content-Type': 'application/json',
      Cookie: 'lang=zh',
      'Accept-Language': 'zh-CN',
    });
    expect(options).toEqual(before);
  });
});

describe('Directory locale header scope', () => {
  it.each([
    { product: 'BssOpenAPI-V3', action: 'MaasDescribeCostAnalysis' },
    { product: 'AccountCenter', action: 'MaasConsumeSummaryDimensionValues' },
    { product: 'AccountCenter', action: 'QueryAccountInfoOverview' },
    { product: 'BssOpenAPI-V30', action: 'MaasConsumeSummaryDimensionValues' },
    { product: 'BssOpenAPI-V3', action: 'MaasConsumeSummaryDimensionValuesExtended' },
  ])('unrelated Type A $product/$action receives no locale headers', ({ product, action }) => {
    const out = buildRequest('A', {
      product,
      action,
      version: '2026-11-20',
      params: {
        DimField: 'COMMODITY_CODE',
        ChargeTypes: ['postpaid'],
        Nbid: 'mock-nbid-locale',
      },
    });

    expect(out.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(out.authMode).toBe('required');
    expect(out.routeType).toBe('A');
    expect(JSON.parse(out.body)).toEqual({
      product,
      action,
      region: 'cn-beijing',
      version: '2026-11-20',
      params: {
        DimField: 'COMMODITY_CODE',
        ChargeTypes: '["postpaid"]',
        Nbid: 'mock-nbid-locale',
      },
    });
  });

  it.each([
    {
      product: 'BssOpenAPI-V3',
      action: 'MaasConsumeSummaryDimensionValues',
      gatewayApi: 'mock.gateway.api',
      expectedApi: 'mock.gateway.api',
    },
    {
      product: '',
      action: '',
      gatewayApi: 'MaasConsumeSummaryDimensionValues',
      expectedApi: 'MaasConsumeSummaryDimensionValues',
    },
    {
      product: 'BssOpenAPI-V3',
      action: 'MaasConsumeSummaryDimensionValues',
      gatewayApi: 'MaasConsumeSummaryDimensionValues',
      expectedApi: 'MaasConsumeSummaryDimensionValues',
    },
    {
      product: 'BssOpenAPI-V3',
      action: 'MaasConsumeSummaryDimensionValues',
      gatewayApi: undefined,
      expectedApi: 'MaasConsumeSummaryDimensionValues',
    },
  ])(
    'Type B receives no locale headers even when options or the gateway API match: $product/$action/$gatewayApi',
    ({ product, action, gatewayApi, expectedApi }) => {
      const options: Parameters<typeof buildRequest>[1] = {
        product,
        action,
        gatewayApi,
        version: '2026-11-20',
        gatewayData: {
          DimField: 'COMMODITY_CODE',
          ChargeTypes: ['postpaid'],
          Nbid: 'mock-nbid-locale',
        },
      };
      const before = structuredClone(options);

      const out = buildRequest('B', options);

      expect(out.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(out.authMode).toBe('required');
      expect(out.routeType).toBe('B');
      expect(JSON.parse(out.body)).toEqual({
        product: 'sfm_bailian',
        action: 'BroadScopeAspnGateway',
        region: 'cn-beijing',
        params: {
          Api: expectedApi,
          Data: '{"DimField":"COMMODITY_CODE","ChargeTypes":["postpaid"],"Nbid":"mock-nbid-locale"}',
          V: '1.0',
        },
      });
      expect(options).toEqual(before);
    },
  );
});
