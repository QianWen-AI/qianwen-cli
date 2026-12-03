import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runCommand } from '../../helpers/run-command.js';
import { makeMockServices } from '../../helpers/service-container-mock.js';
import type { ServiceContainer } from '../../../src/services/index.js';
import type {
  ConsumeBreakdown,
  ConsumeBreakdownByPeriods,
  ConsumeBreakdownOptions,
} from '../../../src/types/billing-extra.js';
import {
  renderInkForTest,
  clearRenderedFrames,
  renderedFrames,
} from '../../helpers/ink-render-mock.js';

// Typed mock signatures matching BillingService methods so that
// `spy.mock.calls[0][0]` carries the real options type in assertions.
type BreakdownFn = (opts: ConsumeBreakdownOptions) => Promise<ConsumeBreakdown>;
type BreakdownByPeriodsFn = (opts: ConsumeBreakdownOptions) => Promise<ConsumeBreakdownByPeriods>;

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
vi.mock('../../../src/ui/render.js', async () => ({
  AltScreenContext: (await import('react')).createContext(false),
  renderWithInk: renderWithInkSpy,
  renderWithInkSync: renderWithInkSpy,
  renderInteractive: renderWithInkSpy,
}));
vi.mock('ink', async () => ({
  ...(await vi.importActual<typeof import('ink')>('ink')),
  // Command rendering asserts the reminder; keyboard behavior has its own UI suite.
  useInput: () => {},
}));

import { billingBreakdownAction } from '../../../src/commands/billing/breakdown.js';
import { billingBreakdownNote } from '../../../src/commands/billing/deprecation.js';

function build(program: import('commander').Command) {
  const billing = program.command('billing');
  const breakdown = billing
    .command('breakdown')
    .option('--granularity <g>', 'Granularity: day | month', 'month')
    .option('--group-by <dim>', '', 'model')
    .option('--from <date>')
    .option('--to <date>')
    .option('--period <preset>')
    .option('--charge-type <type>', '', 'all')
    .option('--top <n>', '', '10')
    .option('--format <fmt>');
  breakdown.action(billingBreakdownAction(breakdown));
}

beforeEach(() => {
  holder.services = makeMockServices();
  renderWithInkSpy.mockReset();
  renderWithInkSpy.mockImplementation(renderInkForTest);
  clearRenderedFrames();
});

const sample: ConsumeBreakdown = {
  groupBy: 'model',
  period: { from: '2026-04-01', to: '2026-04-20' },
  chargeType: 'all',
  rows: [
    { groupKey: 'qwen3-max', groupLabel: 'qwen3-max', amount: '12.5' },
    { groupKey: 'qwen3-pro', groupLabel: 'qwen3-pro', amount: '7.25' },
  ],
  totalRows: 2,
  totalAmount: '19.75',
  currency: 'CNY',
};

const sampleByPeriods: ConsumeBreakdownByPeriods = {
  groupBy: 'model',
  dateRange: { from: '2026-01-01', to: '2026-06-30' },
  granularity: 'month',
  chargeType: 'all',
  slices: [
    {
      period: '2026-01',
      rows: [{ groupKey: 'qwen3-max', groupLabel: 'Qwen3 Max', amount: '10.00' }],
      totalAmount: '10.00',
    },
  ],
  currency: 'CNY',
};

