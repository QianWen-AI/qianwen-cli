import { describe, it, expect } from 'vitest';
import {
  buildSubscriptionOrdersViewModel,
  formatSubscriptionOrdersJson,
} from '../../../src/view-models/subscription/orders.js';
import type { SubscriptionOrders } from '../../../src/types/subscription.js';
import {
  subscriptionOrderSpec,
  buildSubscriptionOrdersRows,
  subscriptionOrderPageLines,
} from '../../../src/ui/SubscriptionOrders.js';
import { commercialOutputLines } from '../../../src/ui/commercialOutput.js';
import { stripAnsi, visibleWidth } from '../../../src/ui/textWrap.js';

function makeOrders(overrides: Partial<SubscriptionOrders> = {}): SubscriptionOrders {
  return {
    orders: [],
    pagination: { page: 1, pageSize: 20, total: 0 },
    ...overrides,
  };
}

describe('buildSubscriptionOrdersViewModel', () => {
  const detailedOrder: SubscriptionOrders = makeOrders({
    orders: [
      {
        orderId: 'DETAIL-O1',
        orderType: 'BUY',
        orderTime: '',
        amount: '99',
        status: 'PAID',
        subscriptionName: 'Token Plan Team Edition',
        planOrSeatName: 'Standard Seat ×2',
        billingTerm: 'quarterly',
        createdAt: '2026-11-17T03:24:51.000Z',
        paidAt: '2026-11-17T03:24:52.000Z',
        currency: 'USD',
        listPriceCurrency: 'USD',
        paymentCurrency: 'CNY',
        listPrice: '100.123456789012',
        discountAmount: '1.23',
        couponAmount: '0',
        payableAmount: '97.123456789011',
        detail: {
          orderId: 'DETAIL-O1',
          orderType: 'BUY',
          orderTime: '',
          amount: '333.00',
          status: 'PAID',
          items: [{ name: 'legacy-item', quantity: 1, amount: '222.00' }],
          invoiceUrl: null,
          listPrice: '555.00',
          payableAmount: '444.00',
          seatEntries: [
            {
              seatType: 'standard',
              seatName: 'Standard Seat',
              quantity: 2,
              instanceIds: ['full-instance-one', 'full-instance-two'],
            },
          ],
          instanceIds: ['full-instance-one', 'full-instance-two'],
        },
      },
    ],
    pagination: { page: 1, pageSize: 10, total: 1 },
  });

  it.each([60, 200])(
    'expands amounts, cycles, and instances at %s columns and prefers list amounts',
    (width) => {
      const vm = buildSubscriptionOrdersViewModel(detailedOrder);
      const lines = commercialOutputLines(subscriptionOrderSpec(vm), width);
      const output = lines.join('\n');
      for (const value of [
        '订单详情',
        '官网目录总价',
        '100.123456789012 USD',
        '优惠金额',
        '1.23 CNY',
        '优惠券金额',
        '0 CNY',
        '97.123456789011 CNY',
        '季付',
        'full-instance-one',
        'full-instance-two',
        '2026-11-17 11:24:51',
        '2026-11-17 11:24:52',
        'Times: Asia/Shanghai (UTC+8).',
      ])
        expect(output).toContain(value);
      expect(output).not.toMatch(/555\.00|444\.00/);
      expect(output).not.toContain('+08:00');
      expect(output.match(/Times: Asia\/Shanghai/g)).toHaveLength(1);
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(stripAnsi(output)).toBe(output);
      const interactive = subscriptionOrderPageLines(buildSubscriptionOrdersRows(vm), width, 0, vm)
        ?.map(stripAnsi)
        .join('\n');
      expect(interactive).toContain('订单详情');
      expect(interactive).toContain('full-instance-two');
      expect(formatSubscriptionOrdersJson(detailedOrder)).toMatchObject({
        orders: [
          {
            createdAt: '2026-11-17T03:24:51.000Z',
            status: 'Paid',
            orderType: 'Purchase',
            items: [{ amount: '222.00' }],
          },
        ],
      });
    },
  );

  it('uses the settlement currency when it matches list price and does not invent an explicitly unknown currency', () => {
    const source = detailedOrder.orders[0];
    const order = {
      ...source,
      currency: 'CNY',
      paymentCurrency: 'CNY',
      listPriceCurrency: undefined,
    };
    const known = buildSubscriptionOrdersViewModel(makeOrders({ orders: [order] }));
    expect(known.rows[0].detailFields!.find((field) => field.label === '官网目录总价')?.value).toBe(
      '100.123456789012 CNY',
    );
    const unknown = buildSubscriptionOrdersViewModel(
      makeOrders({ orders: [{ ...order, listPriceCurrency: null }] }),
    );
    expect(
      unknown.rows[0].detailFields!.find((field) => field.label === '官网目录总价')?.value,
    ).toBe('100.123456789012');
  });

  it('fills the first three missing list amounts with currency-free legacy detail values but takes payable only from the list', () => {
    const source = detailedOrder.orders[0];
    const data = makeOrders({
      orders: [
        {
          ...source,
          listPrice: null,
          discountAmount: null,
          couponAmount: null,
          payableAmount: null,
          paymentCurrency: null,
          detail: {
            ...source.detail!,
            listPrice: '111.00',
            discountAmount: '112.00',
            couponAmount: '113.00',
            payableAmount: '114.00',
          },
        },
      ],
    });
    const output = commercialOutputLines(
      subscriptionOrderSpec(buildSubscriptionOrdersViewModel(data)),
      200,
    ).join('\n');
    expect(output).toContain('官网目录总价: 111.00');
    expect(output).toContain('优惠金额: 112.00');
    expect(output).toContain('优惠券金额: 113.00');
    expect(output).not.toContain('应付金额:');
    expect(output).not.toMatch(/111\.00 USD|112\.00 USD|113\.00 USD|114\.00/);
    const known = makeOrders({ orders: [{ ...data.orders[0], discountAmount: '1.23' }] });
    const fields = buildSubscriptionOrdersViewModel(known).rows[0].detailFields!;
    expect(fields.find((field) => field.label === '优惠金额')?.value).toBe('1.23');
  });

  describe('Detail amount sources and optional currencies', () => {
    type DetailFields = Partial<NonNullable<SubscriptionOrders['orders'][number]['detail']>> & {
      listPriceCurrency?: string | null;
      discountAmountCurrency?: string | null;
      couponAmountCurrency?: string | null;
    };
    const moneyOrder = (
      listFields: Partial<SubscriptionOrders['orders'][number]> = {},
      detailFields: DetailFields = {},
    ): SubscriptionOrders =>
      makeOrders({
        orders: [
          {
            ...detailedOrder.orders[0],
            listPrice: null,
            discountAmount: null,
            couponAmount: null,
            payableAmount: null,
            ...listFields,
            detail: {
              ...detailedOrder.orders[0].detail!,
              listPrice: '120.00',
              discountAmount: '10.00',
              couponAmount: '1.70',
              listPriceCurrency: 'EUR',
              discountAmountCurrency: 'JPY',
              couponAmountCurrency: 'GBP',
              ...detailFields,
            },
          },
        ],
      });
    const amountFields = (data: SubscriptionOrders) =>
      Object.fromEntries(
        buildSubscriptionOrdersViewModel(data).rows[0].detailFields!.map(({ label, value }) => [
          label,
          value,
        ]),
      );

    it.each(
      ['BUY', 'REFUND'].flatMap((orderType) => [60, 200].map((width) => ({ orderType, width }))),
    )(
      'projects three detail amounts with their own currencies in text and table: $orderType/$width',
      ({ orderType, width }) => {
        const data = moneyOrder({ orderType }, { orderType });
        const view = buildSubscriptionOrdersViewModel(data);
        const expected = ['120.00 EUR', '10.00 JPY', '1.70 GBP'];
        const textLines = commercialOutputLines(subscriptionOrderSpec(view), width);
        const table = subscriptionOrderPageLines(buildSubscriptionOrdersRows(view), width, 0, view)
          ?.map(stripAnsi)
          .join('\n');
        for (const value of expected) {
          expect(textLines.join('\n')).toContain(value);
          expect(table).toContain(value);
        }
        expect(textLines.every((line) => visibleWidth(line) <= width)).toBe(true);
        expect(stripAnsi(textLines.join('\n'))).toBe(textLines.join('\n'));
        expect(textLines.join('\n')).not.toMatch(/120\.00 USD|10\.00 CNY|1\.70 CNY|444\.00/);
      },
    );

    it.each([null, undefined])(
      'does not borrow list or site currency for legacy or explicitly unknown detail currency %s',
      (missing) => {
        const data = moneyOrder(
          {},
          {
            listPriceCurrency: missing,
            discountAmountCurrency: missing,
            couponAmountCurrency: missing,
          },
        );
        expect(amountFields(data)).toMatchObject({
          官网目录总价: '120.00',
          优惠金额: '10.00',
          优惠券金额: '1.70',
        });
      },
    );

    it('mixes sources per field and preserves known list zeros, exact amounts, and their own currencies', () => {
      const data = moneyOrder({
        listPrice: '100.123456789012',
        discountAmount: '0',
        listPriceCurrency: 'USD',
        paymentCurrency: 'CNY',
        payableAmount: '97.123456789011',
      });
      expect(amountFields(data)).toMatchObject({
        官网目录总价: '100.123456789012 USD',
        优惠金额: '0 CNY',
        优惠券金额: '1.70 GBP',
      });
      expect(formatSubscriptionOrdersJson(data)).toHaveProperty('orders.0.discountAmount', '0');
    });

    it('preserves 12 decimal places and real zero from detail while preferring a known list coupon amount', () => {
      const data = moneyOrder(
        { couponAmount: '0.000000000001' },
        { listPrice: '120.123456789012', discountAmount: '0', couponAmount: '999.00' },
      );
      expect(amountFields(data)).toMatchObject({
        官网目录总价: '120.123456789012 EUR',
        优惠金额: '0 JPY',
        优惠券金额: '0.000000000001 CNY',
      });
    });

    it('shows a known list amount without unknown currency, uses another field from detail, and does not invent zero payable', () => {
      const data = moneyOrder({
        listPrice: '123.00',
        couponAmount: '0',
        listPriceCurrency: null,
        paymentCurrency: null,
      });
      expect(amountFields(data)).toMatchObject({
        官网目录总价: '123.00',
        优惠金额: '10.00 JPY',
        优惠券金额: '0',
      });
    });

    it.each([null, undefined, ''])(
      'keeps the dash when amounts are unknown in both the list and detail %s',
      (missing) => {
        const data = moneyOrder(
          {},
          { listPrice: missing, discountAmount: missing, couponAmount: missing },
        );
        expect(amountFields(data)).toMatchObject({
          官网目录总价: '—',
          优惠金额: '—',
          优惠券金额: '—',
        });
      },
    );

    it.each([true, false])(
      'prevents detail enrichment of three masked amounts (list=%s)',
      (listHidden) => {
        const data = moneyOrder({ priceHidden: listHidden }, { priceHidden: !listHidden });
        const view = buildSubscriptionOrdersViewModel(data);
        for (const output of [
          commercialOutputLines(subscriptionOrderSpec(view), 200).join('\n'),
          subscriptionOrderPageLines(buildSubscriptionOrdersRows(view), 200, 0, view)
            ?.map(stripAnsi)
            .join('\n'),
          JSON.stringify(formatSubscriptionOrdersJson(data)),
        ])
          expect(output).not.toMatch(/120\.00|10\.00|1\.70/);
        const fields = amountFields(data);
        for (const label of ['官网目录总价', '优惠金额', '优惠券金额'])
          expect(fields[label]).toContain('****');
      },
    );

    it.each([undefined, null, 'USD'])(
      'exposes the three optional currencies in JSON only when present in the DTO: %s',
      (currency) => {
        const fields = {
          listPriceCurrency: currency,
          discountAmountCurrency: currency,
          couponAmountCurrency: currency,
          privateCurrency: 'PRIVATE-CURRENCY',
        };
        const data = moneyOrder({}, fields);
        const json: unknown = JSON.parse(JSON.stringify(formatSubscriptionOrdersJson(data)));
        for (const name of [
          'listPriceCurrency',
          'discountAmountCurrency',
          'couponAmountCurrency',
        ]) {
          if (currency === undefined) expect(json).not.toHaveProperty(`orders.0.${name}`);
          else expect(json).toHaveProperty(`orders.0.${name}`, currency);
        }
        expect(json).not.toHaveProperty('orders.0.detail');
        expect(json).toHaveProperty('orders.0.payableAmount', null);
        expect(json).toHaveProperty('orders.0.items.0.amount', '222.00');
        expect(JSON.stringify(json)).not.toContain('PRIVATE-CURRENCY');
        expect(data.orders[0].listPrice).toBeNull();
      },
    );
  });

  it('omits the detail area when absent and reports failure separately from successful empty details', () => {
    const order = { ...detailedOrder.orders[0], detail: undefined };
    const withoutDetail = makeOrders({ orders: [order] });
    expect(
      commercialOutputLines(
        subscriptionOrderSpec(buildSubscriptionOrdersViewModel(withoutDetail)),
        200,
      ).join('\n'),
    ).not.toContain('订单详情');
    const failed = makeOrders({
      orders: [{ ...order, detailError: 'Order detail identity could not be verified.' }],
    });
    expect(
      commercialOutputLines(
        subscriptionOrderSpec(buildSubscriptionOrdersViewModel(failed)),
        200,
      ).join('\n'),
    ).toContain('详情不可用: Order detail identity could not be verified.');
  });

  it.each([true, false])(
    'protects top-level and nested price masks in human-readable details (top-level=%s)',
    (topLevel) => {
      const source = detailedOrder.orders[0];
      const data = makeOrders({
        orders: [
          {
            ...source,
            priceHidden: topLevel,
            detail: { ...source.detail!, priceHidden: !topLevel },
          },
        ],
      });
      const output = commercialOutputLines(
        subscriptionOrderSpec(buildSubscriptionOrdersViewModel(data)),
        200,
      ).join('\n');
      expect(output).toContain('****');
      expect(output).not.toMatch(/100\.123|97\.123|333\.00|222\.00|555\.00|444\.00|1\.23/);
    },
  );

  it('renders empty state when no orders', () => {
    const vm = buildSubscriptionOrdersViewModel(makeOrders());
    expect(vm.isEmpty).toBe(true);
    expect(vm.rows).toHaveLength(0);
    expect(vm.pagingNote).toBe('No orders');
    expect(vm.summaryLine).toBe(vm.pagingNote);
  });

  it('builds rows with type label, amount and currency', () => {
    const vm = buildSubscriptionOrdersViewModel(
      makeOrders({
        orders: [
          {
            orderId: 'ord-001',
            orderType: 'Purchase',
            orderTime: '2026-04-01 10:00',
            amount: '99',
            currency: 'CNY',
            status: 'PAID',
          },
          {
            orderId: 'ord-002',
            orderType: 'REFUND',
            orderTime: '2026-04-02 11:00',
            amount: '20',
            currency: 'CNY',
            status: 'REFUNDED',
          },
        ],
        pagination: { page: 1, pageSize: 20, total: 2 },
      }),
    );
    expect(vm.isEmpty).toBe(false);
    expect(vm.rows).toHaveLength(2);
    expect(vm.rows[0]).toMatchObject({
      orderId: 'ord-001',
      orderType: 'purchase',
      orderTypeLabel: 'Purchase',
      orderTime: '2026-04-01 10:00',
      amountDisplay: '¥99',
      amountRaw: '99',
      currency: 'CNY',
      status: 'PAID',
    });
    expect(vm.rows[1].orderType).toBe('refund');
    expect(vm.rows[1].orderTypeLabel).toBe('Refund');
    expect(vm.pagingNote).toBe('Page 1/1 | Page size 20 | Showing 2 of 2 | Has more: no');
  });

  it('paginates correctly when total > pageSize', () => {
    const vm = buildSubscriptionOrdersViewModel(
      makeOrders({
        orders: Array.from({ length: 10 }, (_, i) => ({
          orderId: `ord-${i}`,
          orderType: 'purchase',
          orderTime: `2026-04-${String(i + 1).padStart(2, '0')} 10:00`,
          amount: '1',
          status: 'PAID',
        })),
        pagination: { page: 2, pageSize: 10, total: 25 },
      }),
    );
    expect(vm.pagingNote).toBe('Page 2/3 | Page size 10 | Showing 10 of 25 | Has more: yes');
    expect(vm.pagination).toEqual({ page: 2, pageSize: 10, total: 25 });
    expect(vm.totalCount).toBe(25);
  });

  it('renders em-dash for missing fields', () => {
    const vm = buildSubscriptionOrdersViewModel(
      makeOrders({
        orders: [{ orderId: '', orderType: '', orderTime: '', amount: 'oops', status: '' }],
        pagination: { page: 1, pageSize: 1, total: 1 },
      }),
    );
    const row = vm.rows[0];
    expect(row.orderId).toBe('—');
    expect(row.orderType).toBe('unknown');
    // empty string passes through ?? (only null/undefined trigger fallback)
    expect(row.orderTypeLabel).toBe('');
    expect(row.orderTime).toBe('—');
    expect(row.amountDisplay).toBe('—');
    expect(row.status).toBe('—');
  });

  it('renew type maps to label "Renew"', () => {
    const vm = buildSubscriptionOrdersViewModel(
      makeOrders({
        orders: [
          {
            orderId: 'ord-r',
            orderType: 'Renew',
            orderTime: '2026-04-01',
            amount: '50',
            status: 'PAID',
          },
        ],
        pagination: { page: 1, pageSize: 10, total: 1 },
      }),
    );
    expect(vm.rows[0].orderTypeLabel).toBe('Renew');
  });

  it('detailError surfaced on the row view-model', () => {
    const vm = buildSubscriptionOrdersViewModel(
      makeOrders({
        orders: [
          {
            orderId: 'ord-x',
            orderType: 'purchase',
            orderTime: '2026-04-01',
            amount: '1',
            status: 'PAID',
            detailError: 'GetOrderDetail failed',
          },
        ],
        pagination: { page: 1, pageSize: 10, total: 1 },
      }),
    );
    expect(vm.rows[0].detailError).toBe('GetOrderDetail failed');
  });

  it('exposes columns in canonical order', () => {
    const vm = buildSubscriptionOrdersViewModel(makeOrders());
    expect(vm.columns.map((c) => c.key)).toEqual([
      'orderId',
      'subscriptionName',
      'planOrSeatName',
      'orderTypeLabel',
      'billingTerm',
      'createdAtDisplay',
      'paidAtDisplay',
      'statusLabel',
      'payableAmountDisplay',
    ]);
  });

  it('preserves exact payable strings and propagates detail hiding through JSON and human views', () => {
    const data = makeOrders({
      orders: [
        {
          orderId: 'O1',
          orderType: 'BUY',
          orderTime: '2026-11-01',
          amount: '123.45',
          currency: 'USD',
          paymentCurrency: 'CNY',
          status: 'PAID',
          listPrice: '555.00',
          payableAmount: '97.123456789011',
          detail: {
            orderId: 'O1',
            orderType: 'BUY',
            orderTime: '',
            amount: '333.00',
            status: 'PAID',
            items: [{ name: 'Plan', quantity: 1, amount: '222.00' }],
            invoiceUrl: null,
            priceHidden: true,
            listPrice: '111.00',
          },
        },
      ],
    });
    const vm = buildSubscriptionOrdersViewModel(data);
    expect(vm.rows[0]).toMatchObject({
      amountDisplay: '$****',
      payableAmountDisplay: '**** CNY',
      listPrice: null,
    });
    const json = formatSubscriptionOrdersJson(data);
    expect(JSON.stringify(json)).not.toMatch(/123\.45|555\.00|333\.00|222\.00|111\.00|97\.123/);
    expect(json).toMatchObject({
      orders: [
        {
          amount: '$****',
          payableAmount: null,
          listPrice: null,
          items: [{ amount: '$****' }],
        },
      ],
    });
    data.orders[0].detail = undefined;
    expect(buildSubscriptionOrdersViewModel(data).rows[0].payableAmountDisplay).toBe(
      '97.123456789011 CNY',
    );
  });
});
