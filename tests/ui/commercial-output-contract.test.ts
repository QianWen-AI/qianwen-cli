import chalk from 'chalk';
import { describe, expect, it } from 'vitest';
import {
  commercialTableLayout,
  commercialOutputLines,
  commercialWidth,
} from '../../src/ui/commercialOutput.js';
import React from 'react';
import { render } from 'ink-testing-library';
import { CommercialOutput } from '../../src/ui/CommercialDisplay.js';
import { stripAnsi, visibleWidth } from '../../src/ui/textWrap.js';
import { wrappedTableLines } from '../../src/ui/wrappedTable.js';
import { billingOverviewSpec } from '../../src/ui/billingCommercial.js';
import type { BillingOverviewViewModel } from '../../src/view-models/billing/overview.js';

const schemas = [
  {
    name: 'billing overview',
    headers: ['Month', 'PAYG', 'Subscription', 'Total', 'Currency'],
  },
  {
    name: 'billing total-due',
    headers: ['Unpaid Amount', 'Currency'],
  },
  {
    name: 'billing payg-breakdown daily',
    headers: [
      'Bill Date',
      'Service',
      'Model',
      'Usage Type',
      'Token Type',
      'Usage',
      'Payable Amount',
      'Workspace Name',
      'API Key Description',
      'API Key ID',
      'Fee Type',
    ],
  },
  {
    name: 'subscription orders',
    headers: [
      'Order ID',
      'Subscription Name',
      'Plan/Seat Name',
      'Type',
      'Term',
      'Created At',
      'Paid At',
      'Status',
      'Payable',
    ],
  },
  {
    name: 'subscription tokenplan seats',
    headers: [
      'SEAT ID',
      'SEAT TYPE',
      'SEAT STATUS',
      'ASSIGNMENT',
      'MEMBER',
      'MEMBER ID',
      'TOTAL CREDITS',
      'REMAINING CREDITS',
    ],
  },
  {
    name: 'subscription tokenplan addons list',
    headers: [
      'Add-on ID',
      'Status',
      'Start At',
      'End At',
      'Total Credits',
      'Remaining Credits',
      'Remaining (%)',
    ],
  },
];

describe('Consistent ConHost width thresholds for text and table', () => {
  it.each([41, 42])('reserves the safety column only once at an actual width of %s', (columns) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const terminal = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    const termProgram = process.env.TERM_PROGRAM;
    const wtSession = process.env.WT_SESSION;
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: columns });
    delete process.env.TERM_PROGRAM;
    delete process.env.WT_SESSION;
    const spec = {
      headers: ['Code', 'Name'],
      rows: [['code-1', '中文名称'.repeat(8)]],
      minWidths: [16, 21],
    };
    const view = render(React.createElement(CommercialOutput, { spec }));
    try {
      const text = commercialOutputLines(spec, commercialWidth()).map((line) => line.trimEnd());
      const table = stripAnsi(view.lastFrame() ?? '')
        .split('\n')
        .map((line) => line.trimEnd());
      expect(table).toEqual(text);
      expect(table.some((line) => line.includes(' │ '))).toBe(columns === 42);
      expect(table.every((line) => visibleWidth(line) < columns)).toBe(true);
    } finally {
      view.unmount();
      Object.defineProperty(process, 'platform', platform);
      if (terminal) Object.defineProperty(process.stdout, 'columns', terminal);
      else Reflect.deleteProperty(process.stdout, 'columns');
      if (termProgram === undefined) delete process.env.TERM_PROGRAM;
      else process.env.TERM_PROGRAM = termProgram;
      if (wtSession === undefined) delete process.env.WT_SESSION;
      else process.env.WT_SESSION = wtSession;
    }
  });
});

function plainLines(lines: string[]): string[] {
  return lines.map((line) => stripAnsi(line).trimEnd());
}

function compact(value: string): string {
  return stripAnsi(value).replace(/\s/gu, '');
}

function columnValues(lines: string[], index: number): string {
  return lines
    .slice(2)
    .map((line) => stripAnsi(line).split('│')[index]?.trim() ?? '')
    .join('');
}

function itemBlocks(lines: string[]): { number: number; lines: string[] }[] {
  const items: { number: number; lines: string[] }[] = [];
  for (const line of plainLines(lines)) {
    const match = /^Item (\d+)$/u.exec(line.trim());
    if (match) {
      items.push({ number: Number(match[1]), lines: [] });
    } else {
      items.at(-1)?.lines.push(line);
    }
  }
  return items;
}

