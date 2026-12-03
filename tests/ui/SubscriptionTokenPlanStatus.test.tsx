import { describe, expect, it, vi } from 'vitest';
import { stripVTControlCharacters } from 'node:util';
import { renderSubscriptionTokenPlanStatusInk } from '../../src/ui/SubscriptionTokenPlanStatus.js';
import * as inkRenderer from '../../src/ui/render.js';
import * as paginatedRenderer from '../../src/ui/paginated-table.js';
import { buildTokenPlanStatusViewModel } from '../../src/view-models/subscription/tokenplan-status.js';
import { stripAnsi } from '../../src/ui/textWrap.js';
import type { TokenPlanStatusResult } from '../../src/types/tokenplan-subscription.js';
import {
  tokenPlanStatusWithDetails,
  tokenPlanStatusWithoutSubscriptions,
} from '../helpers/tokenplan-status.js';

async function captureStaticStatus(columns: number, source: TokenPlanStatusResult) {
  const descriptors = [
    { stream: process.stdin, key: 'isTTY' },
    ...['isTTY', 'columns', 'rows'].map((key) => ({ stream: process.stdout, key })),
  ].map(({ stream, key }) => ({
    stream,
    key,
    descriptor: Object.getOwnPropertyDescriptor(stream, key),
  }));
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperties(process.stdout, {
    isTTY: { value: true, configurable: true },
    columns: { value: columns, configurable: true },
    rows: { value: 8, configurable: true },
  });
  const vm = buildTokenPlanStatusViewModel(source, 'tui');
  const before = structuredClone(source);
  // Prevent a faulty interactive path from waiting for keys, while exercising real static output.
  const pager = vi.spyOn(paginatedRenderer, 'renderTableSections').mockResolvedValue(true);
  const interactive = vi
    .spyOn(inkRenderer, 'renderInteractive')
    .mockRejectedValue(new Error('Static status must not start an interactive renderer'));
  const renderer = vi.spyOn(inkRenderer, 'renderWithInk');
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const resizeListeners = process.stdout.listeners('resize');
  try {
    await renderSubscriptionTokenPlanStatusInk(vm);
    expect(pager).not.toHaveBeenCalled();
    expect(interactive).not.toHaveBeenCalled();
    expect(renderer).toHaveBeenCalled();
    const raw = stdout.mock.calls.map(([chunk]) => String(chunk)).join('');
    const output = stripAnsi(raw);
    for (const mode of ['', 0, 1, 2, 3]) expect(raw).not.toContain(`\u001b[${mode}J`);
    for (const screen of [47, 1047, 1049])
      for (const suffix of ['h', 'l']) expect(raw).not.toContain(`\u001b[?${screen}${suffix}`);
    expect(output).toMatch(/TOKEN PLAN STATUS|Token Plan(?: Status)?/);
    expect(output).not.toContain('…');
    expect(output.match(/Times: Asia\/Shanghai/g)).toHaveLength(1);
    expect(output).not.toMatch(/\+08:00|\(Asia\/Shanghai\)/);
    expect(stripVTControlCharacters(raw).trimEnd()).toMatch(/Times: Asia\/Shanghai \(UTC\+8\)\.$/);
    expect(process.stdout.listeners('resize')).toEqual(resizeListeners);
    const writes = stdout.mock.calls.length;
    process.stdout.emit('resize');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stdout).toHaveBeenCalledTimes(writes);
    expect(source).toEqual(before);
    return { vm, output };
  } finally {
    pager.mockRestore();
    interactive.mockRestore();
    renderer.mockRestore();
    stdout.mockRestore();
    for (const { stream, key, descriptor } of descriptors) {
      if (descriptor) Object.defineProperty(stream, key, descriptor);
      else Reflect.deleteProperty(stream, key);
    }
  }
}

function purchaseCommands(output: string): string[] {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('qianwen subscription tokenplan purchase '));
}

