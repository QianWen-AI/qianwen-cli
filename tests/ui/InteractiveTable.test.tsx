import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderTokenPlanAddons } from '../../src/ui/TokenPlanAddons.js';
import { buildTokenPlanAddonsViewModel } from '../../src/view-models/subscription/tokenplan-addons.js';
import type { TokenPlanAddonsResult } from '../../src/types/tokenplan-addons.js';
import chalk from 'chalk';
import { cleanup, render } from 'ink-testing-library';

// ── Mock ink: capture useInput callback + provide stub useApp ───────────────
let capturedInputHandler: ((input: string, key: any) => void) | null = null;
const exitMock = vi.fn();

vi.mock('ink', async () => {
  const actual = await vi.importActual<typeof import('ink')>('ink');
  return {
    ...actual,
    useInput: (handler: any) => {
      capturedInputHandler = handler;
    },
    useApp: () => ({ exit: exitMock }),
  };
});

import { InteractiveTable } from '../../src/ui/InteractiveTable.js';
import { AltScreenContext } from '../../src/ui/render.js';
import {
  SUBSCRIPTION_ORDERS_COLUMNS,
  subscriptionOrderPageLines,
} from '../../src/ui/SubscriptionOrders.js';
import { visibleWidth } from '../../src/ui/textWrap.js';
import * as inkRenderer from '../../src/ui/render.js';
import { renderPaginatedTable, renderTableSections } from '../../src/ui/paginated-table.js';
import { CliError } from '../../src/utils/errors.js';
import type { InteractiveTableProps } from '../../src/ui/InteractiveTable.js';
import { renderBillingPaygBreakdown } from '../../src/ui/BillingPaygBreakdown.js';
import { buildBillingPaygBreakdownViewModel } from '../../src/view-models/billing/payg-breakdown.js';
import { stripAnsi } from '../../src/ui/textWrap.js';
import { theme } from '../../src/ui/theme.js';
import {
  commercialFooterLines,
  commercialNoteLines,
  COMMERCIAL_MIN_WIDTHS,
} from '../../src/ui/commercialOutput.js';
import { isCompleteSinglePage } from '../../src/view-models/pagination.js';

async function withPagingTTY(run: () => Promise<void>): Promise<void> {
  const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdout = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const rows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
  const columns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 70 });
  try {
    await run();
  } finally {
    if (stdin) Object.defineProperty(process.stdin, 'isTTY', stdin);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
    if (stdout) Object.defineProperty(process.stdout, 'isTTY', stdout);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    if (rows) Object.defineProperty(process.stdout, 'rows', rows);
    else Reflect.deleteProperty(process.stdout, 'rows');
    if (columns) Object.defineProperty(process.stdout, 'columns', columns);
    else Reflect.deleteProperty(process.stdout, 'columns');
  }
}

describe('Commercial paging contracts through real UI components', () => {
  const descriptors = new Map<object, Map<string, PropertyDescriptor | undefined>>();
  const staticFrames: string[] = [];
  const resize = (width: number, height: number) => {
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: height });
    process.stdout.emit('resize');
  };
  const addonPage = (page: number, pagination: Partial<TokenPlanAddonsResult['pagination']> = {}) =>
    buildTokenPlanAddonsViewModel(
      {
        parent: null,
        items: [
          {
            addonId: `addon-page-${page}`,
            status: 'active',
            startAt: null,
            endAt: null,
            totalCredits: '20000.000000000001',
            remainingCredits: '0',
            remainingPct: 0,
          },
        ],
        pagination: { page, pageSize: 1, totalCount: 3, hasMore: page < 3, ...pagination },
        completeness: 'complete',
        diagnostics: [],
        exitCode: 0,
      },
      'team',
    );
  const navigation = (loadPage: (page: number) => Promise<ReturnType<typeof addonPage>>) => ({
    loadPage,
    signal: new AbortController().signal,
    onInterrupt: vi.fn(),
  });
  const orderRows = (page: number): Record<string, string>[] => [
    {
      orderId: `order-page-${page}`,
      subscriptionName: 'Enterprise',
      planOrSeatName: 'Team 5',
      orderTypeLabel: 'New',
      billingTerm: 'Yearly',
      createdAt: '2026-11-01 12:34:56',
      paidAt: '2026-11-01 12:35:00',
      statusLabel: 'Paid',
      pretax: '0.100000000001 USD',
      tax: '0.023456789011 USD',
      amount: '0.123456789012 USD',
    },
  ];
  const tablePage = (page: number, totals: number) => ({
    rows: orderRows(page).map((row) => SUBSCRIPTION_ORDERS_COLUMNS.map(({ key }) => row[key])),
    renderLines: (width: number) =>
      subscriptionOrderPageLines(orderRows(page), width, page - 1) ?? [],
    totals: Array.from({ length: totals }, (_, index) => `total-${index}: 0.123456789012 USD`),
    notes: ['Complete note.'],
  });
  beforeEach(() => {
    for (const [stream, keys] of [
      [process.stdin, ['isTTY']],
      [process.stdout, ['isTTY', 'columns', 'rows']],
    ] as const) {
      descriptors.set(
        stream,
        new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(stream, key)])),
      );
      Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
    }
    resize(240, 40);
    staticFrames.length = 0;
    vi.spyOn(inkRenderer, 'renderWithInk').mockImplementation(async (element) => {
      const view = render(element);
      try {
        staticFrames.push(stripAnsi(view.lastFrame() ?? ''));
      } finally {
        view.unmount();
      }
    });
  });
  afterEach(async () => {
    cleanup();
    await new Promise((done) => setImmediate(done));
    vi.restoreAllMocks();
    for (const [stream, keys] of descriptors)
      for (const [key, descriptor] of keys) {
        if (descriptor) Object.defineProperty(stream, key, descriptor);
        else Reflect.deleteProperty(stream, key);
      }
    descriptors.clear();
  });

  it.each([
    { totalCount: 4 },
    { totalCount: 2 },
    { page: 1 },
    { pageSize: 2 },
    { totalCount: null },
  ])('rejects changed addon pagination before committing the next page: %j', async (pagination) => {
    const loadPage = vi.fn(async () => addonPage(2, pagination));
    const onInterrupt = vi.fn();
    vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
      const view = render(element);
      try {
        await vi.waitFor(() => expect(view.lastFrame()).toContain('addon-page-1'));
        capturedInputHandler?.('n', {});
        await vi.waitFor(() => expect(exitMock).toHaveBeenCalledOnce());
        expect(view.lastFrame()).toContain('Rerun the query to refresh the pages.');
        expect(view.lastFrame()).toContain('Page 1/3');
        expect(view.lastFrame()).not.toContain('addon-page-2');
      } finally {
        view.unmount();
      }
    });
    await expect(
      renderTokenPlanAddons(addonPage(1), { ...navigation(loadPage), onInterrupt }),
    ).rejects.toMatchObject({ code: 'PAGINATION_CHANGED', exitCode: 1 });
    expect(loadPage).toHaveBeenCalledExactlyOnceWith(2);
    expect(onInterrupt).not.toHaveBeenCalled();
    expect(staticFrames).toEqual([]);
  });

  it('keeps verified addon totals, metadata and zero Credits on normal and cached returns', async () => {
    const loadPage = vi.fn(async (page: number) => addonPage(page));
    vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
      const view = render(element);
      try {
        await vi.waitFor(() => expect(view.lastFrame()).toContain('addon-page-1'));
        for (const [key, page] of [
          ['n', 2],
          ['p', 1],
          ['n', 2],
        ] as const) {
          capturedInputHandler?.(key, {});
          await vi.waitFor(() => expect(view.lastFrame()).toContain(`addon-page-${page}`));
          expect(view.lastFrame()).toContain(`Page ${page}/3`);
          expect(view.lastFrame()).toContain('Showing 1 of 3');
          expect(view.lastFrame()).toContain('20000.000000000001');
        }
        expect(loadPage).toHaveBeenCalledExactlyOnceWith(2);
        resize(60, 30);
        await vi.waitFor(() => expect(view.lastFrame()).toContain('Add-on ID: addon-page-2'));
        expect(view.lastFrame()).toContain('Remaining Credits: 0');
        resize(240, 40);
        await vi.waitFor(() => expect(view.lastFrame()).toContain(' │ '));
        expect(view.lastFrame()).toContain('addon-page-2');
        expect(exitMock).not.toHaveBeenCalled();
        capturedInputHandler?.('q', {});
        expect(exitMock).toHaveBeenCalledOnce();
      } finally {
        view.unmount();
      }
    });
    await renderTokenPlanAddons(addonPage(1), navigation(loadPage));
    expect(staticFrames).toEqual([]);
  });

  it('prints the full addon page without entering interaction at 12 by 6', async () => {
    resize(12, 6);
    const interactive = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
    const loadPage = vi.fn(async (page: number) => addonPage(page));
    await renderTokenPlanAddons(addonPage(1), navigation(loadPage));
    expect(interactive).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
    expect(staticFrames).toHaveLength(1);
    const compact = staticFrames[0].replace(/\s/g, '');
    expect(compact).toContain('addon-page-1');
    expect(compact).toContain('20000.000000000001');
    expect(compact).toContain('Page1/3Pagesize1Showing1/3Hasmore:yes');
    expect(compact).toContain('Thecurrentpageisshowninfull.');
  });

  it('propagates Ctrl+C as exit 130 while the real addon paginator is loading', async () => {
    let finish: ((page: ReturnType<typeof addonPage>) => void) | undefined;
    const loadPage = vi.fn(
      () =>
        new Promise<ReturnType<typeof addonPage>>((resolve) => {
          finish = resolve;
        }),
    );
    const options = navigation(loadPage);
    vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
      const view = render(element);
      try {
        await vi.waitFor(() => expect(view.lastFrame()).toContain('addon-page-1'));
        capturedInputHandler?.('n', {});
        await vi.waitFor(() => expect(view.lastFrame()).toContain('Loading page 2'));
        expect(view.lastFrame()).toContain('Page 1/3');
        capturedInputHandler?.('c', { ctrl: true });
        expect(exitMock).toHaveBeenCalledOnce();
      } finally {
        view.unmount();
      }
    });
    try {
      await expect(renderTokenPlanAddons(addonPage(1), options)).rejects.toMatchObject({
        code: 'INTERRUPTED',
        exitCode: 130,
      });
      expect(options.onInterrupt).toHaveBeenCalledOnce();
      expect(staticFrames).toEqual([]);
    } finally {
      finish?.(addonPage(2));
    }
  });

  it.each([0, 1, 3])('prints full commercial orders at 12 by 6 with %s totals', async (totals) => {
    resize(12, 6);
    const interactive = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
    const loadPage = vi.fn(async () => tablePage(2, totals));
    await renderPaginatedTable({
      title: 'SUBSCRIPTION ORDERS',
      headers: SUBSCRIPTION_ORDERS_COLUMNS.map(({ header }) => header),
      total: 3,
      pageSize: 1,
      page: 1,
      summaryFooter: true,
      minWidths: COMMERCIAL_MIN_WIDTHS.orders,
      initial: tablePage(1, totals),
      loadPage,
    });
    expect(interactive).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
    expect(staticFrames).toHaveLength(1);
    const compact = staticFrames[0].replace(/\s/g, '');
    for (const { key, header } of SUBSCRIPTION_ORDERS_COLUMNS)
      expect(compact).toContain(`${header}:${orderRows(1)[0][key]}`.replace(/\s/g, ''));
    expect(compact).toContain('Page1/3Pagesize1Showing1/3Hasmore:yes');
    for (let index = 0; index < totals; index++)
      expect(compact).toContain(`total-${index}:0.123456789012USD`);
    expect(compact).toContain('Completenote.');
    expect(compact).toContain('Thecurrentpageisshowninfull.');
    expect(staticFrames[0].split('\n').every((line) => visibleWidth(line) <= 12)).toBe(true);
  });

  it.each([0, 1, 3])(
    'reserves exactly one body and loading line with %s totals',
    async (totals) => {
      const loadPage = vi.fn(async () => ({ rows: [['second']], renderLines: () => ['second'] }));
      const options = {
        title: 'ORDERS',
        headers: ['ID'],
        total: 2,
        pageSize: 1,
        page: 1,
        summaryFooter: true,
        initial: {
          rows: [['first']],
          renderLines: () => ['first'],
          totals: Array.from({ length: totals }, (_, index) => `total-${index}`),
        },
        loadPage,
      };
      resize(240, 5 + totals);
      const interactive = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
      await renderPaginatedTable(options);
      expect(interactive).not.toHaveBeenCalled();
      expect(staticFrames).toHaveLength(1);
      resize(240, 6 + totals);
      interactive.mockImplementation(async (element) => {
        const view = render(element);
        try {
          await vi.waitFor(() => expect(view.lastFrame()).toContain('first'));
          expect(exitMock).not.toHaveBeenCalled();
          expect((view.lastFrame() ?? '').split('\n').length).toBeLessThan(6 + totals);
          capturedInputHandler?.('n', {});
          await vi.waitFor(() => expect(view.lastFrame()).toContain('second'));
          expect(exitMock).not.toHaveBeenCalled();
        } finally {
          view.unmount();
        }
      });
      await renderPaginatedTable(options);
      expect(interactive).toHaveBeenCalledOnce();
      expect(staticFrames).toHaveLength(1);
    },
  );

  describe.each([0, 1, 3])('committed-page fallback with %s totals', (totals) => {
    it.each(['committed', 'loading-resolve', 'loading-reject'] as const)(
      'ignores late requests and keys after %s resize',
      async (state) => {
        let finish: ((page: ReturnType<typeof tablePage>) => void) | undefined;
        let fail: ((error: Error) => void) | undefined;
        const pending = new Promise<ReturnType<typeof tablePage>>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });
        const loadPage = vi.fn(async (page: number) =>
          page === 2 ? tablePage(2, totals) : pending,
        );
        const onInterrupt = vi.fn();
        vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
          const view = render(element);
          try {
            await vi.waitFor(() => expect(view.lastFrame()).toContain('order-page-1'));
            capturedInputHandler?.('n', {});
            await vi.waitFor(() => expect(view.lastFrame()).toContain('order-page-2'));
            if (state !== 'committed') {
              capturedInputHandler?.('n', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Loading page 3'));
              expect(view.lastFrame()).toContain('Page 2/3');
            }
            resize(12, 6);
            await vi.waitFor(() => expect(exitMock).toHaveBeenCalledOnce());
            if (state === 'loading-reject') fail?.(new Error('late failure'));
            else finish?.(tablePage(3, totals));
            capturedInputHandler?.('c', { ctrl: true });
            capturedInputHandler?.('n', {});
            await new Promise((done) => setImmediate(done));
            expect(exitMock).toHaveBeenCalledOnce();
            expect(view.lastFrame()).not.toContain('late failure');
          } finally {
            view.unmount();
          }
        });
        await renderPaginatedTable({
          title: 'SUBSCRIPTION ORDERS',
          headers: SUBSCRIPTION_ORDERS_COLUMNS.map(({ header }) => header),
          total: 3,
          pageSize: 1,
          page: 1,
          summaryFooter: true,
          minWidths: COMMERCIAL_MIN_WIDTHS.orders,
          initial: tablePage(1, totals),
          loadPage,
          onInterrupt,
        });
        expect(staticFrames).toHaveLength(1);
        const compact = staticFrames[0].replace(/\s/g, '');
        for (const { key, header } of SUBSCRIPTION_ORDERS_COLUMNS)
          expect(compact).toContain(`${header}:${orderRows(2)[0][key]}`.replace(/\s/g, ''));
        expect(compact).not.toMatch(/order-page-[13]|latefailure/);
        expect(compact).toContain('Page2/3Pagesize1Showing1/3Hasmore:yes');
        expect(compact).toContain('Completenote.');
        expect(compact).toContain('Thecurrentpageisshowninfull.');
        for (let index = 0; index < totals; index++)
          expect(compact).toContain(`total-${index}:0.123456789012USD`);
        expect(onInterrupt).not.toHaveBeenCalled();
        expect(loadPage.mock.calls.map(([page]) => page)).toEqual(
          state === 'committed' ? [2] : [2, 3],
        );
      },
    );
  });
});

