import React from 'react';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink';
import stripAnsi from 'strip-ansi';
import {
  SubscriptionTokenPlanSeatsInk,
  renderSubscriptionTokenPlanSeatsInk,
  tokenPlanSeatsLines,
} from '../../src/ui/SubscriptionTokenPlanSeats.js';
import * as inkRenderer from '../../src/ui/render.js';
import type { InteractiveTableProps } from '../../src/ui/InteractiveTable.js';
import { buildTokenPlanSeatsViewModel } from '../../src/view-models/subscription/tokenplan-seats.js';
import type { TokenPlanSeatsResult } from '../../src/types/tokenplan-subscription.js';

const result: TokenPlanSeatsResult = {
  page: { current: 1, size: 20, total: 1 },
  filter: { specType: null },
  diagnostics: [],
  items: [
    {
      instanceCode: 'full-instance-identifier-preserved',
      seatId: 'full-seat-identifier-preserved',
      specType: 'standard',
      status: 'FUTURE_STATE',
      memberId: 'member-full-identifier-preserved',
      assignable: null,
      assignment: 'Unknown',
      payMode: '',
      productType: '',
      cycle: {
        startTime: null,
        endTime: null,
        totalValue: null,
        surplusValue: '0',
        unit: 'Credits',
      },
      config: null,
      memberDisplayName: 'Inline\u001b[31m Name\nKept',
      commodityCode: 'sfm_tokenplanteams_dp_cn',
      edition: 'team',
      subscriptionId: null,
      subscriptionTier: null,
      subscriptionStatus: null,
      subscriptionStartAt: '2026-11-01T00:00:00.000Z',
      subscriptionEndAt: '2026-12-01T00:00:00.000Z',
      remainingDays: 0,
    },
  ],
};

const timedResult = {
  ...result,
  items: [
    {
      ...result.items[0],
      seatStartAt: '2026-11-11T00:00:00.000Z',
      seatEndAt: '2026-11-12T00:00:00.000Z',
    },
    {
      ...result.items[0],
      instanceCode: 'second-seat',
      seatStartAt: '2026-11-13T00:00:00.000Z',
      seatEndAt: '2026-11-14T00:00:00.000Z',
    },
  ],
  page: { current: 1, size: 20, total: 2 },
};

it.each(['text', 'tui'] as const)(
  'shows %s validity for each seat separately from the shared subscription context',
  (format) => {
    const source = {
      ...timedResult,
      items: [
        ...timedResult.items,
        {
          ...timedResult.items[0],
          instanceCode: 'historical-seat',
          status: 'REFUNDED',
          subscriptionStartAt: null,
          subscriptionEndAt: null,
          remainingDays: null,
        },
      ],
      page: { current: 1, size: 20, total: 3 },
    };
    const before = structuredClone(source);
    const vm = buildTokenPlanSeatsViewModel(source, format);
    expect(vm.rows).toMatchObject([
      { seatStartAt: '2026-11-11 08:00:00', seatEndAt: '2026-11-12 08:00:00' },
      { seatStartAt: '2026-11-13 08:00:00', seatEndAt: '2026-11-14 08:00:00' },
      { seatStartAt: '2026-11-11 08:00:00', seatEndAt: '2026-11-12 08:00:00' },
    ]);
    expect(vm.sections?.map((section) => section.rows.length)).toEqual([2, 1]);
    for (const section of vm.sections ?? []) {
      expect(section.fields.map((field) => field.label)).not.toContain('Seat Start At');
      expect(section.fields.map((field) => field.label)).not.toContain('Seat End At');
    }
    const json = buildTokenPlanSeatsViewModel(source, 'json');
    expect(json.items).toBe(source.items);
    expect(json.items[0]).toMatchObject({
      seatStartAt: '2026-11-11T00:00:00.000Z',
      seatEndAt: '2026-11-12T00:00:00.000Z',
    });
    expect(source).toStrictEqual(before);
  },
);

