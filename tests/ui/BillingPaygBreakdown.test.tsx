import React from 'react';
import chalk from 'chalk';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import {
  BillingPaygBreakdown,
  renderBillingPaygBreakdown,
} from '../../src/ui/BillingPaygBreakdown.js';
import { visibleWidth } from '../../src/ui/textWrap.js';
import { buildBillingPaygBreakdownViewModel } from '../../src/view-models/billing/payg-breakdown.js';
import type { BillingPaygBreakdown as Data } from '../../src/types/billing-payg.js';
import { BillingFeeTypes, renderBillingFeeTypes } from '../../src/ui/BillingFeeTypes.js';
import * as paginatedTables from '../../src/ui/paginated-table.js';
import { buildBillingFeeTypesViewModel } from '../../src/view-models/billing/filter-options.js';
import { theme } from '../../src/ui/theme.js';

const data: Data = {
  period: { from: '2026-11', to: '2026-11' },
  items: [
    {
      billingMonth: '2026-11',
      serviceName: 'A完整服务名-long-service',
      model: 'custom-model-name',
      payableAmount: '9007199254740993.123456789012',
      currency: 'CNY',
    },
  ],
  pagination: { page: 1, pageSize: 20, totalCount: 1, hasMore: false },
  collectionCompleteness: 'complete',
};

describe('Fee type option display', () => {
  it.each([0, 25])(
    'prints all %i options once in a TTY and exits, leaving copyable output',
    async (count) => {
      const descriptors = ['isTTY', 'columns', 'rows'].map((name) => ({
        name,
        descriptor: Object.getOwnPropertyDescriptor(process.stdout, name),
      }));
      Object.defineProperties(process.stdout, {
        isTTY: { configurable: true, value: true },
        columns: { configurable: true, value: 60 },
        rows: { configurable: true, value: 10 },
      });
      const pagination = vi.spyOn(paginatedTables, 'renderCollectedTable').mockResolvedValue(true);
      const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      try {
        const items = Array.from({ length: count }, (_, index) => ({
          code: `BackendCode_${String(index).padStart(2, '0')}`,
          name: `完整费用名称${index}`.repeat(8),
        }));
        const vm = buildBillingFeeTypesViewModel({ items });
        await renderBillingFeeTypes(vm);
        const raw = write.mock.calls.map(([chunk]) => String(chunk)).join('');
        const output = stripAnsi(raw);
        expect(pagination).not.toHaveBeenCalled();
        expect(output).toContain('FEE TYPES');
        for (const item of items) {
          expect(output).toContain(item.code);
          expect(output.replace(/[\s│]/g, '')).toContain(item.name);
        }
        if (!count) expect(output).toContain(vm.emptyMessage);
        expect(output.replace(/\s+/g, ' ')).toContain('Use the Code value with --fee-type');
        expect(output).not.toMatch(/Page \d|quit|scroll/);
        for (const sequence of ['\u001b[?1049h', '\u001b[?1049l', '\u001b[2J', '\u001b[3J'])
          expect(raw).not.toContain(sequence);
      } finally {
        vi.restoreAllMocks();
        for (const { name, descriptor } of descriptors) {
          if (descriptor) Object.defineProperty(process.stdout, name, descriptor);
          else Reflect.deleteProperty(process.stdout, name);
        }
      }
    },
  );

  it('preserves exact codes and Chinese names and explains the scope of historical options', () => {
    const vm = buildBillingFeeTypesViewModel({
      items: [{ code: 'BackendCode', name: '费用类型' }],
    });
    const view = render(<BillingFeeTypes vm={vm} />);
    const frame = stripAnsi(view.lastFrame() ?? '').replace(/\s+/g, ' ');
    expect(frame).toContain('BackendCode');
    expect(frame).toContain('费用类型');
    expect(frame).toContain('Note:');
    expect(frame).toContain('Use the Code value with --fee-type');
    view.unmount();
  });
  it('shows an explicit empty state without a blank table or fake categories', () => {
    const view = render(<BillingFeeTypes vm={buildBillingFeeTypesViewModel({ items: [] })} />);
    const frame = stripAnsi(view.lastFrame() ?? '').replace(/\s+/g, ' ');
    expect(frame).toContain('No fee types were found in your account history.');
    expect(frame).not.toContain('Usage');
    expect(frame).not.toContain(' │ ');
    view.unmount();
  });
});

