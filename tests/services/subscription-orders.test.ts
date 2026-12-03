import { afterEach, describe, expect, it, vi } from 'vitest';
import { querySubscriptionOrders } from '../../src/services/subscription-orders.js';
import { BillingQueryContext } from '../../src/services/billing-query.js';
import { makeMockApiClient } from '../helpers/service-mocks.js';
import type { CallFlatApiOptions } from '../../src/api/api-client.js';
import { CliError } from '../../src/utils/errors.js';
import { GatewayBusinessError } from '../../src/api/request-adapter.js';
import {
  buildSubscriptionOrdersViewModel,
  formatSubscriptionOrdersJson,
} from '../../src/view-models/subscription/orders.js';

const identity = { Success: true, Data: { SellerInfoDto: { Nbid: 'NB-1' } } };
const row = (overrides: Record<string, unknown> = {}) => ({
  OrderId: 'O-1',
  OrderType: 'BUY',
  CommodityCode: 'sfm_tokenplanteams_dp_cn',
  CommodityName: 'Token Plan',
  GmtCreate: '2026-11-02T12:00:39Z',
  GmtPay: '2026-11-02T12:01:00Z',
  OrderStatus: 'PAID',
  OriginalAmount: '100.123456789012',
  StandPrice: '200',
  PayAmount: '91.23',
  DiscountAmount: '1.00',
  CouponAmount: '2.00',
  TradeAmount: '97.123456789012',
  SettTaxAmount: '0.000000000001',
  Currency: 'CNY',
  SettCurrency: 'CNY',
  ...overrides,
});
const list = (rows: unknown[], total = rows.length) => ({ Data: rows, TotalCount: total });
const detail = (overrides: Record<string, unknown> = {}) => ({
  OrderId: 'O-1',
  FeaturesMap: { TOKEN_PLAN_PRICE_CYCLE: 'MONTH' },
  ...overrides,
});
const options = { page: 1, pageSize: 20 };

afterEach(() => vi.useRealTimers());