it('does not infer unknown seat validity from a subscription or credit cycle', () => {
  const source = {
    ...result,
    items: [
      {
        ...result.items[0],
        cycle: {
          startTime: '2026-11-11T00:00:00.000Z',
          endTime: '2026-11-12T00:00:00.000Z',
          totalValue: '100',
          surplusValue: '0',
          unit: 'Credits',
        },
      },
    ],
  };
  const vm = buildTokenPlanSeatsViewModel(source, 'text');
  expect(vm.rows?.[0]).toMatchObject({ seatStartAt: '—', seatEndAt: '—' });
  expect(vm.sections?.[0].fields).toContainEqual({
    label: 'Subscription Start At',
    value: '2026-11-01 08:00:00',
  });
  expect(buildTokenPlanSeatsViewModel(source, 'json').items).toBe(source.items);
});

it.each([40, 240])(
  'shows full validity per seat in text and table at %s columns with one timezone note',
  async (columns) => {
    const source = {
      ...timedResult,
      items: [
        timedResult.items[0],
        {
          ...timedResult.items[1],
          status: 'REFUNDED',
          subscriptionStartAt: null,
          subscriptionEndAt: null,
          remainingDays: null,
        },
      ],
    };
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true });
    const stdout = new PassThrough();
    Object.defineProperty(stdout, 'columns', { value: columns });
    let frame = '';
    stdout.on('data', (chunk: Buffer) => {
      frame = chunk.toString();
    });
    const instance = render(
      <SubscriptionTokenPlanSeatsInk vm={buildTokenPlanSeatsViewModel(source, 'tui')} />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );
    try {
      await new Promise((resolve) => setImmediate(resolve));
      const text = tokenPlanSeatsLines(buildTokenPlanSeatsViewModel(source, 'text'), columns).join(
        '\n',
      );
      for (const output of [text, stripAnsi(frame)]) {
        expect(output).toContain('SEAT START AT');
        expect(output).toContain('SEAT END AT');
        expect(output).toContain('Refunded');
        for (const day of ['11', '12', '13', '14'])
          expect(output).toContain(`2026-11-${day} 08:00:00`);
        expect(output.match(/Times: Asia\/Shanghai \(UTC\+8\)\./g)).toHaveLength(1);
        expect(output).not.toContain('+08:00');
        expect(output).not.toContain('…');
        if (columns === 40) {
          expect(output.match(/SEAT START AT:/g)).toHaveLength(2);
          expect(output.match(/SEAT END AT:/g)).toHaveLength(2);
          expect(output).toContain('SEAT START AT: 2026-11-11 08:00:00');
          expect(output).toContain('SEAT END AT: 2026-11-14 08:00:00');
        }
      }
      expect(stripAnsi(text)).toBe(text);
    } finally {
      instance.unmount();
      stdout.destroy();
      if (original) Object.defineProperty(process.stdout, 'columns', original);
      else Reflect.deleteProperty(process.stdout, 'columns');
    }
  },
);

it('keeps unknown states and amounts distinct from expired or zero', () => {
  const vm = buildTokenPlanSeatsViewModel(result, 'text');
  expect(vm.rows![0]).toMatchObject({
    instanceCode: 'full-instance-identifier-preserved',
    seatId: 'full-seat-identifier-preserved',
    status: 'FUTURE_STATE',
    totalValue: '—',
    surplusValue: '0',
    memberIdMasked: 'Inline Name Kept',
  });
  expect(vm.items[0].memberDisplayName).toBe(result.items[0].memberDisplayName);
});

it.each(['text', 'tui'] as const)(
  'uses different %s messages for no filter matches and out-of-range pages',
  (format) => {
    const empty = buildTokenPlanSeatsViewModel(
      { ...result, page: { current: 999, size: 20, total: 0 }, items: [] },
      format,
    );
    const outOfRange = buildTokenPlanSeatsViewModel(
      { ...result, page: { current: 999, size: 20, total: 24 }, items: [] },
      format,
    );
    expect(empty.emptyPlaceholder).toBe('No seats matched the selected filters.');
    expect(outOfRange.emptyPlaceholder).toBe('No results to display on the requested page.');
    expect(outOfRange.footer).toMatchObject({
      pagination: 'Page 999/2 | Page size 20 | Showing 0 of 24 | Has more: no',
      total: 'Total: 24',
    });
  },
);

