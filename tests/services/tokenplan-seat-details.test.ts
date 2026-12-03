import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchTokenPlanSeatDetails,
  loadTokenPlanSeats,
  resolveTokenPlanSeatAssignments,
} from '../../src/services/tokenplan-seat-details.js';
import { teamWithSeatDetails } from '../helpers/tokenplan-status.js';
import { makeMockApiClient } from '../helpers/service-mocks.js';

const seat = (n: number, extra: Record<string, unknown> = {}) => ({
  InstanceCode: `seat-${n}`,
  SpecType: 'standard',
  Status: 'NORMAL',
  MemberId: '',
  AssignedStatus: Object.prototype.hasOwnProperty.call(extra, 'MemberId')
    ? extra.MemberId === undefined
      ? undefined
      : extra.MemberId
        ? 'ASSIGNED'
        : 'UNASSIGNED'
    : 'UNASSIGNED',
  EquityList: [{ EquityType: 'CREDITS', CycleTotalValue: '25000', CycleSurplusValue: '20000' }],
  ...extra,
});
const page = (items: unknown[], total: unknown = items.length, current = 1) => ({
  Success: true,
  Code: 'Success',
  Data: { Items: items, Total: total, PageNo: current, PageSize: 100 },
});

afterEach(() => vi.useRealTimers());