describe('billing and subscription pagination', () => {
  const shortScreenPage = (page: number) =>
    buildBillingPaygBreakdownViewModel(
      {
        period: { from: '2026-11-01', to: '2026-11-18' },
        items: Array.from({ length: page === 1 ? 20 : 4 }, (_, index) => ({
          billingMonth: '2026-11',
          billDate: '2026-11-18',
          model: `p${page}-m-${index + 1}`,
          serviceName: 'Model Inference',
          payableAmount: '0.001000000001',
          currency: 'CNY',
          usageType: 'Text tokens',
          tokenType: 'Input',
          usageQuantity: '12.123456789012',
          usageUnit: 'tokens',
          workspaceName: 'Fixture workspace',
          apiKeyDescription: 'Fixture description',
          apiKeyId: 'fixture-key',
          feeType: 'Usage',
        })),
        pagination: { page, pageSize: 20, totalCount: 24, hasMore: page === 1 },
        collectionCompleteness: 'complete',
      },
      'day',
    );

  function captureStaticPage() {
    const frames: string[] = [];
    const spy = vi.spyOn(inkRenderer, 'renderWithInk').mockImplementation(async (element) => {
      const view = render(element);
      try {
        frames.push(stripAnsi(view.lastFrame() ?? ''));
      } finally {
        view.unmount();
      }
    });
    return { frames, spy };
  }

  function checkStaticPage(output: string, page: number, width: number) {
    const compact = output.replace(/\s/g, '');
    const count = page === 1 ? 20 : 4;
    expect(output.match(new RegExp(`p${page}-m-\\d+`, 'g'))).toEqual(
      Array.from({ length: count }, (_, index) => `p${page}-m-${index + 1}`),
    );
    expect(output).not.toContain(`page${page === 1 ? 2 : 1}-model-`);
    expect(output).toContain(`Page ${page}/2`);
    expect(compact).toContain(
      `Page${page}/2Pagesize20Showing${count}/24Hasmore:${page === 1 ? 'yes' : 'no'}`,
    );
    expect(output).not.toContain('PRICE BREAKDOWN');
    expect(output).not.toContain('Filtered totals');
    expect(output).not.toContain('0.024000000024');
    expect(output.search(/\bNotes?:/)).toBeGreaterThan(output.indexOf(`Page ${page}/2`));
    expect(output.match(/Times: Asia\/Shanghai/g)).toHaveLength(1);
    expect(compact).toContain(
      'Theterminalistooshortforinteractivepaging.Thecurrentpageisshowninfull.',
    );
    expect(compact.match(/Increasetheterminalheightandrerunthecommand\./g)).toHaveLength(1);
    expect(output.slice(output.indexOf('Times: Asia/Shanghai')).replace(/\s/g, '')).toContain(
      'Increasetheterminalheightandrerunthecommand.',
    );
    for (const field of [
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
    ])
      expect(output).toContain(`${field}:`);
    for (const value of [
      '2026-11-18',
      'Text tokens',
      'Input',
      '12.123456789012 tokens',
      'Fixture workspace',
      'Fixture description',
      'fixture-key',
      'Usage',
    ])
      expect(output).toContain(value);
    expect(compact).toContain('PayableAmount:¥0.001000000001');
    expect(output).not.toMatch(/quit|↑\/↓ scroll|Loading page/);
    expect(output).not.toContain('undefined');
    expect(output.split('\n').every((line) => visibleWidth(line) <= width)).toBe(true);
  }

  it.each([1, 2, 3, 4, 5, 6, 15])(
    'prints the complete current page statically at an insufficient initial height of 60 by %s without interaction',
    async (height) => {
      await withPagingTTY(async () => {
        Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 60 });
        Object.defineProperty(process.stdout, 'rows', { configurable: true, value: height });
        const interaction = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
        const { frames, spy } = captureStaticPage();
        const loadPage = vi.fn(async () => shortScreenPage(2));
        const onInterrupt = vi.fn();
        try {
          await renderBillingPaygBreakdown(shortScreenPage(1), {
            loadPage,
            signal: new AbortController().signal,
            onInterrupt,
          });
          expect(interaction).not.toHaveBeenCalled();
          expect(spy).toHaveBeenCalledOnce();
          expect(loadPage).not.toHaveBeenCalled();
          expect(onInterrupt).not.toHaveBeenCalled();
          checkStaticPage(frames[0], 1, 60);
        } finally {
          interaction.mockRestore();
          spy.mockRestore();
        }
      });
    },
  );

  it.each([10, 12, 16, 17, 22, 23])(
    'paginates and restores cached pages at 60 by %s after reserving a loading line without exiting early',
    async (height) => {
      await withPagingTTY(async () => {
        Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 60 });
        Object.defineProperty(process.stdout, 'rows', { configurable: true, value: height });
        let resolvePage: ((page: ReturnType<typeof shortScreenPage>) => void) | undefined;
        const pending = new Promise<ReturnType<typeof shortScreenPage>>((resolve) => {
          resolvePage = resolve;
        });
        const loadPage = vi.fn(async () => pending);
        const onInterrupt = vi.fn();
        const { spy } = captureStaticPage();
        const interaction = vi
          .spyOn(inkRenderer, 'renderInteractive')
          .mockImplementation(async (element) => {
            const view = render(element);
            try {
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Page 1/2'));
              expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(height);
              expect(view.lastFrame()).toContain('q/↵ quit');
              expect(view.lastFrame()).not.toContain('Increase the terminal height');
              for (let count = 0; count < 30 && !view.lastFrame()?.includes('p1-m-1'); count++) {
                capturedInputHandler?.('j', {});
                await new Promise((done) => setImmediate(done));
              }
              expect(view.lastFrame()).toContain('p1-m-1');
              expect(exitMock).not.toHaveBeenCalled();
              capturedInputHandler?.('n', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Loading page 2'));
              expect(view.lastFrame()).toContain('Page 1/2');
              expect(view.lastFrame()).not.toContain('PRICE BREAKDOWN');
              expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(height);
              expect(exitMock).not.toHaveBeenCalled();
              resolvePage?.(shortScreenPage(2));
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Page 2/2'));
              expect(view.lastFrame()).not.toContain('PRICE BREAKDOWN');
              expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(height);
              expect(exitMock).not.toHaveBeenCalled();
              capturedInputHandler?.('p', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Page 1/2'));
              expect(loadPage).toHaveBeenCalledOnce();
              expect(exitMock).not.toHaveBeenCalled();
              capturedInputHandler?.('q', {});
              expect(exitMock.mock.calls).toEqual([[]]);
            } finally {
              view.unmount();
            }
          });
        try {
          await renderBillingPaygBreakdown(shortScreenPage(1), {
            loadPage,
            signal: new AbortController().signal,
            onInterrupt,
          });
          expect(interaction).toHaveBeenCalledOnce();
          expect(spy).not.toHaveBeenCalled();
          expect(onInterrupt).not.toHaveBeenCalled();
        } finally {
          resolvePage?.(shortScreenPage(2));
          interaction.mockRestore();
          spy.mockRestore();
        }
      });
    },
  );

  it.each(['single-page', 'redirected'] as const)(
    'does not show a terminal height warning for static %s output',
    async (reason) => {
      await withPagingTTY(async () => {
        Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 60 });
        Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 5 });
        if (reason === 'redirected')
          Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
        const page = shortScreenPage(1);
        const vm =
          reason === 'single-page'
            ? buildBillingPaygBreakdownViewModel(
                {
                  ...page.data,
                  pagination: { ...page.data.pagination, totalCount: 20, hasMore: false },
                },
                'day',
              )
            : page;
        const interaction = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
        const { frames, spy } = captureStaticPage();
        const loadPage = vi.fn(async () => shortScreenPage(2));
        try {
          await renderBillingPaygBreakdown(vm, {
            loadPage,
            signal: new AbortController().signal,
            onInterrupt: vi.fn(),
          });
          expect(interaction).not.toHaveBeenCalled();
          expect(spy).toHaveBeenCalledOnce();
          expect(loadPage).not.toHaveBeenCalled();
          expect(frames[0].replace(/\s/g, '')).not.toContain('Increasetheterminalheight');
        } finally {
          interaction.mockRestore();
          spy.mockRestore();
        }
      });
    },
  );

  it.each([
    'committed',
    'loading-resolve',
    'loading-reject',
    'loading-resolve-mounted',
    'loading-reject-mounted',
  ] as const)(
    'prints the committed page after resize and neither reverts to the first page nor appends late results in %s',
    async (state) => {
      await withPagingTTY(async () => {
        Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 170 });
        Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 28 });
        let resolve: ((vm: ReturnType<typeof shortScreenPage>) => void) | undefined;
        let reject: ((error: Error) => void) | undefined;
        const pending = new Promise<ReturnType<typeof shortScreenPage>>((done, fail) => {
          resolve = done;
          reject = fail;
        });
        const loadPage = vi.fn(async () => (state === 'committed' ? shortScreenPage(2) : pending));
        const onInterrupt = vi.fn();
        const { frames, spy } = captureStaticPage();
        const interaction = vi
          .spyOn(inkRenderer, 'renderInteractive')
          .mockImplementation(async (element) => {
            const view = render(element);
            try {
              await vi.waitFor(() => expect(view.lastFrame()).toContain('p1-m-1'));
              capturedInputHandler?.('n', {});
              await vi.waitFor(() => expect(loadPage).toHaveBeenCalledOnce());
              if (state === 'committed')
                await vi.waitFor(() => expect(view.lastFrame()).toContain('p2-m-1'));
              else expect(view.lastFrame()).toContain('Page 1/2');
              Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 60 });
              Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 5 });
              process.stdout.emit('resize');
              await vi.waitFor(() => expect(exitMock).toHaveBeenCalled());
              if (state.endsWith('-mounted')) {
                if (state.startsWith('loading-reject')) reject?.(new Error('late fixture failure'));
                else resolve?.(shortScreenPage(2));
                capturedInputHandler?.('c', { ctrl: true });
                capturedInputHandler?.('n', {});
                await new Promise((done) => setImmediate(done));
              }
              expect(exitMock.mock.calls).toEqual([[]]);
              expect((view.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(5);
            } finally {
              view.unmount();
            }
          });
        try {
          await renderBillingPaygBreakdown(shortScreenPage(1), {
            loadPage,
            signal: new AbortController().signal,
            onInterrupt,
          });
          expect(spy).toHaveBeenCalledOnce();
          checkStaticPage(frames[0], state === 'committed' ? 2 : 1, 60);
          if (state.startsWith('loading-reject')) reject?.(new Error('late fixture failure'));
          else resolve?.(shortScreenPage(2));
          await new Promise((done) => setImmediate(done));
          expect(spy).toHaveBeenCalledOnce();
          expect(exitMock.mock.calls).toEqual([[]]);
          expect(loadPage).toHaveBeenCalledOnce();
          expect(onInterrupt).not.toHaveBeenCalled();
        } finally {
          resolve?.(shortScreenPage(2));
          interaction.mockRestore();
          spy.mockRestore();
        }
      });
    },
  );

  it.each([
    { width: 60, height: 24 },
    { width: 170, height: 37 },
  ])(
    'keeps full totals after pagination and outside scrolling at $width by $height as pages load, return from cache, and resize',
    async ({ width, height }) => {
      await withPagingTTY(async () => {
        Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
        Object.defineProperty(process.stdout, 'rows', { configurable: true, value: height });
        const rows = (page: number) =>
          Array.from({ length: 20 }, (_, index) => [`page${page}-row${index + 1}`, '0.00']);
        const total = (page: number) =>
          `ALL MATCHES PAGE ${page}: ${page === 1 ? '0.123456789012 CNY' : '0 USD'}`;
        let finish:
          | ((page: { rows: string[][]; totals: string[]; notes: string[] }) => void)
          | undefined;
        const loadPage = vi.fn(
          () =>
            new Promise<{ rows: string[][]; totals: string[]; notes: string[] }>((resolve) => {
              finish = resolve;
            }),
        );
        const spy = vi
          .spyOn(inkRenderer, 'renderInteractive')
          .mockImplementation(async (element) => {
            const props = element.props as InteractiveTableProps;
            const view = render(element);
            const check = (page: number) => {
              const output = stripAnsi(view.lastFrame() ?? '');
              expect(output).toContain(total(page));
              expect(output.indexOf(`Page ${page}/2`)).toBeLessThan(output.indexOf('ALL MATCHES'));
              expect(output.indexOf('ALL MATCHES')).toBeLessThan(
                output.indexOf(`page${page}-note`),
              );
              expect(output.match(/ALL MATCHES/g)).toHaveLength(1);
              expect(output.match(/page[12]-note/g)).toHaveLength(1);
              expect(output.split('\n').length).toBeLessThanOrEqual(process.stdout.rows);
              expect(
                output.split('\n').every((line) => visibleWidth(line) <= process.stdout.columns),
              ).toBe(true);
            };
            try {
              await vi.waitFor(() => expect(view.lastFrame()).toContain('page1-row1'));
              const body = props.renderPageLines?.(props.initialRows ?? [], width)?.join('\n');
              expect(body).toContain('Per-record detail remains scrollable');
              expect(body).not.toContain('ALL MATCHES');
              check(1);
              for (let i = 0; i < 150; i++) capturedInputHandler?.('j', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('page1-row20'));
              check(1);
              capturedInputHandler?.('n', {});
              await vi.waitFor(() => expect(loadPage).toHaveBeenCalledOnce());
              check(1);
              expect(view.lastFrame()).not.toContain(total(2));
              finish?.({ rows: rows(2), totals: [total(2)], notes: ['page2-note'] });
              await vi.waitFor(() => expect(view.lastFrame()).toContain('page2-row1'));
              check(2);
              capturedInputHandler?.('p', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('page1-row1'));
              check(1);
              expect(loadPage).toHaveBeenCalledOnce();
              Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 18 });
              Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 70 });
              process.stdout.emit('resize');
              await new Promise((done) => setImmediate(done));
              expect(
                props.renderPageLines?.(props.initialRows ?? [], 18)?.join('\n'),
              ).not.toContain('ALL MATCHES');
              Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 170 });
              Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 37 });
              process.stdout.emit('resize');
              await vi.waitFor(() => check(1));
              capturedInputHandler?.('q', {});
              expect(exitMock).toHaveBeenCalled();
            } finally {
              view.unmount();
            }
          });
        try {
          await renderPaginatedTable({
            title: 'VERIFIED BILLING',
            headers: ['Complete Identifier with Long Label', 'Verified Amount and Currency'],
            total: 40,
            pageSize: 20,
            page: 1,
            initial: {
              rows: rows(1),
              after: ['Per-record detail remains scrollable'],
              totals: [total(1)],
              notes: ['page1-note'],
            },
            loadPage,
          });
        } finally {
          spy.mockRestore();
        }
      });
    },
  );
  it.each([
    { page: 1, pageSize: 20, totalCount: null, itemCount: 1, hasMore: false },
    { page: 1, pageSize: 20, totalCount: 1, itemCount: 1, hasMore: true },
    { page: 1, pageSize: 20, totalCount: 1, itemCount: 1, hasMore: null },
    { page: 1, pageSize: 20, totalCount: 20, itemCount: 19, hasMore: false },
    { page: 2, pageSize: 20, totalCount: 21, itemCount: 1, hasMore: false },
  ])(
    'does not treat unknown, conflicting, or multi-page last-page metadata as a complete single page: %o',
    (pagination) => {
      expect(isCompleteSinglePage(pagination)).toBe(false);
    },
  );
  it('keeps interaction when the next page is unknown even if the total suggests a single page', async () => {
    await withPagingTTY(async () => {
      const spy = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
      try {
        expect(
          await renderPaginatedTable({
            title: 'Partial',
            headers: ['ID'],
            total: 1,
            pageSize: 20,
            page: 1,
            hasMore: null,
            initial: { rows: [['one']] },
            loadPage: async () => ({ rows: [] }),
          }),
        ).toBe(true);
        expect(spy).toHaveBeenCalledOnce();
      } finally {
        spy.mockRestore();
      }
    });
  });
  it.each([1, 20])(
    'confirmed single page (%s records) avoids interaction even in a short narrow terminal',
    async (total) => {
      await withPagingTTY(async () => {
        Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 40 });
        Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 5 });
        const spy = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
        const loadPage = vi.fn(async () => ({ rows: [] }));
        try {
          expect(
            await renderPaginatedTable({
              title: 'Single page',
              headers: ['ID'],
              total,
              pageSize: 20,
              page: 1,
              initial: { rows: Array.from({ length: total }, (_, i) => [String(i)]) },
              loadPage,
            }),
          ).toBe(false);
          expect(spy).not.toHaveBeenCalled();
          expect(loadPage).not.toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      });
    },
  );
  it.each([1, 3] as const)(
    'retains PAYG styles at 170×28 through paging, scrolling and resize (colours=%s)',
    async (level) => {
      await withPagingTTY(async () => {
        const previous = chalk.level;
        chalk.level = level;
        Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 170 });
        Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 28 });
        const vm = buildBillingPaygBreakdownViewModel(
          {
            period: { from: '2026-11-04', to: '2026-11-10' },
            items: [],
            pagination: { page: 1, pageSize: 20, totalCount: 24, hasMore: true },
            collectionCompleteness: 'complete',
          },
          'day',
        );
        const matrix = Array.from({ length: 24 }, (_, index) => [
          '2026-11-10',
          'Model Inference',
          `qwen-m-${index + 1}`,
          'Text tokens',
          'Input (cache miss)',
          '2.5561K tokens',
          '默认业务空间',
          'Fixture description',
          'fixture-key',
          'payg',
          'cn-beijing',
          '¥0.001000000001',
        ]);
        vm.rows = matrix.slice(0, 20);
        const loadPage = vi.fn(async () => ({
          ...vm,
          rows: matrix.slice(20),
          data: { ...vm.data, pagination: { ...vm.data.pagination, page: 2, hasMore: false } },
        }));
        const spy = vi
          .spyOn(inkRenderer, 'renderInteractive')
          .mockImplementation(async (element) => {
            const view = render(element);
            const scrollTo = async (target: string) => {
              for (let i = 0; i < 30 && !view.lastFrame()?.includes(target); i++) {
                capturedInputHandler?.('j', {});
                await new Promise((done) => setImmediate(done));
              }
              await vi.waitFor(() => expect(view.lastFrame()).toContain(target));
            };
            const checkHiddenDayTotals = () => {
              const output = stripAnsi(view.lastFrame() ?? '');
              expect(output).not.toContain('PRICE BREAKDOWN');
              expect(output).not.toContain('Filtered totals');
              expect(output).not.toContain('0.024000000024');
            };
            const checkStyle = (headerVisible = true) => {
              const output = view.lastFrame() ?? '';
              checkHiddenDayTotals();
              if (headerVisible)
                expect(output).toContain(
                  chalk.bgHex(theme.tableHeader.bg)('marker').split('marker')[0],
                );
              expect(output).toContain('\u001b[1m');
              const separator = output
                .split('\n')
                .find((line) => stripAnsi(line).includes(headerVisible ? '─┼─' : ' │ '));
              expect(separator).toContain(theme.border('marker').split('marker')[0]);
              expect(
                output.split('\n').every((line) => visibleWidth(line) <= process.stdout.columns),
              ).toBe(true);
              expect(output).not.toContain('…');
            };
            try {
              await vi.waitFor(() => expect(view.lastFrame()).toContain('qwen-m-1'));
              checkStyle();
              for (let i = 0; i < 150; i++) capturedInputHandler?.('j', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('qwen-m-20'));
              checkStyle(false);
              capturedInputHandler?.('n', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Page 2/2'));
              checkStyle();
              for (let i = 0; i < 150; i++) capturedInputHandler?.('j', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('qwen-m-24'));
              checkStyle();
              expect(view.lastFrame()).toContain('qwen-m-24');
              capturedInputHandler?.('p', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Page 1/2'));
              checkStyle();
              expect(loadPage).toHaveBeenCalledOnce();
              Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 60 });
              Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 24 });
              process.stdout.emit('resize');
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Widen the terminal'));
              checkHiddenDayTotals();
              await scrollTo('Item 1');
              await scrollTo('Payable Amount: ¥0.001000000001');
              expect(view.lastFrame()).not.toContain(
                chalk.bgHex(theme.tableHeader.bg)('marker').split('marker')[0],
              );
              Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 170 });
              Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 28 });
              process.stdout.emit('resize');
              for (let i = 0; i < 150; i++) capturedInputHandler?.('k', {});
              await vi.waitFor(checkStyle);
              capturedInputHandler?.('q', {});
            } finally {
              view.unmount();
            }
          });
        try {
          await renderBillingPaygBreakdown(vm, {
            loadPage,
            signal: new AbortController().signal,
            onInterrupt: () => {},
          });
        } finally {
          spy.mockRestore();
          chalk.level = previous;
        }
      });
    },
  );
  const options = () => ({
    title: 'Seats',
    headers: ['Seat ID', 'Credits'],
    total: 2,
    pageSize: 1,
    page: 1,
    initial: {
      rows: [['full-seat-one', '0']],
      before: ['Period: first'],
      after: ['First diagnostic'],
    },
    loadPage: vi.fn(async () => ({
      rows: [['full-seat-two', '100.000000000001']],
      before: ['Period: second'],
      after: ['Second diagnostic'],
    })),
  });
  it('keeps metadata with cached rows, handles next/previous keys and switches narrow layout', async () => {
    await withPagingTTY(async () => {
      const data = options();
      const spy = vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
        const view = render(element);
        try {
          await vi.waitFor(() => expect(view.lastFrame()).toContain('First diagnostic'));
          capturedInputHandler?.('n', {});
          await vi.waitFor(() => expect(view.lastFrame()).toContain('Second diagnostic'));
          expect(view.lastFrame()).toContain('full-seat-two');
          expect(view.lastFrame()).not.toContain('Period: first');
          capturedInputHandler?.('p', {});
          await vi.waitFor(() => expect(view.lastFrame()).toContain('First diagnostic'));
          expect(data.loadPage).toHaveBeenCalledOnce();
          Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 18 });
          process.stdout.emit('resize');
          await vi.waitFor(() => expect(view.lastFrame()).toContain('Item 1'));
          expect((view.lastFrame() ?? '').replace(/\s/g, '')).toContain('full-seat-one');
          capturedInputHandler?.('q', {});
          expect(exitMock).toHaveBeenCalled();
        } finally {
          view.unmount();
        }
      });
      try {
        expect(await renderPaginatedTable(data)).toBe(true);
      } finally {
        spy.mockRestore();
      }
    });
  });
  it('propagates page failures and Ctrl+C instead of reporting successful completion', async () => {
    await withPagingTTY(async () => {
      const spy = vi.spyOn(inkRenderer, 'renderInteractive');
      try {
        spy.mockImplementation(async (element) => {
          (element.props as InteractiveTableProps).onLoadError?.(
            new CliError({ code: 'NETWORK_ERROR', message: 'offline', exitCode: 3 }),
          );
        });
        await expect(renderPaginatedTable(options())).rejects.toMatchObject({ exitCode: 3 });
        spy.mockImplementation(async (element) => {
          (element.props as InteractiveTableProps).onInterrupt?.();
        });
        await expect(renderPaginatedTable(options())).rejects.toMatchObject({ exitCode: 130 });
      } finally {
        spy.mockRestore();
      }
    });
  });
  it('keeps section-specific headers while paging through collected catalog tables', async () => {
    await withPagingTTY(async () => {
      const spy = vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
        const props = element.props as InteractiveTableProps;
        expect(props.pageLabels).toEqual(['PRICING', 'PRICING', 'MODELS']);
        const rows = await props.loadPage(3);
        const lines = props.renderPageLines?.(rows, 120) ?? [];
        expect(lines.join('\n')).toContain('Model name');
        expect(lines.join('\n')).toContain('qwen-plus');
        expect(lines.join('\n')).not.toContain('Price');
      });
      try {
        expect(
          await renderTableSections('Catalog', [
            {
              title: 'PRICING',
              headers: ['Price'],
              rows: Array.from({ length: 21 }, (_, i) => [String(i)]),
            },
            { title: 'MODELS', headers: ['Model name'], rows: [['qwen-plus']] },
          ]),
        ).toBe(true);
      } finally {
        spy.mockRestore();
      }
    });
  });
  it('falls back without touching input when stdin is redirected', async () => {
    await withPagingTTY(async () => {
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
      const spy = vi.spyOn(inkRenderer, 'renderInteractive');
      try {
        expect(await renderPaginatedTable(options())).toBe(false);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });
  it('shows an empty page and its context without turning its metadata marker into an Item', async () => {
    await withPagingTTY(async () => {
      const spy = vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
        const props = element.props as InteractiveTableProps;
        const lines = props.renderPageLines?.(props.initialRows ?? [], 120)?.join('\n');
        expect(lines).toContain('No matching rows.');
        expect(lines).toContain('Period: empty');
        expect(lines).toContain('Verified total: 2');
        expect(lines).not.toContain('Item');
        expect(lines).not.toContain('displayPage');
      });
      try {
        await renderPaginatedTable({
          ...options(),
          initial: {
            rows: [],
            before: ['Period: empty'],
            after: ['Verified total: 2'],
            emptyMessage: 'No matching rows.',
          },
        });
      } finally {
        spy.mockRestore();
      }
    });
  });
});