it('keeps a seat ID separate when an instance code is absent and leaves JSON unchanged', () => {
  const item = { ...result.items[0], instanceCode: '' };
  const source = { ...result, items: [item] };
  const vm = buildTokenPlanSeatsViewModel(source, 'text');
  expect(vm.rows?.[0]).toMatchObject({
    instanceCode: '—',
    seatId: 'full-seat-identifier-preserved',
  });
  expect(buildTokenPlanSeatsViewModel(source, 'json').items).toBe(source.items);
});

it('shares only adjacent identical context and keeps historical context unknown without reordering', () => {
  const current = result.items[0];
  const historical = {
    ...current,
    instanceCode: 'historical',
    status: 'REFUNDED',
    subscriptionStartAt: null,
    subscriptionEndAt: null,
    remainingDays: null,
  };
  const source = {
    ...result,
    items: [
      current,
      { ...current, instanceCode: 'same-context' },
      historical,
      { ...current, instanceCode: 'last-current' },
    ],
  };
  const vm = buildTokenPlanSeatsViewModel(source, 'text');
  expect(vm.sections?.map((section) => section.rows.map((row) => row.instanceCode))).toEqual([
    [current.instanceCode, 'same-context'],
    ['historical'],
    ['last-current'],
  ]);
  expect(vm.sections?.[0].fields).toContainEqual({ label: 'Remaining Days', value: '0' });
  for (const label of [
    'Subscription ID',
    'Subscription Tier',
    'Subscription Status',
    'Subscription Start At',
    'Subscription End At',
    'Remaining Days',
  ])
    expect(vm.sections?.[1].fields.map((field) => field.label)).not.toContain(label);
  const json = buildTokenPlanSeatsViewModel(source, 'json');
  expect(json.items).toBe(source.items);
  expect(json.sections).toBeUndefined();
});

it('uses canonical Credits and preserves explicit unknown amounts instead of borrowing legacy values', () => {
  const vm = buildTokenPlanSeatsViewModel(
    {
      ...result,
      items: [
        {
          ...result.items[0],
          totalCredits: null,
          remainingCredits: '1234.56789',
          cycle: {
            startTime: null,
            endTime: null,
            totalValue: '9999',
            surplusValue: '8888',
            unit: 'Credits',
          },
        },
      ],
    },
    'text',
  );
  expect(vm.rows?.[0]).toMatchObject({ totalValue: '—', surplusValue: '1,234.56789' });
});

it('sanitizes subscription context without mutating JSON fields', () => {
  const item = { ...result.items[0], subscriptionId: 'sub\u001b[31m\nID' };
  const vm = buildTokenPlanSeatsViewModel({ ...result, items: [item] }, 'text');
  expect(vm.sections?.[0].fields).toContainEqual({ label: 'Subscription ID', value: 'sub ID' });
  expect(vm.items[0].subscriptionId).toBe(item.subscriptionId);
});

