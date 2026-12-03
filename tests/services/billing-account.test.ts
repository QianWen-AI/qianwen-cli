import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../../src/api/api-client.js';
import type { BaseClient, RequestOptions } from '../../src/api/base-client.js';
import {
  getAccountBalance,
  getBillingOverview,
  getBillingTotalDue,
  validateBillingOverviewOptions,
  currentShanghaiMonth,
} from '../../src/services/billing-account.js';
import {
  BillingQueryContext,
  loadBillingNbid,
  strictAmount,
  sumQueryAmounts,
  subtractQueryAmounts,
  safeQueryError,
} from '../../src/services/billing-query.js';
import { makeMockApiClient } from '../helpers/service-mocks.js';
import type { BillingOverviewOptions } from '../../src/types/billing-account.js';

const identity = { Success: true, Data: { SellerInfoDto: { Nbid: 'billing-test-identity' } } };
const options = { from: '2026-10', to: '2026-11', chargeType: 'all' as const };

const failedEmptyOverviewResponses = [
  { failed: true, Data: [] },
  { Success: false, Data: [] },
  { success: false, Data: [] },
  { Code: 'ServiceUnavailable', Data: [] },
  { code: 'ServiceUnavailable', Data: [] },
  { failed: true, Code: 'OPENAPI_NO_DATA', Data: [] },
  { Success: false, Code: 'OPENAPI_NO_DATA', Data: [] },
  { success: false, code: 'OPENAPI_NO_DATA', Data: [] },
  { failed: true, Code: '200', Data: [] },
  { Success: false, Code: '200', Data: [] },
  { success: false, code: '200', Data: [] },
];

function makeOverviewTransport(response: unknown, failedScope: 'postpaid' | 'prepaid' | 'all') {
  const requests: RequestOptions[] = [];
  const baseClient: BaseClient = {
    request: async <T>(request: RequestOptions): Promise<T> => {
      requests.push(request);
      const body = JSON.parse(request.body ?? '{}') as {
        action: string;
        params: Record<string, unknown>;
      };
      let data: unknown;
      if (body.action === 'LoadHumanInfo') data = identity;
      else if (failedScope === 'all' || body.params.ChargeType === failedScope) {
        if (response instanceof Error) throw response;
        data = response;
      } else
        data = {
          Data: [
            {
              BillingCycle: '202611',
              Currency: 'CNY',
              TotalPricePostTaxFee: '9007199254740993.01',
            },
          ],
        };
      return { code: '200', data } as T;
    },
  };
  return { api: createApiClient({ baseClient }), requests };
}