describe('PAYG static tables and full narrow layouts', () => {
  it.each([
    { granularity: 'day' as const, width: 170 },
    { granularity: 'month' as const, width: 60 },
  ])(
    '$granularity at $width columns prints pagination and Notes once and preserves precise row amounts',
    ({ granularity, width }) => {
      const vm = buildBillingPaygBreakdownViewModel(data, granularity);
      vm.notes = ['Verified billing note.'];
      const view = render(<BillingPaygBreakdown vm={vm} width={width} />);
      try {
        const output = stripAnsi(view.lastFrame() ?? '');
        expect(output.indexOf('Page 1')).toBeGreaterThanOrEqual(0);
        expect(output).not.toMatch(/PRICE BREAKDOWN|Filtered totals/);
        expect(output.indexOf('Page 1')).toBeLessThan(output.indexOf('Verified billing note.'));
        if (granularity === 'month') {
          expect(output.replace(/\s/g, '')).toContain('9007199254740993.123456789012');
        } else {
          const amount = output
            .split('\n')
            .filter((line) => line.includes(' │ '))
            .slice(1)
            .map((line) => line.split(' │ ')[11] ?? '')
            .join('')
            .replace(/\s/g, '');
          expect(amount).toBe('¥9007199254740993.123456789012');
        }
        expect(output).toContain('—');
        expect(output.match(/\bNotes?:/g)).toHaveLength(1);
        expect(output.split('\n').every((line) => visibleWidth(line) <= width)).toBe(true);
      } finally {
        view.unmount();
      }
    },
  );
  it.each([1, 3] as const)(
    'keeps header background, white text and separator colors while wrapping static names (level=%s)',
    (level) => {
      const original = chalk.level;
      chalk.level = level;
      const vm = buildBillingPaygBreakdownViewModel(data, 'month');
      vm.rows[0][1] = 'Long service name '.repeat(10);
      vm.rows[0][2] = 'Long model name '.repeat(10);
      const view = render(<BillingPaygBreakdown vm={vm} width={80} />);
      try {
        const frame = view.lastFrame() ?? '';
        const header = frame.split('\n').find((line) => stripAnsi(line).includes(' │ ')) ?? '';
        const separator = frame.split('\n').find((line) => stripAnsi(line).includes('─┼─')) ?? '';
        const background = chalk.bgHex(theme.tableHeader.bg)('sample').split('sample')[0];
        const foreground = chalk.hex(theme.tableHeader.fg)('sample').split('sample')[0];
        expect(header).toContain(background);
        expect(header).toContain(foreground);
        expect(separator).toContain(theme.border(stripAnsi(separator).trim()));
        const service = stripAnsi(frame)
          .split('\n')
          .filter((line) => line.includes(' │ '))
          .slice(1)
          .map((line) => line.split(' │ ')[1])
          .join('')
          .replace(/\s/g, '');
        expect(service).toBe('Longservicename'.repeat(10));
      } finally {
        view.unmount();
        chalk.level = original;
      }
    },
  );

  it.each([60, 160])(
    'prints the complete long list once at %i columns and preserves scrollback',
    async (width) => {
      const descriptors = ['isTTY', 'columns', 'rows'].map((name) => ({
        name,
        descriptor: Object.getOwnPropertyDescriptor(process.stdout, name),
      }));
      Object.defineProperties(process.stdout, {
        isTTY: { configurable: true, value: true },
        columns: { configurable: true, value: width },
        rows: { configurable: true, value: 10 },
      });
      const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const items = Array.from({ length: 40 }, (_, index) => ({
        ...data.items[0]!,
        serviceName: `service-${String(index).padStart(2, '0')}`,
      }));
      try {
        const vm = buildBillingPaygBreakdownViewModel({ ...data, items }, 'month');
        await renderBillingPaygBreakdown(vm);
        const raw = write.mock.calls.map(([chunk]) => String(chunk)).join('');
        const output = stripAnsi(raw);
        expect(output.split(vm.title)).toHaveLength(2);
        for (const item of items) expect(output).toContain(item.serviceName);
        expect(output).toContain('9007199254740993.123456789012');
        for (const sequence of ['\u001b[?1049h', '\u001b[2J', '\u001b[3J'])
          expect(raw).not.toContain(sequence);
      } finally {
        vi.restoreAllMocks();
        for (const { name, descriptor } of descriptors) {
          if (descriptor) Object.defineProperty(process.stdout, name, descriptor);
          else Reflect.deleteProperty(process.stdout, name);
        }
      }
    },
  );

  it('keeps twelve daily columns and all wrapped values at 160 columns', () => {
    const vm = buildBillingPaygBreakdownViewModel(data, 'day');
    const names = [
      '完整服务名称'.repeat(8),
      '完整模型名称'.repeat(8),
      'Output',
      '工作空间全名'.repeat(8),
    ];
    vm.rows = [
      [
        '2026-11-09',
        names[0],
        names[1],
        'Inference usage',
        names[2],
        '9007199254740993 Tokens',
        names[3],
        'Complete API key description',
        'full-api-key-id',
        'Usage',
        'cn-beijing',
        '¥123456789.123456789012',
      ],
    ];
    const view = render(<BillingPaygBreakdown vm={vm} width={160} />);
    const frame = stripAnsi(view.lastFrame() ?? '');
    const lines = frame.split('\n').filter((line) => line.includes(' │ '));
    expect(lines[0].split(' │ ').map((cell) => cell.trim())).toEqual(vm.headers);
    expect(lines.every((line) => visibleWidth(line) <= 160)).toBe(true);
    for (const index of vm.headers.map((_, i) => i))
      expect(
        lines
          .slice(1)
          .map((line) => line.split('│')[index].replace(/\s/g, ''))
          .join(''),
      ).toBe(vm.rows[0][index].replace(/\s/g, ''));
    view.unmount();
    const narrow = render(<BillingPaygBreakdown vm={vm} width={60} />);
    const narrowFrame = stripAnsi(narrow.lastFrame() ?? '');
    expect(narrowFrame).toContain('Widen the terminal');
    expect(narrowFrame).toContain('full-api-key-id');
    expect(narrowFrame).toContain('¥123456789.123456789012');
    narrow.unmount();
  });
  it.each([60, 120])(
    'preserves full names and exact amounts at %i columns and picks the layout using actual width',
    (width) => {
      const vm = buildBillingPaygBreakdownViewModel(data, 'month');
      const view = render(<BillingPaygBreakdown vm={vm} width={width} />);
      const frame = stripAnsi(view.lastFrame() ?? '');
      expect(frame).toContain('A完整服务名-long-service');
      expect(frame).toContain('9007199254740993.123456789012');
      expect(frame).not.toContain('Filtered totals');
      expect(frame.match(/Page 1/g)).toHaveLength(1);
      if (width === 60) expect(frame).toContain('Widen the terminal');
      else expect(frame).toContain('│');
      view.unmount();
    },
  );

  it('does not draw an empty table or a width hint for an empty result', () => {
    const vm = buildBillingPaygBreakdownViewModel(
      { ...data, items: [], pagination: { ...data.pagination, totalCount: 0 } },
      'month',
    );
    const view = render(<BillingPaygBreakdown vm={vm} width={60} />);
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('No billing items matched the selected filters.');
    expect(frame).not.toContain('│');
    expect(frame).not.toContain('Widen the terminal');
    view.unmount();
  });

  it.each([60, 160])(
    'uses only placeholders for missing values at %i columns without extra notes or raw diagnostics',
    (width) => {
      const vm = buildBillingPaygBreakdownViewModel(
        {
          ...data,
          items: [{ ...data.items[0]!, payableAmount: null }],
          diagnostics: [
            {
              api: 'MaasListConsumeSummary',
              errorCode: 'INCOMPLETE_AMOUNT',
              errorMessage: 'RequireAmount is unavailable; the monthly group amount is unknown.',
            },
          ],
        },
        'month',
      );
      const view = render(<BillingPaygBreakdown vm={vm} width={width} />);
      const frame = stripAnsi(view.lastFrame() ?? '');
      expect(frame).toContain('—');
      expect(frame).not.toContain('Filtered totals');
      expect(frame).not.toContain('indicates unavailable billing information');
      expect(frame).not.toMatch(/MaasListConsumeSummary|RequireAmount|unknown/);
      view.unmount();
    },
  );
});