describe('Token Plan status static renderer', () => {
  it.each([60, 120])(
    'prints all active details once beyond terminal height and returns without keys at %s columns',
    async (columns) => {
      const source = tokenPlanStatusWithDetails();
      const allowance = source.individual!.harnessAllowances![0]!;
      source.individual!.harnessAllowances = Array.from({ length: 24 }, (_, index) => ({
        ...allowance,
        toolId: `static-tool-${String(index + 1).padStart(2, '0')}`,
        toolName: `static-tool-${String(index + 1).padStart(2, '0')}`,
      }));
      const { vm, output } = await captureStaticStatus(columns, source);
      expect(vm.editionSections.every((section) => !section.purchaseHint)).toBe(true);
      expect(purchaseCommands(output)).toEqual([]);
      for (const title of [
        'INDIVIDUAL CREDIT WINDOWS',
        'PERSONAL HARNESS ALLOWANCES',
        'TEAM CREDIT SUMMARY',
      ])
        expect(output.split(title)).toHaveLength(2);
      for (const tool of source.individual!.harnessAllowances!)
        expect(output.split(tool.toolName)).toHaveLength(2);
      expect(output).toContain('standard');
      expect(output).toContain('80%');
      expect(output.replace(/\s+/g, ' ')).toContain(
        'Run qianwen subscription tokenplan seats for per-seat member and quota details.',
      );
      expect(output.split('\n').length).toBeGreaterThan(8);
    },
  );

  it.each([60, 120])(
    'keeps active team details and the unsubscribed Individual purchase hint at %s columns',
    async (columns) => {
      const source = tokenPlanStatusWithDetails();
      source.individual = tokenPlanStatusWithoutSubscriptions().individual;
      const { vm, output } = await captureStaticStatus(columns, source);
      expect(
        vm.editionSections
          .filter((section) => section.purchaseHint)
          .map((section) => section.edition),
      ).toEqual(['individual']);
      expect(output.split('TEAM CREDIT SUMMARY')).toHaveLength(2);
      expect(output).toContain('80%');
      expect(output).toContain('To purchase an Individual Token Plan');
      expect(purchaseCommands(output)).toEqual([
        'qianwen subscription tokenplan purchase <individual-token-plan-type> --channel alipay --billing-cycle <cycle> --no-auto-renew',
      ]);
      expect(output).not.toContain('\\\n');
      expect(output).not.toContain('PERSONAL HARNESS ALLOWANCES');
    },
  );

  it.each([60, 120])(
    'returns for unsubscribed editions and preserves both copyable purchase hints at %s columns',
    async (columns) => {
      const { vm, output } = await captureStaticStatus(
        columns,
        tokenPlanStatusWithoutSubscriptions(),
      );
      expect(vm.editionSections.filter((section) => section.purchaseHint)).toHaveLength(2);
      expect(output).toContain('not_subscribed');
      expect(output).not.toContain('TEAM CREDIT SUMMARY');
      expect(output).not.toContain('INDIVIDUAL CREDIT WINDOWS');
      expect(output).toContain('To purchase an Individual Token Plan');
      expect(output).toContain('To purchase a Team Token Plan');
      expect(purchaseCommands(output)).toEqual([
        'qianwen subscription tokenplan purchase <individual-token-plan-type> --channel alipay --billing-cycle <cycle> --no-auto-renew',
        'qianwen subscription tokenplan purchase token_plan_team --channel alipay --billing-cycle <cycle> --standard-seat-count <n> --no-auto-renew',
      ]);
      expect(output).not.toContain('\\\n');
    },
  );

  it.each(['empty', 'unknown', 'warning'] as const)(
    'returns automatically and preserves the %s result without adding purchase hints',
    async (state) => {
      const source: TokenPlanStatusResult =
        state === 'empty'
          ? {
              product: 'Token Plan',
              period: null,
              autoRenew: null,
              renewable: null,
              seatSummary: null,
              diagnostics: [],
            }
          : tokenPlanStatusWithoutSubscriptions();
      if (state !== 'empty') {
        source.individual!.status = 'unknown';
        source.team!.status = 'unknown';
      }
      if (state === 'warning') {
        source.diagnostics = [
          {
            api: 'FixtureStatus',
            errorCode: 'FIXTURE_WARNING',
            errorMessage: 'Fixture data is incomplete',
          },
        ];
      }
      const { vm, output } = await captureStaticStatus(60, source);
      expect(purchaseCommands(output)).toEqual([]);
      expect(vm.editionSections.every((section) => !section.purchaseHint)).toBe(true);
      if (state === 'empty') expect(vm.editionSections).toEqual([]);
      else expect(output).toContain('unknown');
      if (state === 'warning') {
        expect(output).toContain('Fixture data is incomplete');
        expect(output).not.toContain('FixtureStatus');
        expect(output).not.toContain('FIXTURE_WARNING');
      }
    },
  );
});