describe('status seat detail collection', () => {
  it.each([
    {
      name: 'Credits after Requests',
      equities: [
        { EquityType: 'REQUESTS', TotalValue: '10', SurplusValue: '5' },
        { EquityType: 'CREDITS', CycleTotalValue: '99', CycleSurplusValue: '88' },
      ],
      total: '99',
      remaining: '88',
    },
    {
      name: 'a code marker only when type is absent',
      equities: [{ EquityCode: 'CREDITS', CycleTotalValue: '100', CycleSurplusValue: '50' }],
      total: '100',
      remaining: '50',
    },
    {
      name: 'a Credits type with an independent identifier',
      equities: [
        {
          EquityType: 'CREDITS',
          EquityCode: 'seat-credit-right',
          Unit: ' credits ',
          UnitName: 'Credit',
          CycleTotalValue: '100',
          CycleSurplusValue: '50',
        },
      ],
      total: '100',
      remaining: '50',
    },
    {
      name: 'real zero Credits',
      equities: [{ EquityType: 'CREDITS', CycleTotalValue: '0', CycleSurplusValue: '0' }],
      total: '0',
      remaining: '0',
    },
    ...[
      [25000, 25000, '25000', '25000'],
      [25000, 24926.61224, '25000', '24926.61224'],
      [73334, 73264.43477, '73334', '73264.43477'],
      [1, 0.1, '1', '0.1'],
      [1, 1e-7, '1', '0.0000001'],
      [1, 1e-12, '1', '0.000000000001'],
      [0, 0, '0', '0'],
      ['25000.0000000000001', 25000, '25000.0000000000001', '25000'],
      [25000, '24999.0000000000001', '25000', '24999.0000000000001'],
      [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, '9007199254740991', '9007199254740991'],
    ].map(([value, surplus, total, remaining]) => ({
      name: `numeric or mixed Credits ${value}/${surplus}`,
      equities: [{ EquityType: 'CREDITS', CycleTotalValue: value, CycleSurplusValue: surplus }],
      total,
      remaining,
    })),
  ])(
    'selects $name without changing collection completeness',
    async ({ equities, total, remaining }) => {
      const api = makeMockApiClient({
        flat: async () => page([seat(1, { EquityList: equities })]),
      });
      const result = await fetchTokenPlanSeatDetails(api);
      expect(result.items[0]).toMatchObject({ totalValue: total, surplusValue: remaining });
      expect(result).toMatchObject({
        collectionCompleteness: 'complete',
        completeness: 'complete',
        diagnostics: [],
      });
    },
  );

  it.each([-1, 1e-13, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'keeps invalid numeric Credits %s unknown without losing valid fields',
    async (value) => {
      const api = makeMockApiClient({
        flat: async () =>
          page([
            seat(1, {
              EquityList: [
                { EquityType: 'CREDITS', CycleTotalValue: value, CycleSurplusValue: '0' },
              ],
            }),
            seat(2, {
              EquityList: [
                { EquityType: 'CREDITS', CycleTotalValue: '25000', CycleSurplusValue: value },
              ],
            }),
          ]),
      });
      const result = await fetchTokenPlanSeatDetails(api);
      expect(result.items[0]).toMatchObject({ totalValue: null, surplusValue: '0' });
      expect(result.items[1]).toMatchObject({ totalValue: '25000', surplusValue: null });
      expect(result.collectionCompleteness).toBe('complete');
      expect(result.completeness).toBe('partial');
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          errorCode: 'IncompleteCredits',
          errorMessage: 'Seat Credits amounts could not be verified.',
        }),
      );
    },
  );

  const credit = { EquityType: 'CREDITS', CycleTotalValue: '100', CycleSurplusValue: '50' };
  it.each([
    { name: 'Requests', EquityList: [{ ...credit, EquityType: 'REQUESTS' }] },
    {
      name: 'Requests with a Credits code',
      EquityList: [{ ...credit, EquityType: 'REQUESTS', EquityCode: 'CREDITS' }],
    },
    {
      name: 'an explicit null type with a Credits code',
      EquityList: [{ ...credit, EquityType: null, EquityCode: 'CREDITS' }],
    },
    {
      name: 'an unmarked equity even with a Credits unit',
      EquityList: [{ TotalValue: '100', SurplusValue: '50', Unit: 'Credits' }],
    },
    {
      name: 'multiple Credits candidates',
      EquityList: [credit, { EquityCode: 'CREDITS', TotalValue: '200', SurplusValue: '100' }],
    },
    { name: 'a conflicting equity unit', EquityList: [{ ...credit, Unit: 'Requests' }] },
    {
      name: 'a conflicting equity unit name',
      EquityList: [{ ...credit, Unit: 'Credits', UnitName: 'Requests' }],
    },
    { name: 'a conflicting seat unit', EquityList: [credit], Unit: 'Tokens' },
    { name: 'a conflicting seat unit name', EquityList: [credit], UnitName: 'Requests' },
  ])('keeps $name unknown with a credit diagnostic', async ({ name: _name, ...fields }) => {
    const api = makeMockApiClient({ flat: async () => page([seat(1, fields)]) });
    const result = await fetchTokenPlanSeatDetails(api);
    expect(result.items[0]).toMatchObject({ totalValue: null, surplusValue: null });
    expect(result).toMatchObject({
      collectionCompleteness: 'complete',
      completeness: 'partial',
      diagnostics: [
        expect.objectContaining({
          api: 'GetSubscriptionSeatDetails',
          errorCode: 'IncompleteCredits',
        }),
      ],
    });
  });

  it('collects all 150 records with a shared signal and omits confirmed historical seats', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) => {
        const current = Number(params?.PageNo);
        const offset = (current - 1) * 100;
        return page(
          Array.from({ length: current === 1 ? 100 : 50 }, (_, n) =>
            seat(offset + n, { Status: n === 0 ? 'REFUNDED' : 'NORMAL' }),
          ),
          150,
          current,
        );
      },
    });
    const result = await fetchTokenPlanSeatDetails(api);
    expect(result).toMatchObject({
      fetchedCount: 150,
      totalCount: 150,
      historicalCount: 2,
      collectionCompleteness: 'complete',
      completeness: 'complete',
      diagnostics: [],
    });
    expect(result.items).toHaveLength(148);
    expect(result.items.every((item) => item.status === 'NORMAL')).toBe(true);
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(api.callFlatApi.mock.calls[0][0].params).toEqual({
      PageNo: 1,
      PageSize: 100,
      SortType: 'GMT_MODIFIED_DESC',
      Locale: 'zh-CN',
    });
    expect(api.callFlatApi.mock.calls[1][0].signal).toBe(api.callFlatApi.mock.calls[0][0].signal);
  });

  it('accepts the new Items envelope with a verified zero total', async () => {
    const api = makeMockApiClient({ flat: async () => page([]) });
    expect(await fetchTokenPlanSeatDetails(api)).toEqual({
      items: [],
      fetchedCount: 0,
      totalCount: 0,
      historicalCount: 0,
      collectionCompleteness: 'complete',
      completeness: 'complete',
      diagnostics: [],
    });
  });

  it.each([{ items: [] }, { items: [seat(1)] }])(
    'does not use page length as a missing total',
    async ({ items }) => {
      const api = makeMockApiClient({
        flat: async () => ({ Success: true, Data: { Items: items, PageNo: 1, PageSize: 100 } }),
      });
      const result = await fetchTokenPlanSeatDetails(api);
      expect(result.totalCount).toBeNull();
      expect(result.completeness).toBe(items.length ? 'partial' : 'unknown');
      expect(result.diagnostics).not.toHaveLength(0);
    },
  );

  it.each([null, {}, { Success: false, Data: [] }, { Code: 'Error', Data: [] }, page([], '0')])(
    'rejects unverified envelopes and totals: %j',
    async (raw) => {
      const api = makeMockApiClient({ flat: async () => raw });
      expect(await fetchTokenPlanSeatDetails(api)).toMatchObject({
        completeness: 'unknown',
        totalCount: null,
        fetchedCount: 0,
      });
    },
  );

  it('preserves valid fields and distinguishes missing MemberId from explicit unassigned', async () => {
    const api = makeMockApiClient({
      flat: async () =>
        page(
          [
            seat(1, { MemberId: undefined, SpecType: 'future', Status: 'future', EquityList: [] }),
            seat(2, {
              MemberId: 'member-test',
              EquityList: [{ EquityType: 'CREDITS', CycleTotalValue: '0', CycleSurplusValue: '0' }],
            }),
            seat(3),
            null,
            { SpecType: 'standard' },
            seat(4, { ProductCode: 'sfm_tokenplanpersonal_dp_cn' }),
          ],
          6,
        ),
    });
    const result = await fetchTokenPlanSeatDetails(api);
    expect(result.completeness).toBe('partial');
    expect(result.items).toHaveLength(3);
    expect(result.items[0]).toMatchObject({
      assignment: 'unknown',
      specType: null,
      status: null,
      totalValue: null,
      surplusValue: null,
    });
    expect(result.items[1]).toMatchObject({
      assignment: 'assigned',
      totalValue: '0',
      surplusValue: '0',
    });
    expect(result.items[2].assignment).toBe('unassigned');
    expect(JSON.stringify(result)).not.toContain('member-test');
  });

  it('keeps optional-field availability separate from a fully collected page', async () => {
    const api = makeMockApiClient({
      flat: async () =>
        page([seat(1, { MemberId: undefined, Assignable: true }), seat(2, { EquityList: [{}] })]),
    });
    const result = await fetchTokenPlanSeatDetails(api);
    expect(result).toMatchObject({
      collectionCompleteness: 'complete',
      completeness: 'partial',
      diagnostics: [expect.objectContaining({ errorCode: 'IncompleteCredits' })],
    });
    expect(result.items[0].assignment).toBe('unknown');
    expect(result.items[1].totalValue).toBeNull();
  });

  it.each(['REFUNDED', 'RELEASE', 'STOP'])(
    'does not require current credits or assignment for historical %s seats',
    async (status) => {
      const api = makeMockApiClient({
        flat: async () =>
          page([seat(1, { Status: status, MemberId: undefined, EquityList: [{}] })]),
      });
      expect(await fetchTokenPlanSeatDetails(api)).toMatchObject({
        items: [],
        fetchedCount: 1,
        totalCount: 1,
        historicalCount: 1,
        collectionCompleteness: 'complete',
        completeness: 'complete',
        diagnostics: [],
      });
    },
  );

  it('does not claim there are no current seats when later pages are unavailable', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) => {
        if (params?.PageNo === 2) throw new Error('later page unavailable');
        return page(
          Array.from({ length: 100 }, (_, n) => seat(n, { Status: 'REFUNDED', EquityList: [{}] })),
          101,
        );
      },
    });
    expect(await fetchTokenPlanSeatDetails(api)).toMatchObject({
      items: [],
      fetchedCount: 100,
      historicalCount: 100,
      totalCount: 101,
      collectionCompleteness: 'partial',
      completeness: 'partial',
    });
  });

  it.each([
    [{ CycleTotalValue: '20', SurplusValue: '10' }, '20'],
    [{ CycleTotalValue: '25000', CycleSurplusValue: '25000.0000000000001' }, '25000'],
    [{ TotalValue: '1e6', SurplusValue: '-1' }, null],
    [{ TotalValue: '25', SurplusValue: '10', Unit: 'Tokens' }, null],
  ])('does not invent or mix quota values: %j', async (equity, total) => {
    const api = makeMockApiClient({
      flat: async () => page([seat(1, { EquityList: [{ EquityType: 'CREDITS', ...equity }] })]),
    });
    const result = await fetchTokenPlanSeatDetails(api);
    expect(result.items[0]).toMatchObject({ totalValue: total, surplusValue: null });
    expect(result.completeness).toBe('partial');
  });

  it('deduplicates by either stable identifier without presenting duplicate pages as complete', async () => {
    const first = Array.from({ length: 100 }, (_, n) => seat(n, { InstanceId: `id-${n}` }));
    const api = makeMockApiClient({
      flat: async ({ params }) =>
        Number(params?.PageNo) === 1
          ? page(first, 101)
          : page([seat(0, { InstanceCode: undefined, InstanceId: 'id-0' })], 101, 2),
    });
    const result = await fetchTokenPlanSeatDetails(api);
    expect(result).toMatchObject({ fetchedCount: 100, totalCount: 101, completeness: 'partial' });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ errorCode: 'PROTOCOL_ERROR' }),
    );
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it('clears a drifting total while retaining new valid records', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) =>
        Number(params?.PageNo) === 1
          ? page(
              Array.from({ length: 100 }, (_, n) => seat(n)),
              150,
            )
          : page([seat(100)], 151, 2),
    });
    expect(await fetchTokenPlanSeatDetails(api)).toMatchObject({
      fetchedCount: 101,
      totalCount: null,
      completeness: 'partial',
    });
  });

  it.each([
    { ...page([seat(1)], 1), Data: { ...page([seat(1)], 1).Data, Total: 'invalid' } },
    page([seat(1)], 1, 2),
    page(Array.from({ length: 101 }, (_, n) => seat(n))),
  ])('does not claim complete after pagination conflicts', async (raw) => {
    const api = makeMockApiClient({ flat: async () => raw });
    expect((await fetchTokenPlanSeatDetails(api)).completeness).toBe('partial');
    expect(api.callFlatApi).toHaveBeenCalledTimes(1);
  });

  it('keeps the first page and safe diagnostics after a later request fails', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) => {
        if (Number(params?.PageNo) === 2) throw new Error('private backend payload');
        return page(
          Array.from({ length: 100 }, (_, n) => seat(n)),
          150,
        );
      },
    });
    const result = await fetchTokenPlanSeatDetails(api);
    expect(result).toMatchObject({ fetchedCount: 100, totalCount: 150, completeness: 'partial' });
    expect(JSON.stringify(result)).not.toContain('private backend payload');
  });

  it('stops at the 200-request / 20,000-record limit and reports an incomplete collection', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) => {
        const current = Number(params?.PageNo);
        return page(
          Array.from({ length: 100 }, (_, n) => seat(current * 100 + n)),
          20001,
          current,
        );
      },
    });
    expect(await fetchTokenPlanSeatDetails(api)).toMatchObject({
      fetchedCount: 20000,
      totalCount: 20001,
      completeness: 'partial',
    });
    expect(api.callFlatApi).toHaveBeenCalledTimes(200);
  });

  it('bounds clients that ignore abort and prevents late responses from changing the result', async () => {
    vi.useFakeTimers();
    let finish: (value: unknown) => void = () => {};
    const api = makeMockApiClient({
      flat: async ({ params }) =>
        Number(params?.PageNo) === 1
          ? page(
              Array.from({ length: 100 }, (_, n) => seat(n)),
              101,
            )
          : new Promise((resolve) => {
              finish = resolve;
            }),
    });
    const pending = fetchTokenPlanSeatDetails(api);
    await vi.advanceTimersByTimeAsync(30_000);
    const result = await pending;
    expect(result).toMatchObject({ fetchedCount: 100, completeness: 'partial' });
    expect(api.callFlatApi.mock.calls[1][0].signal.aborted).toBe(true);
    finish(page([seat(100)], 101, 2));
    await vi.advanceTimersByTimeAsync(0);
    expect(result.items).toHaveLength(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honors a parent abort before starting any request', async () => {
    const controller = new AbortController();
    controller.abort();
    const api = makeMockApiClient();
    expect((await fetchTokenPlanSeatDetails(api, controller.signal)).completeness).toBe('unknown');
    expect(api.callFlatApi).not.toHaveBeenCalled();
  });
});