function frame(el: React.ReactElement): string {
  const inst = render(el);
  const f = inst.lastFrame() ?? '';
  inst.unmount();
  return f;
}

const cols = [
  { key: 'id', header: 'ID' },
  { key: 'val', header: 'Val' },
];

describe('InteractiveTable async page consistency', () => {
  it.each([
    { direction: 'next', initialPage: 1, key: 'n', followingPage: 3 },
    { direction: 'previous', initialPage: 3, key: 'p', followingPage: 1 },
  ])(
    'retries a failed $direction page without skipping it and clears the error after success',
    async ({ initialPage, key, followingPage }) => {
      const loadPage = vi.fn(async (page: number) => [{ id: `row-page-${page}`, val: '1.00' }]);
      loadPage
        .mockRejectedValueOnce(new Error('Page unavailable'))
        .mockRejectedValueOnce(new Error('Still unavailable'));
      const inst = render(
        <InteractiveTable
          columns={cols}
          totalItems={6}
          perPage={2}
          initialPage={initialPage}
          initialRows={[{ id: `row-page-${initialPage}`, val: '1.00' }]}
          loadPage={loadPage}
        />,
      );
      await vi.waitFor(() => expect(inst.lastFrame()).toContain(`Page ${initialPage}/3`));
      capturedInputHandler?.(key, {});
      await vi.waitFor(() => expect(inst.lastFrame()).toContain('Page unavailable (page 2)'));
      capturedInputHandler?.(key, {});
      await vi.waitFor(() => expect(inst.lastFrame()).toContain('Still unavailable (page 2)'));
      expect(inst.lastFrame()).toContain(`Page ${initialPage}/3`);
      capturedInputHandler?.(key, {});
      await vi.waitFor(() => expect(inst.lastFrame()).toContain('Page 2/3'));
      expect(inst.lastFrame()).toContain('row-page-2');
      expect(inst.lastFrame()).not.toContain('Error:');
      expect(loadPage.mock.calls.map(([page]) => page)).toEqual([2, 2, 2]);
      capturedInputHandler?.(key, {});
      await vi.waitFor(() => expect(inst.lastFrame()).toContain(`Page ${followingPage}/3`));
      expect(loadPage.mock.calls.map(([page]) => page)).toEqual([2, 2, 2, followingPage]);
      inst.unmount();
    },
  );
  it('keeps rows, page number and period together until the new page resolves, then supports cached navigation', async () => {
    let finish: (rows: Record<string, string>[]) => void = () => {};
    const loadPage = vi.fn(
      () =>
        new Promise<Record<string, string>[]>((resolve) => {
          finish = resolve;
        }),
    );
    const inst = render(
      <InteractiveTable
        columns={cols}
        totalItems={4}
        perPage={2}
        initialRows={[{ id: 'old-row', val: '150.00' }]}
        pageLabels={['October', 'November']}
        pageNote={(p) => (p === 1 ? '1 diagnostic(s)' : '2 diagnostic(s)')}
        loadPage={loadPage}
      />,
    );
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('October  Page 1/2'));
    capturedInputHandler?.('n', {});
    await vi.waitFor(() => expect(loadPage).toHaveBeenCalledWith(2));
    expect(inst.lastFrame()).toContain('Loading page 2...');
    expect(inst.lastFrame()).toContain('October  Page 1/2');
    expect(inst.lastFrame()).toContain('old-row');
    expect(inst.lastFrame()).toContain('1 diagnostic(s)');
    expect(inst.lastFrame()).not.toContain('November  Page 2/2');
    finish([{ id: 'new-row', val: '96.65' }]);
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('November  Page 2/2'));
    expect(inst.lastFrame()).toContain('new-row');
    expect(inst.lastFrame()).toContain('2 diagnostic(s)');
    expect(inst.lastFrame()).not.toContain('1 diagnostic(s)');
    expect(inst.lastFrame()).not.toContain('old-row');
    capturedInputHandler?.('p', {});
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('October  Page 1/2'));
    expect(inst.lastFrame()).toContain('old-row');
    expect(inst.lastFrame()).not.toContain('new-row');
    expect(loadPage).toHaveBeenCalledTimes(1);
    expect(inst.lastFrame()).toContain('1 diagnostic(s)');
    inst.unmount();
  });

  it('allows navigation back to the cached page after a fetch fails', async () => {
    const loadPage = vi.fn(async () => {
      throw new Error('Page unavailable');
    });
    const inst = render(
      <InteractiveTable
        columns={cols}
        totalItems={4}
        perPage={2}
        initialRows={[{ id: 'old-row', val: '150.00' }]}
        loadPage={loadPage}
      />,
    );
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('Page 1/2'));
    capturedInputHandler?.('n', {});
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('Error: Page unavailable'));
    expect(inst.lastFrame()).not.toContain('Page 2/2');
    capturedInputHandler?.('p', {});
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('old-row'));
    expect(inst.lastFrame()).not.toContain('Error:');
    expect(inst.lastFrame()).toContain('Page 1/2');
    inst.unmount();
  });
});