describe('O01 verified query', () => {
  it.each([
    { status: 'UNPAID', time: '2026-11-02T20:01:00+08:00', paidAt: null, display: '—' },
    { status: 'UNPAID', time: 1793620860000, paidAt: null, display: '—' },
    {
      status: 'PAID',
      time: '2026-11-02T20:01:00+08:00',
      paidAt: '2026-11-02T12:01:00.000Z',
      display: '2026-11-02 20:01:00',
    },
    {
      status: 'PAID',
      time: 1793620860000,
      paidAt: '2026-11-02T12:01:00.000Z',
      display: '2026-11-02 20:01:00',
    },
    { status: 'PAID', time: undefined, paidAt: null, display: '—' },
    { status: 'PAID', time: null, paidAt: null, display: '—' },
    { status: 'PAID', time: '', paidAt: null, display: '—' },
    { status: 'PAID', time: '  ', paidAt: null, display: '—' },
    { status: 'PAID', time: '2026-11-02 20:01:00', paidAt: null, display: '—' },
    {
      status: 'CANCELED',
      time: '2026-11-02T20:01:00+08:00',
      paidAt: '2026-11-02T12:01:00.000Z',
      display: '2026-11-02 20:01:00',
    },
    {
      status: 'FUTURE_STATUS',
      time: '2026-11-02T20:01:00+08:00',
      paidAt: '2026-11-02T12:01:00.000Z',
      display: '2026-11-02 20:01:00',
    },
  ])(
    'keeps payment time semantics for $status with $time',
    async ({ status, time, paidAt, display }) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return identity;
          if (action === 'QueryOrderList')
            return list([row({ OrderStatus: status, GmtPay: time })]);
          return { Data: detail() };
        },
      });
      const result = await querySubscriptionOrders(api, options);
      expect(result.orders[0]).toMatchObject({
        status,
        paidAt,
        createdAt: '2026-11-02T12:00:39.000Z',
        orderTime: '2026-11-02T12:00:39Z',
      });
      expect(formatSubscriptionOrdersJson(result)).toHaveProperty('orders.0.paidAt', paidAt);
      expect(buildSubscriptionOrdersViewModel(result).rows[0].paidAtDisplay).toBe(display);
    },
  );

  it('keeps the legacy payment-time fallback even when unpaid payment time is suppressed', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? identity
          : action === 'QueryOrderList'
            ? list([row({ GmtCreate: undefined, OrderStatus: undefined, Status: 'UNPAID' })])
            : { Data: detail() },
    });
    const result = await querySubscriptionOrders(api, options);
    expect(result.orders[0]).toMatchObject({
      paymentStatus: 'unpaid',
      paidAt: null,
      createdAt: null,
      orderTime: '2026-11-02T12:01:00Z',
    });
    expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
      'orders.0.orderTime',
      '2026-11-02T12:01:00Z',
    );
    expect(buildSubscriptionOrdersViewModel(result).rows[0].paidAtDisplay).toBe('—');
  });

  it.each(['gateway error', 'Code envelope', 'code envelope'])(
    'maps only the explicit InvalidOrderId %s to a sanitized argument error',
    async (shape) => {
      const backendMessage =
        'The parameter OrderId in the request is invalid. Mock backend diagnostic.';
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo') return identity;
          if (shape === 'gateway error')
            throw new GatewayBusinessError('InvalidOrderId', backendMessage);
          return shape === 'Code envelope'
            ? { Success: false, Code: 'InvalidOrderId', Message: backendMessage }
            : { success: false, code: 'InvalidOrderId', message: backendMessage };
        },
      });
      const failure = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'demo-order-001',
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
        message: expect.stringMatching(/(?:OrderId|--order-id|订单号)/),
      });
      expect(failure).toHaveProperty(
        'message',
        expect.not.stringContaining('Mock backend diagnostic'),
      );
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'QueryOrderList',
      ]);
    },
  );

  it('does not classify an unknown gateway business code by its order-ID error text', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'LoadHumanInfo') return identity;
        throw new GatewayBusinessError(
          'MockBusinessFailure',
          'The parameter OrderId in the request is invalid.',
        );
      },
    });
    await expect(
      querySubscriptionOrders(api, { ...options, orderId: 'demo-order-001' }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', exitCode: 1 });
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it.each(['Code', 'code'])(
    'preserves the protocol-error classification of another failed %s envelope',
    async (field) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? identity
            : { Success: false, [field]: 'MockBusinessFailure', Message: 'InvalidOrderId' },
      });
      await expect(
        querySubscriptionOrders(api, { ...options, orderId: 'demo-order-001' }),
      ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it('does not infer InvalidOrderId from a failed envelope that has no business code', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? identity
          : {
              Success: false,
              Message: 'InvalidOrderId: The parameter OrderId in the request is invalid.',
            },
    });
    await expect(
      querySubscriptionOrders(api, { ...options, orderId: 'demo-order-001' }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it.each([
    { code: 'AUTH_REQUIRED', exitCode: 2 },
    { code: 'NETWORK_ERROR', exitCode: 3 },
    { code: 'SERVER_ERROR', exitCode: 6 },
  ] as const)('keeps $code classification for order queries', async ({ code, exitCode }) => {
    const error = new CliError({ code, message: 'Mock order query failure', exitCode });
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'LoadHumanInfo') return identity;
        throw error;
      },
    });
    await expect(
      querySubscriptionOrders(api, { ...options, orderId: 'demo-order-001' }),
    ).rejects.toMatchObject({ code, exitCode });
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    'accepts a successful exact-ID miss without TotalCount (detail=%s)',
    async (showDetail) => {
      const api = makeMockApiClient({
        flat: async (call) => {
          if (call.action === 'LoadHumanInfo') return identity;
          if (call.action !== 'QueryOrderList') throw new Error('Unexpected detail query');
          expect(call.params?.OrderId).toBe('missing-order');
          return { Success: true, Code: '200', Data: [] };
        },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'missing-order',
        detail: showDetail,
      });
      expect(result).toEqual({
        orders: [],
        pagination: { page: 1, pageSize: 20, total: 0, totalCount: 0, hasMore: false },
      });
      expect(formatSubscriptionOrdersJson(result).diagnostics).toEqual([]);
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { exact: false, payload: { Success: true, Data: [] } },
    { exact: true, payload: { Data: [] } },
    { exact: true, payload: { Success: false, Data: [] } },
    { exact: true, payload: { Success: true, Code: '500', Data: [] } },
    { exact: true, payload: { Success: true } },
    { exact: true, payload: { Success: true, Data: null } },
    { exact: true, payload: { Success: true, Data: [row()] } },
    { exact: true, payload: { Success: true, Data: [], TotalCount: null } },
    { exact: true, payload: { Success: true, Data: [], TotalCount: '0' } },
    { exact: true, payload: { Success: true, Data: [], TotalCount: -1 } },
  ])(
    'does not hide failures, missing data arrays, or invalid totals when handling exact-ID misses %#',
    async ({ exact, payload }) => {
      const api = makeMockApiClient({
        flat: async (call) => (call.action === 'LoadHumanInfo' ? identity : payload),
      });
      await expect(
        querySubscriptionOrders(api, {
          ...options,
          ...(exact ? { orderId: 'missing-order' } : {}),
        }),
      ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each([true, 'true', 1, 'false', '0', {}, [], false, '', 0, null, undefined])(
    'uses frontend truthiness for the list price-hiding flag %#',
    async (flag) => {
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : list([
                row({
                  CommodityCode: 'sfm_tokenplanteamsaddon_dp_cn',
                  NeedHidePriceAndButton: flag,
                }),
              ]),
      });
      const result = await querySubscriptionOrders(api, options);
      const hidden = Boolean(flag);
      expect(result.orders[0]).toMatchObject({
        priceHidden: hidden,
        amount: hidden ? '****' : '91.23',
        listPrice: hidden ? null : '100.123456789012',
        payableAmount: hidden ? null : '97.123456789011',
      });
      if (hidden)
        expect(JSON.stringify(formatSubscriptionOrdersJson(result))).not.toMatch(
          /100\.123|97\.123|91\.23/,
        );
    },
  );
  it.each(
    [undefined, null, '', '  '].flatMap((missing) =>
      [false, true].map((nested) => ({ missing, nested })),
    ),
  )(
    'allows omitted masked amounts and settlement currency without diagnostics %#',
    async ({ missing, nested }) => {
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : list([
                row({
                  CommodityCode: 'sfm_tokenplanteamsaddon_dp_cn',
                  ...(nested
                    ? { OrderLines: [{ NeedHidePriceAndButton: true }] }
                    : { NeedHidePriceAndButton: true }),
                  OriginalAmount: missing,
                  DiscountAmount: missing,
                  CouponAmount: missing,
                  TradeAmount: missing,
                  SettTaxAmount: missing,
                  SettCurrency: missing,
                }),
              ]),
      });
      const result = await querySubscriptionOrders(api, options);
      expect(result.orders[0]).toMatchObject({
        priceHidden: true,
        amount: '****',
        listPrice: null,
        discountAmount: null,
        couponAmount: null,
        payableAmount: null,
        paymentCurrency: null,
      });
      expect(result.diagnostics ?? []).toEqual([]);
      expect(formatSubscriptionOrdersJson(result).diagnostics).toEqual([]);
      expect(buildSubscriptionOrdersViewModel(result).diagnosticNote).toBeNull();
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { NeedHidePriceAndButton: true, OriginalAmount: 'bad' },
    { NeedHidePriceAndButton: true, SettCurrency: 'invalid' },
    { OriginalAmount: undefined },
    { SettCurrency: null },
  ])(
    'reports invalid supplied values even with hidden pricing and validates required public price fields %j',
    async (fields) => {
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : list([row({ CommodityCode: 'sfm_tokenplanteamsaddon_dp_cn', ...fields })]),
      });
      const result = await querySubscriptionOrders(api, options);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ errorCode: 'INCOMPLETE_FIELDS' }),
      ]);
    },
  );

  it.each([false, true].flatMap((json) => [false, true].map((array) => ({ json, array }))))(
    'preserves actual specification names and quantities without fetching detail for a complete list %#',
    async ({ json, array }) => {
      for (const personal of [false, true]) {
        const group = personal
          ? { subscription_type: [{ code: 'subscription_type', name: 'Pro Plan', value: 'pro' }] }
          : {
              subscription_spec: [
                { code: 'plan_type', name: 'Standard', value: 'standard' },
                { code: 'seat_num', value: '4' },
              ],
            };
        const spec = array ? [group] : group;
        const api = makeMockApiClient({
          flat: async (call) => {
            if (call.action === 'LoadHumanInfo') return identity;
            if (call.action !== 'QueryOrderList') throw new Error('Unexpected detail query');
            return list([
              row({
                CommodityCode: personal
                  ? 'sfm_tokenplanpersonal_dp_cn'
                  : 'sfm_tokenplanteams_dp_cn',
                FeaturesMap: {
                  TOKEN_PLAN_PRICE_CYCLE: 'MONTH',
                  TOKEN_PLAN_SUBSCRIPTION_SPEC: json ? JSON.stringify(spec) : spec,
                },
              }),
            ]);
          },
        });
        const result = await querySubscriptionOrders(api, options);
        const name = personal ? 'Pro Plan' : 'Standard ×4';
        expect(result.orders[0].planOrSeatName).toBe(name);
        expect(buildSubscriptionOrdersViewModel(result).rows[0].planOrSeatName).toBe(name);
        expect(formatSubscriptionOrdersJson(result).orders).toEqual(
          expect.arrayContaining([expect.objectContaining({ planOrSeatName: name })]),
        );
        expect(api.callFlatApi).toHaveBeenCalledTimes(2);
        expect(result.diagnostics ?? []).toEqual([]);
      }
    },
  );

  it.each(
    ['BUY', 'REFUND'].flatMap((orderType) => [false, true].map((array) => ({ orderType, array }))),
  )(
    'matches order row maps or arrays and component Properties to instances by stable code %#',
    async ({ orderType, array }) => {
      const spec = [
        {
          subscription_spec: [
            { code: 'plan_type', name: 'Standard', value: 'standard' },
            { code: 'seat_num', value: '4' },
          ],
        },
        {
          subscription_spec: [
            { code: 'plan_type', name: 'Pro', value: 'pro' },
            { code: 'seat_num', value: '2' },
          ],
        },
      ];
      const components = (value: string) => [
        { ComponentCode: 'unrelated', Properties: [{ Code: 'plan_type', Value: 'wrong' }] },
        { ComponentCode: 'plan_type', Properties: [] },
        {
          ComponentCode: 'subscription_spec',
          Properties: [{ Code: 'plan_type', Name: '本地名称', Value: value }],
        },
      ];
      const api = makeMockApiClient({
        flat: async (call) => {
          if (call.action === 'LoadHumanInfo') return identity;
          if (call.action === 'QueryOrderList')
            return list([
              row({
                OrderType: orderType,
                Uid: 17,
                FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
              }),
            ]);
          const lines = {
            first: {
              InstanceId: 'S-1',
              InstanceIds: ['S-1'],
              InstanceComponents: components('STANDARD'),
            },
            second: {
              ProductPurchases: [{ InstanceId: 'P-1', InstanceComponents: components('pro') }],
            },
          };
          const result = detail({
            FeaturesMap: { TOKEN_PLAN_PRICE_CYCLE: 'MONTH', TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
            OrderLines: array ? Object.values(lines) : lines,
          });
          return orderType === 'REFUND' ? result : { Data: result };
        },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      expect(result.orders[0].detail?.instanceIds).toEqual(['S-1', 'P-1']);
      expect(result.orders[0].detail?.seatEntries?.map((entry) => entry.instanceIds)).toEqual([
        ['S-1'],
        ['P-1'],
      ]);
      expect(result.orders[0].detail?.seatEntries?.map((entry) => entry.quantity)).toEqual(
        orderType === 'REFUND' ? [1, 1] : [4, 2],
      );
      expect(result.orders[0].planOrSeatName).toBe(
        orderType === 'REFUND' ? 'Standard ×1, Pro ×1' : 'Standard ×4, Pro ×2',
      );
    },
  );

  it.each(
    ['array', 'mapping'].flatMap((shape) =>
      ['typed', 'untyped', 'mismatch', 'missing', 'incomplete'].map((association) => ({
        shape,
        association,
      })),
    ),
  )(
    'deduplicates instances across same-type refund groups and keeps unknown associations unknown: $shape/$association',
    async ({ shape, association }) => {
      const spec = ['4', '2'].map((count, index) => ({
        subscription_spec: [
          { code: 'plan_type', name: 'Pro', value: index === 0 ? 'pro' : 'PRO' },
          { code: 'seat_num', value: association === 'incomplete' && index === 1 ? 'bad' : count },
        ],
      }));
      const refundRow = row({
        OrderType: 'REFUND',
        Uid: 17,
        OriginalAmount: '2',
        PayAmount: '-2',
        DiscountAmount: '0',
        CouponAmount: '0',
        TradeAmount: '-2',
        SettTaxAmount: '0',
        FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
      });
      const lines = ['mock-seat-a', 'mock-seat-b'].map((id) => ({
        ...(association === 'missing' ? {} : { InstanceId: id, InstanceIds: [id, 'mock-seat-a'] }),
        ...(association === 'typed'
          ? { plan_type: 'pro' }
          : association === 'mismatch'
            ? { plan_type: 'standard' }
            : {}),
      }));
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([refundRow])
              : {
                  ...refundRow,
                  OrderLines:
                    shape === 'array'
                      ? lines
                      : Object.fromEntries(lines.map((line, index) => [String(index), line])),
                },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      const known = ['typed', 'untyped'].includes(association);
      const entries = [
        {
          seatType: 'pro',
          seatName: 'Pro',
          quantity: known ? 2 : null,
          instanceIds: known ? ['mock-seat-a', 'mock-seat-b'] : null,
        },
      ];
      expect(result.orders[0].detail?.seatEntries).toEqual(entries);
      expect(formatSubscriptionOrdersJson(result)).toHaveProperty('orders.0.seatEntries', entries);
      expect(result.orders[0].planOrSeatName).toBe(known ? 'Pro ×2' : 'Pro');
      expect(buildSubscriptionOrdersViewModel(result).rows[0].planOrSeatName).toBe(
        known ? 'Pro ×2' : 'Pro',
      );
      expect(result.orders[0].payableAmount).toBe('-2.00');
      if (!known)
        expect(result.diagnostics).toContainEqual(
          expect.objectContaining({ errorCode: 'INCOMPLETE_FIELDS' }),
        );
    },
  );

  it.each([undefined, 'bad', '-1', '1.5'])(
    'does not default unknown or invalid actual quantities to one: %s',
    async (count) => {
      const spec = [
        {
          subscription_spec: [
            { code: 'plan_type', name: 'Standard', value: 'standard' },
            { code: 'seat_num', value: count },
          ],
        },
      ];
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([row()])
              : { Data: detail({ FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec } }) },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      expect(result.orders[0].planOrSeatName).toBe('Standard');
      expect(result.orders[0].detail?.seatEntries?.[0].quantity).toBeNull();
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([expect.objectContaining({ errorCode: 'INCOMPLETE_FIELDS' })]),
      );
    },
  );

  it('does not use a property code as the seat type when plan_type lacks a stable value', async () => {
    const spec = [
      {
        subscription_spec: [
          { code: 'plan_type', name: 'Standard' },
          { code: 'seat_num', value: '4' },
        ],
      },
    ];
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([row()])
            : { Data: detail({ FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec } }) },
    });
    const result = await querySubscriptionOrders(api, { ...options, orderId: 'O-1', detail: true });
    expect(result.orders[0].planOrSeatName).toBeNull();
    expect(result.orders[0].detail?.seatEntries).toBeNull();
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ errorCode: 'INCOMPLETE_FIELDS' })]),
    );
  });

  it.each(
    [false, true].flatMap((array) =>
      ['standard', 'pro'].flatMap((instanceType) =>
        [undefined, 'outer-instance'].map((outerId) => ({ array, instanceType, outerId })),
      ),
    ),
  )(
    'keeps partially associated mixed-type refund quantities unknown without inheriting specifications from top-level instances %#',
    async ({ array, instanceType, outerId }) => {
      const spec = [
        {
          subscription_spec: [
            { code: 'plan_type', name: 'Standard', value: 'standard' },
            { code: 'seat_num', value: '4' },
          ],
        },
      ];
      const lines = [
        { InstanceId: 'typed-seat', plan_type: instanceType },
        { InstanceId: 'untyped-seat' },
      ];
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([row({ OrderType: 'REFUND', Uid: 17 })])
              : detail({
                  ...(outerId ? { InstanceId: outerId } : {}),
                  FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
                  OrderLines: array ? lines : { first: lines[0], second: lines[1] },
                }),
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      const matches = instanceType === 'standard';
      const entry = {
        seatType: 'standard',
        seatName: 'Standard',
        quantity: null,
        instanceIds: matches ? ['typed-seat'] : null,
      };
      expect(result.orders[0].detail?.instanceIds).toEqual([
        ...(outerId ? [outerId] : []),
        'typed-seat',
        'untyped-seat',
      ]);
      expect(result.orders[0].detail?.seatEntries).toEqual([entry]);
      const json = formatSubscriptionOrdersJson(result);
      expect(json).toHaveProperty('orders.0.seatEntries', [entry]);
      expect(json.diagnostics).toContainEqual(
        expect.objectContaining({ api: 'QueryRefundOrderDetail', errorCode: 'INCOMPLETE_FIELDS' }),
      );
      expect(result.orders[0].planOrSeatName).toBe('Standard');
      const view = buildSubscriptionOrdersViewModel(result);
      expect(view.rows[0].planOrSeatName).toBe('Standard');
      expect(view.diagnosticNote).not.toBeNull();
    },
  );

  it.each(['array', 'mapping'])(
    'limits possible quantities for untyped multi-spec refund instances without counting duplicates: %s',
    async (shape) => {
      const spec = ['standard', 'pro'].map((type) => ({
        subscription_spec: [
          { code: 'plan_type', name: type, value: type },
          { code: 'seat_num', value: '4' },
        ],
      }));
      for (const untypedId of ['typed-standard', 'untyped-seat']) {
        const lines = [
          { InstanceId: 'typed-standard', plan_type: 'standard' },
          { InstanceId: 'typed-pro', plan_type: 'pro' },
          { InstanceId: untypedId },
        ];
        const api = makeMockApiClient({
          flat: async (call) =>
            call.action === 'LoadHumanInfo'
              ? identity
              : call.action === 'QueryOrderList'
                ? list([row({ OrderType: 'REFUND', Uid: 17 })])
                : detail({
                    FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
                    OrderLines:
                      shape === 'array'
                        ? lines
                        : Object.fromEntries(lines.map((line, index) => [String(index), line])),
                  }),
        });
        const result = await querySubscriptionOrders(api, {
          ...options,
          orderId: 'O-1',
          detail: true,
        });
        const partial = untypedId === 'untyped-seat';
        const allIds = partial
          ? ['typed-standard', 'typed-pro', 'untyped-seat']
          : ['typed-standard', 'typed-pro'];
        expect(result.orders[0].detail?.instanceIds).toEqual(allIds);
        expect(formatSubscriptionOrdersJson(result)).toHaveProperty('orders.0.instanceIds', allIds);
        const view = buildSubscriptionOrdersViewModel(result).rows[0];
        expect(view.planOrSeatNameDisplay).toBe(partial ? 'standard, pro' : 'standard ×1, pro ×1');
        expect(view.detailFields).toContainEqual({
          label: '席位 1',
          value: partial ? 'standard' : 'standard ×1',
        });
        expect(view.detailFields).toContainEqual({
          label: '席位 2',
          value: partial ? 'pro' : 'pro ×1',
        });
        if (partial)
          expect(view.detailFields).toContainEqual({ label: '关联实例 ID', value: 'untyped-seat' });
        const entries = ['standard', 'pro'].map((type) => ({
          seatType: type,
          seatName: type,
          quantity: partial ? null : 1,
          instanceIds: [`typed-${type}`],
        }));
        expect(result.orders[0].detail?.seatEntries).toEqual(entries);
        expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
          'orders.0.seatEntries',
          entries,
        );
        expect(result.orders[0].planOrSeatName).toBe(
          partial ? 'standard, pro' : 'standard ×1, pro ×1',
        );
        if (partial)
          expect(result.diagnostics).toContainEqual(
            expect.objectContaining({
              api: 'QueryRefundOrderDetail',
              errorCode: 'INCOMPLETE_FIELDS',
            }),
          );
        else expect(result.diagnostics ?? []).toEqual([]);
      }
    },
  );

  it.each(
    ['array', 'mapping'].flatMap((shape) => [false, true].map((typed) => ({ shape, typed }))),
  )(
    'keeps multi-spec fully typed or untyped counts distinct: $shape/$typed',
    async ({ shape, typed }) => {
      const spec = {
        subscription_spec: [
          { plan_type: { value: 'standard', name: 'Standard' }, seat_num: '7' },
          { plan_type: { value: 'pro', name: 'Pro' }, seat_num: '4' },
        ],
      };
      const lines = [
        {
          InstanceId: 'seat-a',
          InstanceIds: ['seat-a'],
          ...(typed ? { plan_type: 'standard' } : {}),
        },
        { ProductPurchases: [{ InstanceId: 'seat-b', ...(typed ? { plan_type: 'pro' } : {}) }] },
      ];
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? identity
            : action === 'QueryOrderList'
              ? list([row({ OrderType: 'REFUND', Uid: 17 })])
              : detail({
                  FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
                  OrderLines:
                    shape === 'array'
                      ? lines
                      : Object.fromEntries(lines.map((line, index) => [String(index), line])),
                }),
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      const entries = [
        {
          seatType: 'standard',
          seatName: 'Standard',
          quantity: typed ? 1 : null,
          instanceIds: typed ? ['seat-a'] : null,
        },
        {
          seatType: 'pro',
          seatName: 'Pro',
          quantity: typed ? 1 : null,
          instanceIds: typed ? ['seat-b'] : null,
        },
      ];
      expect(result.orders[0].detail?.seatEntries).toEqual(entries);
      expect(result.orders[0].detail?.instanceIds).toEqual(['seat-a', 'seat-b']);
      const json = formatSubscriptionOrdersJson(result);
      expect(json).toHaveProperty('orders.0.seatEntries', entries);
      expect(json).toHaveProperty('orders.0.instanceIds', ['seat-a', 'seat-b']);
      expect(buildSubscriptionOrdersViewModel(result).rows[0].planOrSeatNameDisplay).toBe(
        typed ? 'Standard ×1, Pro ×1' : 'Standard, Pro',
      );
      if (typed) expect(result.diagnostics ?? []).toEqual([]);
      else
        expect(result.diagnostics).toContainEqual(
          expect.objectContaining({
            api: 'QueryRefundOrderDetail',
            errorCode: 'INCOMPLETE_FIELDS',
          }),
        );
    },
  );

  it.each(
    [false, true].flatMap((array) =>
      [undefined, 'standard', 'pro'].map((instanceType) => ({ array, instanceType })),
    ),
  )(
    'associates single-spec refunds only with matching or untyped instances %#',
    async ({ array, instanceType }) => {
      const spec = [
        {
          subscription_spec: [
            { code: 'plan_type', name: 'Standard', value: 'standard' },
            { code: 'seat_num', value: '4' },
          ],
        },
      ];
      const line = {
        InstanceId: 'I-1',
        ...(instanceType
          ? {
              InstanceComponents: [
                {
                  ComponentCode: 'plan_type',
                  Properties: [{ Code: 'plan_type', Value: instanceType }],
                },
              ],
            }
          : {}),
      };
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([row({ OrderType: 'REFUND', Uid: 17 })])
              : detail({
                  FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
                  OrderLines: array ? [line] : { first: line },
                }),
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      const mismatch = instanceType === 'pro';
      expect(result.orders[0].planOrSeatName).toBe(mismatch ? 'Standard' : 'Standard ×1');
      expect(result.orders[0].detail?.instanceIds).toEqual(['I-1']);
      expect(result.orders[0].detail?.seatEntries?.[0]).toMatchObject({
        quantity: mismatch ? null : 1,
        instanceIds: mismatch ? null : ['I-1'],
      });
      if (mismatch)
        expect(result.diagnostics).toEqual(
          expect.arrayContaining([expect.objectContaining({ errorCode: 'INCOMPLETE_FIELDS' })]),
        );
      else expect(result.diagnostics ?? []).toEqual([]);
    },
  );

  it.each([false, true])(
    'retains valid groups and fetches details or reports gaps when some specification codes are missing (detail fixes=%s)',
    async (repaired) => {
      const standard = {
        subscription_spec: [
          { code: 'plan_type', name: 'Standard', value: 'standard' },
          { code: 'seat_num', value: '4' },
        ],
      };
      const pro = (valid: boolean) => ({
        subscription_spec: [
          { code: 'plan_type', name: 'Pro', ...(valid ? { value: 'pro' } : {}) },
          { code: 'seat_num', value: '2' },
        ],
      });
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([
                  row({
                    FeaturesMap: {
                      TOKEN_PLAN_PRICE_CYCLE: 'MONTH',
                      TOKEN_PLAN_SUBSCRIPTION_SPEC: [standard, pro(false)],
                    },
                  }),
                ])
              : {
                  Data: detail({
                    FeaturesMap: {
                      TOKEN_PLAN_PRICE_CYCLE: 'MONTH',
                      TOKEN_PLAN_SUBSCRIPTION_SPEC: [standard, pro(repaired)],
                    },
                  }),
                },
      });
      const result = await querySubscriptionOrders(api, options);
      expect(result.orders[0].planOrSeatName).toBe(
        repaired ? 'Standard ×4, Pro ×2' : 'Standard ×4',
      );
      expect(api.callFlatApi).toHaveBeenCalledTimes(3);
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([expect.objectContaining({ errorCode: 'INCOMPLETE_FIELDS' })]),
      );
    },
  );

  it.each(
    ['array', 'mapping', 'single'].flatMap((shape) =>
      [true, 'true', 1, 'false'].map((flag) => ({ shape, flag })),
    ),
  )(
    'protects all public amounts when an order row is masked ($shape, $flag)',
    async ({ shape, flag }) => {
      const hiddenLine = { InstanceId: 'I-1', NeedHidePriceAndButton: flag };
      const lines =
        shape === 'array' ? [hiddenLine] : shape === 'mapping' ? { first: hiddenLine } : hiddenLine;
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([row()])
              : {
                  Data: detail({
                    OrderLines: lines,
                    Amount: '444',
                    Items: [{ Name: 'Plan', Quantity: 1, Amount: '333' }],
                  }),
                },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      expect(result.orders[0]).toMatchObject({
        amount: '****',
        priceHidden: true,
        listPrice: null,
        discountAmount: null,
        couponAmount: null,
        payableAmount: null,
      });
      expect(result.orders[0].detail).toMatchObject({
        amount: '****',
        items: [{ amount: '****' }],
        listPrice: null,
        discountAmount: null,
        couponAmount: null,
        payableAmount: null,
        priceHidden: true,
      });
      expect(JSON.stringify(formatSubscriptionOrdersJson(result))).not.toMatch(
        /100\.123|91\.23|97\.123|444|333/,
      );
      expect(result.diagnostics ?? []).toEqual([]);
    },
  );

  describe('O01 addon detail enrichment', () => {
    it.each([
      {
        scenario: 'detail specifications and associated instances confirm two add-ons',
        listInstances: ['addon-instance-one'],
        quantity: 2,
        instances: ['addon-instance-one', 'addon-instance-two'],
        expectedName: 'extrabundle ×2',
        expectedQuantity: 2,
      },
      {
        scenario: 'detail with only two associated instances still supplies the quantity',
        listInstances: ['addon-instance-one'],
        quantity: null,
        instances: ['addon-instance-one', 'addon-instance-two'],
        expectedName: 'Token Plan Team Edition - Add-On Pack ×2',
        expectedQuantity: 2,
      },
      {
        scenario:
          'preserves the confirmed list quantity when detail omits specifications and instances',
        listInstances: ['addon-instance-one', 'addon-instance-two', 'addon-instance-three'],
        quantity: null,
        instances: null,
        expectedName: 'Token Plan Team Edition - Add-On Pack ×3',
        expectedQuantity: 3,
      },
      {
        scenario: 'preserves an explicit zero quantity from detail',
        listInstances: ['addon-instance-one'],
        quantity: 0,
        instances: [],
        expectedName: 'extrabundle ×0',
        expectedQuantity: 0,
      },
    ])(
      '$scenario',
      async ({ listInstances, quantity, instances, expectedName, expectedQuantity }) => {
        const addonRow = row({
          CommodityCode: 'sfm_tokenplanteamsaddon_dp_cn',
          CommodityName: 'Token Plan Team Edition - Add-On Pack',
          FeaturesMap: { TOKEN_PLAN_PRICE_CYCLE: 'MONTH' },
          InstanceIds: listInstances,
        });
        const addonDetail = detail({
          FeaturesMap: {
            TOKEN_PLAN_PRICE_CYCLE: 'MONTH',
            ...(quantity !== null
              ? {
                  TOKEN_PLAN_SUBSCRIPTION_SPEC: {
                    subscription_spec: [
                      { code: 'plan_type', name: 'extrabundle', value: 'extrabundle' },
                      { code: 'seat_num', value: String(quantity) },
                    ],
                  },
                }
              : {}),
          },
          ...(instances !== null
            ? {
                OrderLines: instances.map((instanceId) => ({
                  InstanceId: instanceId,
                  ...(quantity !== null ? { plan_type: 'extrabundle' } : {}),
                })),
              }
            : {}),
        });
        const api = makeMockApiClient({
          flat: async (call) =>
            call.action === 'LoadHumanInfo'
              ? identity
              : call.action === 'QueryOrderList'
                ? list([addonRow])
                : { Data: addonDetail },
        });
        const result = await querySubscriptionOrders(api, {
          ...options,
          orderId: 'O-1',
          detail: true,
        });
        const order = result.orders[0];
        const json = formatSubscriptionOrdersJson(result);

        if (instances?.length) expect(order.detail?.instanceIds).toEqual(instances);
        if (quantity !== null) {
          expect(order.detail?.seatEntries?.[0]).toMatchObject({
            seatType: 'extrabundle',
            seatName: 'extrabundle',
            quantity,
          });
          expect(json).toHaveProperty('orders.0.seatEntries.0.quantity', quantity);
          if (quantity > 0) expect(order.detail?.seatEntries?.[0].instanceIds).toEqual(instances);
        }

        expect(order.planOrSeatName).toBe(expectedName);
        expect(json).toHaveProperty('orders.0.planOrSeatName', expectedName);
        expect(json).toHaveProperty('orders.0.subscriptionName', addonRow.CommodityName);
        const view = buildSubscriptionOrdersViewModel(result);
        expect(view.rows[0].planOrSeatName).toBe(expectedName);
        expect(view.rows[0].planOrSeatNameDisplay).toBe(`加油包 ×${expectedQuantity}`);
        expect(api.callFlatApi).toHaveBeenCalledTimes(3);
      },
    );
  });

  it.each([
    { trade: '5000', tax: '0', expected: '5000.00' },
    { trade: '0', tax: '0', expected: '0.00' },
    { trade: '-10', tax: '0', expected: '-10.00' },
    { trade: '97.123456789012', tax: '0.000000000001', expected: '97.123456789011' },
    { trade: null, tax: '0', expected: null },
  ])(
    'uses the list payable amount for the legacy detail amount without substituting zero or missing details: $trade/$tax',
    async ({ trade, tax, expected }) => {
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([
                  row({
                    TradeAmount: trade,
                    SettTaxAmount: tax,
                    CommodityCode: 'sfm_tokenplanteamsaddon_dp_cn',
                    CommodityName: 'Token Plan Team Edition - Add-On Pack',
                    InstanceIds: ['addon-instance-one'],
                  }),
                ])
              : {
                  Data: detail({
                    PayAmount: '0',
                    Amount: '0',
                    TradeAmount: '9999',
                    SettTaxAmount: '0',
                  }),
                },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      expect(result.orders[0].detail?.amount).toBe(expected ?? '');
      expect(result.orders[0].detail?.payableAmount).toBe(expected);
      expect(buildSubscriptionOrdersViewModel(result).rows[0].planOrSeatNameDisplay).toBe(
        '加油包 ×1',
      );
      expect(result.orders[0].planOrSeatName).toBe('Token Plan Team Edition - Add-On Pack ×1');
    },
  );

  it('preserves the original PayAmount string and known row name/cycle during detail expansion', async () => {
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([
                row({
                  PayAmount: '91.2300',
                  FeaturesMap: {
                    TOKEN_PLAN_PRICE_CYCLE: 'MONTH',
                    TOKEN_PLAN_SUBSCRIPTION_SPEC: {
                      subscription_type: { value: 'pro', name: 'Known Plan' },
                    },
                  },
                }),
              ])
            : {
                Data: detail({
                  CommodityName: 'Wrong Name',
                  FeaturesMap: {
                    TOKEN_PLAN_PRICE_CYCLE: 'YEAR',
                    TOKEN_PLAN_SUBSCRIPTION_SPEC: {
                      subscription_type: { value: 'pro', name: 'Wrong Plan' },
                    },
                  },
                }),
              },
    });
    const result = await querySubscriptionOrders(api, { ...options, orderId: 'O-1', detail: true });
    expect(result.orders[0]).toMatchObject({
      amount: '91.2300',
      subscriptionName: 'Token Plan',
      planOrSeatName: 'Known Plan',
      billingTerm: 'monthly',
    });
    expect(result.orders[0].detail?.listPrice).toBe('100.123456789012');
  });

  it('subtracts a decimal amount outside the numeric range without inventing zero', async () => {
    const whole = '9'.repeat(330);
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : list([row({ OrderType: 'FUTURE', TradeAmount: `${whole}.12`, SettTaxAmount: '0.01' })]),
    });
    expect((await querySubscriptionOrders(api, options)).orders[0].payableAmount).toBe(
      `${whole}.11`,
    );
  });

  it('keeps invalid ISO calendar dates unknown and rejects mismatching filtered states', async () => {
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : list([row({ OrderType: 'FUTURE', GmtCreate: '2026-02-30T12:00:00Z' })]),
    });
    expect((await querySubscriptionOrders(api, options)).orders[0].createdAt).toBeNull();
    await expect(
      querySubscriptionOrders(api, { ...options, paymentStatus: 'unpaid' }),
    ).rejects.toMatchObject({ exitCode: 1 });
  });
  it('requires billing identity before making an order request', async () => {
    const api = makeMockApiClient({ flat: async () => ({ Success: true, Data: {} }) });
    await expect(querySubscriptionOrders(api, options)).rejects.toMatchObject({ exitCode: 2 });
    expect(api.callFlatApi.mock.calls.map(([call]) => (call as CallFlatApiOptions).action)).toEqual(
      ['LoadHumanInfo'],
    );
  });

  it('validates explicit detail before even loading identity', async () => {
    const api = makeMockApiClient();
    await expect(querySubscriptionOrders(api, { ...options, detail: true })).rejects.toMatchObject({
      exitCode: 4,
    });
    expect(api.callFlatApi).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { Data: null, TotalCount: 0 },
    { Data: [], TotalCount: -1 },
    { Data: [], TotalCount: 0, Success: false },
    { Data: [], TotalCount: 0, CurrentPage: 2, PageSize: 20 },
    { Data: [], TotalCount: 0, CurrentPage: 1, PageSize: 10 },
  ])(
    'rejects invalid successful order envelopes instead of inventing empty orders: %j',
    async (response) => {
      const api = makeMockApiClient({
        flat: async (call) => (call.action === 'LoadHumanInfo' ? identity : response),
      });
      await expect(querySubscriptionOrders(api, options)).rejects.toMatchObject({
        code: 'PROTOCOL_ERROR',
        exitCode: 1,
      });
    },
  );

  it('rejects a backend that ignores the subscription category filter', async () => {
    const api = makeMockApiClient({
      flat: async (call) => (call.action === 'LoadHumanInfo' ? identity : list([row()])),
    });
    await expect(
      querySubscriptionOrders(api, {
        ...options,
        commodityCodeList: 'sfm_tokenplansolo_public_cn',
      }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
  });
  it.each([
    ['purchase', 'BUY'],
    ['renew', 'RENEW'],
    ['upgrade', 'UPGRADE'],
    ['refund', 'REFUND'],
  ])(
    'maps %s exactly to %s and allows refunds to display PAID status',
    async (type, backendType) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? identity
            : action === 'QueryOrderList'
              ? list([row({ OrderType: backendType })])
              : { Data: detail() },
      });
      const result = await querySubscriptionOrders(api, { ...options, type });
      expect(
        api.callFlatApi.mock.calls.find(([call]) => call.action === 'QueryOrderList')?.[0].params
          ?.OrderType,
      ).toBe(backendType);
      expect(result.orders[0].orderType).toBe(backendType);
      expect(result.orders[0].status).toBe('PAID');
      expect(result.orders[0].transactionType).toBe(type);
      expect(result.orders[0].paymentStatus).toBe('paid');
    },
  );
  it('rejects refunds in paid results before fetching details without emitting incorrect pagination', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? identity
          : list([row({ OrderType: 'REFUND', OrderStatus: 'PAID' })]),
    });
    await expect(
      querySubscriptionOrders(api, { ...options, paymentStatus: 'paid' }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'LoadHumanInfo',
      'QueryOrderList',
    ]);
  });

  it('rejects refund with paid at the service layer before loading identity', async () => {
    const api = makeMockApiClient();
    await expect(
      querySubscriptionOrders(api, { ...options, type: 'refund', paymentStatus: 'paid' }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(api.callFlatApi).not.toHaveBeenCalled();
  });

  it('passes exact filters, Shanghai created-date boundaries and the same signal', async () => {
    const calls: CallFlatApiOptions[] = [];
    const api = makeMockApiClient({
      flat: async (call) => {
        calls.push(call);
        return call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? { ...list([row()]), CurrentPage: 1, PageSize: 20 }
            : { Data: detail() };
      },
    });
    const result = await querySubscriptionOrders(api, {
      ...options,
      from: '2026-11-01',
      to: '2026-11-03',
      orderId: 'O-1',
      paymentStatus: 'paid',
      type: 'purchase',
      commodityCodeList: 'sfm_tokenplanteams_dp_cn,sfm_tokenplanteamsaddon_dp_cn',
    });
    expect(calls.find((call) => call.action === 'QueryOrderList')?.params).toEqual({
      CurrentPage: 1,
      PageSize: 20,
      Nbid: 'NB-1',
      startDate: Date.parse('2026-11-01T00:00:00+08:00'),
      endDate: Date.parse('2026-11-03T23:59:59.999+08:00'),
      OrderId: 'O-1',
      OrderStatus: 'PAID',
      OrderType: 'BUY',
      CommodityCodeList: 'sfm_tokenplanteams_dp_cn,sfm_tokenplanteamsaddon_dp_cn',
    });
    expect(new Set(calls.map((call) => call.signal)).size).toBe(1);
    expect(result.orders[0]).toMatchObject({
      createdAt: '2026-11-02T12:00:39.000Z',
      billingTerm: 'monthly',
      listPrice: '100.123456789012',
      payableAmount: '97.123456789011',
      amount: '91.23',
    });
    expect(result.pagination).toEqual({
      page: 1,
      pageSize: 20,
      total: 1,
      totalCount: 1,
      hasMore: false,
    });
  });

  it('rejects fuzzy order candidates returned for an exact order ID', async () => {
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo' ? identity : list([row({ OrderId: 'O-10' })]),
    });
    await expect(
      querySubscriptionOrders(api, { ...options, orderId: 'O-1' }),
    ).rejects.toMatchObject({ exitCode: 1 });
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['MONTH', 'monthly'],
    ['QUARTER', 'quarterly'],
    ['YEAR', 'yearly'],
    ['INVALID', null],
  ])('publishes the %s cycle as %s on ordinary lists', async (cycle, expected) => {
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([row({ OrderType: 'RENEW' })])
            : { Data: detail({ FeaturesMap: { TOKEN_PLAN_PRICE_CYCLE: { value: cycle } } }) },
    });
    const result = await querySubscriptionOrders(api, options);
    expect(result.orders[0].billingTerm).toBe(expected);
  });

  it.each([{ OrderType: 'UPGRADE' }, { CommodityCode: 'sfm_tokenplansoloaddon_public_cn' }])(
    'does not infer a billing term for upgrade/addon %j',
    async (override) => {
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([row(override)])
              : { Data: detail() },
      });
      expect((await querySubscriptionOrders(api, options)).orders[0].billingTerm).toBeNull();
    },
  );

  it('keeps unknown enums and missing monetary values unknown, distinct from true zero', async () => {
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : list([
              row({
                OrderType: 'FUTURE_TYPE',
                OrderStatus: 'FUTURE_STATUS',
                TradeAmount: undefined,
                OriginalAmount: '0',
                CouponAmount: 'malformed',
                GmtPay: undefined,
              }),
            ]),
    });
    const order = (await querySubscriptionOrders(api, options)).orders[0];
    expect(order).toMatchObject({
      transactionType: 'FUTURE_TYPE',
      paymentStatus: 'FUTURE_STATUS',
      listPrice: '0.00',
      couponAmount: null,
      payableAmount: null,
      paidAt: null,
    });
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it('keeps list-price currency separate from settlement amounts', async () => {
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([row({ Currency: 'USD', SettCurrency: 'CNY' })])
            : { Data: detail() },
    });
    expect((await querySubscriptionOrders(api, options)).orders[0]).toMatchObject({
      currency: 'USD',
      listPriceCurrency: 'USD',
      paymentCurrency: 'CNY',
    });
  });

  describe('O01 detail money sources', () => {
    const queryMoneyDetail = async (
      orderType: 'BUY' | 'REFUND',
      listFields: Record<string, unknown> = {},
      detailFields: Record<string, unknown> = {},
    ) => {
      const rawDetail = detail({
        OrderType: orderType,
        OriginalAmount: '120.00',
        DiscountAmount: '10.00',
        CouponAmount: '1.70',
        Currency: 'USD',
        SettCurrency: 'EUR',
        TradeAmount: '999.00',
        SettTaxAmount: '0',
        ...detailFields,
      });
      const api = makeMockApiClient({
        flat: async (call) => {
          if (call.action === 'LoadHumanInfo') return identity;
          if (call.action === 'QueryOrderList')
            return list([
              row({
                OrderType: orderType,
                Uid: 17,
                OriginalAmount: null,
                DiscountAmount: null,
                CouponAmount: null,
                TradeAmount: null,
                SettTaxAmount: null,
                ...listFields,
              }),
            ]);
          expect(call.action).toBe(
            orderType === 'REFUND' ? 'QueryRefundOrderDetail' : 'QueryOrderDetail',
          );
          return orderType === 'REFUND' ? rawDetail : { Data: rawDetail };
        },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      return { api, result };
    };

    it.each(
      (['list', 'detail'] as const).flatMap((source) =>
        [undefined, null, '', 'invalid'].map((currency) => ({ source, currency })),
      ),
    )(
      'uses the $source response for list price and falls back to its SettCurrency only when Currency=$currency is omitted',
      async ({ source, currency }) => {
        const useList = source === 'list';
        const { result } = await queryMoneyDetail(
          useList ? 'BUY' : 'REFUND',
          useList
            ? {
                OriginalAmount: '0',
                DiscountAmount: '1',
                CouponAmount: '2',
                TradeAmount: '7',
                SettTaxAmount: '1',
                Currency: currency,
                SettCurrency: 'JPY',
              }
            : { Currency: 'JPY', SettCurrency: 'CNY' },
          useList ? {} : { Currency: currency, SettCurrency: 'EUR' },
        );
        const amount = useList ? '0.00' : '120.00';
        const settlement = useList ? 'JPY' : 'EUR';
        const expectedCurrency = currency == null ? settlement : null;
        expect(result.orders[0].detail).toMatchObject({
          listPrice: amount,
          listPriceCurrency: expectedCurrency,
          discountAmount: useList ? '1.00' : '10.00',
          discountAmountCurrency: settlement,
          couponAmount: useList ? '2.00' : '1.70',
          couponAmountCurrency: settlement,
          payableAmount: useList ? '6.00' : null,
          amount: useList ? '6.00' : '',
        });
        if (useList)
          expect(result.orders[0]).toMatchObject({
            listPrice: '0.00',
            paymentCurrency: 'JPY',
          });
        if (useList && expectedCurrency === null)
          expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
            'orders.0.listPriceCurrency',
            null,
          );
        expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
          'orders.0.listPriceCurrency',
          expectedCurrency,
        );
        expect(
          buildSubscriptionOrdersViewModel(result).rows[0].detailFields?.find(
            (field) => field.label === '官网目录总价',
          )?.value,
        ).toBe(expectedCurrency === null ? amount : `${amount} ${expectedCurrency}`);
      },
    );

    it.each(['BUY', 'REFUND'] as const)(
      'fills unknown list amounts from detail values 120, 10, and 1.70 with their source currencies: %s',
      async (orderType) => {
        const { api, result } = await queryMoneyDetail(orderType);
        expect(result.orders[0]).toMatchObject({
          listPrice: null,
          discountAmount: null,
          couponAmount: null,
          payableAmount: null,
        });
        expect(result.orders[0].detail).toMatchObject({
          listPrice: '120.00',
          listPriceCurrency: 'USD',
          discountAmount: '10.00',
          discountAmountCurrency: 'EUR',
          couponAmount: '1.70',
          couponAmountCurrency: 'EUR',
          payableAmount: null,
          amount: '',
        });
        expect(api.callFlatApi).toHaveBeenCalledTimes(3);
        expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
          'orders.0.listPriceCurrency',
          'USD',
        );
        expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
          'orders.0.discountAmountCurrency',
          'EUR',
        );
        expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
          'orders.0.couponAmountCurrency',
          'EUR',
        );
      },
    );

    it.each([
      { original: '0', discount: '0', coupon: '0', expected: ['0.00', '0.00', '0.00'] },
      {
        original: '100.123456789012',
        discount: '1.123456789012',
        coupon: '0.000000000001',
        expected: ['100.123456789012', '1.123456789012', '0.000000000001'],
      },
    ])(
      'prefers known list amounts including zero and 12 decimal places and uses the list currency %#',
      async ({ original, discount, coupon, expected }) => {
        const { result } = await queryMoneyDetail('BUY', {
          OriginalAmount: original,
          DiscountAmount: discount,
          CouponAmount: coupon,
          Currency: 'JPY',
          SettCurrency: 'CNY',
        });
        expect(result.orders[0].detail).toMatchObject({
          listPrice: expected[0],
          listPriceCurrency: 'JPY',
          discountAmount: expected[1],
          discountAmountCurrency: 'CNY',
          couponAmount: expected[2],
          couponAmountCurrency: 'CNY',
        });
      },
    );

    it.each([
      {
        fields: {
          OriginalAmount: null,
          DiscountAmount: '0',
          CouponAmount: null,
          SettCurrency: null,
        },
        expected: {
          listPrice: '120.00',
          listPriceCurrency: 'USD',
          discountAmount: '0.00',
          discountAmountCurrency: null,
          couponAmount: '1.70',
          couponAmountCurrency: 'EUR',
        },
      },
      {
        fields: { OriginalAmount: '300', DiscountAmount: null, CouponAmount: '2' },
        expected: {
          listPrice: '300.00',
          listPriceCurrency: 'JPY',
          discountAmount: '10.00',
          discountAmountCurrency: 'EUR',
          couponAmount: '2.00',
          couponAmountCurrency: 'CNY',
        },
      },
    ])(
      'selects list or detail per amount without mixing amounts and currencies across sources %#',
      async ({ fields, expected }) => {
        const { result } = await queryMoneyDetail('BUY', {
          Currency: 'JPY',
          SettCurrency: 'CNY',
          ...fields,
        });
        expect(result.orders[0].detail).toMatchObject(expected);
      },
    );

    it('preserves real zero and 12 decimal places from detail without rounding or substituting unknown', async () => {
      const { result } = await queryMoneyDetail(
        'REFUND',
        {},
        {
          OriginalAmount: '120.123456789012',
          DiscountAmount: '0.000000000001',
          CouponAmount: '0',
        },
      );
      expect(result.orders[0].detail).toMatchObject({
        listPrice: '120.123456789012',
        discountAmount: '0.000000000001',
        couponAmount: '0.00',
      });
    });

    it.each([undefined, null, 'invalid'])(
      'does not borrow list or site currency when the selected detail source currency %s is unknown',
      async (missing) => {
        const { result } = await queryMoneyDetail(
          'BUY',
          {},
          {
            Currency: missing,
            SettCurrency: missing,
          },
        );
        expect(result.orders[0].detail).toMatchObject({
          listPrice: '120.00',
          listPriceCurrency: null,
          discountAmount: '10.00',
          discountAmountCurrency: null,
          couponAmount: '1.70',
          couponAmountCurrency: null,
        });
      },
    );

    it.each([undefined, null, 'invalid'])(
      'does not borrow detail currency when list amounts are known but list currency %s is unknown',
      async (missing) => {
        const { result } = await queryMoneyDetail('REFUND', {
          OriginalAmount: '100',
          DiscountAmount: '1',
          CouponAmount: '0',
          Currency: missing,
          SettCurrency: missing,
        });
        expect(result.orders[0].detail).toMatchObject({
          listPrice: '100.00',
          listPriceCurrency: null,
          discountAmount: '1.00',
          discountAmountCurrency: null,
          couponAmount: '0.00',
          couponAmountCurrency: null,
        });
      },
    );

    it.each([undefined, null, '', '  ', 'invalid', '1e3', '1.1234567890123'])(
      'does not invent zero for amounts unknown in both sources or invalid in detail: %s',
      async (missing) => {
        const { result } = await queryMoneyDetail(
          'BUY',
          {},
          {
            OriginalAmount: missing,
            DiscountAmount: missing,
            CouponAmount: missing,
          },
        );
        expect(result.orders[0].detail).toMatchObject({
          listPrice: null,
          discountAmount: null,
          couponAmount: null,
          payableAmount: null,
          amount: '',
        });
      },
    );

    it.each(['request', 'identity'])(
      'retains unknown list amounts when detail request %s fails without reporting successful empty details',
      async (failure) => {
        const api = makeMockApiClient({
          flat: async (call) => {
            if (call.action === 'LoadHumanInfo') return identity;
            if (call.action === 'QueryOrderList')
              return list([
                row({ OriginalAmount: null, DiscountAmount: null, CouponAmount: null }),
              ]);
            if (failure === 'request') throw new Error('Private detail response');
            return { Data: detail({ OrderId: 'WRONG-ID', OriginalAmount: '120' }) };
          },
        });
        const result = await querySubscriptionOrders(api, {
          ...options,
          orderId: 'O-1',
          detail: true,
        });
        expect(result.orders[0]).toMatchObject({
          listPrice: null,
          discountAmount: null,
          couponAmount: null,
        });
        expect(result.orders[0].detail).toBeUndefined();
        expect(result.orders[0].detailError).toBeTruthy();
        expect(JSON.stringify(formatSubscriptionOrdersJson(result))).not.toContain('120.00');
      },
    );

    it.each(['list', 'detail', 'nested'])(
      'prevents amount leaks through detail enrichment when %s masks prices and preserves the JSON mask',
      async (hiddenSource) => {
        const { result } = await queryMoneyDetail(
          'BUY',
          hiddenSource === 'list' ? { NeedHidePriceAndButton: true } : {},
          hiddenSource === 'detail'
            ? { NeedHidePriceAndButton: true }
            : hiddenSource === 'nested'
              ? { OrderLines: [{ NeedHidePriceAndButton: true }] }
              : {},
        );
        expect(result.orders[0]).toMatchObject({ priceHidden: true, amount: '****' });
        expect(result.orders[0].detail).toMatchObject({
          listPrice: null,
          discountAmount: null,
          couponAmount: null,
          amount: '****',
        });
        expect(JSON.stringify(formatSubscriptionOrdersJson(result))).not.toMatch(
          /120\.00|10\.00|1\.70/,
        );
      },
    );
  });

  it('retains orders and known list amounts when supplementary details fail', async () => {
    const api = makeMockApiClient({
      flat: async (call) => {
        if (call.action === 'LoadHumanInfo') return identity;
        if (call.action === 'QueryOrderList') return list([row()]);
        throw new Error('raw internal endpoint with secret');
      },
    });
    const result = await querySubscriptionOrders(api, { ...options, orderId: 'O-1', detail: true });
    expect(result.orders[0]).toMatchObject({
      billingTerm: null,
      planOrSeatName: null,
      listPrice: '100.123456789012',
    });
    expect(result.orders[0].detailError).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it.each(
    [false, true].flatMap((refund) =>
      [undefined, null, '', '  '].map((missing) => ({ refund, missing })),
    ),
  )(
    'does not report diagnostics on confirmed list amounts due to omitted optional details %#',
    async ({ refund, missing }) => {
      const orderType = refund ? 'REFUND' : 'BUY';
      const api = makeMockApiClient({
        flat: async (call) => {
          if (call.action === 'LoadHumanInfo') return identity;
          if (call.action === 'QueryOrderList')
            return list([row({ OrderType: orderType, Uid: 17 })]);
          const raw = detail({
            OrderType: orderType,
            TradeAmount: '97.123456789012',
            OriginalAmount: '100.123456789012',
            SettTaxAmount: missing,
            SettCurrency: missing,
            DiscountAmount: missing,
            CouponAmount: missing,
          });
          return refund ? raw : { Data: raw };
        },
      });
      const baseline = await querySubscriptionOrders(api, { ...options, orderId: 'O-1' });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      expect(result.diagnostics ?? []).toEqual(baseline.diagnostics ?? []);
      expect(formatSubscriptionOrdersJson(result).diagnostics).toEqual([]);
      expect(buildSubscriptionOrdersViewModel(result).diagnosticNote).toBeNull();
      expect(result.orders[0].detail).toMatchObject({
        listPrice: '100.123456789012',
        discountAmount: '1.00',
        couponAmount: '2.00',
        payableAmount: '97.123456789011',
      });
    },
  );

  it.each([false, true])(
    'reports invalid supplied detail amounts against the actual endpoint: refund=%s',
    async (refund) => {
      const api = makeMockApiClient({
        flat: async (call) => {
          if (call.action === 'LoadHumanInfo') return identity;
          if (call.action === 'QueryOrderList')
            return list([row({ OrderType: refund ? 'REFUND' : 'BUY', Uid: 17 })]);
          const raw = detail({ DiscountAmount: 'invalid', SettCurrency: 'invalid' });
          return refund ? raw : { Data: raw };
        },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      const apiName = refund ? 'QueryRefundOrderDetail' : 'QueryOrderDetail';
      expect(result.diagnostics).toEqual([
        {
          api: apiName,
          errorCode: 'INCOMPLETE_FIELDS',
          errorMessage: 'Order settlement currency is unknown.',
        },
        {
          api: apiName,
          errorCode: 'INCOMPLETE_FIELDS',
          errorMessage: 'Order DiscountAmount is unknown.',
        },
      ]);
      expect(result.orders[0].detail?.discountAmount).toBe('1.00');
    },
  );

  it('does not hide missing required list amounts when optional detail values are absent', async () => {
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([row({ DiscountAmount: undefined })])
            : { Data: detail() },
    });
    const result = await querySubscriptionOrders(api, { ...options, orderId: 'O-1', detail: true });
    expect(result.diagnostics).toEqual([
      {
        api: 'QueryOrderList',
        errorCode: 'INCOMPLETE_FIELDS',
        errorMessage: 'Order DiscountAmount is unknown.',
      },
    ]);
    expect(result.orders[0].detail?.discountAmount).toBeNull();
  });

  it('parses individual specification arrays and all team types using stable instance association', async () => {
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([row()])
            : {
                Data: detail({
                  FeaturesMap: {
                    TOKEN_PLAN_SUBSCRIPTION_SPEC: JSON.stringify({
                      subscription_spec: [
                        {
                          plan_type: { value: 'standard', name: '标准' },
                          seat_num: { value: '4' },
                        },
                        { plan_type: { value: 'pro', name: '专业' }, seat_num: { value: '2' } },
                      ],
                    }),
                  },
                  OrderLines: [{ InstanceIds: ['S-1', 'S-2'], plan_type: { value: 'standard' } }],
                  ProductPurchases: [
                    {
                      InstanceId: 'P-1',
                      InstanceComponents: [{ Code: 'plan_type', Value: 'pro' }],
                    },
                  ],
                }),
              },
    });
    const result = await querySubscriptionOrders(api, { ...options, orderId: 'O-1', detail: true });
    expect(result.orders[0].planOrSeatName).toBe('标准 ×4, 专业 ×2');
    expect(result.orders[0].detail?.instanceIds).toEqual(['S-1', 'S-2', 'P-1']);
    expect(result.orders[0].detail?.seatEntries?.map((entry) => entry.instanceIds)).toEqual([
      ['S-1', 'S-2'],
      ['P-1'],
    ]);
    const individualApi = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([row()])
            : {
                Data: detail({
                  FeaturesMap: {
                    TOKEN_PLAN_SUBSCRIPTION_SPEC: [
                      { subscription_type: { value: 'pro', name: 'Pro Plan' } },
                    ],
                  },
                }),
              },
    });
    expect((await querySubscriptionOrders(individualApi, options)).orders[0].planOrSeatName).toBe(
      'Pro Plan',
    );
  });

  it('uses the direct refund envelope and actual associated instance count for a partial refund', async () => {
    const api = makeMockApiClient({
      flat: async (call) => {
        if (call.action === 'LoadHumanInfo') return identity;
        if (call.action === 'QueryOrderList')
          return list([
            row({ OrderType: 'REFUND', Uid: 17, TradeAmount: '-10', SettTaxAmount: '0' }),
          ]);
        expect(call.action).toBe('QueryRefundOrderDetail');
        expect(call.params).toEqual({ orderId: 'O-1', uid: '17', Nbid: 'NB-1' });
        return detail({
          FeaturesMap: {
            TOKEN_PLAN_SUBSCRIPTION_SPEC: {
              subscription_spec: [
                { plan_type: { value: 'standard', name: '标准' }, seat_num: { value: '10' } },
                { plan_type: { value: 'pro', name: '专业' }, seat_num: { value: '4' } },
              ],
            },
          },
          OrderLines: [{ InstanceId: 'S-9', plan_type: 'standard' }],
        });
      },
    });
    const result = await querySubscriptionOrders(api, { ...options, orderId: 'O-1', detail: true });
    expect(result.orders[0]).toMatchObject({
      payableAmount: '-10.00',
      planOrSeatName: '标准 ×1, 专业',
    });
    expect(result.orders[0].detail?.seatEntries?.map((entry) => entry.quantity)).toEqual([1, null]);
    expect(JSON.stringify(result)).not.toContain('Uid');
  });

  it.each([true, false, 'true', 1, 'false'])(
    'whitelists public details and hides prices when a detail or nested item hides them (root=%s)',
    async (rootHidden) => {
      const api = makeMockApiClient({
        flat: async (call) =>
          call.action === 'LoadHumanInfo'
            ? identity
            : call.action === 'QueryOrderList'
              ? list([row()])
              : {
                  Data: detail({
                    NeedHidePriceAndButton: rootHidden,
                    Uid: 'private',
                    RawPayment: 'private-payment',
                    OriginalAmount: '555',
                    PayAmount: '444',
                    Items: [
                      {
                        Name: 'Plan',
                        Quantity: 1,
                        Amount: '333',
                        NeedHidePriceAndButton: !rootHidden,
                        secret: 'private-key',
                      },
                    ],
                  }),
                },
      });
      const result = await querySubscriptionOrders(api, {
        ...options,
        orderId: 'O-1',
        detail: true,
      });
      expect(result.orders[0]).toMatchObject({
        amount: '****',
        listPrice: null,
        discountAmount: null,
        couponAmount: null,
        payableAmount: null,
        priceHidden: true,
      });
      expect(result.orders[0].detail).toMatchObject({
        amount: '****',
        items: [{ amount: '****' }],
        listPrice: null,
      });
      expect(JSON.stringify(result)).not.toMatch(/private|555|444|333|100\.123/);
      expect(result.orders[0].createdAt).toBe('2026-11-02T12:00:39.000Z');
    },
  );

  it('reuses identity/details across display pages while preserving the page filters', async () => {
    const calls: CallFlatApiOptions[] = [];
    const api = makeMockApiClient({
      flat: async (call) => {
        calls.push(call);
        return call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([row()], 2)
            : { Data: detail() };
      },
    });
    const ctx = new BillingQueryContext();
    try {
      await querySubscriptionOrders(api, { page: 1, pageSize: 1, paymentStatus: 'paid' }, ctx);
      await querySubscriptionOrders(api, { page: 2, pageSize: 1, paymentStatus: 'paid' }, ctx);
      expect(calls.filter((call) => call.action === 'LoadHumanInfo')).toHaveLength(1);
      expect(calls.filter((call) => call.action === 'QueryOrderDetail')).toHaveLength(1);
      expect(
        calls.filter((call) => call.action === 'QueryOrderList').map((call) => call.params),
      ).toEqual([
        { CurrentPage: 1, PageSize: 1, OrderStatus: 'PAID', Nbid: 'NB-1' },
        { CurrentPage: 2, PageSize: 1, OrderStatus: 'PAID', Nbid: 'NB-1' },
      ]);
    } finally {
      ctx.close();
    }
  });

  it('keeps details within four concurrent requests', async () => {
    let active = 0;
    let peak = 0;
    const api = makeMockApiClient({
      flat: async (call) => {
        if (call.action === 'LoadHumanInfo') return identity;
        if (call.action === 'QueryOrderList')
          return list(Array.from({ length: 9 }, (_, i) => row({ OrderId: `O-${i}` })));
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
        active -= 1;
        return { Data: detail({ OrderId: call.params?.OrderId }) };
      },
    });
    expect((await querySubscriptionOrders(api, options)).orders).toHaveLength(9);
    expect(peak).toBe(4);
  });

  it('cancels without accepting late detail responses', async () => {
    const controller = new AbortController();
    let resolveDetail!: (value: unknown) => void;
    const api = makeMockApiClient({
      flat: async (call) =>
        call.action === 'LoadHumanInfo'
          ? identity
          : call.action === 'QueryOrderList'
            ? list([row()])
            : new Promise((resolve) => {
                resolveDetail = resolve;
              }),
    });
    const pending = querySubscriptionOrders(api, { ...options, signal: controller.signal });
    await vi.waitFor(() => expect(resolveDetail).toBeTypeOf('function'));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ exitCode: 130 });
    resolveDetail({ Data: detail() });
  });

  it('times out the complete query even if the transport ignores AbortSignal', async () => {
    vi.useFakeTimers();
    const api = makeMockApiClient({
      flat: async (call) => (call.action === 'LoadHumanInfo' ? identity : new Promise(() => {})),
    });
    const pending = querySubscriptionOrders(api, options);
    const rejection = expect(pending).rejects.toMatchObject({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a real transport failure at exit 3 with a safe message', async () => {
    const api = makeMockApiClient({
      flat: async () => {
        throw new CliError({ code: 'NETWORK_ERROR', message: 'offline', exitCode: 3 });
      },
    });
    await expect(querySubscriptionOrders(api, options)).rejects.toMatchObject({ exitCode: 3 });
  });
});
