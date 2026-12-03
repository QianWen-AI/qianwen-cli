import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import { render } from 'ink';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { runCommand } from '../../helpers/run-command.js';
import { makeMockServices } from '../../helpers/service-container-mock.js';
import {
  teamWithSeatDetails,
  tokenPlanStatusWithDetails,
  tokenPlanStatusWithoutSubscriptions,
} from '../../helpers/tokenplan-status.js';
import {
  loadTokenPlanSeats,
  resolveTokenPlanSeatAssignments,
} from '../../../src/services/tokenplan-seat-details.js';
import { makeMockApiClient } from '../../helpers/service-mocks.js';
import { formatSubscriptionStatusJson } from '../../../src/view-models/subscription/shared.js';
import { interruptActiveCommand } from '../../../src/utils/command-interrupt.js';
import type { ServiceContainer } from '../../../src/services/index.js';
import type { SubscriptionStatusResult } from '../../../src/types/subscription.js';
import type { InteractiveTableProps } from '../../../src/ui/InteractiveTable.js';
import { CliError } from '../../../src/utils/errors.js';
import { visibleWidth } from '../../../src/ui/textWrap.js';
import type {
  ListTokenPlanSeatsParams,
  TokenPlanSeatsResult,
  TokenPlanStatusOptions,
  TokenPlanStatusResult,
} from '../../../src/types/tokenplan-subscription.js';
import {
  renderInkForTest,
  clearRenderedFrames,
  lastRenderedFrame,
} from '../../helpers/ink-render-mock.js';

const holder: { services: ServiceContainer } = { services: makeMockServices() };

const { ensureAuthenticatedSpy, renderWithInkSpy } = vi.hoisted(() => ({
  ensureAuthenticatedSpy: vi.fn(() => ({})),
  renderWithInkSpy: vi.fn<(el: import('react').ReactElement) => Promise<void>>(),
}));