// ── Terminal height control ──────────────────────────────────
// useTerminalSize() (consumed by InteractiveTable for viewport sizing) reads
// process.stdout.rows. We override it per-test to drive the viewport window
// height (visibleRows ≈ termRows - RESERVED). Restored after each test.
const ORIGINAL_ROWS = process.stdout.rows;
const ORIGINAL_COLUMNS = process.stdout.columns;

function setTermRows(rows: number): void {
  Object.defineProperty(process.stdout, 'rows', { value: rows, configurable: true });
}

// Build N rows with zero-padded, individually identifiable ids: row-01 .. row-NN.
function makeRows(n: number): Record<string, string>[] {
  return Array.from({ length: n }, (_, i) => {
    const idx = String(i + 1).padStart(2, '0');
    return { id: `row-${idx}`, val: `v${idx}` };
  });
}

// Count trailing fully-blank lines in a rendered frame.
function trailingBlankLineCount(frameStr: string): number {
  const lines = frameStr.split('\n');
  let count = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() === '') count++;
    else break;
  }
  return count;
}

function setTermCols(cols: number): void {
  Object.defineProperty(process.stdout, 'columns', { value: cols, configurable: true });
}

beforeEach(() => {
  capturedInputHandler = null;
  exitMock.mockReset();
  // Keep width wide so column wrapping never truncates/obscures the id cells.
  Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(process.stdout, 'rows', { value: ORIGINAL_ROWS, configurable: true });
  Object.defineProperty(process.stdout, 'columns', {
    value: ORIGINAL_COLUMNS,
    configurable: true,
  });
});