function fieldValue(lines: string[], headers: string[], header: string): string {
  const start = lines.findIndex((line) => line.trimStart().startsWith(`${header}:`));
  expect(start, `missing field ${header}`).toBeGreaterThanOrEqual(0);
  const values = [lines[start]!.trimStart().slice(header.length + 1)];
  for (const line of lines.slice(start + 1)) {
    if (headers.some((label) => line.trimStart().startsWith(`${label}:`))) break;
    values.push(line);
  }
  return compact(values.join(''));
}

describe('Static billing overview pagination', () => {
  it.each([0, 1, 20, 22])('reports all %s rows as one page in narrow and wide output', (count) => {
    const vm: BillingOverviewViewModel = {
      period: '2025-04 → 2026-11',
      chargeType: 'all',
      headers: ['Month', 'PAYG', 'Subscription', 'Total', 'Currency'],
      rows: Array.from({ length: count }, (_, index) => [
        `cycle-${index + 1}`,
        '1.00',
        '2.00',
        '3.00',
        'CNY',
      ]),
      notes: [],
    };
    const before = JSON.stringify(vm);
    const spec = billingOverviewSpec(vm);
    expect(spec.rows).toBe(vm.rows);
    expect(spec.footer).toBe(
      `Page 1/1 | Page size ${count || 20} | Showing ${count} of ${count} | Has more: no`,
    );
    expect(spec.wideFooter).toBe(`Page 1/1 (${count} items)`);
    for (const width of [40, 120]) {
      const lines = commercialOutputLines(spec, width);
      const view = render(React.createElement(CommercialOutput, { spec, width }));
      try {
        expect(plainLines((view.lastFrame() ?? '').split('\n'))).toEqual(plainLines(lines));
        const output = lines.join('\n');
        expect(output.match(/Page 1\/1/g)).toHaveLength(1);
        expect(output).not.toMatch(/Page 1\/2|Has more: yes/);
        if (count) {
          expect(output).toContain('cycle-1');
          expect(output).toContain(`cycle-${count}`);
        } else {
          expect(output.replace(/\s+/g, ' ')).toContain(
            'No billed consumption found for the selected period.',
          );
        }
        if (width === 40) {
          expect(output).toContain(`Page size ${count || 20}`);
          expect(output).toContain(`Showing ${count}/${count}`);
          expect(output).toContain('Has more: no');
        }
      } finally {
        view.unmount();
      }
    }
    expect(JSON.stringify(vm)).toBe(before);
  });
});

describe('Full-table totals independent of data rows', () => {
  it.each([40, 120])(
    'at %s columns, text and table show row details, pagination, totals, and Notes once in that order',
    (width) => {
      const totals = ['ALL MATCHES: 120.123456789012 CNY', 'ALL MATCHES: 0 USD', 'ALL MATCHES: —'];
      const spec = {
        title: 'BILLING FIXTURE',
        headers: ['Complete identifier', 'Verified amount'],
        rows: [['row-one', '1.00 CNY']],
        minWidths: [24, 20],
        after: ['Record detail: preserved'],
        footer: 'Page 1/2 | Page size 1 | Showing 1 of 2 | Has more: yes',
        totals,
        notes: ['Verified totals note.'],
      };
      const text = commercialOutputLines(spec, width);
      const view = render(React.createElement(CommercialOutput, { spec, width }));
      try {
        const table = stripAnsi(view.lastFrame() ?? '')
          .split('\n')
          .map((line) => line.trimEnd());
        expect(table).toEqual(text.map((line) => line.trimEnd()));
        const output = text.join('\n');
        expect(output.indexOf('Record detail')).toBeLessThan(output.indexOf('Page 1/2'));
        expect(output.indexOf('Page 1/2')).toBeLessThan(output.indexOf('ALL MATCHES'));
        expect(output.indexOf('ALL MATCHES')).toBeLessThan(output.indexOf('Verified totals note.'));
        for (const total of totals) expect(compact(output)).toContain(compact(total));
        expect(output.match(/ALL MATCHES/g)).toHaveLength(3);
        expect(output.match(/\bNotes?:/g)).toHaveLength(1);
        expect(text.every((line) => visibleWidth(line) <= width)).toBe(true);
        expect(output).not.toContain('…');
      } finally {
        view.unmount();
      }
    },
  );
});

