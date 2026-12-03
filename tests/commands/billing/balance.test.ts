import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runCommand } from '../../helpers/run-command.js';
import { makeMockServices } from '../../helpers/service-container-mock.js';
import type { ServiceContainer } from '../../../src/services/index.js';
import { transformBalanceSummary } from '../../../src/api/adapters/billing-adapter.js';
import type { GetFundAccountAvailableAmountResponse } from '../../../src/types/balance.js';
import {
  renderInkForTest,
  clearRenderedFrames,
  lastRenderedFrame,
} from '../../helpers/ink-render-mock.js';
import { EXIT_CODES } from '../../../src/utils/exit-codes.js';
import { BillingService } from '../../../src/services/billing-service.js';
import { makeMockApiClient, makeMockCachedFetcher } from '../../helpers/service-mocks.js';

const holder: { services: ServiceContainer } = { services: makeMockServices() };

const { renderWithInkSpy, openBrowserSpy } = vi.hoisted(() => ({
  renderWithInkSpy: vi.fn<(el: import('react').ReactElement) => Promise<void>>(),
  openBrowserSpy: vi.fn(),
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
vi.mock('../../../src/utils/open-browser.js', () => ({
  openBrowser: openBrowserSpy,
}));

const { balanceSummaryAction } = await import('../../../src/commands/billing/balance/summary.js');
const { balanceRechargeAction } = await import('../../../src/commands/billing/balance/recharge.js');

function buildSummary(program: import('commander').Command) {
  const billing = program.command('billing');
  const balance = billing.command('balance');
  const summary = balance.command('summary').option('--format <fmt>');
  summary.action(balanceSummaryAction(summary));
}

function buildRecharge(program: import('commander').Command) {
  const billing = program.command('billing');
  const balance = billing.command('balance');
  const recharge = balance.command('recharge').option('--format <fmt>');
  recharge.action(balanceRechargeAction(recharge));
}

beforeEach(() => {
  holder.services = makeMockServices();
  renderWithInkSpy.mockReset();
  renderWithInkSpy.mockImplementation(renderInkForTest);
  openBrowserSpy.mockReset();
  clearRenderedFrames();
});

// ────────────────────────────────────────────────────────────────────
// transformBalanceSummary adapter tests
// ────────────────────────────────────────────────────────────────────

describe('transformBalanceSummary', () => {
  it('normalizes values to camelCase DTO', () => {
    const raw: GetFundAccountAvailableAmountResponse = {
      AvailableAmount: '2614.13',
      Currency: 'CNY',
    };
    expect(transformBalanceSummary(raw)).toEqual({
      availableAmount: '2614.13',
      currency: 'CNY',
    });
  });

  it('falls back to defaults for null input', () => {
    expect(transformBalanceSummary(null)).toEqual({
      availableAmount: '0',
      currency: 'CNY',
    });
  });

  it('falls back to defaults for undefined input', () => {
    expect(transformBalanceSummary(undefined)).toEqual({
      availableAmount: '0',
      currency: 'CNY',
    });
  });

  it('defaults currency to CNY when field is missing', () => {
    const raw = { AvailableAmount: '100' } as GetFundAccountAvailableAmountResponse;
    const result = transformBalanceSummary(raw);
    expect(result.availableAmount).toBe('100');
    expect(result.currency).toBe('CNY');
  });

  it('falls back to defaults for empty object', () => {
    const raw = {} as GetFundAccountAvailableAmountResponse;
    expect(transformBalanceSummary(raw)).toEqual({
      availableAmount: '0',
      currency: 'CNY',
    });
  });
});

// ────────────────────────────────────────────────────────────────────
// billing balance summary command tests
// ────────────────────────────────────────────────────────────────────

describe('billing balance summary', () => {
  const balanceData = {
    availableAmount: '2614.13',
    currency: 'CNY',
    cashAmount: '1000.00',
    creditAmount: '914.13',
    refundLedgerAmount: '700.00',
    currentMonthUnclearedAmount: '0.00',
    historyUnclearedAmount: '0.00',
    asOf: '2026-11-03T03:00:00.000Z',
  };

  it('returns all nine public balance fields through the independent new method', async () => {
    const spy = vi.fn(async () => balanceData);
    const old = vi.fn();
    holder.services = makeMockServices({
      billingService: { getAccountBalance: spy, getAvailableBalance: old },
    });
    const r = await runCommand(buildSummary, ['billing', 'balance', 'summary', '--format', 'json']);
    expect(r.exitCode).toBeUndefined();
    expect(JSON.parse(r.stdout)).toEqual(balanceData);
    expect(spy).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(old).not.toHaveBeenCalled();
  });

  it.each(['json', 'text', 'table'])(
    'preserves exact ledger amounts in %s and shows only positive entries in human-readable output',
    async (format) => {
      const books = [
        { bookItemName: '长名称扩展账本', amount: '9007199254740993.000000000001' },
        { bookItemName: '长名称扩展账本', amount: '1.23' },
        { bookItemName: '零值不显示', amount: '0.00' },
        { bookItemName: '负值不显示', amount: '-1.00' },
        { bookItemName: '未知不显示', amount: null },
      ];
      holder.services = makeMockServices({
        billingService: {
          getAccountBalance: async () => ({ ...balanceData, extendAccountBookList: books }),
        },
      });
      if (format === 'table') renderWithInkSpy.mockImplementationOnce(renderInkForTest);
      const result = await runCommand(buildSummary, [
        'billing',
        'balance',
        'summary',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      if (format === 'json') expect(JSON.parse(result.stdout).extendAccountBookList).toEqual(books);
      else {
        const output = format === 'table' ? (lastRenderedFrame() ?? '') : result.stdout;
        expect(output).toContain('9007199254740993.000000000001');
        expect(output).toContain('长名称扩展账本');
        expect(output).toContain('1.23');
        expect(output).not.toMatch(/零值不显示|负值不显示|未知不显示/);
        expect(output.replace(/\s+/g, ' ')).toContain(
          'Insufficient balance may affect your service. You can run qianwen billing balance recharge to top up.',
        );
      }
    },
  );

  it('prints all components without replacing unknown values with zero', async () => {
    holder.services = makeMockServices({
      billingService: { getAccountBalance: async () => ({ ...balanceData, creditAmount: null }) },
    });
    const r = await runCommand(buildSummary, ['billing', 'balance', 'summary', '--format', 'text']);
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('ACCOUNT BALANCE');
    expect(r.stdout).toContain('2614.13');
    expect(r.stdout).toMatch(/Credit Amount\s+—/u);
    expect(r.stdout).toMatch(/Refund Ledger\s+700.00/u);
    expect(r.stdout).not.toContain('\u001b');
  });

  it('invokes the static Ink renderer in table mode', async () => {
    holder.services = makeMockServices({
      billingService: { getAccountBalance: async () => balanceData },
    });
    const r = await runCommand(buildSummary, [
      'billing',
      'balance',
      'summary',
      '--format',
      'table',
    ]);
    expect(r.exitCode).toBeUndefined();
    expect(renderWithInkSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps remote error detail out of the new balance facade', async () => {
    const apiClient = makeMockApiClient({
      flat: async (request) => {
        if (request.action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: 'test-account' } } };
        expect(request.action).toBe('GetBillingAccountAvailableAmount');
        throw new Error('HTTP 500: RAW_GATEWAY_DETAIL trace=abc123');
      },
    });
    const billingService = new BillingService(
      apiClient,
      { toNormalizedItem: () => null },
      makeMockCachedFetcher(),
    );
    holder.services = makeMockServices({
      billingService: {
        getAccountBalance: (signal: AbortSignal) => billingService.getAccountBalance(signal),
      },
    });
    const r = await runCommand(buildSummary, ['billing', 'balance', 'summary', '--format', 'json']);
    expect(r.exitCode).toBe(EXIT_CODES.GENERAL_ERROR);
    expect(r.stdout).toBe('');
    expect(r.stderr).not.toContain('RAW_GATEWAY_DETAIL');
  });

  it('returns exit 130 and no success JSON when interrupted before projection', async () => {
    const initial = process.listenerCount('SIGINT');
    holder.services = makeMockServices({
      billingService: {
        getAccountBalance: async () => {
          process.emit('SIGINT');
          return balanceData;
        },
      },
    });
    const r = await runCommand(buildSummary, ['billing', 'balance', 'summary', '--format', 'json']);
    expect(r.exitCode).toBe(130);
    expect(r.stdout).toBe('');
    expect(process.listenerCount('SIGINT')).toBe(initial);
  });
});

// ────────────────────────────────────────────────────────────────────
// billing balance recharge command tests
// ────────────────────────────────────────────────────────────────────

describe('billing balance recharge', () => {
  const expectedUrl = 'https://platform.qianwenai.com/home/billing/overview?target=recharge';

  it('successfully opens browser with --format json', async () => {
    openBrowserSpy.mockResolvedValue(true);
    const r = await runCommand(buildRecharge, [
      'billing',
      'balance',
      'recharge',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBeUndefined();
    const output = JSON.parse(r.stdout);
    expect(output.rechargeUrl).toBe(expectedUrl);
    expect(output.opened).toBe(true);
    expect(output.message).toBe('Recharge page opened in browser');
  });

  it('sets opened to false when browser open fails with --format json', async () => {
    openBrowserSpy.mockResolvedValue(false);
    const r = await runCommand(buildRecharge, [
      'billing',
      'balance',
      'recharge',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBeUndefined();
    const output = JSON.parse(r.stdout);
    expect(output.rechargeUrl).toBe(expectedUrl);
    expect(output.opened).toBe(false);
    expect(output.message).toBe('Could not open browser automatically');
  });

  it('outputs recharge URL in text format', async () => {
    openBrowserSpy.mockResolvedValue(true);
    const r = await runCommand(buildRecharge, [
      'billing',
      'balance',
      'recharge',
      '--format',
      'text',
    ]);
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain(expectedUrl);
  });
});