describe('order field layout', () => {
  it('clamps the stored scroll offset on resize so one up key moves the viewport', async () => {
    setTermRows(12);
    const inst = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        initialRows={makeRows(40)}
        loadPage={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('row-01'));
    for (let i = 0; i < 30; i++) capturedInputHandler?.('j', {});
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('row-31'));
    setTermRows(28);
    process.stdout.emit('resize');
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('row-21'));
    capturedInputHandler?.('k', {});
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('row-20'));
    expect(inst.lastFrame()).not.toContain('row-40');
    inst.unmount();
  });
  it('preserves all nine order fields at 120/60 columns and restores the table without refetching', async () => {
    const row = {
      orderId: 'order-full-id',
      subscriptionName: '订阅名称很长'.repeat(4),
      planOrSeatName: 'Pro',
      orderTypeLabel: 'Refund',
      billingTerm: 'monthly',
      createdAt: '2026-11-02T12:00:39.000Z',
      paidAt: '2026-11-02T12:00:40.000Z',
      statusLabel: 'Canceled',
      amount: '¥-5000.00',
    };
    Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true });
    const loadPage = vi.fn(async () => [{ ...row, orderId: 'second-order', amount: '¥0.00' }]);
    const inst = render(
      <InteractiveTable
        columns={SUBSCRIPTION_ORDERS_COLUMNS}
        totalItems={2}
        perPage={1}
        initialRows={[row]}
        loadPage={loadPage}
        renderPageLines={subscriptionOrderPageLines}
      />,
    );
    const resize = (width: number) => {
      Object.defineProperty(process.stdout, 'columns', { value: width, configurable: true });
      Object.defineProperty(inst.stdout, 'columns', { value: width, configurable: true });
      process.stdout.emit('resize');
      inst.stdout.emit('resize');
    };
    resize(120);
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('Payable: ¥-5000.00'));
    expect(inst.lastFrame()).toContain('Status: Canceled');
    expect(inst.lastFrame()).toContain('Order ID: order-full-id');
    for (const value of Object.values(row)) expect(inst.lastFrame()).toContain(value);
    expect(inst.lastFrame()).not.toContain('…');
    expect((inst.lastFrame() ?? '').split('\n').every((line) => visibleWidth(line) <= 120)).toBe(
      true,
    );
    resize(240);
    await vi.waitFor(() => {
      resize(240);
      expect(inst.lastFrame()).not.toContain('Narrow view');
    });
    expect(inst.lastFrame()).toContain('order-full-id');
    for (const value of Object.values(row)) expect(inst.lastFrame()).toContain(value);
    expect(inst.lastFrame()).not.toContain('…');
    expect(loadPage).not.toHaveBeenCalled();
    resize(60);
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('Payable: ¥-5000.00'));
    capturedInputHandler?.('n', {});
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('Payable: ¥0.00'));
    expect(inst.lastFrame()).toContain('Page 2/2');
    capturedInputHandler?.('p', {});
    await vi.waitFor(() => expect(inst.lastFrame()).toContain('Payable: ¥-5000.00'));
    expect(loadPage).toHaveBeenCalledTimes(1);
    inst.unmount();
  });
});

