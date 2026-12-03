import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { runCommand } from '../../helpers/run-command.js';
import { makeMockServices } from '../../helpers/service-container-mock.js';
import { makeMockApiClient } from '../../helpers/service-mocks.js';
import type { ServiceContainer } from '../../../src/services/index.js';
import type { BillingOverviewOptions } from '../../../src/types/billing-account.js';
import { getBillingOverview, getBillingTotalDue } from '../../../src/services/billing-account.js';

const state: { services: ServiceContainer } = { services: makeMockServices() };
const { renderSpy, pagingSpy, authSpy } = vi.hoisted(() => ({
  renderSpy: vi.fn<(element: ReactElement) => Promise<void>>(async () => {}),
  pagingSpy: vi.fn<(element: ReactElement) => Promise<void>>(async () => {}),
  authSpy: vi.fn(),
}));
vi.mock('../../../src/services/index.js', () => ({ createServices: () => state.services }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: authSpy }));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_: string, run: () => Promise<unknown>) => run(),
  clearSpinnerLine: () => {},
}));
vi.mock('../../../src/ui/render.js', () => ({
  renderWithInk: renderSpy,
  renderInteractive: pagingSpy,
}));

import { registerBillingOverviewCommand } from '../../../src/commands/billing/overview.js';
import { registerBillingTotalDueCommand } from '../../../src/commands/billing/total-due.js';
import { registerBillingCommands } from '../../../src/commands/billing/index.js';
import { buildBillingTotalDueViewModel } from '../../../src/view-models/billing/total-due.js';
import { buildBillingOverviewViewModel } from '../../../src/view-models/billing/overview.js';
import { buildAccountBalanceViewModel } from '../../../src/view-models/billing/balance.js';
import { getCommandExamples, getLongDescription } from '../../../src/utils/commander-helpers.js';