it.each(['401', 'BailianGateway.Login.NotLogined'])(
  'keeps gateway authentication actionable through billing wrapping: %s',
  (code) => {
    const result = safeQueryError(
      Object.assign(new Error('fixture'), { name: 'GatewayEnvelopeError', code }),
    );
    expect(result).toMatchObject({ code: 'AUTH_REQUIRED', exitCode: 2 });
    expect(result.message).toContain('login');
  },
);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-03T03:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('billing overview', () => {
  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      failedEmptyOverviewResponses.map((response) => ({ chargeType, response })),
    ),
  )(
    'keeps $chargeType unknown for an empty failure after real unwrapping %#',
    async ({ chargeType, response }) => {
      const scope = chargeType === 'payg' ? 'postpaid' : 'prepaid';
      const { api, requests } = makeOverviewTransport(response, scope);
      const result = await getBillingOverview(api, options);
      expect(result.cycles).toHaveLength(1);
      expect(result.cycles[0]).toMatchObject({
        billingMonth: '2026-11',
        currency: 'CNY',
        paygAmount: chargeType === 'payg' ? null : '9007199254740993.01',
        subscriptionAmount: chargeType === 'subscription' ? null : '9007199254740993.01',
        totalAmount: '9007199254740993.01',
      });
      expect(result.cycles[0]).not.toHaveProperty('emptyChargeTypes');
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([expect.objectContaining({ errorCode: 'PROTOCOL_ERROR' })]),
      );
      expect(requests).toHaveLength(4);
    },
  );

  it.each(
    (['all', 'payg', 'subscription'] as const).flatMap((chargeType) =>
      [
        { failed: true, Data: [] },
        { Code: 'ServiceUnavailable', Data: [] },
        { failed: true, code: 'OPENAPI_NO_DATA', Data: [] },
      ].map((response) => ({ chargeType, response })),
    ),
  )('fails when all selected $chargeType queries fail %#', async ({ chargeType, response }) => {
    const { api, requests } = makeOverviewTransport(response, 'all');
    await expect(getBillingOverview(api, { ...options, chargeType })).rejects.toMatchObject({
      exitCode: 1,
    });
    expect(requests).toHaveLength(chargeType === 'all' ? 4 : 2);
  });

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      [{ failed: true }, { Success: false }, { success: false }].map((status) => ({
        chargeType,
        status,
      })),
    ),
  )(
    'does not swallow explicit no-data failures for $chargeType %#',
    async ({ chargeType, status }) => {
      const error = Object.assign(new Error('The summary query failed.'), {
        code: 'OPENAPI_NO_DATA',
        ...status,
      });
      const scope = chargeType === 'payg' ? 'postpaid' : 'prepaid';
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action === 'LoadHumanInfo') return identity;
          if (params?.ChargeType === scope) throw error;
          return { Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '5' }] };
        },
      });
      const result = await getBillingOverview(api, options);
      expect(
        result.cycles[0][chargeType === 'payg' ? 'paygAmount' : 'subscriptionAmount'],
      ).toBeNull();
      expect(result.cycles[0].totalAmount).toBe('5.00');
      expect(result.cycles[0]).not.toHaveProperty('emptyChargeTypes');
      expect(
        result.diagnostics?.some((diagnostic) => diagnostic.errorCode !== 'INCOMPLETE_AMOUNT'),
      ).toBe(true);
      await expect(getBillingOverview(api, { ...options, chargeType })).rejects.toMatchObject({
        exitCode: 1,
      });
    },
  );

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['array', 'response', 'error'].map((empty) => ({ chargeType, empty })),
    ),
  )(
    'accepts a genuine empty $chargeType response after real unwrapping: $empty',
    async ({ chargeType, empty }) => {
      const response =
        empty === 'error'
          ? Object.assign(new Error('No summary data.'), { code: 'OPENAPI_NO_DATA' })
          : empty === 'response'
            ? { Code: 'OPENAPI_NO_DATA' }
            : { Data: [] };
      const { api, requests } = makeOverviewTransport(
        response,
        chargeType === 'payg' ? 'postpaid' : 'prepaid',
      );
      const result = await getBillingOverview(api, options);
      expect(
        result.cycles[0][chargeType === 'payg' ? 'paygAmount' : 'subscriptionAmount'],
      ).toBeNull();
      expect(result.cycles[0]).toHaveProperty('emptyChargeTypes', [chargeType]);
      expect(result.cycles[0].totalAmount).toBe('9007199254740993.01');
      expect(result).not.toHaveProperty('diagnostics');
      expect(requests).toHaveLength(4);
    },
  );

  it('preserves an explicit month reference across a month boundary and defaults standalone calls to the current month', async () => {
    const now = new Date('2026-11-30T15:59:59.999Z');
    const input = { ...options, from: '2025-12' };
    vi.setSystemTime(new Date('2026-11-30T16:00:00.000Z'));
    expect(validateBillingOverviewOptions(input, now)).toEqual(input);
    expect(validateBillingOverviewOptions(input)).toEqual(input);
    expect(() => validateBillingOverviewOptions({ ...input, to: '2026-12' }, now)).toThrow(
      'current month',
    );
    expect(validateBillingOverviewOptions({ ...input, to: '2026-12' }).to).toBe('2026-12');
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? identity : { Data: [] }),
    });
    await expect(getBillingOverview(api, input, now)).resolves.toMatchObject({
      period: { from: '2025-12', to: '2026-11' },
    });
  });

  it.each([
    ['2026-10-31T15:59:59.999Z', '2026-10'],
    ['2026-10-31T16:00:00.000Z', '2026-11'],
    ['2026-12-31T16:00:00.000Z', '2027-01'],
  ])('uses Shanghai month boundaries for %s', (time, month) => {
    expect(currentShanghaiMonth(new Date(time))).toBe(month);
  });
  it('extracts year and month independently of locale display ordering', () => {
    const format = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockReturnValue([
      { type: 'month', value: '11' },
      { type: 'literal', value: '/' },
      { type: 'year', value: '2026' },
    ]);
    try {
      expect(currentShanghaiMonth(new Date())).toBe('2026-11');
    } finally {
      format.mockRestore();
    }
  });
  it.each(['all', 'payg', 'subscription'] as const)(
    'successful empty subscription scope under %s does not create unrelated rows',
    async (chargeType) => {
      const api = makeMockApiClient({
        flat: async (request) =>
          request.action === 'LoadHumanInfo'
            ? identity
            : {
                Data:
                  request.params?.ChargeType === 'prepaid'
                    ? []
                    : [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '5' }],
              },
      });
      const result = await getBillingOverview(api, { ...options, chargeType });
      if (chargeType === 'subscription') expect(result.cycles).toEqual([]);
      else
        expect(result.cycles[0]).toMatchObject({
          paygAmount: '5.00',
          totalAmount: chargeType === 'all' ? '5.00' : null,
          subscriptionAmount: null,
        });
      expect(result).not.toHaveProperty('diagnostics');
    },
  );

  it('successful OPENAPI_NO_DATA in one scope produces no diagnostic or zero fill', async () => {
    const api = makeMockApiClient({
      flat: async (request) => {
        if (request.action === 'LoadHumanInfo') return identity;
        if (request.params?.ChargeType === 'prepaid')
          throw Object.assign(new Error('no data'), { code: 'OPENAPI_NO_DATA' });
        return { Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '1' }] };
      },
    });
    const result = await getBillingOverview(api, options);
    expect(result.cycles[0].subscriptionAmount).toBeNull();
    expect(result).not.toHaveProperty('diagnostics');
  });

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['array', 'response', 'error'].map((empty) => ({ chargeType, empty })),
    ),
  )(
    'uses a successful empty $chargeType response ($empty) only to show zero for an existing month in human output',
    async ({ chargeType, empty }) => {
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return identity;
          if (request.params?.ChargeType === (chargeType === 'payg' ? 'postpaid' : 'prepaid')) {
            if (empty === 'error')
              throw Object.assign(new Error('empty'), { code: 'OPENAPI_NO_DATA' });
            return empty === 'response' ? { Code: 'OPENAPI_NO_DATA' } : { Data: [] };
          }
          return { Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '5' }] };
        },
      });
      const result = await getBillingOverview(api, options);
      expect(result.cycles).toHaveLength(1);
      expect(result.cycles[0]).toHaveProperty('emptyChargeTypes', [chargeType]);
      expect(
        result.cycles[0][chargeType === 'payg' ? 'paygAmount' : 'subscriptionAmount'],
      ).toBeNull();
      expect(result.cycles[0].totalAmount).toBe('5.00');
      expect(result).not.toHaveProperty('diagnostics');
      expect(api.callFlatApi).toHaveBeenCalledTimes(4);
    },
  );

  it('tracks confirmed empty charges by month without adding months or overriding amounts', async () => {
    const api = makeMockApiClient({
      flat: async (request) => {
        if (request.action === 'LoadHumanInfo') return identity;
        return {
          Data: [
            { BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '-2.2' },
            ...(request.params?.ChargeType === 'prepaid'
              ? []
              : [{ BillingCycle: '202610', Currency: 'CNY', TotalPricePostTaxFee: '5' }]),
          ],
        };
      },
    });
    const result = await getBillingOverview(api, options);
    expect(result.cycles.map((row) => row.billingMonth)).toEqual(['2026-11', '2026-10']);
    expect(result.cycles[0]).not.toHaveProperty('emptyChargeTypes');
    expect(result.cycles[0].subscriptionAmount).toBe('-2.20');
    expect(result.cycles[1]).toHaveProperty('emptyChargeTypes', ['subscription']);
    expect(result.cycles[1].subscriptionAmount).toBeNull();
  });

  it('leaves all JSON amounts unchanged when the total confirms the month and both charge categories are empty', async () => {
    const api = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo'
          ? identity
          : {
              Data:
                request.params?.ChargeType === ''
                  ? [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '0' }]
                  : [],
            },
    });
    const result = await getBillingOverview(api, options);
    expect(result.cycles[0]).toMatchObject({
      paygAmount: null,
      subscriptionAmount: null,
      totalAmount: '0.00',
      emptyChargeTypes: ['payg', 'subscription'],
    });
  });

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      [
        { Data: [{ BillingCycle: '202611', Currency: 'USD', TotalPricePostTaxFee: '1' }] },
        { Data: [{ BillingCycle: 'bad', Currency: 'CNY', TotalPricePostTaxFee: '1' }] },
        { Data: [{ BillingCycle: '202611', Currency: '', TotalPricePostTaxFee: '1' }] },
        { Data: [{ BillingCycle: '202611', Currency: 'CNY' }] },
        ...[null, '', 'invalid', '1.1234567890123'].map((amount) => ({
          Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: amount }],
        })),
        { Data: null },
        { Success: false, Data: [] },
        {},
      ].map((response) => ({ chargeType, response })),
    ),
  )(
    'does not treat failures, malformed rows, or another currency in the same month as empty $chargeType charges %#',
    async ({ chargeType, response }) => {
      const api = makeMockApiClient({
        flat: async (request) =>
          request.action === 'LoadHumanInfo'
            ? identity
            : request.params?.ChargeType === (chargeType === 'payg' ? 'postpaid' : 'prepaid')
              ? response
              : { Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '5' }] },
      });
      const result = await getBillingOverview(api, options);
      const row = result.cycles.find((item) => item.currency === 'CNY');
      expect(row?.[chargeType === 'payg' ? 'paygAmount' : 'subscriptionAmount']).toBeNull();
      expect(row).not.toHaveProperty('emptyChargeTypes');
    },
  );

  it('does not infer a failed authoritative total from confirmed empty charges', async () => {
    const api = makeMockApiClient({
      flat: async (request) => {
        if (request.action === 'LoadHumanInfo') return identity;
        if (request.params?.ChargeType === '') throw new Error('fetch failed');
        return {
          Data:
            request.params?.ChargeType === 'postpaid'
              ? [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '5' }]
              : [],
        };
      },
    });
    const result = await getBillingOverview(api, options);
    expect(result.cycles[0]).toMatchObject({
      paygAmount: '5.00',
      subscriptionAmount: null,
      totalAmount: null,
      emptyChargeTypes: ['subscription'],
    });
    expect(result.diagnostics).toEqual([expect.objectContaining({ errorCode: 'NETWORK_ERROR' })]);
  });

  it('missing required price in a returned row remains diagnostic', async () => {
    const api = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo'
          ? identity
          : {
              Data:
                request.params?.ChargeType === 'prepaid'
                  ? [{ BillingCycle: '202611', Currency: 'CNY' }]
                  : [],
            },
    });
    const result = await getBillingOverview(api, options);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ errorCode: 'INCOMPLETE_AMOUNT' }),
    ]);
  });

  it('queries all three scopes and associates months/currencies without inferring authoritative totals', async () => {
    const api = makeMockApiClient({
      flat: async (request) => {
        if (request.action === 'LoadHumanInfo') return identity;
        const scope = request.params?.ChargeType;
        expect(request.params).toMatchObject({
          StartBillingCycle: '202610',
          EndBillingCycle: '202611',
          Nbid: 'billing-test-identity',
        });
        if (scope === '')
          return {
            Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '9.9' }],
          };
        if (scope === 'postpaid')
          return {
            Data: [
              { BillingCycle: '202610', Currency: 'USD', TotalPricePostTaxFee: '0' },
              { BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '12.1' },
            ],
          };
        expect(scope).toBe('prepaid');
        return {
          Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '-2.2' }],
        };
      },
    });
    const result = await getBillingOverview(api, options);
    expect(api.callFlatApi).toHaveBeenCalledTimes(4);
    expect(result.cycles).toEqual([
      {
        billingMonth: '2026-11',
        currency: 'CNY',
        paygAmount: '12.10',
        subscriptionAmount: '-2.20',
        totalAmount: '9.90',
      },
      {
        billingMonth: '2026-10',
        currency: 'USD',
        paygAmount: '0.00',
        subscriptionAmount: null,
        totalAmount: null,
        emptyChargeTypes: ['subscription'],
      },
    ]);
    expect(
      new Set(api.callFlatApi.mock.calls.slice(1).map(([request]) => request.signal)).size,
    ).toBe(1);
  });

  it.each([
    {
      chargeType: 'payg',
      scope: 'postpaid',
      field: 'paygAmount',
      amount: '9007199254740993.123456789012',
    },
    { chargeType: 'subscription', scope: 'prepaid', field: 'subscriptionAmount', amount: '-2.20' },
  ] as const)(
    'only queries $chargeType and preserves its months, currencies and precision',
    async ({ chargeType, scope, field, amount }) => {
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return identity;
          if (request.params?.ChargeType !== scope) throw new Error('unselected scope called');
          expect(request.params).toMatchObject({
            StartBillingCycle: '202610',
            EndBillingCycle: '202611',
          });
          return {
            Data: [
              { BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: amount },
              { BillingCycle: '202610', Currency: 'USD', TotalPricePostTaxFee: '0' },
              { BillingCycle: '202610', Currency: 'CNY' },
            ],
          };
        },
      });
      const result = await getBillingOverview(api, { ...options, chargeType });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
      expect(result.period).toEqual({ from: options.from, to: options.to });
      expect(result.cycles).toEqual([
        {
          billingMonth: '2026-11',
          currency: 'CNY',
          paygAmount: null,
          subscriptionAmount: null,
          totalAmount: null,
          [field]: amount,
        },
        {
          billingMonth: '2026-10',
          currency: 'CNY',
          paygAmount: null,
          subscriptionAmount: null,
          totalAmount: null,
        },
        {
          billingMonth: '2026-10',
          currency: 'USD',
          paygAmount: null,
          subscriptionAmount: null,
          totalAmount: null,
          [field]: '0.00',
        },
      ]);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ errorCode: 'INCOMPLETE_AMOUNT' }),
      ]);
    },
  );

  it.each(['payg', 'subscription'] as const)(
    'selected %s failure cannot be masked by unrelated successful data',
    async (chargeType) => {
      const scope = chargeType === 'payg' ? 'postpaid' : 'prepaid';
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return identity;
          if (request.params?.ChargeType === scope) throw new Error('fetch failed');
          return {
            Data: [{ BillingCycle: '202611', Currency: 'USD', TotalPricePostTaxFee: '999' }],
          };
        },
      });
      await expect(getBillingOverview(api, { ...options, chargeType })).rejects.toMatchObject({
        exitCode: 3,
      });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['payg', 'subscription'] as const)(
    'selected %s OPENAPI_NO_DATA stays empty',
    async (chargeType) => {
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return identity;
          throw Object.assign(new Error('empty'), { code: 'OPENAPI_NO_DATA' });
        },
      });
      await expect(getBillingOverview(api, { ...options, chargeType })).resolves.toEqual({
        period: { from: options.from, to: options.to },
        cycles: [],
      });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      [[], 'OPENAPI_NO_DATA'].map((empty) => ({ chargeType, empty })),
    ),
  )(
    'selected $chargeType successful empty response remains truly empty ($empty)',
    async ({ chargeType, empty }) => {
      const api = makeMockApiClient({
        flat: async (request) =>
          request.action === 'LoadHumanInfo'
            ? identity
            : empty === 'OPENAPI_NO_DATA'
              ? { Code: empty }
              : { Data: empty },
      });
      await expect(getBillingOverview(api, { ...options, chargeType })).resolves.toEqual({
        period: { from: options.from, to: options.to },
        cycles: [],
      });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      [{ Success: false, Data: [] }, {}, { Data: null }].map((response) => ({
        chargeType,
        response,
      })),
    ),
  )(
    'selected $chargeType malformed response rejects rather than becoming empty ($response)',
    async ({ chargeType, response }) => {
      const api = makeMockApiClient({
        flat: async (request) => (request.action === 'LoadHumanInfo' ? identity : response),
      });
      await expect(getBillingOverview(api, { ...options, chargeType })).rejects.toMatchObject({
        code: 'BILLING_QUERY_FAILED',
        exitCode: 1,
      });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['payg', 'subscription'] as const)(
    'selected %s ignored transport signal still times out',
    async (chargeType) => {
      let notifyStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return identity;
          notifyStarted();
          return new Promise<never>(() => {});
        },
      });
      const assertion = expect(
        getBillingOverview(api, { ...options, chargeType }),
      ).rejects.toMatchObject({ exitCode: 3 });
      await started;
      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it('retains a partial result, reports failure and never fills missing amounts from another scope', async () => {
    const api = makeMockApiClient({
      flat: async (request) => {
        if (request.action === 'LoadHumanInfo') return identity;
        if (request.params?.ChargeType === '') throw new Error('fetch failed');
        return {
          Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '1.01' }],
        };
      },
    });
    const result = await getBillingOverview(api, options);
    expect(result.cycles[0].totalAmount).toBeNull();
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'NETWORK_ERROR' })]),
    );
  });

  it('rejects total failure and reports split mismatches without changing the backend total', async () => {
    const failed = makeMockApiClient({
      flat: async (request) => {
        if (request.action === 'LoadHumanInfo') return identity;
        throw new Error('fetch failed');
      },
    });
    await expect(getBillingOverview(failed, options)).rejects.toMatchObject({ exitCode: 3 });
    const api = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo'
          ? identity
          : {
              Data: [
                {
                  BillingCycle: '202611',
                  Currency: 'CNY',
                  TotalPricePostTaxFee: request.params?.ChargeType === '' ? '5' : '1',
                },
              ],
            },
    });
    const result = await getBillingOverview(api, options);
    expect(result.cycles[0].totalAmount).toBe('5.00');
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'SUMMARY_AMOUNT_MISMATCH' })]),
    );
  });

  it('treats empty arrays and OPENAPI_NO_DATA as empty cycles, never free months', async () => {
    const api = makeMockApiClient({
      flat: async (request) => {
        if (request.action === 'LoadHumanInfo') return identity;
        if (request.params?.ChargeType === '')
          throw Object.assign(new Error('empty'), { code: 'OPENAPI_NO_DATA' });
        return { Data: [] };
      },
    });
    expect((await getBillingOverview(api, options)).cycles).toEqual([]);
  });

  it.each([
    { change: { chargeType: 'ALL' }, message: '--charge-type must be all, payg or subscription.' },
    {
      change: { chargeType: 'ALL', from: 'bad', to: '2025-11' },
      message: '--charge-type must be all, payg or subscription.',
    },
    ...[
      { from: '2026-13' },
      { to: '2026-00' },
      { from: '' },
      { to: '2026-1' },
      { from: 'bad', to: '2025-11' },
    ].map((change) => ({ change, message: 'Months must be valid YYYY-MM values.' })),
    ...[
      { from: '2025-03' },
      { to: '2026-12' },
      { from: '2026-12' },
      { to: '2025-03' },
      { from: '2026-12', to: '2025-11' },
    ].map((change) => ({
      change,
      message: 'Billing periods must be from April 2025 through the current month.',
    })),
    { change: { from: '2026-11', to: '2026-10' }, message: '--from must not be later than --to.' },
    { change: { from: '2026-01', to: '2025-12' }, message: '--from must not be later than --to.' },
  ])('validates overview arguments before identity: $change', async ({ change, message }) => {
    const api = makeMockApiClient();
    await expect(
      getBillingOverview(api, { ...options, ...change } as BillingOverviewOptions),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      message,
      exitCode: 4,
    });
    expect(api.callFlatApi).not.toHaveBeenCalled();
  });
  it.each(['all', 'payg', 'subscription'] as const)(
    'accepts both inclusive window boundaries for %s',
    (chargeType) => {
      const valid = { ...options, from: '2025-04', to: '2026-11', chargeType };
      expect(validateBillingOverviewOptions(valid)).toEqual(valid);
      expect(validateBillingOverviewOptions({ ...valid, to: valid.from }).to).toBe(valid.from);
    },
  );
  it('includes the earliest allowed month and uses Shanghai at UTC month boundaries', () => {
    vi.setSystemTime(new Date('2026-10-31T16:00:00Z'));
    expect(validateBillingOverviewOptions({ ...options, from: '2025-12' }).from).toBe('2025-12');
  });
});