vi.mock('../../../src/services/index.js', () => ({
  createServices: () => holder.services,
}));
vi.mock('../../../src/auth/credentials.js', () => ({
  ensureAuthenticated: ensureAuthenticatedSpy,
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

const { subscriptionStatusAction } = await import('../../../src/commands/subscription/status.js');
const { subscriptionTokenPlanStatusAction } =
  await import('../../../src/commands/subscription/tokenplan/status.js');
const { subscriptionTokenPlanSeatsAction } =
  await import('../../../src/commands/subscription/tokenplan/seats.js');

function build(program: import('commander').Command) {
  const sub = program.command('subscription');
  const status = sub.command('status').option('--plan <kind>').option('--format <fmt>');
  status.action(subscriptionStatusAction(status));
}

function buildTokenPlan(program: import('commander').Command) {
  const sub = program.command('subscription');
  const tokenplan = sub.command('tokenplan');
  const status = tokenplan.command('status').option('--edition <edition>').option('--format <fmt>');
  status.action(subscriptionTokenPlanStatusAction(status));
  const seats = tokenplan.command('seats');
  seats.action(subscriptionTokenPlanSeatsAction(seats));
}

beforeEach(() => {
  holder.services = makeMockServices();
  ensureAuthenticatedSpy.mockClear();
  renderWithInkSpy.mockReset();
  renderWithInkSpy.mockImplementation(renderInkForTest);
  clearRenderedFrames();
});

afterEach(() => vi.unstubAllEnvs());

const sampleResult: SubscriptionStatusResult = {
  data: {
    isGray: true,
    plan: 'token-basic',
    period: { start: '2026-04-01', end: '2026-05-01' },
    quota: { remaining: 500_000, total: 1_000_000, usedPct: 50 },
    autoRenew: true,
    renewable: true,
    remainingDays: null,
    seatTiers: [],
    creditPacks: [],
    recentOrders: [],
  },
  diagnostics: [],
};

describe('subscription status command', () => {
  it('JSON returns the SubscriptionStatusResult', async () => {
    const spy = vi.fn(async () => sampleResult);
    holder.services = makeMockServices({
      subscriptionService: { getStatus: spy },
    });
    const r = await runCommand(build, ['subscription', 'status', '--format', 'json']);
    expect(r.exitCode).toBeUndefined();
    const payload = JSON.parse(r.stdout);
    expect(payload.plan).toBe('token-basic');
    expect(payload.period).toEqual(sampleResult.data!.period);
    expect(payload.diagnostics).toEqual([]);
    expect(spy).toHaveBeenCalledWith({});
  });

  it('passes --plan token through to the service', async () => {
    const spy = vi.fn(async () => sampleResult);
    holder.services = makeMockServices({
      subscriptionService: { getStatus: spy },
    });
    await runCommand(build, ['subscription', 'status', '--plan', 'token', '--format', 'json']);
    expect(spy).toHaveBeenCalledWith({ plan: 'token' });
  });

  it('rejects unknown --plan values before authentication or service calls', async () => {
    const spy = vi.fn(async () => sampleResult);
    holder.services = makeMockServices({
      subscriptionService: { getStatus: spy },
    });
    const r = await runCommand(build, [
      'subscription',
      'status',
      '--plan',
      'enterprise',
      '--format',
      'json',
    ]);

    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe('');
    expect(JSON.parse(r.stderr)).toEqual({
      error: {
        code: 'INVALID_ARGUMENT',
        message: '--plan must be token.',
        exit_code: 1,
      },
    });
    expect(spy).not.toHaveBeenCalled();
    expect(ensureAuthenticatedSpy).not.toHaveBeenCalled();
  });

  it('JSON exits 1 when data is null (no subscription)', async () => {
    holder.services = makeMockServices({
      subscriptionService: {
        getStatus: async () => ({ data: null, diagnostics: [] }),
      },
    });
    const r = await runCommand(build, ['subscription', 'status', '--format', 'json']);
    expect(r.exitCode).toBe(1);
    const payload = JSON.parse(r.stdout);
    expect(payload.data).toBeNull();
  });

  it('text mode groups edition status, team usage, and Token Plan orders', async () => {
    const textResult: SubscriptionStatusResult = {
      data: {
        ...sampleResult.data!,
        individual: {
          edition: 'individual',
          commodityCode: 'sfm_tokenplansolo_public_cn',
          status: 'not_subscribed',
          type: null,
          name: null,
          specCode: null,
          period: null,
          remainingDays: null,
          autoRenew: null,
          seatSummary: null,
          completeness: 'complete',
          diagnostics: [],
        },
        team: {
          edition: 'team',
          commodityCode: 'sfm_tokenplanteams_dp_cn',
          status: 'active',
          type: 'token_plan_team',
          name: 'Token Plan Team Edition',
          specCode: null,
          period: {
            start: '2026-07-27T11:00:00.000Z',
            end: '2026-09-27T11:00:00.000Z',
            remainingDays: 12,
          },
          remainingDays: 12,
          autoRenew: { enabled: false, period: null, periodUnit: null },
          seatSummary: null,
          completeness: 'complete',
          diagnostics: [],
        },
        seatTiers: [
          {
            specType: 'standard',
            seats: 2,
            totalCredits: 50_000,
            remainingCredits: 44_982,
            usedPct: 10.036,
            remainingPct: 89.964,
            nextCycleFlushTime: null,
          },
        ],
        creditPacks: [],
        recentOrders: [
          {
            orderId: 'order-1',
            orderType: 'purchase',
            orderTime: '2026-07-27T11:00:00.000Z',
            amount: '150.00',
            status: 'PAID',
          },
        ],
      },
      diagnostics: [],
    };
    holder.services = makeMockServices({
      subscriptionService: { getStatus: async () => textResult },
    });
    const r = await runCommand(build, ['subscription', 'status', '--format', 'text']);
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('Token Plans');
    expect(r.stdout).not.toMatch(/^\s*Name\s/m);
    expect(r.stdout).toContain('Seat Usage');
    expect(r.stdout).toContain('Recent Token Plan Orders (latest 1)');
    expect(r.stdout).not.toContain('Account');
    expect(r.stdout).not.toContain('Expires:');
    expect(r.stdout.match(/Status\s+active/g)).toHaveLength(1);
  });

  it.each(['json', 'text', 'table'])(
    'omits both edition Name rows in human output and preserves raw JSON names in %s',
    async (format) => {
      for (const status of ['active', 'not_subscribed', 'unknown'] as const) {
        const source = tokenPlanStatusWithDetails();
        source.individual!.status = status;
        source.team!.status = status;
        const before = structuredClone(source);
        holder.services = makeMockServices({
          subscriptionService: {
            getStatus: async () => ({
              data: { ...sampleResult.data!, individual: source.individual, team: source.team },
              diagnostics: [],
            }),
          },
        });
        clearRenderedFrames();
        const result = await runCommand(build, ['subscription', 'status', '--format', format]);
        expect(result.exitCode).toBeUndefined();
        if (format === 'json') {
          const data = JSON.parse(result.stdout);
          expect(data.individual.name).toBe(source.individual!.name);
          expect(data.team.name).toBe(source.team!.name);
        } else {
          const output = format === 'text' ? result.stdout : lastRenderedFrame()!;
          expect(output).toContain('Individual');
          expect(output).toContain('Team');
          expect(output).not.toMatch(/^\s*Name\s/m);
        }
        expect(source).toEqual(before);
      }
    },
  );

  it('table mode invokes renderWithInk', async () => {
    holder.services = makeMockServices({
      subscriptionService: { getStatus: async () => sampleResult },
    });
    const r = await runCommand(build, ['subscription', 'status', '--format', 'table']);
    expect(r.exitCode).toBeUndefined();
    expect(renderWithInkSpy).toHaveBeenCalledTimes(1);
  });

  it.each([60, 120])(
    'fits personal overview details and preserves indentation within %s columns in text output',
    async (columns) => {
      const original = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
      Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true });
      try {
        const source = tokenPlanStatusWithDetails();
        source.individual!.subscriptionId = 'subs-standard-0123456789abcdef0123456789';
        holder.services = makeMockServices({
          subscriptionService: {
            getStatus: async () => ({
              data: { ...sampleResult.data!, individual: source.individual, team: source.team },
              diagnostics: [],
            }),
          },
        });
        const result = await runCommand(build, ['subscription', 'status', '--format', 'text']);
        expect(result.exitCode).toBeUndefined();
        const personal = result.stdout.slice(
          result.stdout.indexOf('Individual'),
          result.stdout.indexOf('    Team'),
        );
        expect(personal).toContain('INDIVIDUAL CREDIT WINDOWS');
        expect(personal).toContain('PERSONAL HARNESS ALLOWANCES');
        expect(personal).toContain(source.individual!.subscriptionId);
        expect(personal).toContain('REMAINING (%)');
        expect(personal.match(/90%/g)).toHaveLength(7);
        for (const tool of source.individual!.harnessAllowances!)
          expect(personal).toContain(tool.toolName);
        expect(personal.split('\n').every((line) => visibleWidth(line) <= columns)).toBe(true);
        const details = personal.slice(personal.indexOf('      INDIVIDUAL CREDIT WINDOWS'));
        expect(
          details
            .split('\n')
            .filter((line) => line.trim())
            .every((line) => /^ {6}\S/.test(line)),
        ).toBe(true);
        expect(personal).not.toContain('…');
        expect(personal).not.toMatch(/TOTAL CREDITS|REMAINING CREDITS/);
        expect(personal).not.toContain(String.fromCharCode(27));
        if (columns === 60) expect(details).toContain('Item 1');
      } finally {
        if (original) Object.defineProperty(process.stdout, 'columns', original);
        else Reflect.deleteProperty(process.stdout, 'columns');
      }
    },
  );

  it.each(['text', 'table'])(
    'requests personal details and matches the dedicated Individual display in %s',
    async (format) => {
      const source = tokenPlanStatusWithDetails();
      const getStatus = vi.fn(async () => ({
        data: { ...sampleResult.data!, individual: source.individual, team: source.team },
        diagnostics: source.diagnostics,
      }));
      holder.services = makeMockServices({
        subscriptionService: { getStatus },
        subscriptionTokenPlanService: { getTokenPlanStatus: async () => source },
      });
      const aggregate = await runCommand(build, ['subscription', 'status', '--format', format]);
      const aggregateText = format === 'text' ? aggregate.stdout : lastRenderedFrame()!;
      expect(aggregate.exitCode).toBeUndefined();
      expect(getStatus).toHaveBeenCalledWith({ includeIndividualDetails: true });
      const dedicated = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'status',
        '--format',
        format,
      ]);
      const dedicatedText = format === 'text' ? dedicated.stdout : lastRenderedFrame()!;
      const personal = (text: string) =>
        text.slice(text.indexOf('Individual'), text.indexOf('\n', text.indexOf('Team')));
      const aggregateIndividual = personal(aggregateText);
      const dedicatedIndividual = personal(dedicatedText);
      for (const value of [
        'Subscription ID',
        'Commodity',
        'End At',
        'INDIVIDUAL CREDIT WINDOWS',
        'PERSONAL HARNESS ALLOWANCES',
        'REMAINING (%)',
        '90%',
      ]) {
        expect(aggregateIndividual).toContain(value);
        expect(dedicatedIndividual).toContain(value);
      }
      for (const tool of source.individual!.harnessAllowances!)
        expect(aggregateIndividual).toContain(tool.toolName);
      if (format === 'text') {
        const normalize = (text: string) =>
          text
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .join('\n');
        expect(normalize(aggregateIndividual)).toBe(normalize(dedicatedIndividual));
      }
      const json = await runCommand(build, ['subscription', 'status', '--format', 'json']);
      expect(getStatus.mock.calls.at(-1)).toEqual([{}]);
      expect(JSON.parse(json.stdout).individual).toEqual(
        formatSubscriptionStatusJson(source.individual),
      );
    },
  );
});