describe('Explicit minimum column widths in billing and subscription output', () => {
  const columns = [
    { key: 'id', header: 'ID', minWidth: 12 },
    { key: 'name', header: 'Name', minWidth: 16 },
    { key: 'amount', header: 'Amount', minWidth: 14, align: 'right' as const },
  ];
  const row = {
    id: `identifier-${'segment-'.repeat(12)}tail`,
    name: '完整业务名称'.repeat(16),
    amount: '-9007199254740993.123456789012',
  };
  const wrapKeys = new Set(columns.map((column) => column.key));

  it('keeps all columns and wraps cells when their minimum widths fit', () => {
    const lines = wrappedTableLines(columns, [row], 53, wrapKeys);
    expect(lines).not.toBeNull();
    const rendered = lines!;
    expect(rendered.length).toBeGreaterThan(3);
    expect(rendered.every((line) => visibleWidth(line) <= 53)).toBe(true);
    const headerCells = rendered[0]!.split(' │ ');
    expect(headerCells).toHaveLength(columns.length);
    for (const [index, column] of columns.entries()) {
      expect(visibleWidth(headerCells[index]!)).toBeGreaterThanOrEqual(column.minWidth);
      expect(compact(columnValues(rendered, index))).toBe(
        compact(row[column.key as keyof typeof row]),
      );
    }
  });

  it('does not shrink columns below their explicit minimums even when every column can wrap', () => {
    // The minima occupy 42 columns; the two separators need another 6.
    expect(wrappedTableLines(columns, [row], 47, wrapKeys)).toBeNull();
  });
});

