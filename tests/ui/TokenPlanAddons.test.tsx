import React from 'react';
import { Box } from 'ink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import { TokenPlanAddons, renderTokenPlanAddons } from '../../src/ui/TokenPlanAddons.js';
import type { TokenPlanAddonsResult } from '../../src/types/tokenplan-addons.js';
import { Table } from '../../src/ui/Table.js';
import { buildTokenPlanAddonsViewModel } from '../../src/view-models/subscription/tokenplan-addons.js';
import { stripAnsi, visibleWidth } from '../../src/ui/textWrap.js';
import * as inkRenderer from '../../src/ui/render.js';

const prefix = 'sfm_tokenplansoloaddon_public_cn-';
const result: TokenPlanAddonsResult = {
  parent: null,
  items: [
    {
      addonId: prefix + 'fixture-suffix',
      status: 'active',
      startAt: '2026-10-30T00:00:00.000Z',
      endAt: '2026-11-30T00:00:00.000Z',
      totalCredits: '20000.000000000001',
      remainingCredits: '0',
      remainingPct: 0,
    },
  ],
  pagination: { page: 1, pageSize: 1, totalCount: 2, hasMore: true },
  completeness: 'complete',
  diagnostics: [],
  exitCode: 0,
};
let columnsDescriptor: PropertyDescriptor | undefined;
beforeEach(() => {
  columnsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
  Object.defineProperty(process.stdout, 'columns', { value: 240, configurable: true });
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setImmediate(resolve));
  vi.restoreAllMocks();
  if (columnsDescriptor) Object.defineProperty(process.stdout, 'columns', columnsDescriptor);
  else Reflect.deleteProperty(process.stdout, 'columns');
});

const vm = () => buildTokenPlanAddonsViewModel(result, 'individual');
const frame = (width: number, value = vm()) =>
  stripAnsi(render(<TokenPlanAddons vm={value} width={width} />).lastFrame() ?? '');