describe('subscription tokenplan status command', () => {
  it.each([
    { format: 'text', columns: 60 },
    { format: 'table', columns: 60 },
    { format: 'table', columns: 120 },
    { format: 'json', columns: 120 },
  ])(
    'keeps empty-subscription guidance and historical data separate in $format at $columns columns',
    async ({ format, columns }) => {
      const columnsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
      Object.defineProperty(process.stdout, 'columns', {
        value: columns,
        configurable: true,
        writable: true,
      });
      const source = tokenPlanStatusWithoutSubscriptions();
      const before = structuredClone(source);
      holder.services = makeMockServices({
        subscriptionTokenPlanService: { getTokenPlanStatus: async () => source },
      });
      const writes: string[] = [];
      renderWithInkSpy.mockImplementation(async (element) => {
        await renderInkForTest(element);
        writes.push(`${lastRenderedFrame() ?? ''}\n`);
      });
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        writes.push(String(chunk));
        return true;
      });
      try {
        const result = await runCommand(buildTokenPlan, [
          'subscription',
          'tokenplan',
          'status',
          '--format',
          format,
        ]);
        expect(result.exitCode).toBeUndefined();
        expect(result.stderr).toBe('');
        if (format === 'json') {
          const data = JSON.parse(result.stdout);
          expect(data.individual).toEqual(formatSubscriptionStatusJson(source.individual));
          expect(data.team).toEqual(formatSubscriptionStatusJson(source.team));
          expect(data.team.seatDetails.historicalCount).toBe(8);
          expect(result.stdout).not.toContain('To purchase');
        } else {
          const output = `${result.stdout}\n${lastRenderedFrame() ?? ''}\n${writes.join('')}`;
          const normalized = output.replace(/\s+/g, ' ');
          expect(normalized).toContain('No active Individual Token Plan subscription.');
          expect(normalized).toContain('No active Team Token Plan subscription.');
          expect(output).not.toContain('SEAT DETAILS');
          expect(output).not.toContain('SEAT SUMMARY');
          expect(output).not.toContain('TEAM CREDIT SUMMARY');
          expect(output).not.toContain('INDIVIDUAL CREDIT WINDOWS');
          expect(output).not.toContain('historical seats hidden');
          expect(output).toContain('To purchase an Individual Token Plan, run:');
          expect(output).toContain('To purchase a Team Token Plan, run:');
          const rendered = format === 'text' ? result.stdout : writes.join('');
          const lines = rendered.split('\n');
          for (const edition of ['Individual', 'Team']) {
            const purchaseLine = lines.findIndex((line) =>
              line.includes(
                `To purchase ${edition === 'Individual' ? 'an Individual' : 'a Team'} Token Plan`,
              ),
            );
            expect(lines[purchaseLine - 1]).toMatch(/^ {4}\S/);
            expect(lines[purchaseLine]).toMatch(/^ {4}To purchase/);
            expect(lines[purchaseLine + 1]).toMatch(/^ {6}qianwen subscription tokenplan purchase/);
          }
          expect(rendered.match(/TOKEN PLAN STATUS/g)).toHaveLength(1);
          expect(rendered.indexOf('To purchase an Individual')).toBeLessThan(
            rendered.indexOf('  Team'),
          );
          expect(
            output
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line.startsWith('qianwen subscription tokenplan purchase ')),
          ).toEqual([
            'qianwen subscription tokenplan purchase <individual-token-plan-type> --channel alipay --billing-cycle <cycle> --no-auto-renew',
            'qianwen subscription tokenplan purchase token_plan_team --channel alipay --billing-cycle <cycle> --standard-seat-count <n> --no-auto-renew',
          ]);
        }
        expect(source).toEqual(before);
      } finally {
        stdout.mockRestore();
        if (columnsDescriptor) {
          Object.defineProperty(process.stdout, 'columns', columnsDescriptor);
        } else {
          Reflect.deleteProperty(process.stdout, 'columns');
        }
      }
    },
  );

  it('passes edition and a cleaned-up AbortSignal to the service', async () => {
    const team = teamWithSeatDetails();
    const result: TokenPlanStatusResult = {
      team,
      product: 'Token Plan',
      period: null,
      autoRenew: null,
      renewable: null,
      seatSummary: team.seatSummary,
      diagnostics: [],
    };
    const spy = vi.fn(async () => result);
    holder.services = makeMockServices({
      subscriptionTokenPlanService: { getTokenPlanStatus: spy },
    });
    const before = process.listenerCount('SIGINT');
    const output = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'status',
      '--edition',
      'team',
      '--format',
      'json',
    ]);
    expect(output.exitCode).toBeUndefined();
    expect(JSON.parse(output.stdout)).not.toHaveProperty('individual');
    expect(spy).toHaveBeenCalledWith({ edition: 'team', signal: expect.any(AbortSignal) });
    expect(process.listenerCount('SIGINT')).toBe(before);
    expect(interruptActiveCommand()).toBe(false);
  });

  it('rejects invalid edition before authentication', async () => {
    const output = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'status',
      '--edition',
      'enterprise',
      '--format',
      'json',
    ]);
    expect(output.exitCode).toBe(4);
    expect(output.stdout).toBe('');
    expect(ensureAuthenticatedSpy).not.toHaveBeenCalled();
    expect(JSON.parse(output.stderr).error.code).toBe('INVALID_ARGUMENT');
  });

  it.each([
    ['Timeout', 3],
    ['AUTH_REQUIRED', 2],
    ['PROTOCOL_ERROR', 4],
  ])(
    'a selected edition total failure %s leaves one JSON document and exits %i',
    async (code, exitCode) => {
      const team = {
        ...teamWithSeatDetails(),
        status: 'unknown' as const,
        period: null,
        seatSummary: null,
        seatDetails: undefined,
      };
      const result: TokenPlanStatusResult = {
        team,
        product: 'Token Plan',
        period: null,
        autoRenew: null,
        renewable: null,
        seatSummary: null,
        diagnostics: [{ api: 'fixture', errorCode: code, errorMessage: 'fixture error' }],
      };
      holder.services = makeMockServices({
        subscriptionTokenPlanService: { getTokenPlanStatus: async () => result },
      });
      const output = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'status',
        '--edition',
        'team',
        '--format',
        'json',
      ]);
      expect(output.exitCode).toBe(exitCode);
      expect(JSON.parse(output.stdout).team.status).toBe('unknown');
      expect(JSON.parse(output.stderr).error.exit_code).toBe(exitCode);
    },
  );

  it('REPL interruption cancels just the current request and restores the interrupt handler', async () => {
    holder.services = makeMockServices({
      subscriptionTokenPlanService: {
        getTokenPlanStatus: async (options: TokenPlanStatusOptions = {}) => {
          expect(interruptActiveCommand()).toBe(true);
          options?.signal?.throwIfAborted();
          throw new Error('must not reach');
        },
      },
    });
    const output = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'status',
      '--format',
      'json',
    ]);
    expect(output.exitCode).toBe(130);
    expect(output.stdout).toBe('');
    expect(interruptActiveCommand()).toBe(false);
  });

  it('reports cancellation during Ink rendering instead of returning success', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    try {
      const team = teamWithSeatDetails();
      holder.services = makeMockServices({
        subscriptionTokenPlanService: {
          getTokenPlanStatus: async () => ({
            team,
            product: 'Token Plan',
            period: null,
            autoRenew: null,
            renewable: null,
            seatSummary: team.seatSummary,
            diagnostics: [],
          }),
        },
      });
      renderWithInkSpy.mockImplementation(async () => {
        expect(interruptActiveCommand()).toBe(true);
      });
      const output = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'status',
        '--format',
        'table',
      ]);
      expect(output.exitCode).toBe(130);
      expect(interruptActiveCommand()).toBe(false);
    } finally {
      if (descriptor) Object.defineProperty(process.stdout, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });

  it.each(['UTC', 'Asia/Shanghai', 'America/Los_Angeles'])(
    'both status commands normalize JSON timestamps and individual credits when the host timezone is %s',
    async (timezone) => {
      vi.stubEnv('TZ', timezone);
      const utc = '2026-12-31T16:00:00.123Z';
      const shanghai = '2027-01-01T00:00:00.123+08:00';
      const period = { start: utc, end: shanghai, remainingDays: 1 };
      const team = teamWithSeatDetails();
      team.period = period;
      team.seatSummary!.groups[0].nextCycleFlushTime = utc;
      team.weeklyCredits = { total: null, used: null, remaining: null, resetTime: null };
      const individual = {
        ...team,
        edition: 'individual' as const,
        seatSummary: null,
        seatDetails: undefined,
        monthlyCredits: { total: 1000, used: null, remaining: null, usedPct: 25, resetTime: utc },
        weeklyCredits: {
          total: 1000,
          used: 0,
          remaining: 1000,
          usedPct: 0,
          resetTime: shanghai,
        },
      };
      const dedicatedResult: TokenPlanStatusResult = {
        individual,
        team,
        product: 'Token Plan',
        period,
        autoRenew: null,
        renewable: null,
        seatSummary: team.seatSummary,
        diagnostics: [],
      };
      const generalResult: SubscriptionStatusResult = {
        data: {
          ...sampleResult.data!,
          individual,
          team,
          period,
          seatTiers: [
            {
              specType: 'standard',
              seats: 1,
              totalCredits: 1000,
              remainingCredits: 750,
              usedPct: 25,
              remainingPct: 75,
              nextCycleFlushTime: utc,
            },
          ],
          creditPacks: [
            { instanceId: 'pack-1', totalCredits: 1000, remainingCredits: 750, expiresAt: utc },
          ],
          recentOrders: [
            { orderId: utc, orderTime: utc, orderType: 'purchase', amount: '1.23', status: 'PAID' },
          ],
        },
        diagnostics: [],
      };
      const before = structuredClone({ dedicatedResult, generalResult });
      holder.services = makeMockServices({
        subscriptionTokenPlanService: { getTokenPlanStatus: async () => dedicatedResult },
        subscriptionService: { getStatus: async () => generalResult },
      });
      for (const dedicated of [true, false]) {
        const output = await runCommand(dedicated ? buildTokenPlan : build, [
          'subscription',
          ...(dedicated ? ['tokenplan'] : []),
          'status',
          '--format',
          'json',
        ]);
        expect(output.exitCode).toBeUndefined();
        expect(output.stderr).toBe('');
        const data = JSON.parse(output.stdout);
        expect(data.period).toEqual({ start: shanghai, end: shanghai, remainingDays: 1 });
        for (const edition of [data.individual, data.team]) {
          expect(edition.period).toEqual(data.period);
        }
        expect(data.individual.monthlyCredits).toEqual({
          usedPct: 25,
          remainingPct: 75,
          resetTime: shanghai,
        });
        expect(data.individual.weeklyCredits).toEqual({
          usedPct: 0,
          remainingPct: 100,
          resetTime: shanghai,
        });
        expect(data.team.weeklyCredits).toEqual(team.weeklyCredits);
        expect(Date.parse(data.individual.monthlyCredits.resetTime)).toBe(Date.parse(utc));
        expect(data.team.seatSummary.groups[0].nextCycleFlushTime).toBe(shanghai);
        expect(data.team.seatSummary.groups[1].nextCycleFlushTime).toBeNull();
        expect(data.team.seatDetails).toEqual(team.seatDetails);
        if (dedicated) {
          expect(data.seatSummary).toEqual(data.team.seatSummary);
        } else {
          expect(data.seatTiers[0].nextCycleFlushTime).toBe(shanghai);
          expect(data.creditPacks[0].expiresAt).toBe(shanghai);
          expect(data.recentOrders[0].orderTime).toBe(shanghai);
          expect(data.recentOrders[0].orderId).toBe(utc);
          expect(data.recentOrders[0].amount).toBe('1.23');
        }
      }
      expect({ dedicatedResult, generalResult }).toEqual(before);
    },
  );

  it.each(['text', 'table', 'json'] as const)(
    'both status commands hide personal Credits amounts in %s for legacy and enhanced windows',
    async (format) => {
      for (const dedicated of [false, true]) {
        for (const enhanced of [false, true]) {
          const source = tokenPlanStatusWithDetails();
          const personal = source.individual!;
          personal.monthlyCredits = {
            total: 424242123,
            used: 106060530,
            remaining: 318181593,
            usedPct: 25,
            resetTime: '2026-12-31T16:00:00.000Z',
          };
          personal.weeklyCredits = {
            total: 424242123,
            used: 0,
            remaining: 424242123,
            usedPct: 0,
            resetTime: null,
          };
          personal.fiveHourCredits = { total: 424242123, used: null, remaining: null };
          if (enhanced) {
            personal.tiers = [
              {
                tier: 'standard',
                windowType: 'monthly',
                totalCredits: '424242123',
                remainingCredits: '318181593',
                usedPct: 25,
                remainingPct: 75,
                resetAt: null,
              },
              {
                tier: 'standard',
                windowType: 'weekly',
                totalCredits: '424242123',
                remainingCredits: '424242123',
                usedPct: 0,
                remainingPct: 100,
                resetAt: null,
              },
            ];
          } else delete personal.tiers;
          const general: SubscriptionStatusResult = {
            data: {
              individual: personal,
              team: source.team,
              isGray: null,
              plan: null,
              period: null,
              quota: null,
              autoRenew: null,
              renewable: null,
              remainingDays: null,
              seatTiers: [],
              creditPacks: [],
              recentOrders: [],
            },
            diagnostics: [],
          };
          const before = structuredClone({ source, general });
          holder.services = makeMockServices({
            subscriptionTokenPlanService: { getTokenPlanStatus: async () => source },
            subscriptionService: { getStatus: async () => general },
          });
          const output = await runCommand(dedicated ? buildTokenPlan : build, [
            'subscription',
            ...(dedicated ? ['tokenplan'] : []),
            'status',
            '--format',
            format,
            ...(!dedicated ? ['--plan', 'token'] : []),
          ]);
          expect(output.exitCode).toBeUndefined();
          if (format === 'json') {
            const data = JSON.parse(output.stdout);
            expect(data.individual.monthlyCredits).toEqual({
              usedPct: 25,
              remainingPct: 75,
              resetTime: '2027-01-01T00:00:00.000+08:00',
            });
            expect(data.individual.weeklyCredits).toEqual({
              usedPct: 0,
              remainingPct: 100,
              resetTime: null,
            });
            expect(data.individual.fiveHourCredits).toEqual({
              usedPct: null,
              remainingPct: null,
            });
            if (enhanced) {
              expect(data.individual.tiers).toEqual([
                {
                  tier: 'standard',
                  windowType: 'monthly',
                  usedPct: 25,
                  remainingPct: 75,
                  resetAt: null,
                },
                {
                  tier: 'standard',
                  windowType: 'weekly',
                  usedPct: 0,
                  remainingPct: 100,
                  resetAt: null,
                },
              ]);
            } else expect(data.individual).not.toHaveProperty('tiers');
            expect(data.team).toEqual(source.team);
            expect(data.individual.harnessAllowances).toEqual(personal.harnessAllowances);
            expect(JSON.stringify(data.individual)).not.toContain('424242123');
          } else {
            const text = format === 'text' ? output.stdout : lastRenderedFrame()!;
            const section = text.slice(text.indexOf('Individual'), text.indexOf('Team'));
            expect(section).not.toContain('TOTAL CREDITS');
            expect(section).not.toContain('REMAINING CREDITS');
            expect(section).not.toMatch(/424242123|424,242,123|318181593|318,181,593/);
            expect(section).toContain('25%');
            expect(section).toContain('75%');
            expect(section).toContain('0%');
            expect(section).toContain('100%');
            expect(section).toContain('TOTAL QUOTA');
            expect(section).toContain('REMAINING QUOTA');
            expect(section.match(/90%/g)).toHaveLength(7);
            if (dedicated) expect(text.slice(text.indexOf('Team'))).toContain('TOTAL CREDITS');
          }
          expect({ source, general }).toEqual(before);
        }
      }
    },
  );

  it.each([undefined, null, Number.NaN, -1, 101, '25'])(
    'keeps personal Credits ratios unknown for invalid usedPct %s without deriving from amounts',
    (usedPct) => {
      expect(
        formatSubscriptionStatusJson({
          edition: 'individual',
          monthlyCredits: { total: 100, used: 0, remaining: 100, usedPct },
        }),
      ).toEqual({
        edition: 'individual',
        monthlyCredits: { usedPct: null, remainingPct: null },
      });
    },
  );

  it('omits null individual credit windows and preserves other unknown status fields', async () => {
    expect(
      formatSubscriptionStatusJson({
        individual: {
          edition: 'individual',
          monthlyCredits: null,
          weeklyCredits: null,
          autoRenew: null,
        },
        team: { edition: 'team', monthlyCredits: null, weeklyCredits: null },
      }),
    ).toEqual({
      individual: { edition: 'individual', autoRenew: null },
      team: { edition: 'team', monthlyCredits: null, weeklyCredits: null },
    });
    const team = teamWithSeatDetails();
    team.period = { start: '2026-10-21', end: '2026-10-22T00:00:00', remainingDays: null };
    team.seatSummary!.groups[0].nextCycleFlushTime = 'unconfirmed';
    team.weeklyCredits = { total: null, used: null, remaining: null, resetTime: null };
    const result: TokenPlanStatusResult = {
      team,
      product: 'Token Plan',
      period: null,
      autoRenew: null,
      renewable: null,
      seatSummary: team.seatSummary,
      diagnostics: [],
    };
    holder.services = makeMockServices({
      subscriptionTokenPlanService: { getTokenPlanStatus: async () => result },
    });
    const output = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'status',
      '--format',
      'json',
    ]);
    expect(output.exitCode).toBeUndefined();
    const data = JSON.parse(output.stdout);
    expect(data).not.toHaveProperty('individual');
    expect(data.team).toEqual(team);
    expect(data.period).toBeNull();
  });

  it.each(['json', 'text', 'table'])(
    'both status commands warn about mismatched seat counts in %s without hiding known data',
    async (format) => {
      for (const count of [0, 2]) {
        const team = teamWithSeatDetails();
        team.seatDetails!.items = team.seatDetails!.items.slice(0, count);
        team.seatDetails!.fetchedCount = team.seatDetails!.totalCount = count;
        team.seatDetails = resolveTokenPlanSeatAssignments(team.seatDetails, team);
        const diagnostics = team.seatDetails!.diagnostics;
        holder.services = makeMockServices({
          subscriptionTokenPlanService: {
            getTokenPlanStatus: async () => ({
              team,
              product: 'Token Plan',
              period: null,
              autoRenew: null,
              renewable: null,
              seatSummary: team.seatSummary,
              diagnostics,
            }),
          },
          subscriptionService: {
            getStatus: async () => ({
              data: { ...sampleResult.data!, team },
              diagnostics,
            }),
          },
        });

        for (const dedicated of [true, false]) {
          clearRenderedFrames();
          const result = await runCommand(dedicated ? buildTokenPlan : build, [
            'subscription',
            ...(dedicated ? ['tokenplan'] : []),
            'status',
            '--format',
            format,
          ]);
          expect(result.exitCode).toBeUndefined();
          if (format === 'json') {
            const data = JSON.parse(result.stdout);
            expect(data.team.status).toBe('active');
            expect(data.team.seatSummary).toEqual(team.seatSummary);
            expect(data.team.seatDetails).toMatchObject({
              items: team.seatDetails!.items,
              collectionCompleteness: 'complete',
              completeness: 'partial',
              diagnostics,
            });
            expect(data.diagnostics).toContainEqual(
              expect.objectContaining({ errorCode: 'SeatSummaryMismatch' }),
            );
          } else {
            const output = format === 'text' ? result.stdout : lastRenderedFrame()!;
            expect(output).toContain('3 total · 2 assigned · 1 unassigned');
            const warning = 'Seat details do not match the seat summary. Please try again later.';
            expect(output.split(warning)).toHaveLength(2);
            expect(output).not.toContain('No current seats.');
            if (count > 0 && !dedicated) {
              expect(output).toContain('subs-standard-0123456789abcdef');
              expect(output).toContain('20,000 / 25,000');
            }
          }
        }
      }
    },
  );

  it.each(['json', 'text', 'table'])(
    'both status commands expose allocation and seat details in %s',
    async (format) => {
      const team = teamWithSeatDetails();
      team.seatDetails!.historicalCount = 15;
      team.seatDetails!.fetchedCount = team.seatDetails!.totalCount = 18;
      const result: TokenPlanStatusResult = {
        team,
        product: 'Token Plan Team Edition',
        period: null,
        autoRenew: null,
        renewable: null,
        seatSummary: team.seatSummary,
        diagnostics: [],
      };
      holder.services = makeMockServices({
        subscriptionTokenPlanService: { getTokenPlanStatus: async () => result },
        subscriptionService: {
          getStatus: async () => ({ ...sampleResult, data: { ...sampleResult.data!, team } }),
        },
      });
      for (const dedicated of [true, false]) {
        clearRenderedFrames();
        const output = await runCommand(dedicated ? buildTokenPlan : build, [
          'subscription',
          ...(dedicated ? ['tokenplan'] : []),
          'status',
          '--format',
          format,
        ]);
        expect(output.exitCode).toBeUndefined();
        if (format === 'json') {
          const parsed = JSON.parse(output.stdout);
          expect(parsed.team.seatDetails).toEqual(team.seatDetails);
          expect(parsed.team.seatSummary).toEqual(team.seatSummary);
        } else {
          const text = format === 'text' ? output.stdout : lastRenderedFrame()!;
          expect(text).toContain('3 total · 2 assigned · 1 unassigned');
          if (dedicated) {
            expect(text).not.toContain('SEAT SUMMARY');
            expect(text).not.toContain('SEAT DETAILS');
            expect(text).not.toContain('subs-standard-0123456789abcdef');
            expect(text).not.toContain('Some seat fields are unknown.');
            expect(text).not.toContain('historical seats hidden');
          } else {
            expect(text).toContain('Seat Details');
            expect(text).toContain('subs-standard-0123456789abcdef');
            expect(text).toContain('20,000 / 25,000');
            expect(text).toContain('Unassigned');
            expect(text).not.toContain('Some seat fields are unknown.');
            expect(text).not.toContain('historical seats hidden');
          }
          expect(text).not.toMatch(/Refunded|Incomplete|Try again/);
        }
      }
    },
  );

  it.each(['text', 'table'])(
    'keeps individual and team content together with consistent table indentation in %s',
    async (format) => {
      const source = tokenPlanStatusWithDetails();
      holder.services = makeMockServices({
        subscriptionTokenPlanService: { getTokenPlanStatus: async () => source },
      });
      const result = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'status',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      const output = format === 'text' ? result.stdout : lastRenderedFrame()!;
      const titles = [
        'Individual',
        'INDIVIDUAL CREDIT WINDOWS',
        'PERSONAL HARNESS ALLOWANCES',
        'Team',
        'TEAM CREDIT SUMMARY',
      ];
      const positions = titles.map((title) => output.indexOf(title));
      expect(positions.every((position) => position >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(output).not.toContain('SEAT SUMMARY');
      expect(output).not.toContain('SEAT DETAILS');
      expect(output).not.toMatch(/^\s*Name\s/m);
      expect(output.slice(output.indexOf('Team'))).not.toContain('Subscription ID');
      expect(output).not.toContain('Some seat fields are unknown.');
      expect(output).not.toContain('historical seats hidden');
      expect(output.replace(/\s+/g, ' ')).toContain(
        'The total credits is the sum of the credits of all seats of the same seat type.',
      );
      expect(output.replace(/\s+/g, ' ')).toContain('Only active seats are shown.');
      expect(output.replace(/\s+/g, ' ')).toContain(
        'Run qianwen subscription tokenplan seats for per-seat member and quota details.',
      );
      expect(output.indexOf('The total credits')).toBeGreaterThan(
        output.indexOf('TEAM CREDIT SUMMARY'),
      );
      for (const tool of source.individual!.harnessAllowances!)
        expect(output).toContain(tool.toolName);
      const harness = output.slice(
        output.indexOf('PERSONAL HARNESS ALLOWANCES'),
        output.indexOf('Team'),
      );
      expect(harness).toContain('REMAINING (%)');
      expect(harness.match(/90%/g)).toHaveLength(source.individual!.harnessAllowances!.length);
      for (const title of titles.filter((title) => title === title.toUpperCase())) {
        const lines = output.split('\n');
        const index = lines.findIndex((line) => line.trim() === title);
        expect(lines[index]).toBe(`    ${title}`);
        expect(lines[index + 1]).toMatch(/^ {4}\S/);
      }
      const json = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'status',
        '--format',
        'json',
      ]);
      expect(JSON.parse(json.stdout).individual).toEqual(
        formatSubscriptionStatusJson(source.individual),
      );
      expect(JSON.parse(json.stdout).team).toEqual(formatSubscriptionStatusJson(source.team));
    },
  );

  it.each([null, '2026-11-01T00:00:00.000Z'])(
    'keeps legacy seat summaries in JSON without duplicating them in text (next cycle %s)',
    async (nextCycleFlushTime) => {
      const result: TokenPlanStatusResult = {
        product: 'Token Plan Team Edition',
        period: null,
        autoRenew: null,
        renewable: null,
        diagnostics: [],
        seatSummary: {
          groups: [
            {
              specType: 'standard',
              seats: 1,
              assigned: null,
              totalValue: '25000',
              surplusValue: '25000',
              unit: 'Credits',
              nextCycleFlushTime,
            },
          ],
          total: { seats: 1, totalValue: '25000', surplusValue: '25000', unit: 'Credits' },
        },
      };
      holder.services = makeMockServices({
        subscriptionTokenPlanService: { getTokenPlanStatus: async () => result },
      });

      const output = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'status',
        '--format',
        'text',
      ]);

      expect(output.exitCode).toBeUndefined();
      expect(output.stdout).not.toContain('SEAT SUMMARY');
      expect(output.stdout).not.toMatch(/Total Credits|Remaining Credits|Next Cycle|25,000/);
      const json = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'status',
        '--format',
        'json',
      ]);
      expect(JSON.parse(json.stdout).seatSummary).toEqual({
        ...result.seatSummary,
        groups: result.seatSummary!.groups.map((group) => ({
          ...group,
          nextCycleFlushTime: nextCycleFlushTime === null ? null : '2026-11-01T08:00:00.000+08:00',
        })),
      });
    },
  );
});

