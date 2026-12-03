import { describe, expect, it } from 'vitest';
import {
  buildSubscriptionOrdersViewModel,
  formatSubscriptionOrdersJson,
} from '../../src/view-models/subscription/orders.js';
import { buildAccountBalanceViewModel } from '../../src/view-models/billing/balance.js';
import { buildBillingLimitViewModel } from '../../src/view-models/billing/limit.js';
import { defaultViewContext } from '../../src/view-models/billing/shared.js';
import { buildTokenPlanAddonsViewModel } from '../../src/view-models/subscription/tokenplan-addons.js';
import { formatPaginationSummary } from '../../src/view-models/pagination.js';
import type { SubscriptionOrder, SubscriptionOrders } from '../../src/types/subscription.js';
import type { TokenPlanAddonsResult } from '../../src/types/tokenplan-addons.js';

const order = (extra: Partial<SubscriptionOrder> = {}): SubscriptionOrder => ({
  orderId: 'fixture-order',
  orderType: 'REFUND',
  orderTime: '2026-11-01 09:00',
  amount: '150.00',
  currency: 'USD',
  status: 'PAID',
  paymentCurrency: 'CNY',
  payableAmount: '-150.00',
  createdAt: '2026-10-31T16:30:00Z',
  paidAt: null,
  ...extra,
});
const orders = (extra: Partial<SubscriptionOrder> = {}): SubscriptionOrders => ({
  orders: [order(extra)],
  pagination: { page: 1, pageSize: 20, total: 1 },
});