describe('<InteractiveTable /> rendering branches', () => {
  it('bridges Ctrl+C only for the caller opting into cancellation and keeps q a normal dismissal', () => {
    const onInterrupt = vi.fn();
    const inst = render(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={1}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
        onInterrupt={onInterrupt}
      />,
    );
    capturedInputHandler!('q', {});
    expect(onInterrupt).not.toHaveBeenCalled();
    capturedInputHandler!('c', { ctrl: true });
    expect(onInterrupt).toHaveBeenCalledOnce();
    expect(exitMock).toHaveBeenCalledTimes(2);
    inst.unmount();
  });
  it('exits an opted-in query when its shared deadline signal aborts', async () => {
    const controller = new AbortController();
    const inst = render(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={1}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
        signal={controller.signal}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    expect(exitMock).toHaveBeenCalledOnce();
    inst.unmount();
  });
  it('shows loading state when no initialRows', () => {
    // vi.fn(impl)（而非 mockReturnValue）+ 显式 unmount：restoreMocks 会在用例间
    // 剥离 mockReturnValue，未卸载树的 passive effect 若延迟到下个用例才 flush，
    // loadPage() 会返回 undefined 并抛出 undefined.then。
    const loadPage = vi.fn(() => new Promise<Record<string, string>[]>(() => {})); // never resolves
    const { lastFrame, unmount } = render(
      <InteractiveTable columns={cols} totalItems={10} perPage={5} loadPage={loadPage} />,
    );
    expect(lastFrame()).toContain('Loading');
    unmount();
  });

  it('uses initialRows immediately without loading state', () => {
    const loadPage = vi.fn();
    const { lastFrame } = render(
      <InteractiveTable
        columns={cols}
        totalItems={3}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    expect(lastFrame()).toContain('r1');
    expect(lastFrame()).not.toContain('Loading');
    expect(loadPage).not.toHaveBeenCalled();
  });

  it('renders error state when loadPage rejects', async () => {
    const loadPage = vi.fn().mockRejectedValue(new Error('network down'));
    const { lastFrame } = render(
      <InteractiveTable columns={cols} totalItems={5} perPage={5} loadPage={loadPage} />,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(lastFrame()).toMatch(/Error.*network down/);
  });

  it('renders title when title is provided', () => {
    const { lastFrame } = render(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
        title="My Title"
        subtitle="My Sub"
      />,
    );
    expect(lastFrame()).toContain('My Title');
  });

  it('renders persistent footer row', () => {
    const { lastFrame } = render(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
        footer={{ id: 'TOTAL', val: '1' }}
      />,
    );
    expect(lastFrame()).toContain('TOTAL');
  });

  it('shows page X/Y info bar with nav hints', () => {
    const { lastFrame } = render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    expect(lastFrame()).toMatch(/Page 1\/4/);
    expect(lastFrame()).toContain('next');
    expect(lastFrame()).toContain('quit');
  });
});

describe('<InteractiveTable /> keyboard interactions (via mocked useInput)', () => {
  it('calls exit() on q', () => {
    render(
      <InteractiveTable
        columns={cols}
        totalItems={5}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    expect(capturedInputHandler).toBeTruthy();
    capturedInputHandler!('q', {});
    expect(exitMock).toHaveBeenCalledTimes(1);
  });

  it('calls exit() on Escape', () => {
    render(
      <InteractiveTable
        columns={cols}
        totalItems={5}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('', { escape: true });
    expect(exitMock).toHaveBeenCalledTimes(1);
  });

  it('calls exit() on Enter', () => {
    render(
      <InteractiveTable
        columns={cols}
        totalItems={5}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('', { return: true });
    expect(exitMock).toHaveBeenCalledTimes(1);
  });

  it('navigates next page via "n" when not on last page', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'p2', val: 'v2' }]);
    render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'p1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('n', {});
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledWith(2);
  });

  it('navigates next via rightArrow', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'p2', val: 'v2' }]);
    render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'p1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('', { rightArrow: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledWith(2);
  });

  it('does not advance past totalPages', () => {
    const loadPage = vi.fn();
    render(
      <InteractiveTable
        columns={cols}
        totalItems={3}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('n', {});
    capturedInputHandler!('', { rightArrow: true });
    expect(loadPage).not.toHaveBeenCalled();
  });

  it('navigates previous via "p" when page > 1', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'r1', val: 'v1' }]);
    render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialPage={3}
      />,
    );
    await new Promise((r) => setTimeout(r, 20));
    loadPage.mockClear();
    capturedInputHandler!('p', {});
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledWith(2);
  });

  it('navigates previous via leftArrow', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'x', val: 'y' }]);
    render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialPage={2}
      />,
    );
    await new Promise((r) => setTimeout(r, 20));
    loadPage.mockClear();
    capturedInputHandler!('', { leftArrow: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledWith(1);
  });

  it('does not navigate previous when on page 1', () => {
    const loadPage = vi.fn();
    render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    loadPage.mockClear();
    capturedInputHandler!('p', {});
    capturedInputHandler!('', { leftArrow: true });
    expect(loadPage).not.toHaveBeenCalled();
  });

  it('ignores keys while loading', async () => {
    let resolver: (v: any) => void = () => {};
    const loadPage = vi.fn(
      () =>
        new Promise<any>((r) => {
          resolver = r;
        }),
    );
    render(<InteractiveTable columns={cols} totalItems={20} perPage={5} loadPage={loadPage} />);
    // Wait for the initial useEffect to fire loadPage(1)
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledTimes(1);
    // Now press 'n' while still loading (resolver hasn't been called)
    capturedInputHandler!('n', {});
    await new Promise((r) => setTimeout(r, 20));
    // Still 1 call - 'n' was ignored because loading=true
    expect(loadPage).toHaveBeenCalledTimes(1);
    // Cleanup
    resolver([{ id: 'x', val: 'y' }]);
  });

  it('caches pages: revisiting does not re-call loadPage', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'r2', val: 'v2' }]);
    render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('n', {});
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledTimes(1);

    capturedInputHandler!('p', {});
    await new Promise((r) => setTimeout(r, 20));
    // page 1 was cached from initialRows → no new call
    expect(loadPage).toHaveBeenCalledTimes(1);
  });

  it('clamps initialPage > totalPages down to totalPages', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'last', val: '99' }]);
    const { lastFrame } = render(
      <InteractiveTable
        columns={cols}
        totalItems={5}
        perPage={5}
        loadPage={loadPage}
        initialPage={99}
      />,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(lastFrame()).toMatch(/Page 1\/1/);
  });

  it('ignores other unrecognized keys (no exit, no nav)', () => {
    const loadPage = vi.fn();
    render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('z', {});
    capturedInputHandler!('x', {});
    expect(exitMock).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
  });
});