describe('subscription tokenplan seats spec filter', () => {
  it.each([false, true])(
    'preserves seat filters across interactive pages and cleans up after failures (failure=%s)',
    async (failed) => {
      const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      const stdout = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
      const query = vi.fn(
        async (params: ListTokenPlanSeatsParams): Promise<TokenPlanSeatsResult> => {
          if (failed && params.page === 2)
            throw new CliError({
              code: 'NETWORK_ERROR',
              message: 'Seat query unavailable.',
              exitCode: 3,
            });
          return {
            page: { current: params.page ?? 1, size: 1, total: 2 },
            filter: {
              specType: 'pro',
              status: 'active',
              assignment: 'assigned',
              memberId: 'member-1',
            },
            items: [
              {
                instanceCode: `full-instance-${params.page}`,
                seatId: `full-seat-${params.page}`,
                specType: 'pro',
                status: 'NORMAL',
                memberId: 'member-1',
                assignment: 'Assigned',
                assignable: false,
                payMode: 'PrePaid',
                productType: 'sfm_tokenplanteams_dp_cn',
                cycle: null,
                config: null,
                totalCredits: '1000.000000000001',
                remainingCredits: '0',
              },
            ],
            diagnostics: [],
          };
        },
      );
      holder.services = makeMockServices({
        subscriptionTokenPlanService: { listTokenPlanSeats: query },
      });
      renderWithInkSpy.mockImplementationOnce(async (element) => {
        const props = element.props as InteractiveTableProps;
        const firstPage = props.renderPageLines?.(props.initialRows ?? [], 120)?.join('\n') ?? '';
        expect(firstPage).toContain('full-instance-1');
        expect(firstPage).not.toContain('SEAT RECORD ID');
        expect(firstPage).not.toContain('full-seat-1');
        try {
          const rows = await props.loadPage(2);
          expect(rows[0]).toMatchObject({ '0': 'full-instance-2', '1': 'Pro' });
          expect(Object.values(rows[0])).not.toContain('full-seat-2');
          for (const columns of [60, 200]) {
            const lines = props.renderPageLines?.(rows, columns)?.join('\n') ?? '';
            expect(lines).toContain('full-instance-2');
            expect(lines).not.toContain('SEAT RECORD ID');
            expect(lines).not.toContain('full-seat-2');
            expect(lines).toContain('1,000.000000000001');
          }
        } catch (error) {
          props.onLoadError?.(error);
        }
      });
      const listeners = process.listenerCount('SIGINT');
      try {
        const output = await runCommand(buildTokenPlan, [
          'subscription',
          'tokenplan',
          'seats',
          '--seat-type',
          'pro',
          '--status',
          'active',
          '--assignment',
          'assigned',
          '--member-id',
          'member-1',
          '--page-size',
          '1',
          '--format',
          'table',
        ]);
        expect(output.exitCode).toBe(failed ? 3 : undefined);
        expect(query.mock.calls.map(([params]) => params.page)).toEqual([1, 2]);
        for (const [params] of query.mock.calls)
          expect(params).toMatchObject({
            seatType: 'pro',
            status: 'active',
            assignment: 'assigned',
            memberId: 'member-1',
            pageSize: 1,
            clampToLastPage: true,
          });
        expect(query.mock.calls[1][0].signal).toBe(query.mock.calls[0][0].signal);
        expect(query.mock.calls[0][0].signal?.aborted).toBe(true);
        expect(process.listenerCount('SIGINT')).toBe(listeners);
      } finally {
        if (stdin) Object.defineProperty(process.stdin, 'isTTY', stdin);
        else Reflect.deleteProperty(process.stdin, 'isTTY');
        if (stdout) Object.defineProperty(process.stdout, 'isTTY', stdout);
        else Reflect.deleteProperty(process.stdout, 'isTTY');
      }
    },
  );
  it.each(
    [3, 999].flatMap((page) => ['json', 'text', 'table'].map((format) => ({ page, format }))),
  )(
    'recovers pagination and a warning through the command and service when out-of-range totals are zeroed %#',
    async ({ page, format }) => {
      const rows = Array.from({ length: 24 }, (_, n) => ({
        InstanceCode: `seat-${n}`,
        SpecType: 'standard',
        Status: 'REFUNDED',
        EquityList: [],
      }));
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action === 'GetSubscriptionSeatDetails') {
            const current = Number(params?.PageNo);
            return {
              Success: true,
              Data: {
                Items: rows.slice((current - 1) * 20, current * 20),
                Total: current > 2 ? 0 : 24,
                PageNo: current,
                PageSize: 20,
              },
            };
          }
          return {
            Success: true,
            Data: { SubscriptionList: rows, TotalCount: 24, CurrentPage: 1, PageSize: 100 },
          };
        },
      });
      holder.services = makeMockServices({
        subscriptionTokenPlanService: {
          listTokenPlanSeats: (params: ListTokenPlanSeatsParams) => loadTokenPlanSeats(api, params),
        },
      });
      const output = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'seats',
        '--page',
        String(page),
        '--format',
        format,
      ]);
      expect(output.exitCode).toBeUndefined();
      expect(output.stderr).toContain(`Requested page ${page} exceeds total pages (2)`);
      if (format === 'json') {
        const data = JSON.parse(output.stdout);
        expect(data.page).toEqual({ current: page, size: 20, total: 24 });
        expect(data.pagination).toMatchObject({ page, totalCount: 24, hasMore: false });
        expect(data.items).toEqual([]);
        expect(output.stderr).toContain('No results to display.');
      } else {
        const text = format === 'text' ? output.stdout : lastRenderedFrame();
        expect(text).toContain('Page 2/2');
        expect(text).toContain('Total: 24');
        expect(text).toContain('seat-20');
        expect(text).not.toContain('No seats matched');
        expect(output.stderr).toContain('starting from last page.');
      }
    },
  );

  it.each(
    [60, 200].flatMap((columns) =>
      ['text', 'table', 'json'].flatMap((format) =>
        ['seat-1', null, undefined].map((seatId) => ({ columns, format, seatId })),
      ),
    ),
  )(
    'hides the record ID in $format at $columns columns while preserving JSON ($seatId)',
    async ({ columns, format, seatId }) => {
      const originalColumns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
      Object.defineProperty(process.stdout, 'columns', { configurable: true, value: columns });
      let tableFrame = '';
      if (format === 'table') {
        renderWithInkSpy.mockImplementationOnce(async (element) => {
          const stdout = new PassThrough();
          Object.defineProperty(stdout, 'columns', { value: columns });
          stdout.on('data', (chunk: Buffer) => {
            // CI teardown can append a standalone newline after the rendered frame.
            tableFrame += stripVTControlCharacters(chunk.toString());
          });
          const instance = render(element, {
            stdout: stdout as unknown as NodeJS.WriteStream,
            debug: true,
            patchConsole: false,
            exitOnCtrlC: false,
          });
          const exited = instance.waitUntilExit();
          try {
            await new Promise((resolve) => setImmediate(resolve));
          } finally {
            instance.unmount();
            await exited;
            stdout.destroy();
          }
        });
      }
      const item: TokenPlanSeatsResult['items'][number] = {
        instanceCode: 'instance-1',
        specType: 'standard',
        status: 'NORMAL',
        memberId: 'member-full-identifier',
        memberDisplayName: 'Demo Member',
        assignable: true,
        assignment: 'Assigned',
        payMode: 'PrePaid',
        productType: 'sfm_tokenplanteams_dp_cn',
        cycle: null,
        config: null,
        subscriptionId: null,
        commodityCode: 'sfm_tokenplanteams_dp_cn',
        edition: 'team',
        subscriptionTier: null,
        subscriptionStatus: null,
        subscriptionStartAt: '2026-11-01T00:00:00.000Z',
        subscriptionEndAt: '2026-12-01T00:00:00.000Z',
        remainingDays: 27,
        seatId,
        totalCredits: '1000.12345',
        remainingCredits: '0',
      };
      if (seatId === undefined) delete item.seatId;
      const serviceResult: TokenPlanSeatsResult = {
        page: { current: 1, size: 20, total: 1 },
        filter: { specType: null },
        items: [item],
        diagnostics: [],
      };
      const before = structuredClone(serviceResult);
      const spy = vi.fn(async () => serviceResult);
      holder.services = makeMockServices({
        subscriptionTokenPlanService: { listTokenPlanSeats: spy },
      });
      let output: Awaited<ReturnType<typeof runCommand>>;
      try {
        output = await runCommand(buildTokenPlan, [
          'subscription',
          'tokenplan',
          'seats',
          '--format',
          format,
        ]);
      } finally {
        if (originalColumns) Object.defineProperty(process.stdout, 'columns', originalColumns);
        else Reflect.deleteProperty(process.stdout, 'columns');
      }
      expect(output.exitCode).toBeUndefined();
      expect(output.stderr).toBe('');
      if (format === 'json') {
        const json = JSON.parse(output.stdout) as TokenPlanSeatsResult;
        expect(json).toEqual(before);
        expect(Object.hasOwn(json.items[0], 'seatId')).toBe(seatId !== undefined);
      } else {
        const frame = format === 'text' ? output.stdout : tableFrame;
        expect(frame).not.toContain('SEAT RECORD ID');
        expect(frame).not.toContain('seat-1');
        expect(frame).toContain('instance-1');
        for (const line of [
          'Commodity: sfm_tokenplanteams_dp_cn',
          'Edition: team',
          'Subscription Start At: 2026-11-01 08:00:00',
          'Subscription End At: 2026-12-01 08:00:00',
          'Remaining Days: 27',
          'Demo Member',
          'member-full-identifier',
          '1,000.12345',
        ])
          expect(frame).toContain(line);
        expect(frame).not.toMatch(/Subscription (ID|Tier|Status):/);
        expect(frame).not.toContain('Reset At');
      }
      expect(serviceResult).toStrictEqual(before);
      expect(serviceResult.items[0]).toEqual(item);
    },
  );

  function mockSeats(items = true) {
    const spy = vi.fn(
      async (params: ListTokenPlanSeatsParams): Promise<TokenPlanSeatsResult> => ({
        page: { current: params.page ?? 1, size: params.pageSize ?? 20, total: items ? 10 : 0 },
        filter: {
          specType: params.seatType ?? params.specType ?? null,
          status: params.status ?? 'all',
        },
        items: items
          ? [
              {
                instanceCode: 'seat-test-1',
                specType: params.seatType ?? params.specType ?? 'max',
                status: 'NORMAL',
                memberId: '',
                assignable: true,
                assignment: 'unassigned',
                payMode: 'PrePaid',
                productType: 'sfm_tokenplanteams_dp_cn',
                cycle: null,
                config: null,
              },
            ]
          : [],
        diagnostics: [],
      }),
    );
    holder.services = makeMockServices({
      subscriptionTokenPlanService: { listTokenPlanSeats: spy },
    });
    return spy;
  }

  for (const format of ['json', 'text', 'table']) {
    it.each(['standard', 'pro', 'max', 'MAX'])(
      `accepts %s and renders the service result in ${format}`,
      async (input) => {
        const spy = mockSeats();
        const result = await runCommand(buildTokenPlan, [
          'subscription',
          'tokenplan',
          'seats',
          '--spec-type',
          input,
          '--page',
          '2',
          '--page-size',
          '5',
          '--format',
          format,
        ]);
        const specType = input.toLowerCase();
        expect(result.exitCode).toBeUndefined();
        expect(result.stderr).toBe('Warning: --spec-type is deprecated; use --seat-type.\n');
        expect(ensureAuthenticatedSpy).toHaveBeenCalledOnce();
        expect(spy).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            page: 2,
            pageSize: 5,
            specType,
            signal: expect.any(AbortSignal),
            ...(format !== 'json' ? { clampToLastPage: true } : {}),
          }),
        );
        if (format === 'json') {
          expect(JSON.parse(result.stdout)).toMatchObject({
            filter: { specType },
            items: [{ specType }],
          });
        } else {
          const output = format === 'table' ? lastRenderedFrame() : result.stdout;
          expect(output).toContain(specType[0].toUpperCase() + specType.slice(1));
        }
      },
    );
  }

  it.each(['authentication', 'service'])(
    'shows the legacy flag reminder before %s failure',
    async (failure) => {
      const spy = mockSeats();
      const error = Object.assign(new Error('Please login.'), {
        code: 'AUTH_REQUIRED',
        exitCode: 2,
      });
      if (failure === 'authentication')
        ensureAuthenticatedSpy.mockImplementationOnce(() => {
          throw error;
        });
      else spy.mockRejectedValueOnce(error);
      const result = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'seats',
        '--spec-type',
        'max',
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('');
      expect(
        result.stderr.startsWith('Warning: --spec-type is deprecated; use --seat-type.\n'),
      ).toBe(true);
      expect(JSON.parse(result.stderr.split('\n').slice(1).join('\n')).error.code).toBe(
        'AUTH_REQUIRED',
      );
      if (failure === 'authentication') expect(spy).not.toHaveBeenCalled();
    },
  );
  it('keeps an empty max result successful', async () => {
    mockSeats(false);
    const result = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'seats',
      '--spec-type',
      'max',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.stdout)).toMatchObject({ filter: { specType: 'max' }, items: [] });
  });

  it('keeps an unfiltered request and returned max seats intact', async () => {
    const spy = mockSeats();
    const result = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'seats',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(spy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ page: 1, pageSize: 20, signal: expect.any(AbortSignal) }),
    );
    expect(JSON.parse(result.stdout)).toMatchObject({
      filter: { specType: null },
      items: [{ specType: 'max' }],
    });
  });

  it.each(['enterprise', 'advanced', 'premium'])(
    'rejects unsupported spec %s before authentication and service calls',
    async (input) => {
      const spy = mockSeats();
      const result = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'seats',
        '--spec-type',
        input,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr)).toEqual({
        error: {
          code: 'INVALID_ARGUMENT',
          message: '--spec-type must be one of: standard, pro, max',
          exit_code: 4,
        },
      });
      expect(ensureAuthenticatedSpy).not.toHaveBeenCalled();
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it('documents all three supported spec types in help', () => {
    const program = new Command();
    buildTokenPlan(program);
    const seats = program.commands[0].commands[0].commands.find((cmd) => cmd.name() === 'seats');
    expect(seats?.helpInformation()).toContain('Filter by seat type');
    expect(seats?.helpInformation()).toContain('Allowed values: standard, pro, max');
    expect(seats?.helpInformation()).not.toContain('--spec-type');
  });
  // Omitted status defaults to all. Reject invalid or empty values before authentication.
  it.each([
    { flags: [], status: 'all' },
    ...['active', 'expired', 'refunded', 'all'].map((status) => ({
      flags: ['--status', status],
      status,
    })),
  ])('forwards seats status=$status and echoes it in JSON filter', async ({ flags, status }) => {
    const spy = mockSeats(false);
    const result = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'seats',
      ...flags,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(spy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status }));
    expect(JSON.parse(result.stdout).filter).toMatchObject({ status, specType: null });
  });
  it.each(['json', 'text', 'table'])(
    '%s rejects illegal and empty seats status before authentication',
    async (format) => {
      for (const status of ['unknown', '', ' ', 'used_up']) {
        const spy = mockSeats(false);
        const result = await runCommand(buildTokenPlan, [
          'subscription',
          'tokenplan',
          'seats',
          '--status',
          status,
          '--format',
          format,
        ]);
        expect(result.exitCode).toBe(4);
        expect(result.stdout).toBe('');
        expect(ensureAuthenticatedSpy).not.toHaveBeenCalled();
        expect(spy).not.toHaveBeenCalled();
        expect(renderWithInkSpy).not.toHaveBeenCalled();
        expect(interruptActiveCommand()).toBe(false);
      }
    },
  );
  it('documents seats status choices and its all default without authentication', () => {
    const program = new Command();
    buildTokenPlan(program);
    const seats = program.commands[0].commands[0].commands.find((cmd) => cmd.name() === 'seats');
    const help = seats?.helpInformation().replace(/\s+/g, ' ');
    expect(help).toContain('--status');
    expect(help).toContain('Allowed values: active, expired, refunded, all');
    expect(help).toContain('default: all');
    expect(ensureAuthenticatedSpy).not.toHaveBeenCalled();
  });
  it('forwards new filters without a deprecated reminder', async () => {
    const spy = mockSeats();
    const result = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'seats',
      '--seat-type',
      'MAX',
      '--assignment',
      'assigned',
      '--member-id',
      'target-id',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(spy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        seatType: 'max',
        assignment: 'assigned',
        memberId: 'target-id',
        page: 1,
        pageSize: 20,
        signal: expect.any(AbortSignal),
      }),
    );
    expect(JSON.parse(result.stdout).filter.specType).toBe('max');
  });

  it('accepts equivalent alias values with exactly one reminder', async () => {
    const spy = mockSeats();
    const result = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'seats',
      '--seat-type',
      'max',
      '--spec-type',
      'MAX',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(result.stderr).toBe('Warning: --spec-type is deprecated; use --seat-type.\n');
    expect(spy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ seatType: 'max' }));
  });

  it.each([
    ['--seat-type', 'future'],
    ['--assignment', 'all'],
    ['--member-id', ' '],
    ['--seat-type', 'pro', '--spec-type', 'max'],
  ])('rejects invalid new flags before identity or business requests: %j', async (...flags) => {
    const spy = mockSeats();
    const result = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'seats',
      ...flags,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(result.stdout).toBe('');
    expect(ensureAuthenticatedSpy).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  for (const format of ['json', 'text', 'table']) {
    for (const [flag, maximum] of [
      ['--page', 10_000],
      ['--page-size', 100],
    ] as const) {
      it.each([
        '0',
        '-1',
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
        String(maximum + 1),
      ])(`${format} rejects ${flag}=%s before authentication without clamping`, async (value) => {
        const spy = mockSeats();
        const listeners = process.listenerCount('SIGINT');
        const result = await runCommand(buildTokenPlan, [
          'subscription',
          'tokenplan',
          'seats',
          flag,
          value,
          '--format',
          format,
        ]);
        expect(result.exitCode).toBe(4);
        expect(result.stdout).toBe('');
        expect(ensureAuthenticatedSpy).not.toHaveBeenCalled();
        expect(spy).not.toHaveBeenCalled();
        expect(renderWithInkSpy).not.toHaveBeenCalled();
        const message = `${flag} must be an integer between 1 and ${maximum}.`;
        if (format === 'json') {
          expect(JSON.parse(result.stderr)).toEqual({
            error: { code: 'INVALID_ARGUMENT', message, exit_code: 4 },
          });
        } else expect(result.stderr).toContain(message);
        expect(process.listenerCount('SIGINT')).toBe(listeners);
        expect(interruptActiveCommand()).toBe(false);
      });
    }
  }

  it.each([
    { flags: [], page: 1, pageSize: 20 },
    { flags: ['--page', '2'], page: 2, pageSize: 20 },
    { flags: ['--page-size', '1'], page: 1, pageSize: 1 },
    { flags: ['--page', '10000', '--page-size', '100'], page: 10000, pageSize: 100 },
    { flags: ['--page', '001', '--page-size', '020'], page: 1, pageSize: 20 },
  ])(
    'applies defaults only to omitted pagination options: $flags',
    async ({ flags, page, pageSize }) => {
      const spy = mockSeats(false);
      const result = await runCommand(buildTokenPlan, [
        'subscription',
        'tokenplan',
        'seats',
        ...flags,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(result.stderr).toBe('');
      expect(spy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ page, pageSize }));
      expect(JSON.parse(result.stdout).page).toEqual({ current: page, size: pageSize, total: 0 });
    },
  );

  it('interrupts the seats query and cleans up the REPL handler', async () => {
    const spy = vi.fn(async (params: ListTokenPlanSeatsParams) => {
      expect(interruptActiveCommand()).toBe(true);
      params.signal!.throwIfAborted();
    });
    holder.services = makeMockServices({
      subscriptionTokenPlanService: { listTokenPlanSeats: spy },
    });
    const result = await runCommand(buildTokenPlan, [
      'subscription',
      'tokenplan',
      'seats',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(130);
    expect(result.stdout).toBe('');
    expect(interruptActiveCommand()).toBe(false);
  });
});