describe('Billing and subscription display and JSON contracts', () => {
  it.each(['-9007199254740993.123456789012', '0.000000000001', '12.3400', '0'])(
    'preserves exact signed amount strings %s',
    (payableAmount) => {
      const input = orders({ payableAmount });
      const before = structuredClone(input);
      const vm = buildSubscriptionOrdersViewModel(input);
      expect(vm.rows[0].payableAmountDisplay).toBe(`${payableAmount} CNY`);
      expect(vm.rows[0].amountDisplay).toBe('¥150');
      const json = formatSubscriptionOrdersJson(input);
      expect(json).toMatchObject({
        orders: [
          {
            amount: '¥150',
            payableAmount,
            currency: 'USD',
            paymentCurrency: 'CNY',
            createdAt: '2026-10-31T16:30:00Z',
            paidAt: null,
          },
        ],
      });
      expect(json).not.toHaveProperty('paginationSummary');
      expect(JSON.stringify(json)).not.toMatch(/createdAtDisplay|payableAmountDisplay/);
      expect(input).toEqual(before);
    },
  );
  it('does not invent currencies or zero amounts and does not leak masked prices', () => {
    expect(
      buildSubscriptionOrdersViewModel(orders({ payableAmount: null })).rows[0]
        .payableAmountDisplay,
    ).toBe('—');
    expect(
      buildSubscriptionOrdersViewModel(orders({ paymentCurrency: null })).rows[0]
        .payableAmountDisplay,
    ).toBe('-150.00');
    const input = orders({
      priceHidden: true,
      listPrice: '777.123456789012',
      listPriceCurrency: 'USD',
    });
    expect(buildSubscriptionOrdersViewModel(input).rows[0].payableAmountDisplay).toBe('**** CNY');
    const json = formatSubscriptionOrdersJson(input);
    expect(json).toMatchObject({
      orders: [{ amount: '$****', payableAmount: null, listPrice: null, listPriceCurrency: 'USD' }],
    });
    expect(JSON.stringify(json)).not.toMatch(/777\.123|-150\.00/);
  });
  it.each([
    ['2026-10-31T16:30:00Z', '2026-11-01 00:30:00'],
    ['2026-12-31T23:30:00Z', '2027-01-01 07:30:00'],
    ['2026-11-01T09:30:00+09:00', '2026-11-01 08:30:00'],
    ['2026-10-31T23:30:00-05:00', '2026-11-01 12:30:00'],
  ])(
    'displays trusted timestamp %s in Shanghai time without changing JSON',
    (createdAt, expected) => {
      const input = orders({ createdAt, paidAt: createdAt });
      const vm = buildSubscriptionOrdersViewModel(input);
      expect(vm.rows[0].createdAtDisplay).toBe(expected);
      expect(vm.rows[0].paidAtDisplay).toBe(expected);
      expect(formatSubscriptionOrdersJson(input)).toMatchObject({
        orders: [{ createdAt, paidAt: createdAt }],
      });
    },
  );
  it('does not infer a timezone for legacy timestamps or payment time from creation time', () => {
    const vm = buildSubscriptionOrdersViewModel(orders({ createdAt: undefined, paidAt: null }));
    expect(vm.rows[0].createdAtDisplay).toBe('2026-11-01 09:00');
    expect(vm.rows[0].paidAtDisplay).toBe('—');
    expect(
      buildSubscriptionOrdersViewModel(orders({ createdAt: 'invalid' })).rows[0].createdAtDisplay,
    ).toBe('—');
  });
  it('changes only displayed balance time and labels, not amounts, extended ledgers, or the snapshot', () => {
    const input = {
      availableAmount: '10.000000000001',
      currency: 'CNY',
      cashAmount: '0.00',
      creditAmount: null,
      refundLedgerAmount: '2.00',
      currentMonthUnclearedAmount: '3.00',
      historyUnclearedAmount: '4.00',
      asOf: '2026-10-31T16:30:00.123Z',
    };
    const before = structuredClone(input);
    const vm = buildAccountBalanceViewModel(input);
    expect(vm.fields).toContainEqual({ label: 'As of', value: '2026-11-01 00:30:00' });
    expect(vm.fields).toContainEqual({ label: 'Cash Amount', value: '0.00' });
    expect(vm.fields).toContainEqual({ label: 'Credit Amount', value: '—' });
    expect(vm.fields).toContainEqual({ label: 'Available Balance', value: '10.000000000001' });
    expect(buildAccountBalanceViewModel({ ...input, asOf: null }).fields[1].value).toBe('—');
    expect(input).toEqual(before);
  });
  it('preserves exact decimal limits, separate currencies, percent signs, and statuses', () => {
    const vm = buildBillingLimitViewModel(
      {
        status: 'active',
        limitAmount: '9007199254740993.123456789012',
        currency: 'CNY',
        alertThreshold: '86',
      },
      defaultViewContext(),
    );
    expect(vm.fields.map((f) => f.value)).toEqual([
      'Active',
      '9007199254740993.123456789012',
      '86%',
    ]);
    expect(vm.currency).toBe('CNY');
  });
  it('takes Commodity from the trusted parent rather than inferring it from a prefix or fixed code', () => {
    const input: TokenPlanAddonsResult = {
      parent: {
        subscriptionId: 'parent-fixture',
        commodityCode: 'verified-parent-commodity',
        edition: 'team',
        tier: null,
        status: 'active',
        endAt: null,
      },
      items: null,
      pagination: { page: 1, pageSize: 10, totalCount: 0, hasMore: false },
      completeness: 'complete',
      diagnostics: [],
      exitCode: 0,
    };
    const vm = buildTokenPlanAddonsViewModel(input, 'team');
    expect(vm.parentLines).toContain('Commodity: verified-parent-commodity');
    expect(vm.parentLines).toContain('Parent Subscription ID: parent-fixture');
    expect(vm.footer).toBeNull();
    expect(vm.data.parent).toEqual(input.parent);
    expect(
      buildTokenPlanAddonsViewModel({ ...input, parent: null }, 'team').parentLines.join('\n'),
    ).not.toContain('Commodity:');
    expect(
      buildTokenPlanAddonsViewModel(
        { ...input, parent: { ...input.parent!, commodityCode: '' } },
        'team',
      ).parentLines.join('\n'),
    ).not.toContain('Commodity:');
  });
});

describe('Pagination summary for the displayed data page', () => {
  it.each([
    [
      { page: 1, pageSize: 20, itemCount: 20, totalCount: 25 },
      'Page 1/2 | Page size 20 | Showing 20 of 25 | Has more: yes',
    ],
    [
      { page: 2, pageSize: 20, itemCount: 5, totalCount: 25 },
      'Page 2/2 | Page size 20 | Showing 5 of 25 | Has more: no',
    ],
    [
      { page: 9, pageSize: 20, itemCount: 0, totalCount: 25 },
      'Page 9/2 | Page size 20 | Showing 0 of 25 | Has more: no',
    ],
    [
      { page: 1, pageSize: 10, itemCount: 0, totalCount: null, hasMore: null },
      'Page 1/unknown | Page size 10 | Showing 0 of unknown | Has more: unknown',
    ],
  ] as const)(
    'keeps page row count, total, and unknown status distinct in the footer',
    (input, expected) => {
      expect(formatPaginationSummary(input)).toBe(expected);
    },
  );
});
