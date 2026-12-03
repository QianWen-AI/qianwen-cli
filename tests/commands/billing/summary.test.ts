import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runCommand } from '../../helpers/run-command.js';
import { makeMockServices } from '../../helpers/service-container-mock.js';
import type { ServiceContainer } from '../../../src/services/index.js';
import type { SettleBillSummary } from '../../../src/types/billing-extra.js';
import { renderInkForTest, clearRenderedFrames } from '../../helpers/ink-render-mock.js';
import { EXIT_CODES } from '../../../src/utils/exit-codes.js';
import { billingSummaryNote } from '../../../src/commands/billing/deprecation.js';

const holder: { services: ServiceContainer } = { services: makeMockServices() };

const { renderWithInkSpy } = vi.hoisted(() => ({
  renderWithInkSpy: vi.fn<(el: import('react').ReactElement) => Promise<void>>(),
}));

vi.mock('../../../src/services/index.js', () => ({
  createServices: () => holder.services,
}));
vi.mock('../../../src/auth/credentials.js', () => ({
  ensureAuthenticated: vi.fn(() => ({})),
}));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, fn: () => Promise<unknown>) => fn(),
  clearSpinnerLine: () => {},
}));
vi.mock('../../../src/ui/render.js', () => ({
  renderWithInk: renderWithInkSpy,
  renderWithInkSync: renderWithInkSpy,
  renderInteractive: renderWithInkSpy,
}));

const { billingSummaryAction } = await import('../../../src/commands/billing/summary.js');

function build(program: import('commander').Command) {
  const billing = program.command('billing');
  const summary = billing
    .command('summary')
    .option('--from <cycle>')
    .option('--to <cycle>')
    .option('--charge-type <type>', '', 'all')
    .option('--format <fmt>');
  summary.action(billingSummaryAction(summary));
}

beforeEach(() => {
  holder.services = makeMockServices();
  renderWithInkSpy.mockReset();
  renderWithInkSpy.mockImplementation(renderInkForTest);
  clearRenderedFrames();
});

const sample: SettleBillSummary = {
  cycles: [
    {
      billingCycle: '2026-04',
      pretaxAmount: '100.0',
      tax: '10.0',
      aftertaxAmount: '110.0',
      settled: true,
    },
  ],
  totals: {
    pretaxAmount: '100.0',
    tax: '10.0',
    aftertaxAmount: '110.0',
  },
  currency: 'CNY',
  period: { from: '2026-04', to: '2026-04' },
  chargeType: 'all',
};