describe('<InteractiveTable /> viewport windowing (row-level scroll)', () => {
  it('renders only the viewport window, not the entire page', () => {
    setTermRows(12);
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    // Head of the page is inside the window.
    expect(out).toContain('row-01');
    // Tail row is far beyond the window (40 rows, ~12-row terminal) → must be sliced out.
    expect(out).not.toContain('row-40');
  });

  it('scrolls the window down on ↓ revealing later rows', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    // Initially row-20 is below the window.
    expect(lastFrame() ?? '').not.toContain('row-20');

    // Scroll down enough rows for row-20 to enter the viewport.
    for (let i = 0; i < 19; i++) {
      capturedInputHandler!('', { downArrow: true });
    }

    const after = lastFrame() ?? '';
    expect(after).toContain('row-20');
    // The original top row has scrolled out of the window.
    expect(after).not.toContain('row-01');
    unmount();
  });

  it('scrolls the window down on "j" (vim key)', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    expect(lastFrame() ?? '').not.toContain('row-15');
    for (let i = 0; i < 14; i++) {
      capturedInputHandler!('j', {});
    }
    expect(lastFrame() ?? '').toContain('row-15');
    unmount();
  });

  // ── Scroll up rolls back ─────────────────────────────────────
  it('scrolls back up on ↑ returning to earlier rows', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    // Scroll down so the top is no longer visible.
    for (let i = 0; i < 19; i++) {
      capturedInputHandler!('', { downArrow: true });
    }
    expect(lastFrame() ?? '').not.toContain('row-01');

    // Scroll all the way back up.
    for (let i = 0; i < 19; i++) {
      capturedInputHandler!('', { upArrow: true });
    }
    const back = lastFrame() ?? '';
    expect(back).toContain('row-01');
    expect(back).not.toContain('row-20');
    unmount();
  });

  it('scrolls back up on "k" (vim key)', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    for (let i = 0; i < 14; i++) {
      capturedInputHandler!('j', {});
    }
    expect(lastFrame() ?? '').not.toContain('row-01');
    for (let i = 0; i < 14; i++) {
      capturedInputHandler!('k', {});
    }
    expect(lastFrame() ?? '').toContain('row-01');
    unmount();
  });

  // ── Page navigation resets scroll offset ──────────────────────────
  // After scrolling within a page, navigating to the next page must reset the
  // scroll offset to 0 so the new page renders from its first row.
  it('resets scroll offset to 0 after navigating to next page', async () => {
    setTermRows(12);
    // Page 1 = rows 1..40, page 2 = rows 41..80 (distinct ids).
    const page2 = Array.from({ length: 40 }, (_, i) => {
      const idx = String(i + 41).padStart(2, '0');
      return { id: `row-${idx}`, val: `v${idx}` };
    });
    const loadPage = vi.fn().mockResolvedValue(page2);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={80}
        perPage={40}
        loadPage={loadPage}
        initialRows={makeRows(40)}
      />,
    );
    // Scroll down inside page 1 first.
    for (let i = 0; i < 19; i++) {
      capturedInputHandler!('', { downArrow: true });
    }
    expect(lastFrame() ?? '').not.toContain('row-01');

    // Navigate to page 2.
    capturedInputHandler!('', { rightArrow: true });
    await new Promise((r) => setTimeout(r, 20));

    const p2 = lastFrame() ?? '';
    // New page renders from its first row (offset reset to 0).
    expect(p2).toContain('row-41');
    // The deep tail of page 2 stays below the window (proves we are at top, not bottom).
    expect(p2).not.toContain('row-80');
    unmount();
  });

  // ── Boundary: cannot scroll past the end / before the start ───────────────
  it('clamps scroll at the bottom: over-scrolling down stays stable at the end', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    // Scroll far beyond maxOffset.
    for (let i = 0; i < 200; i++) {
      capturedInputHandler!('', { downArrow: true });
    }
    const atBottom = lastFrame() ?? '';
    // The last row is now visible and stable.
    expect(atBottom).toContain('row-40');
    // One more down must NOT advance past the end (row-40 still present, window unchanged).
    capturedInputHandler!('', { downArrow: true });
    const after = lastFrame() ?? '';
    expect(after).toContain('row-40');
    expect(after).toBe(atBottom);
    unmount();
  });

  it('clamps scroll at the top: over-scrolling up stays at the first row', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    const initial = lastFrame() ?? '';
    expect(initial).toContain('row-01');
    // Attempt to scroll up while already at the top.
    for (let i = 0; i < 5; i++) {
      capturedInputHandler!('', { upArrow: true });
    }
    const after = lastFrame() ?? '';
    expect(after).toContain('row-01');
    // Offset never went negative — frame is unchanged from the initial top view.
    expect(after).toBe(initial);
    unmount();
  });

  // ── Loading guard: scrolling ignored while loading ────────────────────
  it('ignores scroll keys while loading', async () => {
    setTermRows(12);
    const loadPage = vi.fn().mockReturnValue(new Promise(() => {})); // never resolves
    const { lastFrame, unmount } = render(
      <InteractiveTable columns={cols} totalItems={40} perPage={40} loadPage={loadPage} />,
    );
    await new Promise((r) => setTimeout(r, 20));
    const loadingFrame = lastFrame() ?? '';
    expect(loadingFrame).toContain('Loading');
    // Scroll keys during loading must not throw and must not change the loading screen.
    for (let i = 0; i < 10; i++) {
      capturedInputHandler!('', { downArrow: true });
    }
    expect(lastFrame() ?? '').toBe(loadingFrame);
    unmount();
  });
});

describe('<InteractiveTable /> frame-height policy', () => {
  it('uses natural height for short content outside alt-screen mode', () => {
    // The Windows main-screen path intentionally pads to full height for stable
    // resize repaints (covered by the ConHost describe below), so the natural-
    // height policy is asserted against the non-Windows behaviour.
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    try {
      setTermRows(30);
      const out = frame(
        <InteractiveTable
          columns={cols}
          totalItems={3}
          perPage={5}
          loadPage={vi.fn()}
          initialRows={makeRows(3)}
        />,
      );
      const totalLines = out.split('\n').length;

      // Sanity: content is actually rendered.
      expect(out).toContain('row-01');
      expect(out).toContain('row-03');

      // Main-screen output must not be padded to the terminal height; otherwise
      // the following shell/REPL prompt appears after a large blank area.
      expect(totalLines).toBeLessThan(29);
      expect(trailingBlankLineCount(out)).toBe(0);
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  it('alt-screen 下帧高严格低于终端行数（termRows - 1，避开 3J 清屏路径）', () => {
    setTermRows(30);
    const out = frame(
      <AltScreenContext.Provider value={true}>
        <InteractiveTable
          columns={cols}
          totalItems={3}
          perPage={5}
          loadPage={vi.fn()}
          initialRows={makeRows(3)}
        />
      </AltScreenContext.Provider>,
    );
    const totalLines = out.split('\n').length;

    // Sanity: content is actually rendered.
    expect(out).toContain('row-01');
    expect(out).toContain('row-03');

    // Padded up to termRows - 1 but never reaching termRows, so Ink stays on
    // differential redraws (outputHeight < stdout.rows) and never emits \x1b[3J.
    expect(totalLines).toBeLessThanOrEqual(29);
    expect(totalLines).toBeGreaterThanOrEqual(10);
    expect(trailingBlankLineCount(out)).toBeGreaterThan(10);
  });

  it('极小终端（rows=5）alt-screen 下帧总行数 ≤ termRows - 1', () => {
    // 旧逻辑 Math.max(5, termRows - 1) 在 termRows ≤ 5 时反而 ≥ termRows，
    // 每帧都命中 clearTerminal(\x1b[3J)。修复后下限压缩到 1。
    setTermRows(5);
    const out = frame(
      <AltScreenContext.Provider value={true}>
        <InteractiveTable
          columns={cols}
          totalItems={40}
          perPage={40}
          loadPage={vi.fn()}
          initialRows={makeRows(40)}
        />
      </AltScreenContext.Provider>,
    );
    expect(out).toContain('row-01');
    expect(out.split('\n').length).toBeLessThanOrEqual(4);
  });

  it('极小终端（rows=8）alt-screen 下帧总行数 ≤ termRows - 1', () => {
    setTermRows(8);
    const out = frame(
      <AltScreenContext.Provider value={true}>
        <InteractiveTable
          columns={cols}
          totalItems={40}
          perPage={40}
          loadPage={vi.fn()}
          initialRows={makeRows(40)}
        />
      </AltScreenContext.Provider>,
    );
    expect(out).toContain('row-01');
    expect(out.split('\n').length).toBeLessThanOrEqual(7);
  });
});

describe('<InteractiveTable /> narrow-terminal width adaptation on the legacy ConHost main screen', () => {
  // 行显示宽度超过终端宽度会发生物理 wrap，物理行数 > 逻辑行数导致 Ink
  // This causes erasure misalignment and stale frames. The Windows main screen restores v1.5 full-width frames.
  let originalPlatform: PropertyDescriptor | undefined;
  let originalTermProgram: string | undefined;
  let originalWtSession: string | undefined;

  beforeEach(() => {
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    originalTermProgram = process.env.TERM_PROGRAM;
    originalWtSession = process.env.WT_SESSION;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    delete process.env.TERM_PROGRAM;
    delete process.env.WT_SESSION;
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    else Reflect.deleteProperty(process, 'platform');
    if (originalTermProgram === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = originalTermProgram;
    if (originalWtSession === undefined) delete process.env.WT_SESSION;
    else process.env.WT_SESSION = originalWtSession;
  });

  const wideRows = [
    {
      id: 'row-with-an-extremely-long-identifier-that-never-fits',
      val: '中文内容也很长很长很长很长很长很长很长',
    },
    { id: 'short', val: 'ok' },
  ];

  it('uses the safe width and full height on a 40-column legacy ConHost main screen', () => {
    setTermRows(20);
    setTermCols(40);
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={2}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={wideRows}
        title="A very long interactive table title that would certainly wrap"
        subtitle="an equally long subtitle to overflow"
        footer={{ id: 'TOTAL-WITH-A-VERY-LONG-LABEL', val: '999999999' }}
      />,
    );
    for (const line of out.split('\n')) {
      // visibleWidth strips ANSI and counts CJK as 2 columns.
      expect(visibleWidth(line)).toBeLessThanOrEqual(40);
    }
    expect(Math.max(...out.split('\n').map((line) => visibleWidth(line)))).toBe(39);
    expect(out.split('\n').length).toBe(20);
    // Overwide cells are truncated with an ellipsis, not wrapped.
    expect(out).toContain('…');
  });

  it('keeps full width and narrow-column content intact on non-Windows terminals', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    setTermRows(20);
    setTermCols(40);
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={2}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={wideRows}
      />,
    );
    // The short row survives untouched while the wide column absorbs shrinking.
    expect(out).toContain('short');
    expect(out).toContain('ok');
    expect(Math.max(...out.split('\n').map((line) => visibleWidth(line)))).toBe(39);
  });

  it('状态栏超长时被截断而非换行', () => {
    setTermRows(20);
    setTermCols(30);
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={200}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={makeRows(5)}
        pageLabels={['a-very-long-page-label-for-period-2025-07']}
      />,
    );
    for (const line of out.split('\n')) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(30);
    }
  });
});