describe('iteration 2 seats terminal layout', () => {
  it.each([
    { current: 1, size: 20, total: 1 },
    { current: 1, size: 20, total: 21 },
    { current: 2, size: 20, total: 22 },
    { current: 2, size: 10, total: 21 },
  ])(
    'ends browsing when pagination metadata changes and does not cache an invalid page %#',
    async (page) => {
      const descriptors = [process.stdin, process.stdout].map((stream) => ({
        stream,
        descriptor: Object.getOwnPropertyDescriptor(stream, 'isTTY'),
      }));
      for (const { stream } of descriptors)
        Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
      const initial = buildTokenPlanSeatsViewModel(
        { ...result, page: { current: 1, size: 20, total: 21 } },
        'tui',
      );
      const loadPage = vi.fn(async () => buildTokenPlanSeatsViewModel({ ...result, page }, 'tui'));
      const render = vi
        .spyOn(inkRenderer, 'renderInteractive')
        .mockImplementation(async (element) => {
          const props = element.props as InteractiveTableProps;
          expect(props.columns.slice(0, 2).map((column) => column.header)).toEqual([
            'SEAT ID',
            'SEAT TYPE',
          ]);
          expect(props.initialRows?.[0]).toMatchObject({
            '0': 'full-instance-identifier-preserved',
            '1': 'Standard',
          });
          expect(props.columns.some((column) => column.header === 'SEAT RECORD ID')).toBe(false);
          expect(Object.values(props.initialRows?.[0] ?? {})).not.toContain(
            'full-seat-identifier-preserved',
          );
          try {
            await props.loadPage(2);
          } catch (error) {
            props.onLoadError?.(error);
          }
        });
      try {
        await expect(
          renderSubscriptionTokenPlanSeatsInk(initial, {
            loadPage,
            signal: new AbortController().signal,
            onInterrupt: vi.fn(),
          }),
        ).rejects.toMatchObject({
          code: 'PAGINATION_CHANGED',
          exitCode: 1,
          message: expect.stringContaining('Rerun the query'),
        });
        expect(loadPage).toHaveBeenCalledWith(2);
      } finally {
        render.mockRestore();
        for (const { stream, descriptor } of descriptors) {
          if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
          else Reflect.deleteProperty(stream, 'isTTY');
        }
      }
    },
  );

  it.each([
    { columns: 60, seatId: 'full-seat-identifier-preserved' },
    { columns: 200, seatId: 'full-seat-identifier-preserved' },
    { columns: 60, seatId: null },
    { columns: 200, seatId: null },
    { columns: 60, seatId: undefined },
    { columns: 200, seatId: undefined },
    { columns: 60, seatId: 'full-seat-identifier-preserved', instanceCode: '' },
    { columns: 200, seatId: 'full-seat-identifier-preserved', instanceCode: '' },
  ])(
    'hides record ID and retains frontend Seat ID at $columns columns ($seatId)',
    async ({ columns, seatId, instanceCode = result.items[0].instanceCode }) => {
      const item: TokenPlanSeatsResult['items'][number] = {
        ...result.items[0],
        seatId,
        instanceCode,
      };
      if (seatId === undefined) delete item.seatId;
      const source = { ...result, items: [item] };
      const before = structuredClone(source);
      const original = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
      Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true });
      const stdout = new PassThrough();
      Object.defineProperty(stdout, 'columns', { value: columns });
      let frame = '';
      stdout.on('data', (chunk: Buffer) => {
        frame = chunk.toString();
      });
      const instance = render(
        <SubscriptionTokenPlanSeatsInk vm={buildTokenPlanSeatsViewModel(source, 'tui')} />,
        {
          stdout: stdout as unknown as NodeJS.WriteStream,
          debug: true,
          patchConsole: false,
          exitOnCtrlC: false,
        },
      );
      try {
        await new Promise((resolve) => setImmediate(resolve));
        const output = stripAnsi(frame);
        expect(output).toContain('TEAM TOKEN PLAN SEATS');
        for (const label of [
          'SEAT ID',
          'SEAT TYPE',
          'SEAT STATUS',
          'ASSIGNMENT',
          'MEMBER',
          'MEMBER ID',
          'TOTAL CREDITS',
          'REMAINING CREDITS',
        ])
          expect(output).toContain(label);
        expect(output).not.toContain('SEAT RECORD ID');
        expect(output).not.toContain('full-seat-identifier-preserved');
        const expectedInstanceCode = instanceCode || '—';
        expect(output).toContain(expectedInstanceCode);
        if (output.includes('SEAT ID:')) {
          expect(output).toContain(`SEAT ID: ${expectedInstanceCode}`);
        } else {
          const lines = output.split('\n');
          const header = lines.find((line) => line.includes('SEAT ID'))!;
          const row = lines.find((line) => line.includes('member-full-identifier-preserved'))!;
          expect(
            header
              .split('│')
              .slice(0, 2)
              .map((cell) => cell.trim()),
          ).toEqual(['SEAT ID', 'SEAT TYPE']);
          expect(
            row
              .split('│')
              .slice(0, 2)
              .map((cell) => cell.trim()),
          ).toEqual([expectedInstanceCode, 'Standard']);
        }
        expect(buildTokenPlanSeatsViewModel(source, 'json').items).toBe(source.items);
        expect(buildTokenPlanSeatsViewModel(source, 'json').items).toEqual(before.items);
        expect(Object.hasOwn(buildTokenPlanSeatsViewModel(source, 'json').items[0], 'seatId')).toBe(
          seatId !== undefined,
        );
        expect(source).toStrictEqual(before);
        expect(output).toContain('member-full-identifier-preserved');
        for (const line of [
          'Commodity: sfm_tokenplanteams_dp_cn',
          'Edition: team',
          'Subscription Start At: 2026-11-01 08:00:00',
          'Subscription End At: 2026-12-01 08:00:00',
          'Remaining Days: 0',
        ])
          expect(output).toContain(line);
        expect(output).not.toMatch(/Subscription (ID|Tier|Status):/);
        expect(output.match(/Times: Asia\/Shanghai/g)).toHaveLength(1);
        expect(output).not.toContain('+08:00');
        expect(output).not.toContain('Reset At');
        expect(output).toContain('FUTURE_STATE');
        expect(output).not.toContain('Expired');
        expect(output).not.toContain('…');
        if (columns === 60) expect(output).toContain('Widen the terminal');
      } finally {
        instance.unmount();
        stdout.destroy();
        if (original) Object.defineProperty(process.stdout, 'columns', original);
        else Reflect.deleteProperty(process.stdout, 'columns');
      }
    },
  );
});

