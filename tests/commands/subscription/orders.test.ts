import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import { getLongDescription } from '../../../src/utils/commander-helpers.js';
import { runCommand } from '../../helpers/run-command.js';
import { makeMockServices } from '../../helpers/service-container-mock.js';
import type { ServiceContainer } from '../../../src/services/index.js';
import type { ListOrdersOptions, SubscriptionOrders } from '../../../src/types/subscription.js';
import { renderInkForTest, clearRenderedFrames } from '../../helpers/ink-render-mock.js';
import { EXIT_CODES } from '../../../src/utils/exit-codes.js';
import { CliError } from '../../../src/utils/errors.js';
import type { BillingQueryContext } from '../../../src/services/billing-query.js';
import { querySubscriptionOrders } from '../../../src/services/subscription-orders.js';
import { makeMockApiClient } from '../../helpers/service-mocks.js';
import { GatewayBusinessError } from '../../../src/api/request-adapter.js';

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

const { registerSubscriptionOrdersCommand } =
  await import('../../../src/commands/subscription/orders.js');

function build(program: import('commander').Command) {
  const sub = program.command('subscription');
  registerSubscriptionOrdersCommand(sub);
}

const originalStdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
beforeEach(() => {
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  holder.services = makeMockServices();
  renderWithInkSpy.mockReset();
  renderWithInkSpy.mockImplementation(renderInkForTest);
  clearRenderedFrames();
});
afterEach(() => {
  if (originalStdinTTY) Object.defineProperty(process.stdin, 'isTTY', originalStdinTTY);
  else Reflect.deleteProperty(process.stdin, 'isTTY');
});

const sample: SubscriptionOrders = {
  orders: [
    {
      orderId: 'O1',
      orderType: 'purchase',
      orderTime: '2026-04-10T12:00:00Z',
      amount: '99.0',
      currency: 'CNY',
      status: 'paid',
    },
  ],
  pagination: { page: 1, pageSize: 20, total: 1 },
};
const multiPageSample: SubscriptionOrders = {
  ...sample,
  pagination: { page: 1, pageSize: 20, total: 21 },
};