describe('Opt-in pagination summaries', () => {
  it('makes oversized summaries and full Notes scrollable at 40 by 12 while keeping exit controls visible', async () => {
    await withPagingTTY(async () => {
      Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 40 });
      Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
      const notes = [
        'Widen the terminal and rerun the command to view this section as a table.',
        'Scope: all matching add-ons, including zero remaining Credits.',
        'Times: Asia/Shanghai. Start At is the add-on start time; End At is its independent end time.',
      ];
      const inst = render(
        <InteractiveTable
          title="TOKEN PLAN ADD-ONS"
          columns={[{ key: 'id', header: 'Add-on ID' }]}
          totalItems={1}
          perPage={10}
          contentPadding={0}
          initialRows={[{ id: 'full-addon-id' }]}
          loadPage={vi.fn()}
          renderPageLines={(rows) => rows.map((row) => `Add-on ID: ${row.id}`)}
          paginationSummary={() => 'Page 1/1 | Page size 10 | Showing 1 of 1 | Has more: no'}
          formatSummary={(summary, _page, width) => commercialFooterLines(summary, width, true)}
          footerNotes={(_page, width) => ['', ...commercialNoteLines(notes, width)]}
        />,
      );
      try {
        await vi.waitFor(() => expect(inst.lastFrame()).toContain('full-addon-id'));
        let seen = '';
        for (let index = 0; index < 30; index++) {
          const output = stripAnsi(inst.lastFrame() ?? '');
          expect(output.split('\n').length).toBeLessThanOrEqual(12);
          expect(output.split('\n').every((line) => visibleWidth(line) <= 40)).toBe(true);
          expect(output).toContain('q/↵ quit');
          expect(output).not.toContain('…');
          seen += output.replace(/\s/g, '');
          capturedInputHandler?.('j', {});
          await new Promise((done) => setImmediate(done));
        }
        for (const value of ['Page 1/1', 'Page size 10', 'Showing 1/1', 'Has more: no', ...notes]) {
          const words = value.split(/\s+/);
          for (const word of words) expect(seen).toContain(word);
        }
        capturedInputHandler?.('', { return: true });
        expect(exitMock).toHaveBeenCalled();
      } finally {
        inst.unmount();
      }
    });
  });
  it.each([
    { width: 40, height: 12 },
    { width: 60, height: 25 },
    { width: 170, height: 28 },
  ])(
    'preserves a full multiline footer and viewport at $width by $height across cached navigation and resize',
    async ({ width, height }) => {
      await withPagingTTY(async () => {
        Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
        Object.defineProperty(process.stdout, 'rows', { configurable: true, value: height });
        const data = (page: number) =>
          Array.from({ length: 10 }, (_, index) => ({ id: `page${page}-${index}`, val: 'value' }));
        const loadPage = vi.fn(async (page: number) => data(page));
        const inst = render(
          <InteractiveTable
            columns={[{ key: 'id', header: 'ID' }]}
            title="SUBSCRIPTION ORDERS"
            totalItems={23}
            perPage={10}
            initialRows={data(1)}
            loadPage={loadPage}
            paginationSummary={(page) =>
              page === 1
                ? 'Page 1/3 | Page size 10 | Showing 10 of 23 | Has more: yes'
                : 'Page 2/3 | Page size 10 | Showing 10 of 23 | Has more: yes'
            }
            renderPageLines={(rows) => rows.map((row) => `${row.id} ${row.val}`)}
          />,
        );
        const check = (page: number) => {
          const output = stripAnsi(inst.lastFrame() ?? '');
          const flat = output.replace(/\s/g, '');
          expect(flat).toContain(`Page${page}/3|Pagesize10|Showing10of23|Hasmore:yes`);
          expect(flat).toContain('next→');
          expect(flat).toContain('q/↵quit');
          expect(output).not.toContain('…');
          expect(
            output.split('\n').every((line) => visibleWidth(line) <= process.stdout.columns),
          ).toBe(true);
          expect(output.split('\n').length).toBeLessThanOrEqual(process.stdout.rows);
        };
        try {
          await vi.waitFor(() => check(1));
          capturedInputHandler?.('n', {});
          await vi.waitFor(() => {
            check(2);
            expect(inst.lastFrame()).toContain('page2-0');
          });
          for (let i = 0; i < 50; i++) capturedInputHandler?.('j', {});
          await vi.waitFor(() => {
            check(2);
            expect(inst.lastFrame()).toContain('page2-9');
          });
          capturedInputHandler?.('p', {});
          await vi.waitFor(() => {
            check(1);
            expect(inst.lastFrame()).toContain('page1-0');
          });
          expect(loadPage).toHaveBeenCalledOnce();
          Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 40 });
          process.stdout.emit('resize');
          await vi.waitFor(() => check(1));
          Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 170 });
          process.stdout.emit('resize');
          await vi.waitFor(() => check(1));
          capturedInputHandler?.('q', {});
        } finally {
          inst.unmount();
        }
      });
    },
  );
  it('keeps the original footer for consumers that do not opt in', async () => {
    await withPagingTTY(async () => {
      const inst = render(
        <InteractiveTable
          columns={[{ key: 'id', header: 'ID' }]}
          totalItems={2}
          perPage={1}
          initialRows={[{ id: 'fixture' }]}
          loadPage={vi.fn()}
        />,
      );
      try {
        await vi.waitFor(() => expect(inst.lastFrame()).toContain('Page 1/2 (2 items)'));
        expect(inst.lastFrame()).not.toContain('Page size');
      } finally {
        inst.unmount();
      }
    });
  });
});

describe('keeps the summary consistent with the committed page', () => {
  it('preserves the matching summary and totals across failures, delays, and cached navigation', async () => {
    await withPagingTTY(async () => {
      let resolve: ((rows: Record<string, string>[]) => void) | undefined;
      const pending = new Promise<Record<string, string>[]>((done) => {
        resolve = done;
      });
      const loadPage = vi
        .fn<InteractiveTableProps['loadPage']>()
        .mockRejectedValueOnce(new Error('fixture failure'))
        .mockReturnValueOnce(pending);
      const inst = render(
        <InteractiveTable
          columns={[{ key: 'id', header: 'ID' }]}
          totalItems={2}
          perPage={1}
          initialRows={[{ id: 'old-page' }]}
          loadPage={loadPage}
          paginationSummary={(page) =>
            page === 1
              ? 'Page 1/2 | Page size 1 | Showing 1 of 2 | Has more: yes'
              : 'Page 2/2 | Page size 1 | Showing 1 of 2 | Has more: no'
          }
          {...{
            footerTotals: (page: number) => [
              `ALL MATCHES PAGE ${page}: ${page === 1 ? '120.123456789012 CNY' : '0 USD'}`,
            ],
          }}
        />,
      );
      try {
        await vi.waitFor(() => expect(inst.lastFrame()).toContain('old-page'));
        expect(inst.lastFrame()).toContain('ALL MATCHES PAGE 1: 120.123456789012 CNY');
        capturedInputHandler?.('n', {});
        await vi.waitFor(() => expect(inst.lastFrame()).toContain('fixture failure'));
        expect(inst.lastFrame()).toContain('Page 1/2');
        expect(inst.lastFrame()).not.toContain('Page 2/2');
        expect(inst.lastFrame()).toContain('ALL MATCHES PAGE 1: 120.123456789012 CNY');
        capturedInputHandler?.('n', {});
        await vi.waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2));
        expect(inst.lastFrame()).toContain('old-page');
        expect(inst.lastFrame()).toContain('Has more: yes');
        expect(inst.lastFrame()).not.toContain('ALL MATCHES PAGE 2');
        resolve?.([{ id: 'new-page' }]);
        await vi.waitFor(() => expect(inst.lastFrame()).toContain('new-page'));
        expect(inst.lastFrame()).toContain('Page 2/2');
        expect(inst.lastFrame()).toContain('Has more: no');
        expect(inst.lastFrame()).toContain('ALL MATCHES PAGE 2: 0 USD');
        capturedInputHandler?.('p', {});
        await vi.waitFor(() => expect(inst.lastFrame()).toContain('old-page'));
        expect(inst.lastFrame()).toContain('Has more: yes');
        expect(inst.lastFrame()).toContain('ALL MATCHES PAGE 1: 120.123456789012 CNY');
        expect(loadPage).toHaveBeenCalledTimes(2);
      } finally {
        inst.unmount();
      }
    });
  });
});