it.each([40, 60])(
  'preserves the full static out-of-range seat summary at %s columns',
  async (columns) => {
    const previous = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: columns });
    const stdout = new PassThrough();
    Object.defineProperty(stdout, 'columns', { value: columns });
    let frame = '';
    stdout.on('data', (chunk: Buffer) => {
      frame = chunk.toString();
    });
    const instance = render(
      <SubscriptionTokenPlanSeatsInk
        vm={buildTokenPlanSeatsViewModel(
          { ...result, items: [], page: { current: 999, size: 20, total: 24 } },
          'tui',
        )}
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );
    try {
      await new Promise((done) => setImmediate(done));
      const output = stripAnsi(frame);
      expect(output.replace(/\s/g, '')).toContain('Page999/2|Pagesize20|Showing0of24|Hasmore:no');
      expect(output).not.toContain('…');
    } finally {
      instance.unmount();
      stdout.destroy();
      if (previous) Object.defineProperty(process.stdout, 'columns', previous);
      else Reflect.deleteProperty(process.stdout, 'columns');
    }
  },
);

const longSeatCredits = '123456789012345.123456789012';
const displayedLongSeatCredits = '123,456,789,012,345.123456789012';
type SeatPageRows = NonNullable<InteractiveTableProps['initialRows']>;

function seatCreditsPage(current: number, credits: string): TokenPlanSeatsResult {
  return {
    ...result,
    page: { current, size: 1, total: 2 },
    items: [
      {
        ...result.items[0],
        instanceCode: `seat-${current}`,
        seatId: `seat-${current}`,
        memberId: `member-${current}`,
        memberDisplayName: 'Member',
        status: 'ACTIVE',
        subscriptionId: `subscription-page-${current}`,
        totalCredits: credits,
        remainingCredits: credits,
        cycle: {
          startTime: null,
          endTime: null,
          totalValue: credits,
          surplusValue: credits,
          unit: 'Credits',
        },
      },
    ],
  };
}