describe('billing summary command', () => {
  it.each(['json', 'text', 'table'])(
    'rejects invalid parameters before authentication (%s)',
    async (format) => {
      const { ensureAuthenticated } = await import('../../../src/auth/credentials.js');
      const spy = vi.fn<ServiceContainer['billingService']['getSettleBillSummary']>(
        async () => sample,
      );
      holder.services = makeMockServices({ billingService: { getSettleBillSummary: spy } });
      for (const flags of [
        ['--charge-type', ''],
        ['--charge-type', 'unknown'],
        ['--charge-type', 'constructor'],
        ['--from', ''],
        ['--to', ''],
        ['--from', '2026-04\n'],
        ['--from', '2026-05', '--to', '2026-04'],
      ]) {
        vi.mocked(ensureAuthenticated).mockClear();
        const result = await runCommand(build, [
          'billing',
          'summary',
          ...flags,
          '--format',
          format,
        ]);
        expect(result.exitCode, JSON.stringify(flags)).toBe(4);
        expect(result.stdout).toBe('');
        expect(ensureAuthenticated).not.toHaveBeenCalled();
        expect(spy).not.toHaveBeenCalled();
        expect(renderWithInkSpy).not.toHaveBeenCalled();
      }
    },
  );
  it('does not append a success note or reminder on a service failure', async () => {
    holder.services = makeMockServices({
      billingService: {
        getSettleBillSummary: async () => {
          throw new Error('fetch failed');
        },
      },
    });
    const r = await runCommand(build, ['billing', 'summary', '--format', 'json']);
    expect(r.stdout).toBe('');
    expect(r.exitCode).toBe(3);
    expect(r.stderr).not.toContain('deprecated');
    expect(JSON.parse(r.stderr)).not.toHaveProperty('note');
  });
  it('JSON returns the full SettleBillSummary payload', async () => {
    const spy = vi.fn<ServiceContainer['billingService']['getSettleBillSummary']>(
      async () => sample,
    );
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: spy },
    });
    const r = await runCommand(build, [
      'billing',
      'summary',
      '--from',
      '2026-04',
      '--to',
      '2026-04',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBeUndefined();
    expect(JSON.parse(r.stdout).cycles).toHaveLength(1);
    expect(JSON.parse(r.stdout).note).toBe(billingSummaryNote());
    expect(JSON.parse(r.stdout)).not.toHaveProperty('data');
    expect(r.stderr).toBe('');
    expect(spy).toHaveBeenCalledWith({ from: '2026-04', to: '2026-04', chargeType: 'all' });
  });

  it('JSON emits null amount + settled=false for months with no bill record', async () => {
    const withGap: SettleBillSummary = {
      cycles: [
        {
          billingCycle: '202601',
          pretaxAmount: '0',
          tax: '0',
          aftertaxAmount: '0',
          settled: false,
        },
        { billingCycle: '202602', pretaxAmount: '5', tax: '0', aftertaxAmount: '5', settled: true },
      ],
      totals: { pretaxAmount: '5', tax: '0', aftertaxAmount: '5' },
      currency: 'CNY',
      period: { from: '2026-01', to: '2026-02' },
      chargeType: 'all',
    };
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: vi.fn(async () => withGap) },
    });
    const r = await runCommand(build, [
      'billing',
      'summary',
      '--from',
      '2026-01',
      '--to',
      '2026-02',
      '--format',
      'json',
    ]);
    const cycles = JSON.parse(r.stdout).cycles;
    expect(cycles[0]).toEqual({ billingCycle: '202601', aftertaxAmount: null, settled: false });
    expect(cycles[1]).toEqual({ billingCycle: '202602', aftertaxAmount: '5', settled: true });
  });

  it('uses default current-month cycle when --from/--to omitted', async () => {
    const spy = vi.fn<ServiceContainer['billingService']['getSettleBillSummary']>(
      async () => sample,
    );
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: spy },
    });
    await runCommand(build, ['billing', 'summary', '--format', 'json']);
    const arg = spy.mock.calls[0][0] as { from: string; to: string };
    expect(arg.from).toMatch(/^\d{4}-\d{2}$/);
    expect(arg.to).toBe(arg.from);
  });

  it('rejects --from with invalid month (2026-13)', async () => {
    const spy = vi.fn<ServiceContainer['billingService']['getSettleBillSummary']>(
      async () => sample,
    );
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: spy },
    });
    const r = await runCommand(build, [
      'billing',
      'summary',
      '--from',
      '2026-13',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBe(EXIT_CODES.INVALID_ARGUMENT);
    const payload = JSON.parse(r.stderr);
    expect(payload.error.code).toBe('INVALID_ARGUMENT');
    expect(payload.error.message).toContain('Invalid --from "2026-13"');
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects --to with invalid month (2025-00)', async () => {
    const spy = vi.fn<ServiceContainer['billingService']['getSettleBillSummary']>(
      async () => sample,
    );
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: spy },
    });
    const r = await runCommand(build, [
      'billing',
      'summary',
      '--to',
      '2025-00',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBe(EXIT_CODES.INVALID_ARGUMENT);
    const payload = JSON.parse(r.stderr);
    expect(payload.error.code).toBe('INVALID_ARGUMENT');
    expect(payload.error.message).toContain('Invalid --to "2025-00"');
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects non-YYYY-MM format strings (abc, 2026-1, 2026-123)', async () => {
    const spy = vi.fn<ServiceContainer['billingService']['getSettleBillSummary']>(
      async () => sample,
    );
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: spy },
    });

    for (const badValue of ['abc', '2026-1', '2026-123']) {
      const r = await runCommand(build, [
        'billing',
        'summary',
        '--from',
        badValue,
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(EXIT_CODES.INVALID_ARGUMENT);
      const payload = JSON.parse(r.stderr);
      expect(payload.error.code).toBe('INVALID_ARGUMENT');
      expect(payload.error.message).toContain(`Invalid --from "${badValue}"`);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('accepts valid --from/--to values (2026-01, 2025-12)', async () => {
    const spy = vi.fn<ServiceContainer['billingService']['getSettleBillSummary']>(
      async () => sample,
    );
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: spy },
    });
    const r = await runCommand(build, [
      'billing',
      'summary',
      '--from',
      '2025-12',
      '--to',
      '2026-01',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBeUndefined();
    expect(spy).toHaveBeenCalledWith({ from: '2025-12', to: '2026-01', chargeType: 'all' });
  });

  it('text mode renders without throwing', async () => {
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: async () => sample },
    });
    const r = await runCommand(build, ['billing', 'summary', '--format', 'text']);
    expect(r.exitCode).toBeUndefined();
  });

  it('text mode emits the reminder once on stderr, keeping stdout clean', async () => {
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: async () => sample },
    });
    const r = await runCommand(build, ['billing', 'summary', '--format', 'text']);
    expect(r.stderr).toBe(`Note: ${billingSummaryNote()}`);
    expect(r.stdout).not.toContain('deprecated');
  });

  it('reminder is one line naming the removal risk and the prefixed replacement', () => {
    expect(billingSummaryNote()).toBe(
      '`billing summary` is deprecated and will be removed soon, use `billing overview` instead.',
    );
  });

  it('table mode invokes renderWithInk', async () => {
    holder.services = makeMockServices({
      billingService: { getSettleBillSummary: async () => sample },
    });
    const r = await runCommand(build, ['billing', 'summary', '--format', 'table']);
    expect(r.exitCode).toBeUndefined();
    expect(renderWithInkSpy).toHaveBeenCalledTimes(1);
  });
});