describe('total due and account balance', () => {
  it('sums only same-currency unpaid amounts with no public account ids or asOf', async () => {
    const api = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo'
          ? identity
          : {
              Data: {
                RepaymentInfoList: [
                  {
                    Currency: 'CNY',
                    CanWriteoffAmount: '9007199254740993.01',
                    FundAccountId: 'secret-account',
                    CanUseInnerAmount: '999',
                  },
                  { Currency: 'CNY', CanWriteoffAmount: '0.02' },
                  { Currency: 'USD', CanWriteoffAmount: '0' },
                  { Currency: 'JPY', CanWriteoffAmount: 'bad' },
                ],
              },
            },
    });
    const result = await getBillingTotalDue(api);
    expect(result.balances).toEqual([
      { currency: 'CNY', unpaidAmount: '9007199254740993.03' },
      { currency: 'USD', unpaidAmount: '0.00' },
      { currency: 'JPY', unpaidAmount: null },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/FundAccount|CanUse|asOf|secret-account/);
    expect(api.callFlatApi.mock.calls[1][0]).toMatchObject({
      action: 'QueryRepaymentInfo',
      params: { Nbid: 'billing-test-identity' },
    });
  });

  it('distinguishes empty repayment data from missing arrays', async () => {
    const api = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo' ? identity : { Data: { RepaymentInfoList: [] } },
    });
    expect(await getBillingTotalDue(api)).toEqual({ balances: [] });
    api.callFlatApi.mockImplementation(async (request) =>
      request.action === 'LoadHumanInfo' ? identity : { Data: { CanWriteoffAmount: 0 } },
    );
    await expect(getBillingTotalDue(api)).rejects.toMatchObject({ exitCode: 1 });
  });

  it.each(['error', 'response'])(
    'treats repayment OPENAPI_NO_DATA %s as an empty successful result',
    async (source) => {
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return identity;
          if (source === 'error')
            throw Object.assign(new Error('no data'), { code: 'OPENAPI_NO_DATA' });
          return { Code: 'OPENAPI_NO_DATA' };
        },
      });
      expect(await getBillingTotalDue(api)).toEqual({ balances: [] });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it('does not treat identity OPENAPI_NO_DATA as an empty repayment result', async () => {
    const error = Object.assign(new Error('identity unavailable'), { code: 'OPENAPI_NO_DATA' });
    const api = makeMockApiClient({
      flat: async () => {
        throw error;
      },
    });
    await expect(getBillingTotalDue(api)).rejects.toBe(error);
    expect(api.callFlatApi).toHaveBeenCalledOnce();
  });

  it.each(['AUTH_REQUIRED', 'NETWORK_ERROR', 'PROTOCOL_ERROR', 'INTERRUPTED', 'openapi_no_data'])(
    'does not swallow other repayment errors: %s',
    async (code) => {
      const error = Object.assign(new Error('query failed'), { code });
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return identity;
          throw error;
        },
      });
      await expect(getBillingTotalDue(api)).rejects.toBe(error);
    },
  );

  it.each([
    null,
    {},
    { Data: { RepaymentInfoList: null } },
    { Data: { RepaymentInfoList: {} } },
    { Success: false, Code: 'OPENAPI_NO_DATA' },
    { failed: true, Code: 'OPENAPI_NO_DATA' },
    { failed: true, Code: '200', Data: { RepaymentInfoList: [] } },
    { Code: 'ServiceUnavailable', Data: { RepaymentInfoList: [] } },
  ])(
    'does not turn malformed or unsuccessful repayment responses into empty success %#',
    async (response) => {
      const api = makeMockApiClient({
        flat: async (request) => (request.action === 'LoadHumanInfo' ? identity : response),
      });
      await expect(getBillingTotalDue(api)).rejects.toMatchObject({
        code: 'PROTOCOL_ERROR',
        exitCode: 1,
      });
    },
  );

  it.each(['cancel', 'deadline'])(
    'preserves %s when the repayment transport reports no data on abort',
    async (stop) => {
      const controller = new AbortController();
      let notifyStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo') return identity;
          return new Promise<never>((_, reject) => {
            request.signal?.addEventListener(
              'abort',
              () => reject(Object.assign(new Error('no data'), { code: 'OPENAPI_NO_DATA' })),
              { once: true },
            );
            notifyStarted();
          });
        },
      });
      const check = expect(getBillingTotalDue(api, controller.signal)).rejects.toMatchObject({
        code: stop === 'cancel' ? 'INTERRUPTED' : 'NETWORK_ERROR',
        exitCode: stop === 'cancel' ? 130 : 3,
      });
      await started;
      if (stop === 'cancel') controller.abort();
      else await vi.advanceTimersByTimeAsync(30_000);
      await check;
    },
  );

  it('projects the new top-level balance, fixed CreditAmount, positive refunds and real snapshot', async () => {
    const api = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo'
          ? identity
          : {
              AvailableAmount: '-10.125',
              Currency: 'CNY',
              TotalCashAmount: '9007199254740993.01',
              CreditAmount: '1.23',
              CreditLimitAmount: '999999',
              CreditRefundAmount: '700',
              CurrentUnclearAmount: '0',
              HistoryUnclearAmount: '8241.8',
              UnclearedAmount: '8241.8',
              TimeStamp: '1793674800000',
              FundAccountId: 'private-id',
            },
    });
    const result = await getAccountBalance(api);
    expect(result).toMatchObject({
      availableAmount: '-10.125',
      currency: 'CNY',
      cashAmount: '9007199254740993.01',
      creditAmount: '1.23',
      refundLedgerAmount: '700.00',
      currentMonthUnclearedAmount: '0.00',
      historyUnclearedAmount: '8241.80',
      asOf: new Date(1793674800000).toISOString(),
    });
    expect(Object.keys(result).filter((key) => key !== 'diagnostics')).toHaveLength(9);
    expect(result.extendAccountBookList).toBeNull();
    expect(result).not.toHaveProperty('diagnostics');
    expect(JSON.stringify(result)).not.toMatch(/CreditLimitAmount|private-id/);
    expect(api.callFlatApi.mock.calls[1][0]).toMatchObject({
      action: 'GetBillingAccountAvailableAmount',
      params: { Nbid: 'billing-test-identity' },
    });
  });

  it('does not fallback missing credit or timestamp to another field or local time', async () => {
    const api = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo'
          ? identity
          : { AvailableAmount: '0', Currency: 'CNY', CreditLimitAmount: '999' },
    });
    const result = await getAccountBalance(api);
    expect(result.availableAmount).toBe('0.00');
    expect(result.creditAmount).toBeNull();
    expect(result.asOf).toBeNull();
    for (const response of [
      { Data: { AvailableAmount: '5' } },
      { AvailableAmount: '0', Currency: 'CNY', Code: 'ServiceUnavailable' },
      { AvailableAmount: '0', Currency: 'CNY', Code: '200', failed: true },
    ]) {
      api.callFlatApi.mockImplementation(async ({ action }) =>
        action === 'LoadHumanInfo' ? identity : response,
      );
      await expect(getAccountBalance(api)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    }
  });

  it.each([undefined, null, '', ' '])(
    'normal absent snapshot %j is null without diagnostics',
    async (TimeStamp) => {
      const api = makeMockApiClient({
        flat: async (request) =>
          request.action === 'LoadHumanInfo'
            ? identity
            : {
                AvailableAmount: '1',
                Currency: 'CNY',
                TotalCashAmount: '1',
                CreditAmount: '0',
                CreditRefundAmount: '0',
                CurrentUnclearAmount: '0',
                HistoryUnclearAmount: '0',
                UnclearedAmount: '0',
                TimeStamp,
              },
      });
      const result = await getAccountBalance(api);
      expect(result.asOf).toBeNull();
      expect(result.availableAmount).toBe('1.00');
      expect(result).not.toHaveProperty('diagnostics');
    },
  );

  it.each(['bad', false, -1, Infinity, '8640000000000001'])(
    'malformed provided snapshot %j still has diagnostics',
    async (TimeStamp) => {
      const api = makeMockApiClient({
        flat: async (request) =>
          request.action === 'LoadHumanInfo'
            ? identity
            : {
                AvailableAmount: '0',
                Currency: 'CNY',
                TotalCashAmount: '0',
                CreditAmount: '0',
                CreditRefundAmount: '0',
                CurrentUnclearAmount: '0',
                HistoryUnclearAmount: '0',
                UnclearedAmount: '0',
                TimeStamp,
              },
      });
      const result = await getAccountBalance(api);
      expect(result.asOf).toBeNull();
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ errorCode: 'INCOMPLETE_SNAPSHOT' }),
      ]);
    },
  );
});