function seatCreditsSectionsPage(
  current: number,
  credits: readonly [string, string],
): TokenPlanSeatsResult {
  const first = seatCreditsPage(current, credits[0]).items[0];
  const second = seatCreditsPage(current, credits[1]).items[0];
  return {
    ...result,
    page: { current, size: 2, total: 4 },
    items: [
      {
        ...first,
        instanceCode: `first-${current}`,
        seatId: `first-${current}`,
        memberId: `first-${current}`,
        subscriptionId: `subscription-first-page-${current}`,
      },
      {
        ...second,
        instanceCode: `second-${current}`,
        seatId: `second-${current}`,
        memberId: `second-${current}`,
        subscriptionId: `subscription-second-page-${current}`,
      },
    ],
  };
}

function currentSeatPageOutput(
  props: InteractiveTableProps,
  rows: SeatPageRows,
  page: number,
  width: number,
) {
  Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
  const bodyLines = props.renderPageLines?.(rows, width, page);
  expect(bodyLines).toBeDefined();
  const summary = props.paginationSummary?.(page) ?? '';
  const footer = [
    ...(props.formatSummary?.(summary, page, width) ?? [summary]),
    ...(props.footerNotes?.(page, width) ?? []),
  ].join('\n');
  return { body: stripAnsi((bodyLines ?? []).join('\n')), footer: stripAnsi(footer) };
}

function expectSeatPageLayout(
  output: { body: string; footer: string },
  page: number,
  credits: string,
  layout: 'table' | 'item',
) {
  expect(output.body).toContain(credits);
  expect(output.body).toContain('TOTAL CREDITS');
  expect(output.body).toContain('REMAINING CREDITS');
  if (layout === 'table') {
    expect(output.body).toContain(' │ ');
    expect(output.body).not.toContain('SEAT ID:');
  } else {
    expect(output.body).toContain('SEAT ID:');
    expect(output.body).toContain(`TOTAL CREDITS: ${credits}`);
    expect(output.body).toContain(`REMAINING CREDITS: ${credits}`);
    expect(output.body).not.toContain(' │ ');
  }
  expect(output.body).not.toContain('…');
  expect(output.body).not.toContain('Widen the terminal');
  expect(output.footer.replace(/\s+/g, ' ')).toContain(`Page ${page}/2`);
  expect
    .soft(`${output.body}\n${output.footer}`.match(/Widen the terminal/g) ?? [])
    .toHaveLength(layout === 'item' ? 1 : 0);
}

async function withSeatPageRendering(
  sources: TokenPlanSeatsResult[],
  inspect: (
    props: InteractiveTableProps,
    viewModels: ReturnType<typeof buildTokenPlanSeatsViewModel>[],
  ) => Promise<void>,
  expectedLoadedPages: number[] = [2],
) {
  const descriptors = [
    { stream: process.stdin, key: 'isTTY' },
    { stream: process.stdout, key: 'isTTY' },
    { stream: process.stdout, key: 'columns' },
    { stream: process.stdout, key: 'rows' },
  ].map(({ stream, key }) => ({
    stream,
    key,
    descriptor: Object.getOwnPropertyDescriptor(stream, key),
  }));
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 180 });
  Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 100 });
  const before = structuredClone(sources);
  const viewModels = sources.map((source) => buildTokenPlanSeatsViewModel(source, 'tui'));
  const loadedPages: number[] = [];
  const interactive = vi
    .spyOn(inkRenderer, 'renderInteractive')
    .mockImplementation(async (element) => {
      await inspect(element.props as InteractiveTableProps, viewModels);
    });
  try {
    await renderSubscriptionTokenPlanSeatsInk(viewModels[0], {
      loadPage: async (page) => {
        loadedPages.push(page);
        const index = sources.findIndex((candidate) => candidate.page.current === page);
        if (index < 0) throw new Error(`Missing seat page fixture ${page}`);
        return viewModels[index];
      },
      signal: new AbortController().signal,
      onInterrupt: () => undefined,
    });
    expect(interactive).toHaveBeenCalledOnce();
    expect(loadedPages).toEqual(expectedLoadedPages);
    for (const [index, source] of sources.entries()) {
      const json = buildTokenPlanSeatsViewModel(source, 'json');
      expect(json.items).toBe(source.items);
      expect(json.items).toEqual(before[index].items);
    }
    expect(sources).toStrictEqual(before);
  } finally {
    interactive.mockRestore();
    for (const { stream, key, descriptor } of descriptors) {
      if (descriptor) Object.defineProperty(stream, key, descriptor);
      else Reflect.deleteProperty(stream, key);
    }
  }
}