function build(program: Command) {
  const billing = program.command('billing');
  registerBillingOverviewCommand(billing);
  registerBillingTotalDueCommand(billing);
}
const data = {
  period: { from: '2026-11', to: '2026-11' },
  cycles: [
    {
      billingMonth: '2026-11',
      currency: 'CNY',
      paygAmount: '9007199254740993.01',
      subscriptionAmount: '-2.20',
      totalAmount: null,
    },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-03T03:00:00Z'));
  state.services = makeMockServices();
  authSpy.mockReset();
  renderSpy.mockClear();
  pagingSpy.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('billing account queries', () => {
  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['text', 'table', 'json'].flatMap((format) =>
        [
          { failed: true, Data: [] },
          { Code: 'ServiceUnavailable', Data: [] },
          { failed: true, Code: 'OPENAPI_NO_DATA', Data: [] },
        ].map((response) => ({ chargeType, format, response })),
      ),
    ),
  )(
    'keeps $chargeType amounts unknown and shows a failure hint in $format after an empty failure response %#',
    async ({ chargeType, format, response }) => {
      const api = makeMockApiClient({
        flat: async ({ action, params }) =>
          action === 'LoadHumanInfo'
            ? { Success: true, Data: { SellerInfoDto: { Nbid: 'billing-test-identity' } } }
            : params?.ChargeType === (chargeType === 'payg' ? 'postpaid' : 'prepaid')
              ? response
              : { Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '5' }] },
      });
      state.services = makeMockServices({
        billingService: {
          getBillingOverview: (input: BillingOverviewOptions) => getBillingOverview(api, input),
        },
      });
      const result = await runCommand(build, ['billing', 'overview', '--format', format]);
      expect(result.exitCode).toBeUndefined();
      if (format === 'json') {
        const published = JSON.parse(result.stdout);
        expect(published.cycles).toEqual([
          {
            billingMonth: '2026-11',
            currency: 'CNY',
            paygAmount: chargeType === 'payg' ? null : '5.00',
            subscriptionAmount: chargeType === 'subscription' ? null : '5.00',
            totalAmount: '5.00',
          },
        ]);
        expect(published.diagnostics).toEqual(
          expect.arrayContaining([expect.objectContaining({ errorCode: 'PROTOCOL_ERROR' })]),
        );
        expect(published).not.toHaveProperty('displayDiagnostics');
      } else if (format === 'text') {
        expect(result.stdout).toContain('—');
        expect(result.stdout).toContain('5.00');
        expect(result.stdout).not.toContain('0.00');
        expect(result.stdout).toMatch(/failed|could not/i);
        expect(result.stdout).not.toContain('\u001b');
      } else {
        expect(renderSpy.mock.calls[0]?.[0].props).toMatchObject({
          vm: {
            rows: [
              [
                '2026-11',
                chargeType === 'payg' ? '—' : '5.00',
                chargeType === 'subscription' ? '—' : '5.00',
                '5.00',
                'CNY',
              ],
            ],
            notes: expect.arrayContaining([expect.stringMatching(/failed|could not/i)]),
          },
        });
      }
      expect(api.callFlatApi).toHaveBeenCalledTimes(4);
    },
  );

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['text', 'table', 'json'].map((format) => ({ chargeType, format })),
    ),
  )(
    'exits nonzero in $format when only $chargeType is selected and its response is an empty failure',
    async ({ chargeType, format }) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'LoadHumanInfo'
            ? { Success: true, Data: { SellerInfoDto: { Nbid: 'billing-test-identity' } } }
            : { failed: true, Data: [] },
      });
      state.services = makeMockServices({
        billingService: {
          getBillingOverview: (input: BillingOverviewOptions) => getBillingOverview(api, input),
        },
      });
      const result = await runCommand(build, [
        'billing',
        'overview',
        '--charge-type',
        chargeType,
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(1);
      expect(renderSpy).not.toHaveBeenCalled();
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it('overview actual anomalies use business wording while normal nulls add no note', () => {
    expect(buildBillingOverviewViewModel(data, 'all').notes).toEqual([]);
    const vm = buildBillingOverviewViewModel(
      {
        ...data,
        diagnostics: [
          {
            api: 'ListSettleBillTotalSummary',
            errorCode: 'INCOMPLETE_AMOUNT',
            errorMessage: 'The subscriptionAmount value is unavailable.',
          },
        ],
      },
      'all',
    );
    expect(vm.notes).toEqual(['Some billed amounts could not be verified.']);
    expect(vm.rows[0][3]).toBe('—');
  });
  it('balance actual anomalies use deduplicated business notes, not raw field names', () => {
    const vm = buildAccountBalanceViewModel({
      availableAmount: null,
      currency: 'CNY',
      cashAmount: null,
      creditAmount: '0',
      refundLedgerAmount: '0',
      currentMonthUnclearedAmount: '0',
      historyUnclearedAmount: '0',
      asOf: null,
      diagnostics: [
        {
          api: 'GetBillingAccountAvailableAmount',
          errorCode: 'INCOMPLETE_AMOUNT',
          errorMessage: 'AvailableAmount is unavailable.',
        },
        {
          api: 'GetBillingAccountAvailableAmount',
          errorCode: 'INCOMPLETE_AMOUNT',
          errorMessage: 'TotalCashAmount is unavailable.',
        },
      ],
    });
    expect(vm.notes).toEqual(['Some balance amounts could not be verified.']);
    expect(vm.fields[2].value).toBe('—');
    expect(vm.fields[4].value).toBe('0');
  });
  it('prints total-due statically in a TTY and shows zero only for the corresponding currency group', async () => {
    const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const stdout = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    try {
      const balances = [
        { currency: 'CNY', unpaidAmount: '0.00' },
        { currency: 'USD', unpaidAmount: '10.00' },
      ];
      state.services = makeMockServices({
        billingService: { getBillingTotalDue: async () => ({ balances }) },
      });
      const result = await runCommand(build, ['billing', 'total-due', '--format', 'table']);
      expect(result.exitCode).toBeUndefined();
      expect(pagingSpy).not.toHaveBeenCalled();
      expect(renderSpy).toHaveBeenCalledOnce();
      expect(buildBillingTotalDueViewModel({ balances }).notes).toEqual([
        '0.00 CNY, no outstanding billed amount for this group.',
      ]);
    } finally {
      if (stdin) Object.defineProperty(process.stdin, 'isTTY', stdin);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
      if (stdout) Object.defineProperty(process.stdout, 'isTTY', stdout);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });
  it('shows English zero-debt guidance without adding presentation fields to JSON', async () => {
    const balances = [{ currency: 'CNY', unpaidAmount: '0.00' }];
    state.services = makeMockServices({
      billingService: { getBillingTotalDue: async () => ({ balances }) },
    });
    const text = await runCommand(build, ['billing', 'total-due', '--format', 'text']);
    expect(text.stdout).toContain('no outstanding billed amount for this group.');
    expect(text.stdout).not.toContain('Issued but unpaid bills only');
    expect(text.stdout).not.toContain('still being generated');
    expect(buildBillingTotalDueViewModel({ balances }).notes).toEqual([
      '0.00 CNY, no outstanding billed amount for this group.',
    ]);
    expect(text.stdout).not.toMatch(/[\p{Script=Han}]/u);
    const json = await runCommand(build, ['billing', 'total-due', '--format', 'json']);
    expect(JSON.parse(json.stdout)).toEqual({ balances });
  });
  it('total-due retains actual diagnostics after removing the routine explanation', () => {
    const vm = buildBillingTotalDueViewModel({
      balances: [{ currency: 'CNY', unpaidAmount: null }],
      diagnostics: [
        {
          api: 'QueryRepaymentInfo',
          errorCode: 'INCOMPLETE_AMOUNT',
          errorMessage: 'The unpaid amount is unavailable.',
        },
      ],
    });
    expect(vm.rows).toEqual([['—', 'CNY']]);
    expect(vm.noDebt).toBe(false);
    expect(vm.notes).toEqual(['The unpaid amount is unavailable.']);
  });
  it.each(['json', 'text', 'table'])(
    'overview %s preserves precise amounts and calls only the new service',
    async (format) => {
      const query = vi.fn(async () => data);
      state.services = makeMockServices({ billingService: { getBillingOverview: query } });
      const result = await runCommand(build, ['billing', 'overview', '--format', format]);
      expect(result.exitCode).toBeUndefined();
      expect(query).toHaveBeenCalledWith(
        {
          from: '2026-11',
          to: '2026-11',
          chargeType: 'all',
          signal: expect.any(AbortSignal),
        },
        new Date('2026-11-03T03:00:00Z'),
      );
      if (format === 'json')
        expect(JSON.parse(result.stdout)).toEqual({ chargeType: 'all', ...data });
      if (format === 'text') {
        expect(result.stdout).toContain('9007199254740993.01');
        expect(result.stdout).toContain('-2.20');
        expect(result.stdout).not.toContain('\u001b');
      }
      if (format === 'table') expect(renderSpy).toHaveBeenCalledOnce();
    },
  );

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['json', 'text', 'table'].map((format) => ({ chargeType, format })),
    ),
  )(
    'changes only human-readable output for confirmed empty $chargeType charges in $format',
    async ({ chargeType, format }) => {
      const api = makeMockApiClient({
        flat: async (request) =>
          request.action === 'LoadHumanInfo'
            ? { Success: true, Data: { SellerInfoDto: { Nbid: 'billing-test-identity' } } }
            : {
                Data:
                  request.params?.ChargeType === (chargeType === 'payg' ? 'postpaid' : 'prepaid')
                    ? []
                    : [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '508.82' }],
              },
      });
      let snapshot: Awaited<ReturnType<typeof getBillingOverview>> | undefined;
      const query = vi.fn(async (input: BillingOverviewOptions) => {
        const result = await getBillingOverview(api, input);
        snapshot = structuredClone(result);
        return result;
      });
      state.services = makeMockServices({ billingService: { getBillingOverview: query } });
      const result = await runCommand(build, ['billing', 'overview', '--format', format]);
      expect(result.exitCode).toBeUndefined();
      expect(api.callFlatApi).toHaveBeenCalledTimes(4);
      expect(await query.mock.results[0].value).toEqual(snapshot);
      if (format === 'json')
        expect(JSON.parse(result.stdout)).toEqual({
          chargeType: 'all',
          period: { from: '2026-11', to: '2026-11' },
          cycles: [
            {
              billingMonth: '2026-11',
              currency: 'CNY',
              paygAmount: chargeType === 'payg' ? null : '508.82',
              subscriptionAmount: chargeType === 'subscription' ? null : '508.82',
              totalAmount: '508.82',
            },
          ],
        });
      else if (format === 'text') {
        expect(result.stdout).toContain('0.00');
        expect(result.stdout).toContain('508.82');
        expect(result.stdout).not.toContain('—');
        expect(result.stdout).not.toContain('\u001b');
      } else {
        expect(renderSpy).toHaveBeenCalledOnce();
        expect(renderSpy.mock.calls[0][0].props).toMatchObject({
          vm: {
            rows: [
              [
                '2026-11',
                chargeType === 'payg' ? '0.00' : '508.82',
                chargeType === 'subscription' ? '0.00' : '508.82',
                '508.82',
                'CNY',
              ],
            ],
          },
        });
      }
    },
  );

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['text', 'table'].flatMap((format) =>
        ['failed', 'missing', 'invalid', 'currency'].map((source) => ({
          chargeType,
          format,
          source,
        })),
      ),
    ),
  )(
    'keeps $chargeType from $source unknown rather than showing zero in $format',
    async ({ chargeType, format, source }) => {
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo')
            return { Success: true, Data: { SellerInfoDto: { Nbid: 'billing-test-identity' } } };
          if (request.params?.ChargeType === (chargeType === 'payg' ? 'postpaid' : 'prepaid')) {
            if (source === 'failed') throw new Error('fetch failed');
            return {
              Data: [
                {
                  BillingCycle: '202611',
                  Currency: source === 'currency' ? 'USD' : 'CNY',
                  ...(source === 'missing'
                    ? {}
                    : { TotalPricePostTaxFee: source === 'invalid' ? 'bad' : '7' }),
                },
              ],
            };
          }
          return { Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '5' }] };
        },
      });
      state.services = makeMockServices({
        billingService: {
          getBillingOverview: (input: BillingOverviewOptions) => getBillingOverview(api, input),
        },
      });
      const result = await runCommand(build, ['billing', 'overview', '--format', format]);
      expect(result.exitCode).toBeUndefined();
      if (format === 'text') {
        expect(result.stdout).toContain('—');
        expect(result.stdout).not.toContain('0.00');
      } else {
        const rows = [
          [
            '2026-11',
            chargeType === 'payg' ? '—' : '5.00',
            chargeType === 'subscription' ? '—' : '5.00',
            '5.00',
            'CNY',
          ],
        ];
        if (source === 'currency')
          rows.push([
            '2026-11',
            chargeType === 'payg' ? '7.00' : '—',
            chargeType === 'subscription' ? '7.00' : '—',
            '—',
            'USD',
          ]);
        expect(renderSpy.mock.calls[0][0].props).toMatchObject({ vm: { rows } });
      }
    },
  );

  it.each(['text', 'table'])(
    'exits nonzero in %s when an all-scope charge query times out, without showing zero charges',
    async (format) => {
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo')
            return { Success: true, Data: { SellerInfoDto: { Nbid: 'billing-test-identity' } } };
          if (request.params?.ChargeType === 'prepaid') return new Promise<never>(() => {});
          return { Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: '5' }] };
        },
      });
      state.services = makeMockServices({
        billingService: {
          getBillingOverview: (input: BillingOverviewOptions) => getBillingOverview(api, input),
        },
      });
      const pending = runCommand(build, ['billing', 'overview', '--format', format]);
      await vi.advanceTimersByTimeAsync(30_000);
      const result = await pending;
      expect(result.exitCode).toBe(3);
      expect(result.stdout).toBe('');
      expect(renderSpy).not.toHaveBeenCalled();
    },
  );

  it('calls only the identity endpoint and exits 2 when overview cannot confirm identity', async () => {
    const api = makeMockApiClient({ flat: async () => ({ Success: true, Data: {} }) });
    state.services = makeMockServices({
      billingService: {
        getBillingOverview: (input: BillingOverviewOptions) => getBillingOverview(api, input),
      },
    });
    const result = await runCommand(build, ['billing', 'overview', '--format', 'json']);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(api.callFlatApi).toHaveBeenCalledTimes(1);
    expect(renderSpy).not.toHaveBeenCalled();
  });

  it.each(
    (['all', 'payg', 'subscription'] as const).flatMap((chargeType) =>
      ['json', 'text', 'table'].map((format) => ({ chargeType, format })),
    ),
  )(
    'overview $chargeType in $format projects only selected amount fields',
    async ({ chargeType, format }) => {
      const query = vi.fn(async (_options: BillingOverviewOptions) => data);
      state.services = makeMockServices({ billingService: { getBillingOverview: query } });
      const result = await runCommand(build, [
        'billing',
        'overview',
        '--charge-type',
        chargeType,
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(query.mock.calls[0][0]).toMatchObject({ chargeType });
      const amounts =
        chargeType === 'all'
          ? { paygAmount: '9007199254740993.01', subscriptionAmount: '-2.20', totalAmount: null }
          : chargeType === 'payg'
            ? { paygAmount: '9007199254740993.01' }
            : { subscriptionAmount: '-2.20' };
      if (format === 'json')
        expect(JSON.parse(result.stdout)).toEqual({
          chargeType,
          period: data.period,
          cycles: [{ billingMonth: '2026-11', currency: 'CNY', ...amounts }],
        });
      else if (format === 'text') {
        expect(result.stdout.includes('9007199254740993.01')).toBe(chargeType !== 'subscription');
        expect(result.stdout.includes('-2.20')).toBe(chargeType !== 'payg');
        expect(result.stdout).not.toContain('\u001b');
      } else {
        expect(renderSpy).toHaveBeenCalledOnce();
        expect(renderSpy.mock.calls[0][0].props).toMatchObject({
          vm: buildBillingOverviewViewModel(data, chargeType),
        });
      }
    },
  );

  it.each([
    { args: ['--from', '2025-12'], from: '2025-12', to: '2026-11' },
    { args: ['--to', '2026-11'], from: '2026-11', to: '2026-11' },
  ])('overview retains the independent default endpoint for $args', async ({ args, from, to }) => {
    const query = vi.fn(async () => data);
    state.services = makeMockServices({ billingService: { getBillingOverview: query } });
    const result = await runCommand(build, ['billing', 'overview', ...args, '--format', 'json']);
    expect(result.exitCode).toBeUndefined();
    expect(query).toHaveBeenCalledWith(
      {
        from,
        to,
        chargeType: 'all',
        signal: expect.any(AbortSignal),
      },
      new Date('2026-11-03T03:00:00Z'),
    );
  });

  it('reuses the month captured by command validation across a Shanghai month boundary', async () => {
    vi.setSystemTime(new Date('2026-11-30T15:59:59.999Z'));
    authSpy.mockImplementationOnce(() => {
      vi.setSystemTime(new Date('2026-11-30T16:00:00.000Z'));
    });
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'LoadHumanInfo'
          ? { Success: true, Data: { SellerInfoDto: { Nbid: 'fixture-owner' } } }
          : { Data: [] },
    });
    const query = vi.fn((options: BillingOverviewOptions, now?: Date) =>
      getBillingOverview(api, options, now),
    );
    state.services = makeMockServices({ billingService: { getBillingOverview: query } });
    const result = await runCommand(build, [
      'billing',
      'overview',
      '--from',
      '2025-12',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.stdout).period).toEqual({ from: '2025-12', to: '2026-11' });
    expect(query.mock.calls[0][1]).toEqual(new Date('2026-11-30T15:59:59.999Z'));
    expect(api.callFlatApi).toHaveBeenCalledTimes(4);
  });

  it.each(
    [
      {
        args: ['--charge-type', 'ALL'],
        message: '--charge-type must be all, payg or subscription.',
      },
      { args: ['--from', '2026-13'], message: 'Months must be valid YYYY-MM values.' },
      ...['--from', '--to'].flatMap((flag) =>
        ['', '2026-11\n'].map((value) => ({
          args: [flag, value],
          message: 'Months must be valid YYYY-MM values.',
        })),
      ),
      {
        args: ['--from', '2025-03'],
        message: 'Billing periods must be from April 2025 through the current month.',
      },
      {
        args: ['--to', '2026-12'],
        message: 'Billing periods must be from April 2025 through the current month.',
      },
      {
        args: ['--from', '2026-11', '--to', '2026-10'],
        message: '--from must not be later than --to.',
      },
      { args: ['--to', '2026-10'], message: '--from must not be later than --to.' },
    ].flatMap((testCase) => ['json', 'text', 'table'].map((format) => ({ ...testCase, format }))),
  )(
    'overview $args in $format rejects before auth and business requests',
    async ({ args, message, format }) => {
      const query = vi.fn();
      state.services = makeMockServices({ billingService: { getBillingOverview: query } });
      const result = await runCommand(build, ['billing', 'overview', ...args, '--format', format]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json')
        expect(JSON.parse(result.stderr).error).toMatchObject({
          code: 'INVALID_ARGUMENT',
          message,
          exit_code: 4,
        });
      else expect(result.stderr).toContain(message);
      expect(query).not.toHaveBeenCalled();
      expect(authSpy).not.toHaveBeenCalled();
      expect(renderSpy).not.toHaveBeenCalled();
    },
  );

  it.each(['payg', 'subscription'] as const)(
    'overview %s JSON preserves selected nulls and diagnostics',
    async (chargeType) => {
      const diagnostics = [
        {
          api: 'ListSettleBillTotalSummary',
          errorCode: 'INCOMPLETE_AMOUNT',
          errorMessage: 'Selected amount unavailable.',
        },
      ];
      state.services = makeMockServices({
        billingService: {
          getBillingOverview: async () => ({
            ...data,
            cycles: [{ ...data.cycles[0], paygAmount: null, subscriptionAmount: null }],
            diagnostics,
          }),
        },
      });
      const result = await runCommand(build, [
        'billing',
        'overview',
        '--charge-type',
        chargeType,
        '--format',
        'json',
      ]);
      expect(JSON.parse(result.stdout)).toEqual({
        chargeType,
        period: data.period,
        cycles: [
          {
            billingMonth: '2026-11',
            currency: 'CNY',
            [chargeType === 'payg' ? 'paygAmount' : 'subscriptionAmount']: null,
          },
        ],
        diagnostics,
      });
    },
  );

  it('selects only the subscription human columns from the internal DTO', () => {
    const vm = buildBillingOverviewViewModel(data, 'subscription');
    expect(vm.headers).toEqual(['Month', 'Subscription', 'Currency']);
    expect(vm.rows[0]).toEqual(['2026-11', '-2.20', 'CNY']);
    expect(data.cycles[0].paygAmount).toBe('9007199254740993.01');
  });

  it.each(
    ['json', 'text', 'table'].flatMap((format) =>
      ['empty', 'error', 'response'].map((source) => ({ format, source })),
    ),
  )(
    'total-due $format preserves the $source empty state through the service without claiming zero debt',
    async ({ format, source }) => {
      const api = makeMockApiClient({
        flat: async (request) => {
          if (request.action === 'LoadHumanInfo')
            return { Success: true, Data: { SellerInfoDto: { Nbid: 'billing-test-identity' } } };
          if (source === 'error')
            throw Object.assign(new Error('no data'), { code: 'OPENAPI_NO_DATA' });
          return source === 'response'
            ? { Code: 'OPENAPI_NO_DATA' }
            : { Data: { RepaymentInfoList: [] } };
        },
      });
      const query = vi.fn((signal?: AbortSignal) => getBillingTotalDue(api, signal));
      state.services = makeMockServices({ billingService: { getBillingTotalDue: query } });
      const result = await runCommand(build, ['billing', 'total-due', '--format', format]);
      expect(result.exitCode).toBeUndefined();
      expect(result.stderr).toBe('');
      expect(query).toHaveBeenCalledWith(expect.any(AbortSignal));
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
      if (format === 'json') expect(JSON.parse(result.stdout)).toEqual({ balances: [] });
      if (format === 'text') {
        expect(result.stdout).toContain('No verified unpaid');
        expect(result.stdout).not.toContain('no outstanding billed amount for this group.');
      }
      if (format === 'table') {
        expect(renderSpy).toHaveBeenCalledOnce();
        const element = renderSpy.mock.calls[0][0] as ReactElement<{
          vm: ReturnType<typeof buildBillingTotalDueViewModel>;
        }>;
        expect(element.props.vm).toMatchObject({ rows: [], noDebt: false });
      }
      expect(result.stdout).not.toContain('asOf');
    },
  );

  it('only explicit known zeros produce the no-debt note', () => {
    expect(buildBillingTotalDueViewModel({ balances: [] }).noDebt).toBe(false);
    expect(
      buildBillingTotalDueViewModel({ balances: [{ currency: 'CNY', unpaidAmount: null }] }).noDebt,
    ).toBe(false);
    expect(
      buildBillingTotalDueViewModel({ balances: [{ currency: 'CNY', unpaidAmount: '0.00' }] })
        .noDebt,
    ).toBe(true);
  });

  it.each(['overview'])(
    'forwards SIGINT to the table while browsing %s and exits 130',
    async (command) => {
      const descriptors = [process.stdin, process.stdout].map((stream) => ({
        stream,
        descriptor: Object.getOwnPropertyDescriptor(stream, 'isTTY'),
      }));
      const listeners = process.listenerCount('SIGINT');
      for (const { stream } of descriptors)
        Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
      state.services = makeMockServices({
        billingService: {
          getBillingOverview: async () => ({
            ...data,
            cycles: Array.from({ length: 21 }, (_, index) => ({
              ...data.cycles[0],
              billingMonth: `2026-${String((index % 12) + 1).padStart(2, '0')}`,
              currency: index < 12 ? 'CNY' : 'USD',
            })),
          }),
          getBillingTotalDue: async () => ({ balances: [{ unpaidAmount: '1', currency: 'CNY' }] }),
        },
      });
      pagingSpy.mockImplementation(async (element) => {
        const props = element.props as { signal?: AbortSignal };
        expect(props.signal).toBeInstanceOf(AbortSignal);
        process.emit('SIGINT');
        expect(props.signal?.aborted).toBe(true);
      });
      try {
        const result = await runCommand(build, ['billing', command, '--format', 'table']);
        expect(result.exitCode).toBe(130);
        expect(pagingSpy).toHaveBeenCalledOnce();
        expect(renderSpy).not.toHaveBeenCalled();
        expect(process.listenerCount('SIGINT')).toBe(listeners);
      } finally {
        for (const { stream, descriptor } of descriptors) {
          if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
          else Reflect.deleteProperty(stream, 'isTTY');
        }
      }
    },
  );

  it.each(['overview', 'total-due'])(
    'interrupting %s emits no success payload and removes listeners',
    async (command) => {
      const listeners = process.listenerCount('SIGINT');
      state.services = makeMockServices({
        billingService: {
          getBillingOverview: async () => {
            process.emit('SIGINT');
            return data;
          },
          getBillingTotalDue: async () => {
            process.emit('SIGINT');
            return { balances: [] };
          },
        },
      });
      const result = await runCommand(build, ['billing', command, '--format', 'json']);
      expect(result.exitCode).toBe(130);
      expect(result.stdout).toBe('');
      expect(process.listenerCount('SIGINT')).toBe(listeners);
    },
  );

  it('registers all new commands, examples and PAYG-only limit help without authenticating', async () => {
    const program = new Command();
    registerBillingCommands(program);
    const billing = program.commands.find((cmd) => cmd.name() === 'billing')!;
    for (const name of ['overview', 'total-due', 'payg-breakdown']) {
      const cmd = billing.commands.find((item) => item.name() === name)!;
      expect(getCommandExamples(cmd).length).toBeGreaterThan(0);
    }
    expect(getLongDescription(billing.commands.find((cmd) => cmd.name() === 'limit')!)).toContain(
      'Show the current PAYG spending limit and alert threshold.',
    );
    const description = getLongDescription(
      billing.commands.find((cmd) => cmd.name() === 'overview')!,
    );
    expect(description).toBe('Show monthly PAYG, subscription and total billed amounts.');
    expect(description).not.toContain('current-month amounts may change during settlement');
    expect(description).not.toContain('billing payg-breakdown');
    await runCommand(registerBillingCommands, ['billing', 'overview', '--help']);
    expect(authSpy).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'adapts balance summary examples for REPL=%s without authenticating for help',
    async (repl) => {
      vi.resetModules();
      const runtime = await import('../../../src/utils/runtime-mode.js');
      if (repl) runtime.setReplMode();
      const { registerBillingBalanceSummaryCommand } =
        await import('../../../src/commands/billing/balance/summary.js');
      const program = new Command();
      registerBillingBalanceSummaryCommand(program);
      const summary = program.commands[0];
      const prefix = repl ? '' : 'qianwen ';
      expect(getCommandExamples(summary)).toEqual([
        `${prefix}billing balance summary`,
        `${prefix}billing balance summary --format json`,
      ]);
      await runCommand(registerBillingBalanceSummaryCommand, ['summary', '--help']);
      expect(authSpy).not.toHaveBeenCalled();
      vi.resetModules();
    },
  );
});