describe('Shared wide and narrow layouts for billing and subscription commands', () => {
  it.each(schemas)(
    '$name preserves all documented columns and full long fields at wide widths',
    ({ headers }) => {
      const values = headers.map((_, index) => `cell${index}_${'payload'.repeat(16)}_tail${index}`);
      const width = 156;
      const layout = commercialTableLayout(headers, [values], width, {
        minWidths: headers.map(visibleWidth),
      });

      expect(layout.narrow).toBe(false);
      expect(layout.lines.length).toBeGreaterThan(3);
      expect(layout.lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(layout.lines[0]!.split('│').map((cell) => cell.trim())).toEqual(headers);
      for (const [index, value] of values.entries()) {
        expect(compact(columnValues(layout.lines, index))).toBe(compact(value));
      }
      expect(layout.lines.join('\n')).not.toContain('…');
      expect(layout.lines.join('\n')).not.toContain('\u001b');
    },
  );

  it.each(schemas)(
    '$name preserves all fields and continues numbering across pages in the narrow item layout',
    ({ headers }) => {
      const rows = [1, 2].map((item) =>
        headers.map((_, index) => `item${item}_field${index}_${'完整值'.repeat(10)}_end`),
      );
      const minWidths = headers.map(visibleWidth);
      const minimumTableWidth =
        minWidths.reduce((sum, minimum) => sum + minimum, 0) + 3 * (headers.length - 1);
      const width = Math.min(26, minimumTableWidth - 1);
      const layout = commercialTableLayout(headers, rows, width, {
        minWidths,
        itemOffset: 20,
      });

      expect(layout.narrow).toBe(true);
      expect(layout.lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      const items = itemBlocks(layout.lines);
      expect(items.map((item) => item.number)).toEqual([21, 22]);
      for (const [rowIndex, row] of rows.entries()) {
        for (const [columnIndex, header] of headers.entries()) {
          expect(fieldValue(items[rowIndex]!.lines, headers, header)).toBe(
            compact(row[columnIndex]!),
          );
        }
      }
      expect(layout.lines.join('\n')).not.toContain('…');
    },
  );

  it('counts minimum column widths, separators, and caller indentation in the required table width', () => {
    const headers = ['ID', 'Name'];
    const rows = [['short-id', 'short-name']];
    const options = { minWidths: [20, 20] };

    const wide = commercialTableLayout(headers, rows, 44, options);
    expect(wide.narrow).toBe(false);
    expect(wide.lines[0]!.split(' │ ').every((cell) => visibleWidth(cell) >= 20)).toBe(true);

    const terminalWidth = 46;
    const callerIndent = 4;
    const narrow = commercialTableLayout(headers, rows, terminalWidth - callerIndent, options);
    expect(narrow.narrow).toBe(true);
    expect(itemBlocks(narrow.lines).map((item) => item.number)).toEqual([1]);
    expect(narrow.lines.every((line) => visibleWidth(line) + callerIndent <= terminalWidth)).toBe(
      true,
    );
  });

  it('does not clip CJK headers to a smaller minWidth and counts header width and trailing column space at the layout boundary', () => {
    const headers = ['项目编号', '业务名称'];
    const rows = [['record', 'name']];
    const options = { minWidths: [2, 2] };

    // Two 8-column headers, one 3-column separator and the styled header's final space.
    const wide = commercialTableLayout(headers, rows, 20, options);
    expect(wide.narrow).toBe(false);
    expect(wide.lines[0]!.split('│').map((cell) => cell.trim())).toEqual(headers);
    expect(wide.lines.every((line) => visibleWidth(line) <= 20)).toBe(true);

    const narrow = commercialTableLayout(headers, rows, 19, options);
    expect(narrow.narrow).toBe(true);
    expect(narrow.lines.every((line) => visibleWidth(line) <= 19)).toBe(true);
    const items = itemBlocks(narrow.lines);
    expect(items).toHaveLength(1);
    for (const [index, header] of headers.entries()) {
      expect(fieldValue(items[0]!.lines, headers, header)).toBe(rows[0]![index]);
    }
  });

  it('prints complete plain text without ANSI escapes even when the input is styled', () => {
    const headers = ['ID', 'Name'];
    const values = ['long-id-'.repeat(10), `\u001b[32m${'业务名称'.repeat(20)}\u001b[0m`];
    const layout = commercialTableLayout(headers, [values], 48, {
      minWidths: [10, 12],
    });

    expect(layout.narrow).toBe(false);
    expect(layout.lines.every((line) => visibleWidth(line) <= 48)).toBe(true);
    expect(layout.lines.join('\n')).not.toContain('\u001b');
    for (const [index, value] of values.entries()) {
      expect(compact(columnValues(layout.lines, index))).toBe(compact(value));
    }
  });

  it.each([26, 156])(
    'preserves real zero and unknown placeholders as distinct values at %i columns',
    (width) => {
      const headers = ['ID', 'TOTAL CREDITS', 'REMAINING CREDITS'];
      const values = ['synthetic-credit-record', '0', '—'];
      const layout = commercialTableLayout(headers, [values], width, {
        minWidths: [12, 13, 17],
      });

      expect(layout.narrow).toBe(width === 26);
      if (layout.narrow) {
        const items = itemBlocks(layout.lines);
        expect(items).toHaveLength(1);
        for (const [index, header] of headers.entries()) {
          expect(fieldValue(items[0]!.lines, headers, header)).toBe(values[index]);
        }
      } else {
        for (const [index, value] of values.entries()) {
          expect(columnValues(layout.lines, index)).toBe(value);
        }
      }
    },
  );

  it.each([26, 156])(
    'uses the same field and wrapping rules for text and table at %i columns',
    (width) => {
      const previous = chalk.level;
      chalk.level = 3;
      try {
        const headers = ['Order ID', 'Subscription Name', 'Payable'];
        const rows = [
          ['order-'.repeat(18), '中文订阅名称'.repeat(20), '-9007199254740993.123456789012 CNY'],
        ];
        const options = { minWidths: [10, 17, 14], itemOffset: 40 };
        const text = commercialTableLayout(headers, rows, width, options);
        const table = commercialTableLayout(headers, rows, width, { ...options, styled: true });

        expect(table.narrow).toBe(text.narrow);
        expect(plainLines(table.lines)).toEqual(plainLines(text.lines));
        expect(text.lines.join('\n')).not.toContain('\u001b');
        expect(table.lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      } finally {
        chalk.level = previous;
      }
    },
  );

  it.each([26, 156])(
    'does not invent items or field values for empty records at %i columns',
    (width) => {
      const layout = commercialTableLayout(['ID', 'Name'], [], width, {
        minWidths: [10, 12],
        itemOffset: 20,
      });

      expect(layout.lines).toEqual([]);
    },
  );
});