describe('Width hints for the current seat page', () => {
  it('matches the layout with a single footer hint when moving from short to long content at 180 columns and back through cache', async () => {
    await withSeatPageRendering(
      [seatCreditsPage(1, '100'), seatCreditsPage(2, longSeatCredits)],
      async (props) => {
        const firstRows = props.initialRows ?? [];
        expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
        const secondRows = await props.loadPage(2);
        expectSeatPageLayout(
          currentSeatPageOutput(props, secondRows, 2, 180),
          2,
          displayedLongSeatCredits,
          'item',
        );
        expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
        expectSeatPageLayout(
          currentSeatPageOutput(props, secondRows, 2, 180),
          2,
          displayedLongSeatCredits,
          'item',
        );
      },
    );
  });

  it('hides the hint for short content at 180 columns and restores it once on returning to cached long content', async () => {
    await withSeatPageRendering(
      [seatCreditsPage(1, longSeatCredits), seatCreditsPage(2, '100')],
      async (props) => {
        const firstRows = props.initialRows ?? [];
        expectSeatPageLayout(
          currentSeatPageOutput(props, firstRows, 1, 180),
          1,
          displayedLongSeatCredits,
          'item',
        );
        const secondRows = await props.loadPage(2);
        expectSeatPageLayout(currentSeatPageOutput(props, secondRows, 2, 180), 2, '100', 'table');
        expectSeatPageLayout(
          currentSeatPageOutput(props, firstRows, 1, 180),
          1,
          displayedLongSeatCredits,
          'item',
        );
        expectSeatPageLayout(currentSeatPageOutput(props, secondRows, 2, 180), 2, '100', 'table');
      },
    );
  });

  it('recomputes the layout and hint at 180, 240, and 180 columns without changing full credit amounts', async () => {
    await withSeatPageRendering(
      [seatCreditsPage(1, longSeatCredits), seatCreditsPage(2, '100')],
      async (props) => {
        const rows = props.initialRows ?? [];
        expectSeatPageLayout(
          currentSeatPageOutput(props, rows, 1, 180),
          1,
          displayedLongSeatCredits,
          'item',
        );
        expectSeatPageLayout(
          currentSeatPageOutput(props, rows, 1, 240),
          1,
          displayedLongSeatCredits,
          'table',
        );
        expectSeatPageLayout(
          currentSeatPageOutput(props, rows, 1, 180),
          1,
          displayedLongSeatCredits,
          'item',
        );
      },
      [],
    );
  });

  it('lays out short and long subscriptions independently and updates one shared hint on resize and cached navigation', async () => {
    const sources = [
      seatCreditsSectionsPage(1, ['100', '100']),
      seatCreditsSectionsPage(2, ['100', longSeatCredits]),
    ];
    await withSeatPageRendering(sources, async (props, viewModels) => {
      const secondVm = viewModels[1];
      expect(secondVm.sections).toHaveLength(2);
      const firstRows = props.initialRows ?? [];
      expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
      const secondRows = await props.loadPage(2);
      for (const width of [180, 240, 180]) {
        const staticOutput = stripAnsi(tokenPlanSeatsLines(secondVm, width).join('\n'));
        expect(staticOutput).toContain(' │ ');
        expect(staticOutput).toContain(displayedLongSeatCredits);
        expect(staticOutput.match(/SEAT ID:/g) ?? []).toHaveLength(width === 180 ? 1 : 0);
        expect(staticOutput).not.toContain('…');
        expect
          .soft(staticOutput.match(/Widen the terminal/g) ?? [])
          .toHaveLength(width === 180 ? 1 : 0);
        const output = currentSeatPageOutput(props, secondRows, 2, width);
        const shortStart = output.body.indexOf('subscription-first-page-2');
        const longStart = output.body.indexOf('subscription-second-page-2');
        expect(shortStart).toBeGreaterThanOrEqual(0);
        expect(longStart).toBeGreaterThan(shortStart);
        const shortSection = output.body.slice(shortStart, longStart);
        const longSection = output.body.slice(longStart);
        expect(shortSection).toContain(' │ ');
        expect(shortSection).not.toContain('SEAT ID:');
        expect(longSection).toContain(displayedLongSeatCredits);
        expect(longSection).not.toContain('…');
        if (width === 180) {
          expect(longSection).toContain('SEAT ID:');
          expect(longSection).not.toContain(' │ ');
        } else {
          expect(longSection).toContain(' │ ');
          expect(longSection).not.toContain('SEAT ID:');
        }
        expect(output.body).not.toContain('Widen the terminal');
        expect
          .soft(`${output.body}\n${output.footer}`.match(/Widen the terminal/g) ?? [])
          .toHaveLength(width === 180 ? 1 : 0);
        expect(output.footer.replace(/\s+/g, ' ')).toContain('Page 2/2');
      }
      expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
    });
  });

  it('shows one hint for two itemized subscriptions, hides it in table layout after resize, and restores it on resize back', async () => {
    const sources = [
      seatCreditsSectionsPage(1, ['100', '100']),
      seatCreditsSectionsPage(2, [longSeatCredits, longSeatCredits]),
    ];
    await withSeatPageRendering(sources, async (props, viewModels) => {
      const secondVm = viewModels[1];
      expect(secondVm.sections).toHaveLength(2);
      const firstRows = props.initialRows ?? [];
      expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
      const secondRows = await props.loadPage(2);
      for (const width of [180, 240, 180]) {
        const staticOutput = stripAnsi(tokenPlanSeatsLines(secondVm, width).join('\n'));
        expect(staticOutput).toContain(displayedLongSeatCredits);
        expect(staticOutput.match(/SEAT ID:/g) ?? []).toHaveLength(width === 180 ? 2 : 0);
        if (width === 180) expect(staticOutput).not.toContain(' │ ');
        else expect(staticOutput).toContain(' │ ');
        expect(staticOutput).not.toContain('…');
        expect
          .soft(staticOutput.match(/Widen the terminal/g) ?? [])
          .toHaveLength(width === 180 ? 1 : 0);
        const output = currentSeatPageOutput(props, secondRows, 2, width);
        const firstStart = output.body.indexOf('subscription-first-page-2');
        const secondStart = output.body.indexOf('subscription-second-page-2');
        expect(firstStart).toBeGreaterThanOrEqual(0);
        expect(secondStart).toBeGreaterThan(firstStart);
        for (const section of [
          output.body.slice(firstStart, secondStart),
          output.body.slice(secondStart),
        ]) {
          expect(section).toContain(displayedLongSeatCredits);
          expect(section).not.toContain('…');
          if (width === 180) {
            expect(section).toContain(`TOTAL CREDITS: ${displayedLongSeatCredits}`);
            expect(section).toContain(`REMAINING CREDITS: ${displayedLongSeatCredits}`);
            expect(section).toContain('SEAT ID:');
            expect(section).not.toContain(' │ ');
          } else {
            expect(section).toContain(' │ ');
            expect(section).not.toContain('SEAT ID:');
          }
        }
        expectSeatPageLayout(output, 2, displayedLongSeatCredits, width === 180 ? 'item' : 'table');
      }
      expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
    });
  });
});