describe('billing breakdown command', () => {
  it.each([
    ['2026-05-31', undefined],
    ['2026-06-01', 4],
  ] as const)('checks the inclusive 31-day boundary ending %s', async (to, exitCode) => {
    const { ensureAuthenticated } = await import('../../../src/auth/credentials.js');
    vi.mocked(ensureAuthenticated).mockClear();
    const spy = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
    holder.services = makeMockServices({ billingService: { getConsumeBreakdownByPeriods: spy } });
    const result = await runCommand(build, [
      'billing',
      'breakdown',
      '--granularity',
      'day',
      '--from',
      '2026-05-01',
      '--to',
      to,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(exitCode);
    if (exitCode) {
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Time range cannot exceed 31 days');
      expect(ensureAuthenticated).not.toHaveBeenCalled();
      expect(spy).not.toHaveBeenCalled();
    } else expect(spy).toHaveBeenCalledOnce();
  });
  it.each(['json', 'text', 'table'])(
    'rejects malformed values before authentication (%s)',
    async (format) => {
      const { ensureAuthenticated } = await import('../../../src/auth/credentials.js');
      const single = vi.fn<BreakdownFn>(async () => sample);
      const multi = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: single, getConsumeBreakdownByPeriods: multi },
      });
      for (const flags of [
        ...[
          '1.5',
          '1.0',
          'abc',
          '1abc',
          '1e2',
          '0x10',
          '',
          ' ',
          ' 1',
          '1 ',
          '1\n',
          '9007199254740993',
        ].map((value) => ['--top', value]),
        ['--granularity', ''],
        ['--granularity', 'hour'],
        ['--charge-type', ''],
        ['--charge-type', 'constructor'],
        ['--group-by', ''],
        ['--period', ''],
        ['--period', '2026-04\n'],
        ['--period', 'bad', '--from', '2026-04'],
        ['--from', ''],
        ['--to', ''],
        ['--from', '2026-04\n'],
        ['--granularity', 'day', '--from', '2026-04-31', '--to', '2026-05-01'],
        ['--from', '2026-05', '--to', '2026-04'],
      ]) {
        vi.mocked(ensureAuthenticated).mockClear();
        const result = await runCommand(build, [
          'billing',
          'breakdown',
          ...flags,
          '--format',
          format,
        ]);
        expect(result.exitCode, JSON.stringify(flags)).toBe(4);
        expect(result.stdout).toBe('');
        expect(ensureAuthenticated).not.toHaveBeenCalled();
        expect(single).not.toHaveBeenCalled();
        expect(multi).not.toHaveBeenCalled();
        expect(renderWithInkSpy).not.toHaveBeenCalled();
      }
    },
  );
  it.each(['json', 'text', 'table'])(
    'uses a JSON note or one human reminder in %s, preserving single/multi-period payloads',
    async (format) => {
      holder.services = makeMockServices({
        billingService: {
          getConsumeBreakdown: async () => sample,
          getConsumeBreakdownByPeriods: async () => sampleByPeriods,
        },
      });
      for (const end of ['2026-04-01', '2026-04-02']) {
        const r = await runCommand(build, [
          'billing',
          'breakdown',
          '--granularity',
          'day',
          '--from',
          '2026-04-01',
          '--to',
          end,
          '--format',
          format,
        ]);
        expect(r.exitCode).toBeUndefined();
        expect(r.stderr, renderedFrames.join('\n')).toBe(
          format === 'json' ? '' : `Note: ${billingBreakdownNote()}`,
        );
        if (format === 'json') {
          const json = JSON.parse(r.stdout);
          expect(json.note).toBe(billingBreakdownNote());
          expect(json).not.toHaveProperty('data');
          expect(json).toHaveProperty(end === '2026-04-01' ? 'rows' : 'slices');
        }
      }
    },
  );
  it('reminder is one line naming the removal risk and the prefixed replacement', () => {
    expect(billingBreakdownNote()).toBe(
      '`billing breakdown` is deprecated and will be removed soon, use `billing payg-breakdown` instead.',
    );
  });

  it('keeps errors free of success notes and reminders', async () => {
    holder.services = makeMockServices({
      billingService: {
        getConsumeBreakdown: async () => {
          throw new Error('fetch failed');
        },
      },
    });
    const r = await runCommand(build, [
      'billing',
      'breakdown',
      '--granularity',
      'day',
      '--from',
      '2026-04-01',
      '--to',
      '2026-04-01',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBe(3);
    expect(r.stdout).toBe('');
    expect(r.stderr).not.toContain('deprecated');
    expect(JSON.parse(r.stderr)).not.toHaveProperty('note');
  });
  describe('JSON mode', () => {
    it('returns full payload with rows and totals', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });

      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--granularity',
        'day',
        '--from',
        '2026-04-01',
        '--to',
        '2026-04-01',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBeUndefined();
      expect(r.stderr).toBe('');
      const payload = JSON.parse(r.stdout);
      expect(payload.note).toBe(billingBreakdownNote());
      expect(payload).not.toHaveProperty('data');
      expect(payload.rows).toHaveLength(2);
      expect(payload.totalAmount).toBe('19.75');
      expect(payload.rows.every((r: { groupKey: string }) => r.groupKey !== '__tax__')).toBe(true);
      expect(spy).toHaveBeenCalledWith({
        groupBy: 'model',
        from: '2026-04-01',
        to: '2026-04-01',
        chargeType: 'all',
        top: 10,
        granularity: 'day',
      });
    });
  });

  describe('option parsing', () => {
    it('--period with --from → --from takes priority (no error)', async () => {
      const spy = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdownByPeriods: spy },
      });

      await runCommand(build, [
        'billing',
        'breakdown',
        '--granularity',
        'day',
        '--period',
        'month',
        '--from',
        '2026-04-01',
        '--to',
        '2026-04-30',
        '--format',
        'json',
      ]);
      expect(spy).toHaveBeenCalled();
      const arg = spy.mock.calls[0][0];
      expect(arg.from).toBe('2026-04-01');
    });

    it('uses defaultCurrentMonthCycle when no date opts (month granularity)', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });

      await runCommand(build, ['billing', 'breakdown', '--format', 'json']);
      const arg = spy.mock.calls[0][0];
      const now = new Date();
      const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      expect(arg.from).toContain(ym);
      expect(arg.to).toContain(ym);
    });

    it('rejects unknown groupBy instead of defaulting to model', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });

      const result = await runCommand(build, [
        'billing',
        'breakdown',
        '--group-by',
        'invalid-group',
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      expect(spy).not.toHaveBeenCalled();
    });

    it('--charge-type subscription → service receives chargeType: prepaid', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });

      await runCommand(build, [
        'billing',
        'breakdown',
        '--charge-type',
        'subscription',
        '--format',
        'json',
      ]);
      expect(spy.mock.calls[0][0].chargeType).toBe('prepaid');
    });

    it('--charge-type payg → service receives chargeType: postpaid', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });

      await runCommand(build, [
        'billing',
        'breakdown',
        '--charge-type',
        'payg',
        '--format',
        'json',
      ]);
      expect(spy.mock.calls[0][0].chargeType).toBe('postpaid');
    });

    it('--top > 20 → INVALID_ARGUMENT exit 4', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });

      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--top',
        '21',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
      expect(r.stderr).toContain('--top must be an integer between 1 and 20.');
      expect(spy).not.toHaveBeenCalled();
    });

    it('--top < 1 → INVALID_ARGUMENT exit 4', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });

      const r = await runCommand(build, ['billing', 'breakdown', '--top', '0', '--format', 'json']);
      expect(r.exitCode).toBe(4);
      expect(r.stderr).toContain('--top must be an integer between 1 and 20.');
      expect(spy).not.toHaveBeenCalled();
    });

    it('--top 20 → valid boundary', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });

      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--top',
        '20',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBeUndefined();
      expect(spy).toHaveBeenCalled();
      expect(spy.mock.calls[0][0].top).toBe(20);
    });
  });

  describe('granularity option', () => {
    it('default --granularity month → service receives granularity: month', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });
      await runCommand(build, ['billing', 'breakdown', '--format', 'json']);
      const opts = spy.mock.calls[0][0];
      expect(opts.granularity).toBe('month');
    });

    it('--granularity day → service receives granularity: day', async () => {
      const spy = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdownByPeriods: spy },
      });
      await runCommand(build, [
        'billing',
        'breakdown',
        '--granularity',
        'day',
        '--from',
        '2026-06-01',
        '--to',
        '2026-06-18',
        '--format',
        'json',
      ]);
      const opts = spy.mock.calls[0][0];
      expect(opts.granularity).toBe('day');
    });

    it('default month granularity → from/to is current month (YYYY-MM)', async () => {
      const spy = vi.fn<BreakdownFn>(async () => sample);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: spy },
      });
      await runCommand(build, ['billing', 'breakdown', '--format', 'json']);
      const opts = spy.mock.calls[0][0];
      const now = new Date();
      const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      expect(opts.from).toContain(ym);
      expect(opts.to).toContain(ym);
    });
  });

  describe('date validation', () => {
    it.each(['json', 'text', 'table'])(
      'time range exceeding 12 months (%s) → explicit exit 4',
      async (format) => {
        const spy = vi.fn<BreakdownFn>(async () => sample);
        holder.services = makeMockServices({
          billingService: { getConsumeBreakdown: spy },
        });
        const r = await runCommand(build, [
          'billing',
          'breakdown',
          '--from',
          '2024-01',
          '--to',
          '2025-06',
          '--format',
          format,
        ]);
        expect(r.exitCode).toBe(4);
        expect(r.stdout).toBe('');
        expect(r.stderr).toContain('Time range cannot exceed 12 months.');
        if (format === 'json') expect(JSON.parse(r.stderr).error.code).toBe('INVALID_ARGUMENT');
        expect(spy).not.toHaveBeenCalled();
      },
    );

    it('time range exactly 12 months (month granularity) → passes through', async () => {
      const spy = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdownByPeriods: spy },
      });
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--from',
        '2025-06',
        '--to',
        '2026-06',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBeUndefined();
      expect(spy).toHaveBeenCalled();
    });

    it('invalid date format --from 20250 (month granularity) → exit 4', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--from',
        '20250',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
    });

    it('invalid date format --from 2025-1 (month granularity) → exit 4', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--from',
        '2025-1',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
    });

    it('invalid date format --from 202506 (month granularity) → exit 4', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--from',
        '202506',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
    });

    it('invalid date format --from 2025-13 (month granularity) → exit 4', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--from',
        '2025-13',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
    });

    it('invalid date format --from 2025-1-01 (day granularity) → exit 4', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--granularity',
        'day',
        '--from',
        '2025-1-01',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
    });

    it('day granularity: time range exceeding 31 days → exit 4', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--granularity',
        'day',
        '--from',
        '2026-05-01',
        '--to',
        '2026-06-18',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
    });

    it('day granularity: time range within 31 days → passes through', async () => {
      const spy = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdownByPeriods: spy },
      });
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--granularity',
        'day',
        '--from',
        '2026-06-01',
        '--to',
        '2026-06-18',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBeUndefined();
      expect(spy).toHaveBeenCalled();
    });
  });

  describe('period-granularity interaction', () => {
    it('--period week (< 31 days) without --granularity → auto day', async () => {
      const spy = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdownByPeriods: spy },
      });
      await runCommand(build, ['billing', 'breakdown', '--period', 'week', '--format', 'json']);
      expect(spy).toHaveBeenCalled();
      const opts = spy.mock.calls[0][0];
      expect(opts.granularity).toBe('day');
    });

    it('--period week + --granularity day → no conflict', async () => {
      const spy = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdownByPeriods: spy },
      });
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--period',
        'week',
        '--granularity',
        'day',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBeUndefined();
      expect(spy).toHaveBeenCalled();
      const opts = spy.mock.calls[0][0];
      expect(opts.granularity).toBe('day');
    });

    it('--period week + --granularity month → conflict error', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--period',
        'week',
        '--granularity',
        'month',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
      expect(r.stderr).toContain('Parameter conflict');
    });

    it('--period quarter (>= 31 days) without --granularity → stays month', async () => {
      // Pin the clock to a mid-quarter date so quarter spans multiple months
      // and the assertion is independent of when the suite runs.
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-15T10:00:00'));
      try {
        const spy = vi.fn<BreakdownByPeriodsFn>(async () => sampleByPeriods);
        holder.services = makeMockServices({
          billingService: { getConsumeBreakdownByPeriods: spy },
        });
        await runCommand(build, [
          'billing',
          'breakdown',
          '--period',
          'quarter',
          '--format',
          'json',
        ]);
        expect(spy).toHaveBeenCalled();
        const opts = spy.mock.calls[0][0];
        expect(opts.granularity).toBe('month');
      } finally {
        vi.useRealTimers();
      }
    });

    it('--period quarter + --granularity day → conflict error', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--period',
        'quarter',
        '--granularity',
        'day',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
      expect(r.stderr).toContain('Parameter conflict');
    });

    it('--period quarter on the first day of a quarter → still stays month', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-01T10:00:00'));
      try {
        const spy = vi.fn<BreakdownFn>(async () => sample);
        holder.services = makeMockServices({
          billingService: { getConsumeBreakdown: spy },
        });
        const r = await runCommand(build, [
          'billing',
          'breakdown',
          '--period',
          'quarter',
          '--format',
          'json',
        ]);
        expect(r.exitCode).toBeUndefined();
        expect(spy).toHaveBeenCalled();
        const opts = spy.mock.calls[0][0];
        expect(opts.granularity).toBe('month');
      } finally {
        vi.useRealTimers();
      }
    });

    it('--period today + --granularity month → conflict error', async () => {
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--period',
        'today',
        '--granularity',
        'month',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
      expect(r.stderr).toContain('Parameter conflict');
    });
  });

  describe('rendering modes', () => {
    it('text mode renders without throwing', async () => {
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: async () => sample },
      });
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--granularity',
        'day',
        '--from',
        '2026-04-01',
        '--to',
        '2026-04-01',
        '--format',
        'text',
      ]);
      expect(r.exitCode).toBeUndefined();
    });

    it('table mode invokes renderWithInk', async () => {
      holder.services = makeMockServices({
        billingService: { getConsumeBreakdown: async () => sample },
      });
      const r = await runCommand(build, [
        'billing',
        'breakdown',
        '--granularity',
        'day',
        '--from',
        '2026-04-01',
        '--to',
        '2026-04-01',
        '--format',
        'table',
      ]);
      expect(r.exitCode).toBeUndefined();
      expect(renderWithInkSpy).toHaveBeenCalledTimes(1);
    });
  });
});