describe('Safe projection of extended balance ledgers', () => {
  const base = {
    AvailableAmount: '123.000000000001',
    Currency: 'CNY',
    TotalCashAmount: '1',
    CreditAmount: '0',
    CreditRefundAmount: '0',
    CurrentUnclearAmount: '0',
    HistoryUnclearAmount: '0',
    UnclearedAmount: '0',
  };
  it('preserves exact amounts, duplicate names and order without mutating input, recalculating the total or leaking extra fields', async () => {
    const books = Object.freeze([
      Object.freeze({
        BookItemName: '扩展账本',
        Amount: '9007199254740993.000000000001',
        token: 'hidden',
      }),
      Object.freeze({ BookItemName: '扩展账本', Amount: '0' }),
      Object.freeze({ BookItemName: '负值', Amount: '-1.23' }),
      Object.freeze({ BookItemName: '未知', Amount: null }),
      Object.freeze({ Amount: '1.23' }),
    ]);
    const raw = Object.freeze({ ...base, ExtendAccountBookList: books, raw: 'private' });
    const api = makeMockApiClient({
      flat: async ({ action }) => (action === 'LoadHumanInfo' ? identity : raw),
    });
    const result = await getAccountBalance(api);
    expect(result.availableAmount).toBe(base.AvailableAmount);
    expect(result.extendAccountBookList).toEqual([
      { bookItemName: '扩展账本', amount: '9007199254740993.000000000001' },
      { bookItemName: '扩展账本', amount: '0.00' },
      { bookItemName: '负值', amount: '-1.23' },
      { bookItemName: '未知', amount: null },
      { bookItemName: null, amount: '1.23' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/hidden|private|token|BookItemName/);
    expect(books[0].Amount).toBe('9007199254740993.000000000001');
  });
  it.each([undefined, null, [], {}, 'bad'])(
    'distinguishes omitted or null ledgers from empty and invalid ledgers %j',
    async (books) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo' ? identity : { ...base, ExtendAccountBookList: books },
      });
      const result = await getAccountBalance(api);
      expect(result.extendAccountBookList).toEqual(Array.isArray(books) ? [] : null);
      expect(result.availableAmount).toBe(base.AvailableAmount);
      if (books != null && !Array.isArray(books))
        expect(result.diagnostics).toEqual([
          expect.objectContaining({ errorCode: 'INCOMPLETE_ACCOUNT_BOOKS' }),
        ]);
      else expect(result.diagnostics).toBeUndefined();
    },
  );
  it.each([{}, true, '', 'NaN', 'Infinity', '1.2.3'])(
    'keeps invalid ledger amount %j unknown and drops scalar entries with diagnostics',
    async (amount) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? identity
            : { ...base, ExtendAccountBookList: [false, { BookItemName: 42, Amount: amount }] },
      });
      const result = await getAccountBalance(api);
      expect(result.extendAccountBookList).toEqual([{ bookItemName: null, amount: null }]);
      expect(result.availableAmount).toBe(base.AvailableAmount);
      expect(
        result.diagnostics?.every((item) => item.errorCode === 'INCOMPLETE_ACCOUNT_BOOKS'),
      ).toBe(true);
    },
  );
});