describe('subscription orders command', () => {
  it('prints a complete single order page statically in a TTY without a pager or another request', async () => {
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
    holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
    try {
      const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
      expect(result.exitCode).toBeUndefined();
      expect(spy).toHaveBeenCalledOnce();
      expect(renderWithInkSpy).toHaveBeenCalledOnce();
      expect(renderWithInkSpy.mock.calls[0][0].props).not.toHaveProperty('loadPage');
    } finally {
      if (original) Object.defineProperty(process.stdout, 'isTTY', original);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });
  it.each([
    ['2026-11-10T15:59:59Z', '2026-10-12', '2026-11-10'],
    ['2026-11-10T16:00:00Z', '2026-10-13', '2026-11-11'],
    ['2026-03-01T00:00:00Z', '2026-01-31', '2026-03-01'],
  ])('defaults to 30 Shanghai calendar days at %s', async (now, from, to) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
    holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
    try {
      await runCommand(build, ['subscription', 'orders', '--format', 'json']);
      expect(spy.mock.calls[0][0]).toMatchObject({ from, to });
    } finally {
      vi.useRealTimers();
    }
  });
  it('keeps exact historical IDs and explicit single-sided dates outside the default window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T00:00:00Z'));
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => ({
      ...sample,
      orders: [{ ...sample.orders[0], orderId: '123' }],
    }));
    holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
    try {
      await runCommand(build, ['subscription', 'orders', '--order-id', '123', '--format', 'json']);
      expect(spy.mock.calls[0][0]).not.toHaveProperty('from');
      expect(spy.mock.calls[0][0]).not.toHaveProperty('to');
      await runCommand(build, [
        'subscription',
        'orders',
        '--from',
        '2026-04-01',
        '--format',
        'json',
      ]);
      expect(spy.mock.calls[1][0]).toMatchObject({ from: '2026-04-01' });
      expect(spy.mock.calls[1][0]).not.toHaveProperty('to');
      await runCommand(build, ['subscription', 'orders', '--to', '2026-04-01', '--format', 'json']);
      expect(spy.mock.calls[2][0]).toMatchObject({ to: '2026-04-01' });
      expect(spy.mock.calls[2][0]).not.toHaveProperty('from');
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([1, 2])(
    'reprints only the cached committed page %i after short-screen exit',
    async (page) => {
      const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
      const list = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(
        async (options) => ({
          ...multiPageSample,
          orders: [{ ...sample.orders[0], orderId: `O${options.page}` }],
          pagination: { ...multiPageSample.pagination, page: options.page },
        }),
      );
      holder.services = makeMockServices({ subscriptionService: { listOrders: list } });
      renderWithInkSpy.mockImplementationOnce(async (element) => {
        const props =
          element.props as import('../../../src/ui/InteractiveTable.js').InteractiveTableProps;
        if (page === 2) await props.loadPage(2);
        expect(props.onStaticFallback).toBeTypeOf('function');
        props.onStaticFallback?.(page);
      });
      try {
        const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
        expect(result.exitCode).toBeUndefined();
        expect(list.mock.calls.map(([options]) => options.page)).toEqual(page === 1 ? [1] : [1, 2]);
        expect(renderWithInkSpy).toHaveBeenCalledTimes(2);
        expect(renderWithInkSpy.mock.calls[1][0].props).toMatchObject({
          vm: { pagination: { page }, rows: [{ orderId: `O${page}` }] },
        });
      } finally {
        if (original) Object.defineProperty(process.stdout, 'isTTY', original);
        else Reflect.deleteProperty(process.stdout, 'isTTY');
      }
    },
  );

  it('does not reprint a short-screen page after a real cancellation', async () => {
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    holder.services = makeMockServices({
      subscriptionService: { listOrders: async () => multiPageSample },
    });
    renderWithInkSpy.mockImplementationOnce(async (element) => {
      const props =
        element.props as import('../../../src/ui/InteractiveTable.js').InteractiveTableProps;
      props.onStaticFallback?.(1);
      props.onInterrupt?.();
    });
    try {
      const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
      expect(result.exitCode).toBe(130);
      expect(renderWithInkSpy).toHaveBeenCalledOnce();
    } finally {
      if (original) Object.defineProperty(process.stdout, 'isTTY', original);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });

  it('bridges raw TTY Ctrl+C to exit 130 without treating table dismissal as success', async () => {
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    try {
      holder.services = makeMockServices({
        subscriptionService: { listOrders: async () => multiPageSample },
      });
      renderWithInkSpy.mockImplementation(async (element) => {
        const props =
          element.props as import('../../../src/ui/InteractiveTable.js').InteractiveTableProps;
        props.onInterrupt?.();
      });
      const r = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
      expect(r.exitCode).toBe(130);
    } finally {
      if (original) Object.defineProperty(process.stdout, 'isTTY', original);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });
  it('keeps reading time outside the page deadline and propagates page failures', async () => {
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    vi.useFakeTimers();
    try {
      holder.services = makeMockServices({
        subscriptionService: { listOrders: async () => multiPageSample },
      });
      renderWithInkSpy.mockImplementation(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      const timeout = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
      expect(timeout.exitCode).toBeUndefined();
      renderWithInkSpy.mockImplementation(async (element) => {
        const props =
          element.props as import('../../../src/ui/InteractiveTable.js').InteractiveTableProps;
        props.onLoadError?.(
          new CliError({ code: 'NETWORK_ERROR', message: 'offline', exitCode: 3 }),
        );
      });
      const page = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
      expect(page.exitCode).toBe(3);
    } finally {
      vi.useRealTimers();
      if (original) Object.defineProperty(process.stdout, 'isTTY', original);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });
  it('allocates independent detail and request budgets after a long pause between pages', async () => {
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    vi.useFakeTimers();
    const contexts: BillingQueryContext[] = [];
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: 'fixture-nbid' } } };
        if (action === 'QueryOrderList')
          return {
            Data: Array.from({ length: 100 }, (_, i) => ({
              OrderId: `O-${params?.CurrentPage}-${i}`,
              OrderType: 'BUY',
              CommodityCode: 'sfm_tokenplanteams_dp_cn',
              GmtCreate: Date.now(),
            })),
            TotalCount: 200,
          };
        return { Data: { OrderId: params?.OrderId } };
      },
    });
    holder.services = makeMockServices({
      subscriptionService: {
        listOrders: async (options: ListOrdersOptions, context?: BillingQueryContext) => {
          expect(context).toBeDefined();
          contexts.push(context!);
          const result = await querySubscriptionOrders(api, options, context);
          // Fill the remainder of each page's 200-request budget.
          for (let i = 0; i < 98; i++) await context!.run(async () => undefined);
          return result;
        },
      },
    });
    try {
      renderWithInkSpy.mockImplementation(async (element) => {
        const props =
          element.props as import('../../../src/ui/InteractiveTable.js').InteractiveTableProps;
        expect(contexts[0].signal.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(props.signal?.aborted).toBe(false);
        expect(await props.loadPage(2)).toHaveLength(100);
      });
      const result = await runCommand(build, [
        'subscription',
        'orders',
        '--page-size',
        '100',
        '--format',
        'table',
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(contexts).toHaveLength(2);
      expect(contexts[0]).not.toBe(contexts[1]);
      expect(contexts.every((context) => context.signal.aborted)).toBe(true);
      expect(
        api.callFlatApi.mock.calls.filter(([call]) => call.action === 'QueryOrderDetail'),
      ).toHaveLength(200);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      if (original) Object.defineProperty(process.stdout, 'isTTY', original);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });
  it.each([false, true])(
    'propagates a page deadline or cancellation (cancel=%s)',
    async (cancel) => {
      const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
      vi.useFakeTimers();
      holder.services = makeMockServices({
        subscriptionService: {
          listOrders: async (options: ListOrdersOptions, context?: BillingQueryContext) =>
            options.page === 1
              ? { ...sample, pagination: { ...sample.pagination, total: 40 } }
              : context!.run(() => new Promise<SubscriptionOrders>(() => {})),
        },
      });
      try {
        renderWithInkSpy.mockImplementation(async (element) => {
          const props =
            element.props as import('../../../src/ui/InteractiveTable.js').InteractiveTableProps;
          const pending = props.loadPage(2).catch((error: unknown) => props.onLoadError?.(error));
          if (cancel) props.onInterrupt?.();
          else await vi.advanceTimersByTimeAsync(30_000);
          await pending;
        });
        const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
        expect(result.exitCode).toBe(cancel ? 130 : 3);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
        if (original) Object.defineProperty(process.stdout, 'isTTY', original);
        else Reflect.deleteProperty(process.stdout, 'isTTY');
      }
    },
  );
  it('renders a static table when stdout is a TTY but stdin is redirected', async () => {
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
    holder.services = makeMockServices({ subscriptionService: { listOrders: async () => sample } });
    try {
      const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
      expect(result.exitCode).toBeUndefined();
      expect(renderWithInkSpy).toHaveBeenCalledOnce();
      expect(renderWithInkSpy.mock.calls[0][0].type).not.toBe(
        (await import('../../../src/ui/InteractiveTable.js')).InteractiveTable,
      );
    } finally {
      if (original) Object.defineProperty(process.stdout, 'isTTY', original);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });
  it('uses neutral diagnostics and keeps each interactive page note with its own rows', async () => {
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    const diagnostic = {
      api: 'QueryOrderList',
      errorCode: 'INCOMPLETE_FIELDS',
      errorMessage: 'missing',
    };
    try {
      holder.services = makeMockServices({
        subscriptionService: {
          listOrders: async (o: ListOrdersOptions) => ({
            ...sample,
            pagination: { ...sample.pagination, page: o.page ?? 1, total: 40 },
            diagnostics: o.page === 2 ? [] : [diagnostic],
          }),
        },
      });
      renderWithInkSpy.mockImplementation(async (element) => {
        const props =
          element.props as import('../../../src/ui/InteractiveTable.js').InteractiveTableProps;
        expect(props.footerNotes?.(1, 240)?.join(' ')).toContain(
          '1 diagnostic(s) — see --format json',
        );
        await props.loadPage(2);
        expect(props.footerNotes?.(2, 240)?.join(' ')).toContain(
          'Displays data from the last 30 days by default.',
        );
        expect(props.footerNotes?.(2, 240)?.join(' ')).not.toContain('diagnostic(s)');
        expect(props.footerNotes?.(1, 240)?.join(' ')).toContain(
          '1 diagnostic(s) — see --format json',
        );
      });
      expect(
        (await runCommand(build, ['subscription', 'orders', '--format', 'table'])).exitCode,
      ).toBeUndefined();
    } finally {
      if (original) Object.defineProperty(process.stdout, 'isTTY', original);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
    holder.services = makeMockServices({
      subscriptionService: { listOrders: async () => ({ ...sample, diagnostics: [diagnostic] }) },
    });
    const text = await runCommand(build, ['subscription', 'orders', '--format', 'text']);
    expect(text.stdout).toContain('1 diagnostic(s) — see --format json');
    expect(text.stdout).not.toContain('detail call(s) failed');
  });
  it('JSON returns the SubscriptionOrders payload', async () => {
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
    holder.services = makeMockServices({
      subscriptionService: { listOrders: spy },
    });
    const r = await runCommand(build, ['subscription', 'orders', '--format', 'json']);
    expect(r.exitCode).toBeUndefined();
    const payload = JSON.parse(r.stdout);
    expect(payload.orders).toHaveLength(1);
    expect(payload.note).toBe('Displays data from the last 30 days by default.');
    expect(spy).toHaveBeenCalledOnce();
    const arg = spy.mock.calls[0][0];
    expect(arg.page).toBe(1);
    expect(arg.pageSize).toBe(20);
  });

  it('forwards the token-plan commodityCodeList filter to the service', async () => {
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
    holder.services = makeMockServices({
      subscriptionService: { listOrders: spy },
    });
    await runCommand(build, ['subscription', 'orders', '--format', 'json']);
    const arg = spy.mock.calls[0][0] as { commodityCodeList?: string };
    expect(arg.commodityCodeList).toBe(
      'sfm_tokenplanteams_dp_cn,sfm_tokenplanteamsaddon_dp_cn,sfm_tokenplansolo_public_cn,sfm_tokenplansoloaddon_public_cn',
    );
  });

  it('rejects the retired subscription-name option before querying', async () => {
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
    holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
    const result = await runCommand(build, [
      'subscription',
      'orders',
      '--subscription-name',
      'team',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("unknown option '--subscription-name'");
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects --page-size above MAX', async () => {
    const r = await runCommand(build, [
      'subscription',
      'orders',
      '--page-size',
      '500',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBe(EXIT_CODES.INVALID_ARGUMENT);
    expect(r.stderr).toContain('page-size');
  });

  it.each(
    ['json', 'text', 'table'].flatMap((format) =>
      [false, true].map((detail) => ({ format, detail })),
    ),
  )(
    '$format rejects malformed order IDs before authentication and requests (detail=$detail)',
    async ({ format, detail }) => {
      const { ensureAuthenticated } = await import('../../../src/auth/credentials.js');
      vi.mocked(ensureAuthenticated).mockClear();
      const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
      holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
      for (const orderId of [
        'demo-order-001',
        '+1',
        '-1',
        '1.5',
        '1e3',
        '0x10',
        '１',
        '١',
        '12 3',
        '12345678901234567890',
        '',
        ' \t ',
      ]) {
        const result = await runCommand(build, [
          'subscription',
          'orders',
          '--order-id',
          orderId,
          ...(detail ? ['--detail'] : []),
          '--format',
          format,
        ]);
        expect(result.exitCode, orderId).toBe(4);
        expect(result.stdout, orderId).toBe('');
        if (format === 'json') {
          expect(JSON.parse(result.stderr), orderId).toMatchObject({
            error: { code: 'INVALID_ARGUMENT', exit_code: 4 },
          });
        } else {
          expect(result.stderr, orderId).toMatch(/Error:.*--order-id.*(?:must|invalid)/i);
        }
        expect(result.stderr, orderId).toContain('--order-id');
        expect(ensureAuthenticated, orderId).not.toHaveBeenCalled();
        expect(spy, orderId).not.toHaveBeenCalled();
        expect(renderWithInkSpy, orderId).not.toHaveBeenCalled();
      }
    },
  );

  it.each(
    ['json', 'text', 'table'].flatMap((format) =>
      [false, true].map((detail) => ({ format, detail })),
    ),
  )(
    '$format preserves decimal order IDs as strings (detail=$detail)',
    async ({ format, detail }) => {
      const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async (options) => ({
        ...sample,
        orders: [{ ...sample.orders[0], orderId: options.orderId ?? '123' }],
      }));
      holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
      for (const { input, expected } of [
        { input: '0', expected: '0' },
        { input: '1234567890123456789', expected: '1234567890123456789' },
        { input: '9007199254740993', expected: '9007199254740993' },
        { input: '0000000000000000001', expected: '0000000000000000001' },
        { input: ' \t00123\n ', expected: '00123' },
      ]) {
        spy.mockClear();
        const result = await runCommand(build, [
          'subscription',
          'orders',
          '--order-id',
          input,
          ...(detail ? ['--detail'] : []),
          '--format',
          format,
        ]);
        expect(result.exitCode, input).toBeUndefined();
        expect(spy, input).toHaveBeenCalledOnce();
        expect(spy.mock.calls[0][0].orderId, input).toBe(expected);
        if (detail) expect(spy.mock.calls[0][0].detail, input).toBe(true);
        else expect(spy.mock.calls[0][0], input).not.toHaveProperty('detail');
        if (format === 'json') expect(JSON.parse(result.stdout).orders[0].orderId).toBe(expected);
      }
    },
  );

  it.each(['json', 'text', 'table'])(
    '%s reports a backend InvalidOrderId without exposing its raw diagnostic',
    async (format) => {
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'LoadHumanInfo')
            return { Success: true, Data: { SellerInfoDto: { Nbid: 'NB-1' } } };
          throw new GatewayBusinessError(
            'InvalidOrderId',
            'The parameter OrderId in the request is invalid. Mock backend diagnostic.',
          );
        },
      });
      holder.services = makeMockServices({
        subscriptionService: {
          listOrders: (options: ListOrdersOptions, context?: BillingQueryContext) =>
            querySubscriptionOrders(api, options, context),
        },
      });
      const result = await runCommand(build, [
        'subscription',
        'orders',
        '--order-id',
        '123',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json') {
        expect(JSON.parse(result.stderr)).toMatchObject({
          error: { code: 'INVALID_ARGUMENT', exit_code: 4 },
        });
      } else {
        expect(result.stderr).toMatch(/Error:.*--order-id.*(?:must|invalid)/i);
      }
      expect(result.stderr).toContain('--order-id');
      expect(result.stderr).not.toContain('Mock backend diagnostic');
      expect(result.stderr).not.toContain('GatewayBusinessError');
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'QueryOrderList',
      ]);
    },
  );

  it('returns a handled order-ID error in REPL and allows the next valid query', async () => {
    const runtime = await import('../../../src/utils/runtime-mode.js');
    const replSpy = vi.spyOn(runtime, 'isReplMode').mockReturnValue(true);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('REPL must not exit');
    });
    const { ensureAuthenticated } = await import('../../../src/auth/credentials.js');
    vi.mocked(ensureAuthenticated).mockClear();
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => ({
      ...sample,
      orders: [{ ...sample.orders[0], orderId: '123' }],
    }));
    holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
    const program = new Command().option('--format <fmt>').exitOverride();
    build(program);
    try {
      await expect(
        program.parseAsync(
          ['subscription', 'orders', '--order-id', 'demo-order-001', '--format', 'json'],
          { from: 'user' },
        ),
      ).rejects.toMatchObject({ name: 'HandledError', exitCode: 4 });
      expect(exitSpy).not.toHaveBeenCalled();
      expect(ensureAuthenticated).not.toHaveBeenCalled();
      expect(spy).not.toHaveBeenCalled();
      const next = await runCommand(build, [
        'subscription',
        'orders',
        '--order-id',
        '123',
        '--format',
        'json',
      ]);
      expect(next.exitCode).toBeUndefined();
      expect(spy).toHaveBeenCalledOnce();
      expect(spy.mock.calls[0][0].orderId).toBe('123');
      expect(JSON.parse(next.stdout).orders[0].orderId).toBe('123');
    } finally {
      replSpy.mockRestore();
      stderrSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  for (const format of ['json', 'text', 'table']) {
    for (const [flag, maximum] of [
      ['--page', 10000],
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
      ])(`${format} rejects ${flag}=%s before authentication`, async (value) => {
        const { ensureAuthenticated } = await import('../../../src/auth/credentials.js');
        vi.mocked(ensureAuthenticated).mockClear();
        const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(
          async () => sample,
        );
        holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
        const result = await runCommand(build, [
          'subscription',
          'orders',
          flag,
          value,
          '--format',
          format,
        ]);
        expect(result.exitCode).toBe(4);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain(`${flag} must be an integer between 1 and ${maximum}.`);
        expect(ensureAuthenticated).not.toHaveBeenCalled();
        expect(spy).not.toHaveBeenCalled();
        expect(renderWithInkSpy).not.toHaveBeenCalled();
      });
    }
  }

  it.each([
    { flags: [], page: 1, pageSize: 20 },
    { flags: ['--page', '10000', '--page-size', '100'], page: 10000, pageSize: 100 },
    { flags: ['--page', '001', '--page-size', '001'], page: 1, pageSize: 1 },
  ])(
    'preserves valid pagination and omitted defaults: $flags',
    async ({ flags, page, pageSize }) => {
      const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => ({
        orders: [],
        pagination: { page, pageSize, total: 0 },
      }));
      holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
      const result = await runCommand(build, [
        'subscription',
        'orders',
        ...flags,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(spy.mock.calls[0][0]).toMatchObject({ page, pageSize });
      expect(spy).toHaveBeenCalledOnce();
    },
  );

  it.each(['purchase', 'renew', 'upgrade', 'refund'])(
    'passes --type %s through when valid',
    async (type) => {
      const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
      holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
      const result = await runCommand(build, [
        'subscription',
        'orders',
        '--type',
        type,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(spy.mock.calls[0][0].type).toBe(type);
    },
  );
  it.each(
    ['json', 'text', 'table'].flatMap((format) =>
      [false, true].map((reverse) => ({ format, reverse })),
    ),
  )(
    'rejects refund with paid before authentication or requests: $format reverse=$reverse',
    async ({ format, reverse }) => {
      const { ensureAuthenticated } = await import('../../../src/auth/credentials.js');
      vi.mocked(ensureAuthenticated).mockClear();
      const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
      holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
      const flags = reverse
        ? ['--payment-status', 'paid', '--type', 'refund']
        : ['--type', 'refund', '--payment-status', 'paid'];
      const result = await runCommand(build, [
        'subscription',
        'orders',
        ...flags,
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('cannot be combined');
      expect(ensureAuthenticated).not.toHaveBeenCalled();
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid filters before querying orders', async () => {
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
    holder.services = makeMockServices({
      subscriptionService: { listOrders: spy },
    });
    for (const args of [
      ['--type', 'invalid'],
      ['--from', 'bad-date'],
      ['--from', '2026-02-30'],
      ['--from', '2026-04-02', '--to', '2026-04-01'],
      ['--from', '2025-01-01'],
      ['--to', '2099-01-01'],
      ['--detail'],
      ['--order-id', '  '],
      ['--payment-status', 'cancelled'],
    ]) {
      const result = await runCommand(build, [
        'subscription',
        'orders',
        ...args,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(EXIT_CODES.INVALID_ARGUMENT);
      expect(result.stderr).toContain('INVALID_ARGUMENT');
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('forwards the exact ID/payment filter and preserves public detail in the existing orders wrapper', async () => {
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => ({
      ...sample,
      orders: [
        {
          ...sample.orders[0],
          orderId: '123',
          transactionType: 'purchase',
          paymentStatus: 'paid',
          billingTerm: 'quarterly' as const,
          listPrice: '100',
          payableAmount: '90',
          detail: {
            orderId: '123',
            orderType: 'BUY',
            orderTime: '2026-04-10',
            amount: '90',
            status: 'PAID',
            items: [],
            invoiceUrl: null,
          },
        },
      ],
    }));
    holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
    const result = await runCommand(build, [
      'subscription',
      'orders',
      '--order-id',
      '123',
      '--payment-status',
      'paid',
      '--detail',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(spy.mock.calls[0][0]).toMatchObject({
      orderId: '123',
      paymentStatus: 'paid',
      detail: true,
      signal: expect.any(AbortSignal),
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      orders: [{ orderId: '123', billingTerm: 'quarterly', items: [] }],
      pagination: { total: 1 },
    });
  });

  it('does not query orders for help', async () => {
    const spy = vi.fn<ServiceContainer['subscriptionService']['listOrders']>(async () => sample);
    holder.services = makeMockServices({ subscriptionService: { listOrders: spy } });
    await runCommand(build, ['subscription', 'orders', '--help']);
    const program = new Command();
    build(program);
    const orders = program.commands[0].commands[0];
    const orderIdHelp = orders.options.find((option) => option.long === '--order-id')?.description;
    expect(orderIdHelp).toMatch(/(?:1\s*[-–]\s*19|1 to 19)/);
    expect(orderIdHelp).toMatch(/digits|数字/);
    expect(
      orders.options.find((option) => option.long === '--payment-status')?.description,
    ).toContain('paid excludes refunds');
    expect(
      orders.options.find((option) => option.long === '--payment-status')?.description,
    ).toContain('including those shown as paid');
    expect(getLongDescription(orders).length).toBeLessThan(160);
    expect(spy).not.toHaveBeenCalled();
  });

  it('text mode renders without throwing', async () => {
    holder.services = makeMockServices({
      subscriptionService: { listOrders: async () => sample },
    });
    const r = await runCommand(build, ['subscription', 'orders', '--format', 'text']);
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('Plan/Seat Name');
    expect(r.stdout).toContain('Payable');
    expect(r.stdout).not.toContain('\u001b[');
  });

  it('table mode invokes renderWithInk', async () => {
    holder.services = makeMockServices({
      subscriptionService: { listOrders: async () => sample },
    });
    const r = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
    expect(r.exitCode).toBeUndefined();
    expect(renderWithInkSpy).toHaveBeenCalledTimes(1);
  });
});
