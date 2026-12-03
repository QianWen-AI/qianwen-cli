import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import chalk from 'chalk';

afterEach(cleanup);
import {
  SubscriptionOrdersInk,
  SUBSCRIPTION_ORDERS_COLUMNS,
  buildSubscriptionOrdersRows,
  subscriptionOrderPageLines,
} from '../../src/ui/SubscriptionOrders.js';
import { Table } from '../../src/ui/Table.js';
import { visibleWidth } from '../../src/ui/textWrap.js';
import { theme } from '../../src/ui/theme.js';
import { render as renderInk } from 'ink';
import { PassThrough } from 'node:stream';
import { COMMERCIAL_MIN_WIDTHS } from '../../src/ui/commercialOutput.js';
import type { SubscriptionOrdersViewModel } from '../../src/view-models/subscription/index.js';

const makeRow = (overrides: Partial<SubscriptionOrdersViewModel['rows'][number]> = {}) => ({
  orderId: 'ord-001',
  orderType: 'purchase',
  orderTypeLabel: 'Purchase',
  orderTime: '2026-01-15',
  amountDisplay: '¥99',
  amountRaw: '99',
  amount: '¥99',
  currency: 'CNY',
  status: 'PAID',
  statusLabel: 'Paid',
  statusColor: 'green' as const,
  detailError: null,
  ...overrides,
});

const makeVm = (
  overrides: Partial<SubscriptionOrdersViewModel> = {},
): SubscriptionOrdersViewModel => ({
  rows: [makeRow()],
  columns: [
    { key: 'orderId', header: 'Order ID' },
    { key: 'orderTypeLabel', header: 'Type' },
    { key: 'orderTime', header: 'Time' },
    { key: 'amountDisplay', header: 'Amount' },
    { key: 'statusLabel', header: 'Status' },
  ],
  pagination: { page: 1, pageSize: 10, total: 1 },
  diagnostics: [],
  diagnosticNote: null,
  isEmpty: false,
  emptyPlaceholder: 'No orders',
  pagingNote: 'Page 1 • Showing 1–1 of 1',
  summaryLine: '1 order',
  page: 1,
  pageSize: 10,
  totalCount: 1,
  ...overrides,
});

const frame = (vm: SubscriptionOrdersViewModel) =>
  stripAnsi(render(<SubscriptionOrdersInk vm={vm} />).lastFrame() ?? '');