describe('current seat assignment resolution', () => {
  const currentTeam = (assigned = 0) => {
    const team = teamWithSeatDetails();
    team.seatSummary!.groups = [{ ...team.seatSummary!.groups[0], seats: 2, assigned }];
    team.seatSummary!.total!.seats = 2;
    return team;
  };

  async function missingAssignments() {
    const api = makeMockApiClient({
      flat: async () =>
        page([
          seat(0, { MemberId: undefined, Assignable: true, Status: 'REFUNDED', EquityList: [{}] }),
          seat(1, { MemberId: undefined, Assignable: true }),
          seat(2, { MemberId: undefined, Assignable: true }),
        ]),
    });
    return fetchTokenPlanSeatDetails(api);
  }

  it.each([
    { assigned: 0, expected: 'unassigned' },
    { assigned: 2, expected: 'assigned' },
  ])(
    'resolves a wholly $expected group from a verified summary',
    async ({ assigned, expected }) => {
      const source = await missingAssignments();
      const result = resolveTokenPlanSeatAssignments(source, currentTeam(assigned))!;
      expect(result.items.map((item) => item.assignment)).toEqual([expected, expected]);
      expect(result).toMatchObject({
        completeness: 'complete',
        collectionCompleteness: 'complete',
        fetchedCount: 3,
        historicalCount: 1,
        diagnostics: [],
      });
      expect(source.items.every((item) => item.assignment === 'unknown')).toBe(true);
    },
  );

  it('does not guess which seats are assigned in a partially assigned group', async () => {
    const result = resolveTokenPlanSeatAssignments(await missingAssignments(), currentTeam(1))!;
    expect(result.items.every((item) => item.assignment === 'unknown')).toBe(true);
    expect(result).toMatchObject({
      completeness: 'partial',
      collectionCompleteness: 'complete',
      diagnostics: [],
    });
  });

  it.each(['empty', 'fewer', 'extra', 'spec-mismatch', 'missing-assigned', 'missing-total'])(
    'warns about verified summary/detail disagreement without changing records: %s',
    async (scenario) => {
      const team = currentTeam();
      const size =
        scenario === 'empty' ? 0 : scenario === 'extra' ? 3 : scenario === 'spec-mismatch' ? 2 : 1;
      if (scenario === 'missing-assigned') team.seatSummary!.groups[0].assigned = null;
      if (scenario === 'missing-total') team.seatSummary!.total = null;
      const originalTeam = structuredClone(team);
      const source = await fetchTokenPlanSeatDetails(
        makeMockApiClient({
          flat: async () =>
            page(
              Array.from({ length: size }, (_, index) =>
                seat(index, {
                  MemberId: undefined,
                  SpecType: scenario === 'spec-mismatch' && index === 1 ? 'pro' : 'standard',
                }),
              ),
            ),
        }),
      );
      const originalSource = structuredClone(source);
      const result = resolveTokenPlanSeatAssignments(source, team)!;

      expect(result).toMatchObject({
        items: source.items,
        fetchedCount: size,
        totalCount: size,
        collectionCompleteness: 'complete',
        completeness: 'partial',
        diagnostics: [
          {
            api: 'GetSubscriptionDetail',
            errorCode: 'SeatSummaryMismatch',
            errorMessage: 'Seat details do not match the seat summary. Please try again later.',
          },
        ],
      });
      expect(resolveTokenPlanSeatAssignments(result, team)?.diagnostics).toHaveLength(1);
      expect(team).toEqual(originalTeam);
      expect(source).toEqual(originalSource);
    },
  );

  it('does not warn when the summary and details both confirm zero current seats', async () => {
    const team = currentTeam();
    team.seatSummary!.groups = [];
    team.seatSummary!.total!.seats = 0;
    const source = await fetchTokenPlanSeatDetails(
      makeMockApiClient({ flat: async () => page([]) }),
    );
    expect(resolveTokenPlanSeatAssignments(source, team)).toMatchObject({
      items: [],
      collectionCompleteness: 'complete',
      completeness: 'complete',
      diagnostics: [],
    });
  });

  it.each([
    'partial-query',
    'unknown-status',
    'unknown-summary',
    'summary-error',
    'unknown-subscription',
  ])('does not turn uncertain data into a count conflict: %s', async (scenario) => {
    const source = await missingAssignments();
    const team = currentTeam();
    team.seatSummary!.total!.seats = 3;
    if (scenario === 'partial-query') source.collectionCompleteness = 'partial';
    if (scenario === 'unknown-status') source.items[0].status = null;
    if (scenario === 'unknown-summary') team.seatSummary = null;
    if (scenario === 'summary-error')
      team.diagnostics.push({
        api: 'GetSubscriptionSummary',
        errorCode: 'Unavailable',
        errorMessage: 'Unavailable',
      });
    if (scenario === 'unknown-subscription') team.status = 'unknown';

    expect(resolveTokenPlanSeatAssignments(source, team)?.diagnostics).not.toContainEqual(
      expect.objectContaining({ errorCode: 'SeatSummaryMismatch' }),
    );
  });

  it.each([
    'partial-query',
    'total-mismatch',
    'group-mismatch',
    'missing-assigned',
    'excess-assigned',
    'duplicate-group',
    'unknown-status',
    'unknown-spec',
    'summary-error',
    'unknown-subscription',
  ])('does not derive assignments with %s evidence', async (mode) => {
    const source = await missingAssignments();
    const team = currentTeam();
    if (mode === 'partial-query') source.collectionCompleteness = 'partial';
    if (mode === 'total-mismatch') team.seatSummary!.total!.seats = 3;
    if (mode === 'group-mismatch') team.seatSummary!.groups[0].seats = 3;
    if (mode === 'missing-assigned') team.seatSummary!.groups[0].assigned = null;
    if (mode === 'excess-assigned') team.seatSummary!.groups[0].assigned = 3;
    if (mode === 'duplicate-group')
      team.seatSummary!.groups.push({ ...team.seatSummary!.groups[0] });
    if (mode === 'unknown-status') source.items[0].status = null;
    if (mode === 'unknown-spec') source.items[0].specType = null;
    if (mode === 'summary-error')
      team.diagnostics.push({
        api: 'GetSeatSubscriptionSummary',
        errorCode: 'InvalidGroup',
        errorMessage: 'Unavailable',
      });
    if (mode === 'unknown-subscription') team.status = 'unknown';
    const result = resolveTokenPlanSeatAssignments(source, team)!;
    expect(result.items.every((item) => item.assignment === 'unknown')).toBe(true);
  });

  it('reports contradictory explicit assignments instead of overwriting them with the summary', async () => {
    const source = await missingAssignments();
    source.items[0].assignment = 'assigned';
    const result = resolveTokenPlanSeatAssignments(source, currentTeam())!;
    expect(result.items.map((item) => item.assignment)).toEqual(['assigned', 'unknown']);
    expect(result.completeness).toBe('partial');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ errorCode: 'AssignmentConflict' }),
    );
  });
});

