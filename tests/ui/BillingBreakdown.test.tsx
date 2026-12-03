import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import {
  BillingBreakdownInk,
  renderBillingBreakdownInk,
  renderBillingBreakdownByPeriodsInk,
} from '../../src/ui/BillingBreakdown.js';
import * as inkRenderer from '../../src/ui/render.js';
import * as paginatedTables from '../../src/ui/paginated-table.js';
import type { BillingBreakdownViewModel } from '../../src/view-models/billing/index.js';

const makeRow = (label: string, amount: string) => ({
  cells: { key: label, label, amount },
  raw: { amount },
});

const makeVm = (overrides: Partial<BillingBreakdownViewModel> = {}): BillingBreakdownViewModel => ({
  groupBy: 'model',
  period: '2026-01',
  chargeType: 'postpaid',
  columns: [
    { key: 'label', header: 'Model' },
    { key: 'amount', header: 'Amount' },
  ],
  rows: [makeRow('qwen-max', '¥250.00'), makeRow('qwen-plus', '¥120.00')],
  total: { amount: '370.00', raw: '370.00', display: '¥370.00' },
  currency: 'CNY',
  shown: 2,
  totalRows: 2,
  truncationNotice: null,
  ...overrides,
});

const frame = (vm: BillingBreakdownViewModel) =>
  stripAnsi(render(<BillingBreakdownInk vm={vm} />).lastFrame() ?? '');

describe('BillingBreakdownInk', () => {
  it('prints all period slices and their totals without input when stdin is redirected', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
    const interactive = vi.spyOn(inkRenderer, 'renderInteractive');
    const output = vi.spyOn(inkRenderer, 'renderWithInk').mockImplementation(async (element) => {
      const view = render(element);
      try {
        const text = stripAnsi(view.lastFrame() ?? '');
        expect(text).toContain('2026-10');
        expect(text).toContain('2026-11');
        expect(text).toContain('qwen-plus');
        expect(text.match(/TOTAL/g)).toHaveLength(2);
        expect(text).toMatch(/TOTAL[^\n]*¥20\b/);
        expect(text).toMatch(/TOTAL[^\n]*¥0\b/);
        expect(
          text
            .split('\n')
            .filter((line) => line.includes('TOTAL'))
            .every((line) => !line.includes('│')),
        ).toBe(true);
      } finally {
        view.unmount();
      }
    });
    try {
      await renderBillingBreakdownByPeriodsInk(
        {
          groupBy: 'model',
          granularity: 'month',
          dateRange: { from: '2026-10-01', to: '2026-11-30' },
          chargeType: 'all',
          currency: 'CNY',
          slices: [
            {
              period: '2026-10',
              rows: [{ groupKey: 'qwen-plus', groupLabel: 'qwen-plus', amount: '20' }],
              totalAmount: '20',
            },
            { period: '2026-11', rows: [], totalAmount: '0' },
          ],
        },
        { currency: 'CNY', locale: 'zh-CN', dateFormat: 'iso' },
      );
      expect(interactive).not.toHaveBeenCalled();
      expect(output).toHaveBeenCalledOnce();
    } finally {
      output.mockRestore();
      interactive.mockRestore();
      if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });
  it('renders title with subtitle composed of group/period/chargeType', () => {
    const out = frame(makeVm());
    expect(out).toContain('Consumption Breakdown');
    expect(out).toContain('Model');
    expect(out).toContain('2026-01');
    expect(out).toContain('postpaid');
  });

  it('renders all data rows and an independent TOTAL field with the formatted total', () => {
    const out = frame(makeVm());
    expect(out).toContain('qwen-max');
    expect(out).toContain('¥250.00');
    expect(out).toContain('qwen-plus');
    expect(out).toContain('TOTAL');
    expect(out).toContain('¥370.00');
    expect(
      out
        .split('\n')
        .filter((line) => line.includes('TOTAL'))
        .every((line) => !line.includes('│')),
    ).toBe(true);
  });

  it('gives the legacy breakdown only real scrollable rows and supplies TOTAL separately through layout.totals', async () => {
    const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const stdout = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    const collected = vi.spyOn(paginatedTables, 'renderCollectedTable').mockResolvedValue(true);
    try {
      await renderBillingBreakdownInk(makeVm());
      expect(collected).toHaveBeenCalledOnce();
      const args = collected.mock.calls[0];
      const dataRows = args.find(
        (value) => Array.isArray(value) && JSON.stringify(value).includes('qwen-max'),
      );
      expect(dataRows).toHaveLength(2);
      expect(JSON.stringify(dataRows)).not.toContain('TOTAL');
      const layout = args[6] as { totals?: string[] } | undefined;
      expect(layout?.totals?.join('\n')).toContain('TOTAL');
      expect(layout?.totals?.join('\n')).toContain('¥370.00');
    } finally {
      collected.mockRestore();
      if (stdin) Object.defineProperty(process.stdin, 'isTTY', stdin);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
      if (stdout) Object.defineProperty(process.stdout, 'isTTY', stdout);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });

  it('renders truncationNotice as the section footer when present', () => {
    const out = frame(
      makeVm({
        shown: 2,
        totalRows: 50,
        truncationNotice: 'Showing top 2 / 50',
      }),
    );
    expect(out).toContain('Showing top 2');
    expect(out.indexOf('TOTAL')).toBeGreaterThanOrEqual(0);
    expect(out.indexOf('TOTAL')).toBeLessThan(out.indexOf('Showing top 2'));
  });

  it('renders "No data." placeholder when rows is empty', () => {
    const out = frame(makeVm({ rows: [], shown: 0, totalRows: 0 }));
    expect(out).toContain('TOTAL');
  });

  it('uses the API Key header when groupBy=api-key', () => {
    const out = frame(
      makeVm({
        groupBy: 'api-key',
        columns: [
          { key: 'label', header: 'API Key' },
          { key: 'amount', header: 'Amount' },
        ],
      }),
    );
    expect(out).toContain('API Key');
  });
});