describe('shared billing deadline and precision', () => {
  it('keeps valid decimal strings above Number range exact instead of dropping them during arithmetic', () => {
    const huge = '1' + '0'.repeat(309);
    expect(sumQueryAmounts([huge, '0.01'])).toBe(`${huge}.01`);
    expect(subtractQueryAmounts(`${huge}.01`, huge)).toBe('0.01');
  });
  it.each([
    ['0', '0.00'],
    ['-0.0', '0.00'],
    ['-0.01', '-0.01'],
    ['9007199254740993.010', '9007199254740993.01'],
    [1e-12, '0.000000000001'],
    [1e-13, null],
    ['1.0000000000001', null],
    [NaN, null],
    [Infinity, null],
    ['1e3', null],
    ['', null],
    [true, null],
  ])('strict amount %s becomes %s', (input, expected) => {
    expect(strictAmount(input)).toBe(expected);
  });

  it('rejects missing billing identity before any business request', async () => {
    const api = makeMockApiClient({ flat: async () => ({ Success: true }) });
    await expect(getBillingTotalDue(api)).rejects.toMatchObject({ exitCode: 2 });
    expect(api.callFlatApi).toHaveBeenCalledTimes(1);
  });

  it('bounds requests and keeps a failed required query stopped', async () => {
    const ctx = new BillingQueryContext();
    const request = vi.fn(async () => 'complete');
    try {
      for (let i = 0; i < 200; i++) await ctx.run(request);
      await expect(ctx.run(request)).rejects.toMatchObject({
        code: 'PROTOCOL_ERROR',
        exitCode: 1,
      });
      expect(request).toHaveBeenCalledTimes(200);
      expect(ctx.signal.aborted).toBe(true);
      expect(() => ctx.consumeRecords(1)).toThrow('200 request budget');
    } finally {
      ctx.close();
    }
  });

  it('bounds records independently instead of silently ending a scan', () => {
    const ctx = new BillingQueryContext();
    try {
      ctx.consumeRecords(20_000);
      expect(ctx.budget.records).toBe(20_000);
      expect(() => ctx.consumeRecords(1)).toThrow('20,000 record budget');
      expect(ctx.budget.records).toBe(20_000);
      expect(ctx.signal.aborted).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it('enforces concurrency four, including queued requests', async () => {
    const ctx = new BillingQueryContext();
    let active = 0;
    let max = 0;
    const tasks = Array.from({ length: 10 }, () =>
      ctx.run(async () => {
        active += 1;
        max = Math.max(max, active);
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
        active -= 1;
      }),
    );
    await vi.runAllTimersAsync();
    await Promise.all(tasks);
    expect(max).toBe(4);
    ctx.close();
  });

  it('cancels an ignored signal and ignores a late identity response', async () => {
    const external = new AbortController();
    const ctx = new BillingQueryContext(external.signal);
    let resolve!: (value: unknown) => void;
    const api = makeMockApiClient({
      flat: () =>
        new Promise((done) => {
          resolve = done;
        }),
    });
    const pending = loadBillingNbid(api, ctx);
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    await Promise.resolve();
    await Promise.resolve();
    external.abort();
    await assertion;
    resolve(identity);
    await expect(ctx.run(async () => 1)).rejects.toMatchObject({ exitCode: 130 });
    ctx.close();
  });

  it('times out a transport that ignores AbortSignal within the single deadline', async () => {
    const ctx = new BillingQueryContext();
    const pending = ctx.run(() => new Promise(() => {}));
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    expect(ctx.signal.aborted).toBe(true);
    ctx.close();
  });
});