describe('Team seat list', () => {
  const legacy = (items: unknown[], total = items.length, current = 1) => ({
    Success: true,
    Data: { SubscriptionList: items, TotalCount: total, CurrentPage: current, PageSize: 100 },
  });
  const modern = (items: unknown[], total = items.length, current = 1, size = 20) => ({
    Success: true,
    Data: { Items: items, Total: total, PageNo: current, PageSize: size },
  });
  const codedSeat = (n: number, extra: Record<string, unknown> = {}) =>
    seat(n, {
      ProductCode: 'sfm_tokenplanteams_dp_cn',
      ...extra,
    });

  // Seat status is a server-side filter, including historical queries.
  it.each([
    { status: undefined, expected: 'all', states: undefined },
    { status: 'all', expected: 'all', states: undefined },
    { status: 'active', expected: 'active', states: ['CREATING', 'NORMAL', 'LIMIT'] },
    { status: 'expired', expected: 'expired', states: ['RELEASE', 'STOP'] },
    { status: 'refunded', expected: 'refunded', states: ['REFUNDED'] },
  ] as const)(
    'maps seats status=$status and counts the selected collection',
    async ({ status, expected, states }) => {
      const selected = states ?? ['NORMAL', 'REFUNDED', 'FUTURE_STATUS'];
      const rows = selected.map((Status, n) => codedSeat(n, { Status }));
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action !== 'GetSubscriptionSeatDetails') return legacy(rows);
          const current = Number(params?.PageNo);
          const size = Number(params?.PageSize);
          return modern(
            rows.slice((current - 1) * size, current * size),
            rows.length,
            current,
            size,
          );
        },
      });
      const options = { status, pageSize: 1 };
      const result = await loadTokenPlanSeats(api, options);
      expect(result.page).toEqual({ current: 1, size: 1, total: selected.length });
      expect(result.pagination).toEqual({
        page: 1,
        pageSize: 1,
        totalCount: selected.length,
        hasMore: selected.length > 1,
      });
      expect(result.filter).toMatchObject({ status: expected });
      expect(result.items).toHaveLength(1);
      expect(result.items[0].status).toBe(selected[0]);
      const requests = api.callFlatApi.mock.calls.filter(
        ([o]) => o.action === 'GetSubscriptionSeatDetails',
      );
      expect(requests.length).toBeGreaterThan(0);
      for (const [request] of requests) {
        expect(request.params).toMatchObject({ SortType: 'GMT_MODIFIED_DESC' });
        if (states) expect(request.params?.StatusListStr).toBe(JSON.stringify(states));
        else expect(request.params).not.toHaveProperty('StatusListStr');
      }
    },
  );

  it.each([
    {
      name: 'Unix milliseconds',
      StartTime: 1793491200000,
      EndTime: 1796083200000,
      seatStartAt: '2026-11-01T00:00:00.000Z',
      seatEndAt: '2026-12-01T00:00:00.000Z',
    },
    {
      name: 'ISO with an explicit offset',
      StartTime: '2026-11-01T08:00:00+08:00',
      EndTime: '2026-12-01T08:00:00+08:00',
      seatStartAt: '2026-11-01T00:00:00.000Z',
      seatEndAt: '2026-12-01T00:00:00.000Z',
    },
    {
      name: 'the Unix epoch',
      StartTime: 0,
      EndTime: 86400000,
      seatStartAt: '1970-01-01T00:00:00.000Z',
      seatEndAt: '1970-01-02T00:00:00.000Z',
    },
    {
      name: 'the maximum valid millisecond with equal endpoints',
      StartTime: 8640000000000000,
      EndTime: 8640000000000000,
      seatStartAt: '+275760-09-13T00:00:00.000Z',
      seatEndAt: '+275760-09-13T00:00:00.000Z',
    },
  ])('preserves verified seat validity from $name', async (times) => {
    const row = codedSeat(1, { StartTime: times.StartTime, EndTime: times.EndTime });
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([row]),
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0]).toMatchObject({
      seatStartAt: times.seatStartAt,
      seatEndAt: times.seatEndAt,
      totalCredits: '25000',
      remainingCredits: '20000',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('uses only each modern seat row for validity, preserving missing and single-ended times', async () => {
    const rows = [
      codedSeat(1, { StartTime: 1794355200000, EndTime: 1794441600000 }),
      codedSeat(2, {
        SubscriptionStartTime: '2026-11-01T00:00:00.000Z',
        SubscriptionEndTime: '2026-12-01T00:00:00.000Z',
      }),
      codedSeat(3, { StartTime: null, EndTime: 1794441600000 }),
      codedSeat(4, { StartTime: 1794355200000, EndTime: undefined }),
    ];
    const before = structuredClone(rows);
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails'
          ? modern(rows)
          : legacy(
              rows.map((row) => ({ ...row, StartTime: 1793491200000, EndTime: 1796083200000 })),
            ),
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items).toMatchObject([
      { seatStartAt: '2026-11-11T00:00:00.000Z', seatEndAt: '2026-11-12T00:00:00.000Z' },
      { seatStartAt: null, seatEndAt: null },
      { seatStartAt: null, seatEndAt: '2026-11-12T00:00:00.000Z' },
      { seatStartAt: '2026-11-11T00:00:00.000Z', seatEndAt: null },
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(rows).toStrictEqual(before);
  });

  it.each([
    -1,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    8640000000000001,
    '',
    '1793491200000',
    '2026-11-01',
    '2026-11-01T00:00:00',
    '2026-11-31T00:00:00.000Z',
    '2026-02-29T00:00:00.000Z',
    '2026-11-01T24:00:00.000Z',
  ])(
    'keeps malformed seat time %j unknown without erasing the valid endpoint or Credits',
    async (bad) => {
      const rows = [
        codedSeat(1, { StartTime: bad, EndTime: 1796083200000 }),
        codedSeat(2, { StartTime: 1793491200000, EndTime: bad }),
      ];
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails' ? modern(rows) : legacy(rows),
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.items).toMatchObject([
        { seatStartAt: null, seatEndAt: '2026-12-01T00:00:00.000Z', totalCredits: '25000' },
        { seatStartAt: '2026-11-01T00:00:00.000Z', seatEndAt: null, remainingCredits: '20000' },
      ]);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          api: 'GetSubscriptionSeatDetails',
          errorCode: 'SeatTimeUnavailable',
        }),
      );
      expect(result.pagination?.totalCount).toBe(2);
    },
  );

  it('keeps both endpoints of a reversed seat validity window unknown', async () => {
    const row = codedSeat(1, { StartTime: 1796083200000, EndTime: 1793491200000 });
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([row]),
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0]).toMatchObject({ seatStartAt: null, seatEndAt: null });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        api: 'GetSubscriptionSeatDetails',
        errorCode: 'SeatTimeUnavailable',
      }),
    );
  });

  it('fills commodity code from the matching validated legacy instance without another request', async () => {
    const row = seat(1);
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([codedSeat(1)]),
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0].commodityCode).toBe('sfm_tokenplanteams_dp_cn');
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    expect(result.diagnostics).toEqual([]);
  });

  it.each([seat(1), codedSeat(2), codedSeat(1, { ProductCode: 'sfm_tokenplanpersonal_dp_cn' })])(
    'does not infer commodity code from absent, unrelated or invalid legacy products: %j',
    async (old) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails' ? modern([seat(1)]) : legacy([old]),
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.items[0].commodityCode).toBeNull();
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each(
    ['REFUNDED', 'RELEASE', 'STOP'].flatMap((Status) =>
      [undefined, null, []].map((EquityList) => ({ Status, EquityList })),
    ),
  )(
    'historical $Status without current rights or allocation is not diagnostic',
    async ({ Status, EquityList }) => {
      const row = codedSeat(1, {
        Status,
        EquityList,
        AssignedStatus: undefined,
        StartTime: 1793491200000,
        EndTime: 1796083200000,
      });
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails'
            ? modern([row])
            : legacy([{ ...row, Assignable: false, Config: '{"plan_type":"team"}' }]),
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.diagnostics).toEqual([]);
      expect(result.items[0]).toMatchObject({
        status: Status,
        assignment: 'Unknown',
        cycle: null,
        seatStartAt: '2026-11-01T00:00:00.000Z',
        seatEndAt: '2026-12-01T00:00:00.000Z',
      });
      expect(result.pagination).toBeDefined();
      expect(result.pagination?.totalCount).toBe(1);
    },
  );

  it.each(['REFUNDED', 'RELEASE'])(
    'historical %s with a Credits marker and both cycle amounts omitted has no current rights',
    async (Status) => {
      const row = codedSeat(1, {
        Status,
        AssignedStatus: undefined,
        EquityList: [{ EquityType: 'CREDITS' }],
      });
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([row]),
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.diagnostics).toEqual([]);
      expect(result.items[0]).toMatchObject({
        status: Status,
        totalCredits: null,
        remainingCredits: null,
      });
    },
  );

  it.each(
    ['REFUNDED', 'RELEASE', 'STOP'].flatMap((Status) =>
      [
        { CycleTotalValue: undefined },
        { CycleSurplusValue: undefined },
        { CycleTotalValue: null },
        { CycleSurplusValue: null },
        { CycleTotalValue: '' },
        { CycleSurplusValue: ' ' },
        { CycleTotalValue: 'invalid' },
        { CycleSurplusValue: '0' },
        { CycleTotalValue: null, CycleSurplusValue: null },
        { CycleTotalValue: '', CycleSurplusValue: '' },
        { CycleTotalValue: '10' },
        { CycleSurplusValue: '5' },
      ].map((amounts) => ({ Status, amounts })),
    ),
  )(
    'historical $Status explicitly supplied cycle amounts remain strict: $amounts',
    async ({ Status, amounts }) => {
      const row = codedSeat(1, {
        Status,
        EquityList: [{ EquityType: 'CREDITS', ...amounts }],
      });
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([row]),
      });
      expect((await loadTokenPlanSeats(api)).diagnostics).toContainEqual(
        expect.objectContaining({ errorCode: 'IncompleteCredits' }),
      );
    },
  );

  it.each(['NORMAL', 'CREATING', 'LIMIT', 'STOP', 'UNKNOWN', undefined])(
    'current or unknown %s with only a Credits marker remains diagnostic',
    async (Status) => {
      const row = codedSeat(1, { Status, EquityList: [{ EquityType: 'CREDITS' }] });
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([row]),
      });
      expect((await loadTokenPlanSeats(api)).diagnostics).toContainEqual(
        expect.objectContaining({ errorCode: 'IncompleteCredits' }),
      );
    },
  );

  it.each([
    { EquityList: [{ EquityType: 'CREDITS', Unit: 'tokens' }] },
    { EquityList: [{ EquityType: 'CREDITS' }, { EquityType: 'CREDITS' }] },
    { EquityList: 'bad' },
  ])('malformed provided historical rights remain diagnostic: %j', async (extra) => {
    const row = codedSeat(1, { Status: 'REFUNDED', ...extra });
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails'
          ? modern([row])
          : legacy([{ ...row, Config: '{"plan_type":"team"}' }]),
    });
    expect((await loadTokenPlanSeats(api)).diagnostics).toContainEqual(
      expect.objectContaining({
        errorCode: 'EquityListEmpty',
        errorMessage: 'Seat Credits entitlement is unavailable.',
      }),
    );
  });

  it.each(
    ['REFUNDED', 'RELEASE', 'STOP'].flatMap((Status) =>
      [
        { CycleTotalValue: 'invalid', CycleSurplusValue: '10', total: null, remaining: '10' },
        { CycleTotalValue: '10', CycleSurplusValue: 'invalid', total: '10', remaining: null },
        { CycleTotalValue: '10', CycleSurplusValue: '20', total: '10', remaining: null },
        { CycleTotalValue: '10', CycleSurplusValue: undefined, total: '10', remaining: null },
      ].map((credits) => ({ Status, ...credits })),
    ),
  )(
    'historical $Status supplied Credits $CycleTotalValue/$CycleSurplusValue remain diagnostic',
    async ({ Status, CycleTotalValue, CycleSurplusValue, total, remaining }) => {
      const row = codedSeat(1, {
        Status,
        AssignedStatus: undefined,
        EquityList: [{ EquityType: 'CREDITS', CycleTotalValue, CycleSurplusValue }],
      });
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([row]),
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          api: 'GetSubscriptionSeatDetails',
          errorCode: 'IncompleteCredits',
        }),
      ]);
      expect(result.items[0].cycle).toMatchObject({ totalValue: total, surplusValue: remaining });
      expect(result.pagination?.totalCount).toBe(1);
    },
  );

  it.each([undefined, null, '', ' ', 'bad', false])(
    'optional config %j distinguishes absence from malformed data',
    async (Config) => {
      const row = codedSeat(1);
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([{ ...row, Config }]),
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.items[0].config).toBeNull();
      expect(result.diagnostics).toEqual(
        Config === 'bad' || Config === false
          ? [expect.objectContaining({ errorCode: 'ConfigParseFailed' })]
          : [],
      );
    },
  );

  it('associates subscription dates only with the same organization, type and lifecycle window', async () => {
    const start = '2026-11-01T00:00:00.000Z';
    const end = '2026-12-01T00:00:00.000Z';
    const common = { OrgId: 'org-2', StartTime: start, EndTime: end };
    const rows = [
      codedSeat(1, { ...common, AccountId: 'member-target', AssignedStatus: 'ASSIGNED' }),
      codedSeat(2, { ...common, Status: 'REFUNDED' }),
      codedSeat(3, { ...common, EndTime: '2026-11-30T00:00:00.000Z' }),
      codedSeat(4, { ...common, SpecType: 'pro' }),
      codedSeat(5, { ...common, OrgId: undefined }),
      codedSeat(6, {
        OrgId: 'org-2',
        EquityList: [
          {
            EquityType: 'CREDITS',
            CycleStartTime: '2026-10-01T00:00:00Z',
            CycleEndTime: '2026-11-01T00:00:00Z',
            CycleTotalValue: '25000',
            CycleSurplusValue: '20000',
          },
        ],
      }),
    ];
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'GetSubscriptionSeatDetails') return modern(rows);
        if (action === 'GetSubscriptionDetail')
          return legacy(
            rows.map((row) =>
              row.InstanceCode === 'seat-6'
                ? {
                    ...row,
                    StartTime: '2025-11-01T00:00:00.000Z',
                    EndTime: '2025-12-01T00:00:00.000Z',
                    PayMode: 'verified legacy mode',
                  }
                : row,
            ),
          );
        if (action === 'UacGetAccountDetail')
          return {
            Success: true,
            Data: { OrgMemberships: [{ OrgId: 'org-1' }, { OrgId: 'org-2' }] },
          };
        if (action === 'QuerySubscription') {
          expect(params).toEqual({ OrgId: 'org-2', Locale: 'zh-CN' });
          return {
            Success: true,
            Data: {
              SubscriptionStartTime: start,
              SubscriptionEndTime: end,
              Items: [{ SeatType: 'STANDARD', SeatCredits: 999 }],
            },
          };
        }
        return {
          Success: true,
          Data: [{ AccountId: 'member-target', AccountName: 'Target Name', OrgId: 'org-2' }],
          Total: 1,
          PageNo: 1,
        };
      },
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0]).toMatchObject({
      seatStartAt: start,
      seatEndAt: end,
      subscriptionStartAt: start,
      subscriptionEndAt: end,
      subscriptionId: null,
      subscriptionTier: null,
      subscriptionStatus: null,
      memberDisplayName: 'Target Name',
      totalCredits: '25000',
    });
    expect(result.items[0].remainingDays).toEqual(expect.any(Number));
    expect(
      result.items
        .slice(1)
        .every(
          (item) =>
            item.subscriptionStartAt === null &&
            item.subscriptionEndAt === null &&
            item.remainingDays === null,
        ),
    ).toBe(true);
    expect(result.items[1]).toMatchObject({ seatStartAt: start, seatEndAt: end });
    expect(result.items[2]).toMatchObject({
      seatStartAt: start,
      seatEndAt: '2026-11-30T00:00:00.000Z',
    });
    expect(result.items[5]).toMatchObject({
      seatStartAt: null,
      seatEndAt: null,
      subscriptionStartAt: null,
      subscriptionEndAt: null,
      payMode: 'verified legacy mode',
      totalCredits: '25000',
      remainingCredits: '20000',
      cycle: { startTime: '2026-10-01T00:00:00.000Z', endTime: '2026-11-01T00:00:00.000Z' },
    });
    expect(
      api.callFlatApi.mock.calls.filter(([opts]) => opts.action === 'UacGetAccountDetail'),
    ).toHaveLength(1);
  });

  it.each(['missing-org', 'historical'])(
    'avoids subscription requests for %s seats',
    async (mode) => {
      const row = codedSeat(1, mode === 'missing-org' ? {} : { OrgId: 'org-1', Status: 'STOP' });
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([row]),
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.items[0].subscriptionStartAt).toBeNull();
      expect(result.items[0].subscriptionEndAt).toBeNull();
      expect(api.callFlatApi.mock.calls.map(([opts]) => opts.action)).not.toContain(
        'QuerySubscription',
      );
    },
  );

  it.each([
    '2026-11-31T00:00:00.000Z',
    '2026-12-01T24:00:00.000Z',
    '2026-12-01',
    '2026-12-01T00:00:00',
  ])('does not normalize an invalid or ambiguous context end %s', async (end) => {
    const start = '2026-11-01T00:00:00.000Z';
    const row = codedSeat(1, {
      OrgId: 'org-1',
      StartTime: start,
      EndTime: '2026-12-01T00:00:00.000Z',
    });
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'GetSubscriptionSeatDetails') return modern([row]);
        if (action === 'GetSubscriptionDetail') return legacy([row]);
        if (action === 'UacGetAccountDetail')
          return { Success: true, Data: { OrgMemberships: [{ OrgId: 'org-1' }] } };
        return {
          Success: true,
          Data: {
            SubscriptionStartTime: start,
            SubscriptionEndTime: end,
            Items: [{ SeatType: 'standard' }],
          },
        };
      },
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0]).toMatchObject({
      subscriptionStartAt: null,
      subscriptionEndAt: null,
      remainingDays: null,
    });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ api: 'QuerySubscription', errorCode: 'PROTOCOL_ERROR' }),
    );
  });

  it.each(['unmatched-org', 'multiple-orgs', 'duplicate-type', 'failed-query'])(
    'keeps unverified %s subscription context unknown',
    async (mode) => {
      const start = '2026-11-01T00:00:00.000Z';
      const end = '2026-12-01T00:00:00.000Z';
      const rows = [
        codedSeat(1, { OrgId: 'org-2', StartTime: start, EndTime: end }),
        ...(mode === 'multiple-orgs'
          ? [codedSeat(2, { OrgId: 'org-1', StartTime: start, EndTime: end })]
          : []),
      ];
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'GetSubscriptionSeatDetails') return modern(rows);
          if (action === 'GetSubscriptionDetail') return legacy(rows);
          if (action === 'UacGetAccountDetail')
            return {
              Success: true,
              Data: {
                OrgMemberships:
                  mode === 'unmatched-org'
                    ? [{ OrgId: 'org-1' }]
                    : [{ OrgId: 'org-1' }, { OrgId: 'org-2' }],
              },
            };
          if (mode === 'failed-query') throw new Error('private subscription payload');
          return {
            Success: true,
            Data: {
              SubscriptionStartTime: start,
              SubscriptionEndTime: end,
              Items: [{ SeatType: 'standard' }, { SeatType: 'standard' }],
            },
          };
        },
      });
      const result = await loadTokenPlanSeats(api);
      expect(
        result.items.every(
          (item) =>
            item.subscriptionStartAt === null &&
            item.subscriptionEndAt === null &&
            item.remainingDays === null,
        ),
      ).toBe(true);
      expect(JSON.stringify(result)).not.toContain('private subscription payload');
      if (mode === 'unmatched-org' || mode === 'multiple-orgs')
        expect(api.callFlatApi.mock.calls.map(([opts]) => opts.action)).not.toContain(
          'QuerySubscription',
        );
    },
  );

  it('uses the server display page, keeps all statuses, and joins legacy fields by InstanceCode', async () => {
    const rows = [
      codedSeat(1, { SeatId: 'seat-public', Status: 'REFUNDED', EquityList: [] }),
      codedSeat(2, { Status: 'FUTURE_STATUS' }),
    ];
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails'
          ? modern(rows)
          : legacy([
              {
                ...rows[1],
                Assignable: true,
                Config: '"{\\"seat_num\\":2}"',
                PayMode: 'old-2',
                ProductType: 'type-2',
              },
              {
                ...rows[0],
                Assignable: false,
                Config: '{"plan_type":"team"}',
                PayMode: 'old-1',
                ProductType: 'type-1',
              },
            ]),
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.page).toEqual({ current: 1, size: 20, total: 2 });
    expect(result.pagination).toEqual({ page: 1, pageSize: 20, totalCount: 2, hasMore: false });
    expect(result.items[0]).toMatchObject({
      instanceCode: 'seat-1',
      seatId: 'seat-public',
      status: 'REFUNDED',
      seatStatus: 'refunded',
      assignable: false,
      payMode: 'old-1',
      productType: 'type-1',
      config: { planType: 'team' },
      totalCredits: null,
      remainingCredits: null,
      subscriptionId: null,
      subscriptionEndAt: null,
    });
    expect(result.items[1]).toMatchObject({
      status: 'FUTURE_STATUS',
      seatStatus: null,
      assignable: true,
      payMode: 'old-2',
      config: { seatNum: 2 },
    });
    expect(
      api.callFlatApi.mock.calls.filter(([opts]) => opts.action === 'GetSubscriptionSeatDetails'),
    ).toHaveLength(1);
    expect(api.callFlatApi.mock.calls[0][0]).toMatchObject({
      product: 'ModelStudio',
      params: { PageNo: 1, PageSize: 20, SortType: 'GMT_MODIFIED_DESC', Locale: 'zh-CN' },
    });
    expect(api.callFlatApi.mock.calls[0][0].params).not.toHaveProperty('StatusListStr');
    expect(
      api.callFlatApi.mock.calls.every(
        ([opts]) => opts.signal === api.callFlatApi.mock.calls[0][0].signal,
      ),
    ).toBe(true);
  });

  it('completely scans assignment candidates before filtering and paginating', async () => {
    const rows = Array.from({ length: 101 }, (_, n) =>
      codedSeat(n, {
        AssignedStatus: n === 100 ? 'ASSIGNED' : 'UNASSIGNED',
        AccountId: n === 100 ? 'member-target' : undefined,
        AccountName: n === 100 ? 'Member Target' : undefined,
      }),
    );
    const api = makeMockApiClient({
      flat: async ({ action, params }) =>
        action === 'GetSubscriptionSeatDetails'
          ? modern(
              rows.slice((Number(params?.PageNo) - 1) * 100, Number(params?.PageNo) * 100),
              rows.length,
              Number(params?.PageNo),
              100,
            )
          : legacy(
              rows.slice((Number(params?.pageNo) - 1) * 100, Number(params?.pageNo) * 100),
              rows.length,
              Number(params?.pageNo),
            ),
    });
    const result = await loadTokenPlanSeats(api, {
      status: 'active',
      seatType: 'standard',
      assignment: 'assigned',
      memberId: 'member-target',
      pageSize: 1,
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      instanceCode: 'seat-100',
      assignmentStatus: 'assigned',
      memberDisplayName: 'Member Target',
    });
    expect(result.page.total).toBe(1);
    expect(result.filter).toMatchObject({
      status: 'active',
      assignment: 'assigned',
      memberId: 'member-target',
    });
    expect(result.pagination?.hasMore).toBe(false);
    const requests = api.callFlatApi.mock.calls.filter(
      ([opts]) => opts.action === 'GetSubscriptionSeatDetails',
    );
    expect(requests).toHaveLength(2);
    for (const [request] of requests)
      expect(request.params).toMatchObject({
        StatusListStr: '["CREATING","NORMAL","LIMIT"]',
        SeatType: 'standard',
        SortType: 'GMT_MODIFIED_DESC',
      });
    expect(api.callFlatApi.mock.calls.map(([opts]) => opts.action)).not.toContain(
      'UacGetAccountDetail',
    );
  });

  it('reuses the filtered snapshot for the human last-page fallback', async () => {
    const rows = [codedSeat(1), codedSeat(2)];
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails' ? modern(rows, 2, 1, 100) : legacy(rows),
    });
    const result = await loadTokenPlanSeats(api, {
      assignment: 'unassigned',
      page: 99,
      pageSize: 1,
      clampToLastPage: true,
    });
    expect(result.page).toEqual({ current: 2, size: 1, total: 2 });
    expect(result.items[0].instanceCode).toBe('seat-2');
    expect(
      api.callFlatApi.mock.calls.filter(([opts]) => opts.action === 'GetSubscriptionSeatDetails'),
    ).toHaveLength(1);
  });

  it('keeps a JSON out-of-range page empty without legacy or member requests', async () => {
    const api = makeMockApiClient({ flat: async () => modern([], 2, 9) });
    const result = await loadTokenPlanSeats(api, { page: 9 });
    expect(result.items).toEqual([]);
    expect(result.page.total).toBe(2);
    expect(api.callFlatApi).toHaveBeenCalledOnce();
  });

  it.each(
    [3, 999].flatMap((requestedPage) =>
      [false, true].map((clampToLastPage) => ({ requestedPage, clampToLastPage })),
    ),
  )(
    'recovers actual totals and last-page behavior when an out-of-range response reports Total=0 %#',
    async ({ requestedPage, clampToLastPage }) => {
      const rows = Array.from({ length: 24 }, (_, n) => codedSeat(n));
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action !== 'GetSubscriptionSeatDetails') return legacy(rows);
          const current = Number(params?.PageNo);
          return modern(
            rows.slice((current - 1) * 20, current * 20),
            current > 2 ? 0 : rows.length,
            current,
          );
        },
      });
      const result = await loadTokenPlanSeats(api, {
        page: requestedPage,
        seatType: 'standard',
        status: 'active',
        clampToLastPage,
      });
      const current = clampToLastPage ? 2 : requestedPage;
      expect(result.page).toEqual({ current, size: 20, total: 24 });
      expect(result.pagination).toEqual({
        page: current,
        pageSize: 20,
        totalCount: 24,
        hasMore: false,
      });
      expect(result.items.map((item) => item.instanceCode)).toEqual(
        clampToLastPage ? ['seat-20', 'seat-21', 'seat-22', 'seat-23'] : [],
      );
      const calls = api.callFlatApi.mock.calls.map(([call]) => call);
      const pages = calls.filter((call) => call.action === 'GetSubscriptionSeatDetails');
      expect(pages.map((call) => call.params?.PageNo)).toEqual(
        clampToLastPage ? [requestedPage, 1, 2] : [requestedPage, 1],
      );
      expect(pages.every((call) => call.params?.SeatType === 'standard')).toBe(true);
      expect(
        pages.every((call) => call.params?.StatusListStr === '["CREATING","NORMAL","LIMIT"]'),
      ).toBe(true);
      expect(calls.every((call) => call.signal === calls[0].signal)).toBe(true);
      if (!clampToLastPage) expect(calls).toHaveLength(2);
    },
  );

  it('reuses the first-page probe for single-page results without another request or double counting rows', async () => {
    const rows = [codedSeat(1)];
    const api = makeMockApiClient({
      flat: async ({ action, params }) =>
        action === 'GetSubscriptionSeatDetails'
          ? modern(
              Number(params?.PageNo) === 1 ? rows : [],
              Number(params?.PageNo) === 1 ? 1 : 0,
              Number(params?.PageNo),
            )
          : legacy(rows),
    });
    const result = await loadTokenPlanSeats(api, { page: 999, clampToLastPage: true });
    expect(result.page).toEqual({ current: 1, size: 20, total: 1 });
    expect(result.items[0].instanceCode).toBe('seat-1');
    expect(
      api.callFlatApi.mock.calls.filter(([call]) => call.action === 'GetSubscriptionSeatDetails'),
    ).toHaveLength(2);
  });

  it('returns an empty result after probing confirms an empty collection', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) => modern([], 0, Number(params?.PageNo)),
    });
    const result = await loadTokenPlanSeats(api, { page: 999, clampToLastPage: true });
    expect(result.page).toEqual({ current: 999, size: 20, total: 0 });
    expect(result.items).toEqual([]);
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it('rejects premature empty pages when the probe finds the requested page is in range', async () => {
    const rows = Array.from({ length: 20 }, (_, n) => codedSeat(n));
    const api = makeMockApiClient({
      flat: async ({ params }) =>
        Number(params?.PageNo) === 1 ? modern(rows, 24) : modern([], 0, 2),
    });
    await expect(loadTokenPlanSeats(api, { page: 2 })).rejects.toMatchObject({
      code: 'PROTOCOL_ERROR',
    });
  });

  it('does not report a precise total when the first-page probe omits declared rows', async () => {
    const api = makeMockApiClient({
      flat: async ({ params }) =>
        Number(params?.PageNo) === 1 ? modern([codedSeat(1)], 24) : modern([], 0, 999),
    });
    await expect(loadTokenPlanSeats(api, { page: 999 })).rejects.toMatchObject({
      code: 'PROTOCOL_ERROR',
    });
  });

  it('keeps a single target-page request for a normal final page', async () => {
    const rows = Array.from({ length: 4 }, (_, n) => codedSeat(n));
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails' ? modern(rows, 24, 2) : legacy(rows),
    });
    const result = await loadTokenPlanSeats(api, { page: 2 });
    expect(result.page).toEqual({ current: 2, size: 20, total: 24 });
    expect(result.items).toHaveLength(4);
    expect(
      api.callFlatApi.mock.calls.filter(([call]) => call.action === 'GetSubscriptionSeatDetails'),
    ).toHaveLength(1);
  });

  it('applies the same deadline to the first-page probe', async () => {
    vi.useFakeTimers();
    const api = makeMockApiClient({
      flat: async ({ params }) =>
        Number(params?.PageNo) === 1 ? new Promise(() => {}) : modern([], 0, 999),
    });
    const pending = expect(loadTokenPlanSeats(api, { page: 999 })).rejects.toMatchObject({
      exitCode: 3,
    });
    await vi.advanceTimersByTimeAsync(30_001);
    await pending;
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      row: codedSeat(1, { AssignedStatus: undefined }),
      options: { assignment: 'assigned' as const },
    },
    {
      row: codedSeat(1, { AssignedStatus: 'ASSIGNED', AccountId: undefined }),
      options: { memberId: 'target' },
    },
    {
      row: codedSeat(1, { AssignedStatus: undefined, AccountId: 'target' }),
      options: { memberId: 'target' },
    },
  ])(
    'refuses a precise filtered page when its relevant field is unknown',
    async ({ row, options }) => {
      const api = makeMockApiClient({ flat: async () => modern([row], 1, 1, 100) });
      await expect(loadTokenPlanSeats(api, options)).rejects.toMatchObject({
        code: 'PROTOCOL_ERROR',
        exitCode: 1,
      });
      expect(api.callFlatApi).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { Items: [codedSeat(1)], Total: 2, PageNo: 1, PageSize: 100 },
    { Items: [codedSeat(1), codedSeat(1)], Total: 2, PageNo: 1, PageSize: 100 },
    { Items: [{ SeatId: 'seat-without-instance' }], Total: 1, PageNo: 1, PageSize: 100 },
    { Items: [codedSeat(1, { SpecType: 'pro' })], Total: 1, PageNo: 1, PageSize: 100 },
  ])('does not return a successful filtered page after protocol failure', async (data) => {
    const api = makeMockApiClient({ flat: async () => ({ Success: true, Data: data }) });
    await expect(
      loadTokenPlanSeats(api, { assignment: 'unassigned', seatType: 'standard' }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
    expect(api.callFlatApi).toHaveBeenCalledOnce();
  });

  it('reports new/legacy conflicts without overwriting new identities or status', async () => {
    const row = codedSeat(1);
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails'
          ? modern([row])
          : legacy([{ ...row, Status: 'REFUNDED', MemberId: 'legacy-only', Assignable: true }]),
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0].status).toBe('NORMAL');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ api: 'GetSubscriptionDetail', errorCode: 'LegacySeatConflict' }),
    );
  });

  it.each([undefined, 'stale-modern-member'])(
    'clears stale member data without enrichment for explicitly unassigned seats (AccountId=%s)',
    async (AccountId) => {
      const row = codedSeat(1, {
        Status: 'REFUNDED',
        AssignedStatus: 'UNASSIGNED',
        AccountId,
        AccountName: 'Stale inline name',
      });
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'GetSubscriptionSeatDetails') return modern([row]);
          if (action === 'GetSubscriptionDetail')
            return legacy([{ ...row, MemberId: 'legacy-member' }]);
          throw new Error('Unassigned seats must not look up a member');
        },
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.items[0]).toMatchObject({
        assignmentStatus: 'unassigned',
        assignment: 'Unassigned',
        memberId: '',
        memberDisplayName: null,
      });
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ errorCode: 'LegacySeatConflict' }),
      );
      expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each([undefined, 'assigned', 'unassigned'] as const)(
    'matches member filters only on assigned seats and excludes unassigned AccountId from totals (assignment=%s)',
    async (assignment) => {
      const rows = [
        codedSeat(1, { AssignedStatus: 'UNASSIGNED', AccountId: 'member-target' }),
        codedSeat(2, {
          AssignedStatus: 'ASSIGNED',
          AccountId: 'member-target',
          AccountName: 'Target Name',
        }),
      ];
      const api = makeMockApiClient({
        flat: async ({ action }) => {
          if (action === 'GetSubscriptionSeatDetails') return modern(rows, 2, 1, 100);
          if (action === 'GetSubscriptionDetail') return legacy(rows);
          throw new Error('Unexpected member lookup');
        },
      });
      const result = await loadTokenPlanSeats(api, { memberId: 'member-target', assignment });
      const total = assignment === 'unassigned' ? 0 : 1;
      expect(result.items).toHaveLength(total);
      expect(result.page.total).toBe(total);
      expect(result.pagination?.totalCount).toBe(total);
      expect(result.items.every((item) => item.memberId === 'member-target')).toBe(true);
      if (total)
        expect(result.items[0]).toMatchObject({
          instanceCode: 'seat-2',
          assignmentStatus: 'assigned',
          memberId: 'member-target',
          memberDisplayName: 'Target Name',
        });
    },
  );

  it('does not fill missing compatibility fields with false or invented configuration', async () => {
    const row = codedSeat(1);
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails'
          ? modern([row])
          : legacy([{ ...row, InstanceCode: 'unrelated-instance' }]),
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0]).toMatchObject({
      assignable: null,
      config: null,
      payMode: '',
      productType: '',
    });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ api: 'GetSubscriptionDetail', errorCode: 'MissingLegacySeat' }),
    );
  });

  it('keeps the main seats when legacy enrichment fails and removes its raw message', async () => {
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'GetSubscriptionSeatDetails') return modern([codedSeat(1)]);
        throw new Error('private legacy payload');
      },
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      assignable: null,
      config: null,
      payMode: '',
      productType: '',
    });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ api: 'GetSubscriptionDetail' }),
    );
    expect(JSON.stringify(result)).not.toContain('private legacy payload');
  });
  it.each(['Success', 'SUCCESS', '200', 200])(
    'accepts the legacy success code %s',
    async (Code) => {
      const row = codedSeat(1, {
        Status: 'REFUNDED',
        AssignedStatus: undefined,
        EquityList: undefined,
      });
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails'
            ? modern([row])
            : { ...legacy([{ ...row, PayMode: 'PREPAY' }]), Code },
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.items[0].payMode).toBe('PREPAY');
      expect(result.diagnostics).toEqual([]);
    },
  );
  it.each([{ Success: false, Code: 'Success' }, { Code: 'Failure' }, { Data: null }])(
    'degrades an unsuccessful legacy response %j',
    async (failure) => {
      const api = makeMockApiClient({
        flat: async ({ action }) =>
          action === 'GetSubscriptionSeatDetails'
            ? modern([codedSeat(1)])
            : { ...legacy([]), ...failure },
      });
      const result = await loadTokenPlanSeats(api);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].config).toBeNull();
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ api: 'GetSubscriptionDetail' }),
      );
    },
  );

  it('resolves only pending names with PageNum requests and stops after the target is found', async () => {
    const row = codedSeat(1, { AccountId: 'member-target', AssignedStatus: 'ASSIGNED' });
    const members = Array.from({ length: 100 }, (_, n) => ({
      AccountId: `member-${n}`,
      AccountName: `Name ${n}`,
      OrgId: 'org-1',
    }));
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'GetSubscriptionSeatDetails') return modern([row]);
        if (action === 'GetSubscriptionDetail') return legacy([row]);
        if (action === 'UacGetAccountDetail')
          return { Success: true, Data: { OrgMemberships: [{ OrgId: 'org-1' }] } };
        return {
          Success: true,
          Data:
            params?.PageNum === 1
              ? members
              : [{ AccountId: 'member-target', AccountName: 'Target Name', OrgId: 'org-1' }],
          Total: 201,
          PageNo: params?.PageNum,
        };
      },
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0].memberDisplayName).toBe('Target Name');
    const calls = api.callFlatApi.mock.calls.filter(
      ([opts]) => opts.action === 'UacListOrgMembersWithSeat',
    );
    expect(calls).toHaveLength(2);
    expect(calls[0][0].params).toEqual({
      OrgId: 'org-1',
      PageNum: 1,
      PageSize: 100,
      Locale: 'zh-CN',
    });
    expect(calls[1][0].params.PageNum).toBe(2);
    expect(calls[0][0].params).not.toHaveProperty('PageNo');
    expect(JSON.stringify(result)).not.toContain('Name 99');
  });

  it('does not choose the first organization when multiple memberships cannot be matched', async () => {
    const row = codedSeat(1, { AccountId: 'member-target', AssignedStatus: 'ASSIGNED' });
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails'
          ? modern([row])
          : action === 'GetSubscriptionDetail'
            ? legacy([row])
            : { Success: true, Data: { OrgMemberships: [{ OrgId: 'org-1' }, { OrgId: 'org-2' }] } },
    });
    const result = await loadTokenPlanSeats(api);
    expect(result.items[0].memberDisplayName).toBeNull();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ api: 'UacListOrgMembersWithSeat', errorCode: 'PROTOCOL_ERROR' }),
    );
    expect(api.callFlatApi.mock.calls.map(([opts]) => opts.action)).not.toContain(
      'UacListOrgMembersWithSeat',
    );
  });

  it('never replaces a nonempty inline name with a directory lookup', async () => {
    const row = codedSeat(1, {
      AccountId: 'member-target',
      AccountName: 'Inline Name',
      AssignedStatus: 'ASSIGNED',
    });
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails' ? modern([row]) : legacy([row]),
    });
    expect((await loadTokenPlanSeats(api)).items[0].memberDisplayName).toBe('Inline Name');
    expect(api.callFlatApi.mock.calls.map(([opts]) => opts.action)).not.toContain(
      'UacGetAccountDetail',
    );
  });

  it('bounds ignored abort signals throughout legacy and member enrichment', async () => {
    vi.useFakeTimers();
    const row = codedSeat(1);
    const api = makeMockApiClient({
      flat: async ({ action }) =>
        action === 'GetSubscriptionSeatDetails' ? modern([row]) : new Promise(() => {}),
    });
    const pending = loadTokenPlanSeats(api);
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns interruption instead of success after caller cancellation', async () => {
    const controller = new AbortController();
    const api = makeMockApiClient({
      flat: async () => {
        controller.abort();
        return modern([]);
      },
    });
    await expect(loadTokenPlanSeats(api, { signal: controller.signal })).rejects.toMatchObject({
      exitCode: 130,
    });
    expect(api.callFlatApi).toHaveBeenCalledOnce();
  });
});