describe('TokenPlanAddons static output', () => {
  it.each(['parent', 'items'] as const)(
    'allows a confirmed complete single page to print statically with partial fields (%s)',
    async (scope) => {
      const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      const stdout = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      const interactive = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
      const staticRenderer = vi.spyOn(inkRenderer, 'renderWithInk').mockResolvedValue(undefined);
      const loadPage = vi.fn(async () => vm());
      const source: TokenPlanAddonsResult = {
        ...result,
        pagination: { page: 1, pageSize: 20, totalCount: 1, hasMore: false },
        completeness: 'partial',
        diagnostics: [
          {
            scope,
            api: 'FixtureAddon',
            errorCode: 'INCOMPLETE_FIELDS',
            errorMessage: 'Field unavailable.',
          },
        ],
        exitCode: scope === 'parent' ? 3 : 0,
      };
      const value = buildTokenPlanAddonsViewModel(source, 'individual');
      try {
        await renderTokenPlanAddons(value, {
          loadPage,
          signal: new AbortController().signal,
          onInterrupt: vi.fn(),
        });
        expect(interactive).not.toHaveBeenCalled();
        expect(staticRenderer).toHaveBeenCalledOnce();
        expect(loadPage).not.toHaveBeenCalled();
        expect(value.data).toMatchObject({
          completeness: 'partial',
          diagnostics: source.diagnostics,
        });
      } finally {
        if (stdin) Object.defineProperty(process.stdin, 'isTTY', stdin);
        else Reflect.deleteProperty(process.stdin, 'isTTY');
        if (stdout) Object.defineProperty(process.stdout, 'isTTY', stdout);
        else Reflect.deleteProperty(process.stdout, 'isTTY');
      }
    },
  );
  it('uses the shared table style without a viewport or keyboard controls', () => {
    const value = vm();
    const reference = stripAnsi(
      render(
        <Box width={240}>
          <Table
            columns={value.columns.map((header, index) => ({
              key: String(index),
              header,
              minWidth: [12, 8, 19, 19, 13, 17, 13][index],
            }))}
            data={value.tableRows.map((row) =>
              Object.fromEntries(row.map((cell, index) => [String(index), cell])),
            )}
            paddingLeft={0}
          />
        </Box>,
      ).lastFrame() ?? '',
    );
    const output = frame(240, value);
    expect(output).toContain(reference.trim());
    expect(output).not.toContain('Lines ');
    expect(output).not.toContain('n/→');
    expect(output).not.toContain('q/Esc/Enter');
    expect(output).not.toMatch(/\n(?: *\n){2,}/);
    expect(output.match(/Page 1\/2/g)).toHaveLength(1);
    expect(output.split('\n').length).toBeLessThan(25);
  });
  it.each([60, 103, 120, 240])(
    'chooses a complete layout at %s columns without truncation',
    (width) => {
      const output = frame(width);
      const tableLines = output
        .split('\n')
        .filter((line) => line.includes(' │ '))
        .slice(1);
      if (tableLines.length)
        expect(tableLines.map((line) => line.split(' │ ')[4].trim()).join('')).toBe(
          '20000.000000000001',
        );
      else expect(output).toContain('20000.000000000001');
      expect(output).toContain('2026-10-30 08:00:00');
      expect(output).not.toContain('…');
      expect(output).not.toContain('Some values are truncated.');
      if (width < 120) {
        expect(output).toContain('Add-on ID:');
        expect(output.replace(/\s/g, '')).toContain(result.items![0]!.addonId);
        expect(output).toContain('Remaining Credits: 0');
        expect(output).toContain('Remaining (%): 0%');
        expect(output).not.toContain(' │ ');
        expect(output.indexOf('Widen the terminal')).toBeGreaterThan(output.indexOf('Notes:'));
        expect(output.replace(/\s+/g, ' ')).toContain('rerun the command');
        expect(output).not.toContain('Add-on ID prefix:');
      } else {
        expect(output).toContain(' │ ');
        expect(output).not.toContain('Widen the terminal');
        expect(output.indexOf('Add-on ID prefix:')).toBeGreaterThan(output.indexOf('Notes:'));
        expect(output.split(prefix)).toHaveLength(2);
        expect(output).toContain('--addon-id accepts full or short ID');
        expect(output).not.toContain('use full ID with --addon-id');
        expect(
          output
            .split('\n')
            .filter((line) => line.includes(' │ '))
            .join('\n'),
        ).not.toContain(prefix);
      }
      expect(output.split('\n').every((line) => visibleWidth(line) <= width)).toBe(true);
    },
  );
  it('includes the trailing header space in the exact table width boundary', () => {
    const value = vm();
    const needed = [12, 8, 19, 19, 13, 17, 13].reduce((sum, width) => sum + width, 0) + 6 * 3 + 1;
    expect(frame(needed, value)).toContain(' │ ');
    const narrow = frame(needed - 1, value);
    expect(narrow).not.toContain(' │ ');
    expect(narrow).toContain('Widen the terminal');
    expect(narrow).toContain('20000.000000000001');
  });
  it('prints all rows even when the output is taller than the terminal', () => {
    const items = Array.from({ length: 40 }, (_, index) => ({
      ...result.items![0]!,
      addonId: `fixture-${index}`,
    }));
    const output = frame(240, buildTokenPlanAddonsViewModel({ ...result, items }, 'team'));
    for (const item of items) expect(output).toContain(item.addonId);
    expect(output.split('\n').length).toBeGreaterThan(40);
    expect(output).toContain('Notes:');
    expect(output).not.toContain('Lines ');
  });
  it.each([false, true])('keeps empty and failed queries distinct (failed=%s)', (failed) => {
    const value = buildTokenPlanAddonsViewModel(
      {
        ...result,
        items: null,
        pagination: { ...result.pagination, totalCount: failed ? null : 0 },
      },
      'individual',
    );
    const output = frame(60, value);
    expect(output).toContain(failed ? 'Add-on records unavailable' : 'No matching add-ons.');
    expect(output.replace(/\s/g, '').includes('Showing0ofunknown')).toBe(failed);
    expect(output).not.toContain('Page 1/1 (0 items)');
    expect(output).not.toContain('Widen the terminal');
    expect(output).not.toContain('Add-on ID prefix:');
  });
  it.each([60, 240])(
    'prints long output exactly once without clearing the screen at %s columns',
    async (width) => {
      const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      const rows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      Object.defineProperty(process.stdout, 'rows', { value: 10, configurable: true });
      Object.defineProperty(process.stdout, 'columns', { value: width, configurable: true });
      const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const items = Array.from({ length: 40 }, (_, index) => ({
        ...result.items![0]!,
        addonId: `fixture-${index}`,
      }));
      try {
        await renderTokenPlanAddons(
          buildTokenPlanAddonsViewModel({ ...result, items }, 'individual'),
        );
        const output = write.mock.calls.map(([chunk]) => String(chunk)).join('');
        expect(output.split('TOKEN PLAN ADD-ONS')).toHaveLength(2);
        expect(output).not.toContain('\x1b[2J');
        expect(output).not.toContain('\x1b[3J');
        for (const item of items) expect(output).toContain(item.addonId);
      } finally {
        if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
        else Reflect.deleteProperty(process.stdout, 'isTTY');
        if (rows) Object.defineProperty(process.stdout, 'rows', rows);
        else Reflect.deleteProperty(process.stdout, 'rows');
      }
    },
  );
  it('returns after printing and does not redraw on subsequent terminal resizes', async () => {
    const listeners = process.stdout.listeners('resize');
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await renderTokenPlanAddons(vm());
    expect(process.stdout.listeners('resize')).toEqual(listeners);
    const output = write.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(output).toContain('TOKEN PLAN ADD-ONS');
    expect(output).not.toContain('\x1b[?1049h');
    expect(output).not.toContain('\x1b[?1049l');
    const count = write.mock.calls.length;
    for (const width of [60, 103, 240]) {
      Object.defineProperty(process.stdout, 'columns', { value: width, configurable: true });
      process.stdout.emit('resize');
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(write).toHaveBeenCalledTimes(count);
  });
});