describe('SubscriptionOrdersInk', () => {
  it.each([1, 3] as const)(
    'retains table styles when order names wrap at colour level %s',
    (level) => {
      const previous = chalk.level;
      chalk.level = level;
      try {
        const row = makeRow({
          orderId: '2007558132151234',
          subscriptionName: 'Token Plan Team Edition – Add-On Pack',
          planOrSeatName: 'Token Plan Team Edition – Add-On Pack ×1',
          billingTerm: 'monthly',
          createdAtDisplay: '2026-07-15T04:54:02.000Z',
          paidAtDisplay: '2026-07-15T04:54:03.000Z',
          payableAmountDisplay: '¥500.00',
        });
        const lines = subscriptionOrderPageLines(
          buildSubscriptionOrdersRows(makeVm({ rows: [row] })),
          168,
        )!;
        const plain = lines.map(stripAnsi);
        expect(lines[0]).toContain(chalk.bgHex(theme.tableHeader.bg)('marker').split('marker')[0]);
        expect(lines[0]).toContain(chalk.hex(theme.tableHeader.fg)('marker').split('marker')[0]);
        expect(lines[0]).toContain('\u001b[1m');
        expect(lines[1]).toBe(theme.border(plain[1]));
        expect(lines[2]).toContain(theme.border(' │ '));
        expect(lines[2]).toContain(theme.success('Paid'));
        expect(plain[0].split(' │ ').map((cell) => cell.trim())).toEqual(
          SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
        );
        expect(plain.length).toBeGreaterThan(3);
        for (const [index, value] of [
          [1, row.subscriptionName],
          [2, row.planOrSeatName],
        ] as const)
          expect(
            plain
              .slice(2)
              .map((line) => line.split(' │ ')[index].trim())
              .filter(Boolean)
              .join(' '),
          ).toBe(value);
        expect(plain[2]).toContain(row.orderId);
        expect(plain[2]).toContain(row.payableAmountDisplay);
        expect(lines.every((line) => visibleWidth(line) <= 168)).toBe(true);
      } finally {
        chalk.level = previous;
      }
    },
  );
  it('wraps only names at 160 columns and restores wide tables or complete narrow fields', () => {
    const row = {
      orderId: '2007558132151234',
      subscriptionName: '完整订阅名称'.repeat(8),
      planOrSeatName: '完整席位名称'.repeat(8),
      orderTypeLabel: 'Purchase',
      billingTerm: 'monthly',
      createdAt: '2026-11-01 08:00:00',
      paidAt: '2026-11-01 08:00:01',
      statusLabel: 'Paid',
      amount: '¥123456789.123456789012',
    };
    const lines = subscriptionOrderPageLines([row], 160)!.map(stripAnsi);
    expect(lines[0].split(' │ ').map((cell) => cell.trim())).toEqual(
      SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
    );
    expect(lines.every((line) => visibleWidth(line) <= 160)).toBe(true);
    expect(lines[2]).toContain(row.orderId);
    expect(
      lines
        .slice(2)
        .map((line) => line.split(' │ ')[8].trim())
        .join(''),
    ).toBe(row.amount);
    for (const [index, key] of [
      [1, 'subscriptionName'],
      [2, 'planOrSeatName'],
    ] as const)
      expect(
        lines
          .slice(2)
          .map((line) => line.split(' │ ')[index].trim())
          .join(''),
      ).toBe(row[key]);
    const narrow = subscriptionOrderPageLines([row], 60)!.join('\n');
    expect(narrow).toContain('Item 1');
    expect(narrow).toContain(row.orderId);
    expect(narrow).toContain(row.amount);
    expect(subscriptionOrderPageLines([row], 400)?.join('\n')).toContain(row.amount);
  });
  it('switches layout at the measured full table width, including CJK, ANSI and header padding', async () => {
    const data = [{ orderId: '完整订单编号'.repeat(5), statusLabel: '\u001b[32mPaid\u001b[39m' }];
    const stdout = new PassThrough();
    Object.defineProperty(stdout, 'columns', { value: 300 });
    let frame = '';
    stdout.on('data', (chunk: Buffer) => {
      frame += stripAnsi(chunk.toString());
    });
    // Ink deliberately omits resize listeners in CI; set the width before rendering.
    const screen = renderInk(
      <Table columns={SUBSCRIPTION_ORDERS_COLUMNS} data={data} paddingLeft={0} />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        debug: true,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );
    const exited = screen.waitUntilExit();
    try {
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      screen.unmount();
      await exited;
      stdout.destroy();
    }
    expect(Math.max(...frame.split('\n').map(visibleWidth))).toBeGreaterThan(100);
    // Ink trims trailing blanks, but Table reserves one for its header background.
    const tableWidth = Math.max(...frame.split('\n').map(visibleWidth)) + 1;
    expect(subscriptionOrderPageLines(data, tableWidth)?.[0]).toContain(' │ ');
    expect(subscriptionOrderPageLines(data, tableWidth + 1)?.[0]).toContain(' │ ');
    const minimumWidth =
      COMMERCIAL_MIN_WIDTHS.orders.reduce((sum, width) => sum + width, 0) +
      (SUBSCRIPTION_ORDERS_COLUMNS.length - 1) * 3 +
      1;
    const narrow = subscriptionOrderPageLines(data, minimumWidth - 1)!.map(stripAnsi);
    expect(narrow[0]).toBe('Item 1');
    expect(narrow.join('\n').replace(/\s/g, '')).toContain(data[0].orderId);
    for (const column of SUBSCRIPTION_ORDERS_COLUMNS)
      expect(narrow.some((line) => line.startsWith(`${column.header}:`))).toBe(true);
    for (const width of [minimumWidth, minimumWidth + 1]) {
      const lines = subscriptionOrderPageLines(data, width)!.map(stripAnsi);
      expect(lines[0].split(' │ ').map((cell) => cell.trim())).toEqual(
        SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
      );
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(
        lines
          .slice(2)
          .map((line) => line.split(' │ ')[0].trim())
          .join(''),
      ).toBe(data[0].orderId);
    }
  });
  it('keeps the domestic nine-column order with currency included in payable', () => {
    expect(SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header)).toEqual([
      'Order ID',
      'Subscription Name',
      'Plan/Seat Name',
      'Type',
      'Term',
      'Created At',
      'Paid At',
      'Status',
      'Payable',
    ]);
  });
  it('renders title, paging note, and a populated row', () => {
    const out = frame(makeVm());
    expect(out).toContain('SUBSCRIPTION ORDERS');
    expect(out).toContain('ord-001');
    expect(out).toContain('Purchase');
    expect(out).toContain('2026-01-15');
    expect(out).toContain('¥99');
    expect(out).toContain('Paid');
    expect(out).toContain('Showing 1');
  });

  it('renders empty state with placeholder text when isEmpty', () => {
    const out = frame(
      makeVm({
        rows: [],
        isEmpty: true,
        emptyPlaceholder: 'No orders',
        pagingNote: 'No orders',
      }),
    );
    expect(out).toContain('SUBSCRIPTION ORDERS');
    expect(out).toContain('No orders');
  });

  it('marks status with (!) suffix when row has detailError', () => {
    const out = frame(
      makeVm({
        rows: [
          makeRow({
            status: 'PAID',
            statusLabel: 'Paid',
            statusColor: 'green',
            detailError: 'fetch failed',
          }),
        ],
      }),
    );
    expect(out).toContain('Paid (!)');
  });

  it('renders diagnostics line when diagnostics are present', () => {
    const out = frame(
      makeVm({
        diagnosticNote: '2 diagnostic(s) — see --format json',
        diagnostics: [
          { api: 'QueryOrder', errorCode: 'Timeout', errorMessage: 'gateway' },
          { api: 'QueryOrder', errorCode: 'Timeout', errorMessage: 'gateway' },
        ],
      }),
    );
    expect(out).toMatch(/2 diagnostic\(s\)/);
  });

  it('does not render diagnostics line when none', () => {
    const out = frame(makeVm({ diagnostics: [] }));
    expect(out).not.toMatch(/detail call\(s\) failed/);
  });

  it('renders multiple rows in order', () => {
    const out = frame(
      makeVm({
        rows: [
          makeRow({ orderId: 'a-1', orderTypeLabel: 'Purchase' }),
          makeRow({ orderId: 'a-2', orderTypeLabel: 'Renew' }),
          makeRow({ orderId: 'a-3', orderTypeLabel: 'Refund' }),
        ],
      }),
    );
    expect(out).toContain('a-1');
    expect(out).toContain('a-2');
    expect(out).toContain('a-3');
    expect(out).toContain('Renew');
    expect(out).toContain('Refund');
  });
});

describe('Static order pagination summaries', () => {
  it.each([40, 60])(
    'preserves all summary fields for static and out-of-range empty pages at %s columns',
    (width) => {
      const previous = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
      Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
      try {
        for (const empty of [false, true]) {
          const output = frame(
            makeVm({
              rows: empty ? [] : [makeRow()],
              isEmpty: empty,
              pagingNote: 'Page 9/2 | Page size 20 | Showing 0 of 25 | Has more: no',
            }),
          );
          expect(output.replace(/\s/g, '')).toContain('Page9/2Pagesize20Showing0/25Hasmore:no');
          expect(output).not.toContain('…');
        }
      } finally {
        if (previous) Object.defineProperty(process.stdout, 'columns', previous);
        else Reflect.deleteProperty(process.stdout, 'columns');
      }
    },
  );
});
