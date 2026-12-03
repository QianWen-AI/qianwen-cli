import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TokenPlanAddonsService,
  validateTokenPlanAddonsOptions,
} from '../../src/services/tokenplan-addons-service.js';
import { makeMockApiClient } from '../helpers/service-mocks.js';
import {
  API_TOKENPLAN_SOLO_ADDONS,
  API_TOKENPLAN_SOLO_SUBSCRIPTION,
} from '../../src/types/api-routes.js';
import { CliError } from '../../src/utils/errors.js';

const soloItem = (orderId: string, startTime = 1000, remainingCredits = '1') => ({
  orderId,
  status: 'ACTIVE',
  startTime,
  endTime: 1800000000000,
  totalCredits: '10',
  remainingCredits,
});
const soloPage = (items: unknown[], total: number, pageNum = 1, pageSize = 50) => ({
  code: 'SUCCESS',
  success: true,
  data: { items, total, pageNum, pageSize },
});
const noSolo = { code: 'SUCCESS', success: true, data: null };
const teamPage = (ids: string[], total: number, PageNo = 1, PageSize = 10) => ({
  Success: true,
  Data: {
    Items: ids.map((InstanceCode) => ({
      InstanceCode,
      Status: 'NORMAL',
      StartTime: 1000,
      EquityList: [
        {
          EquityType: 'CREDITS',
          CycleTotalValue: '10',
          CycleSurplusValue: '1',
          CycleStartTime: 1000,
          CycleEndTime: 1800000000000,
        },
      ],
    })),
    Total: total,
    PageNo,
    PageSize,
  },
});

afterEach(() => vi.useRealTimers());
describe('TokenPlanAddonsService', () => {
  it('individual: global ordering and pagination, isolated requests', async () => {
    const api = makeMockApiClient({
      csData: async (o) =>
        o.parse(
          o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
            ? noSolo
            : soloPage(
                [soloItem('zero', 1000, '0'), soloItem('late', 3000), soloItem('early', 2000)],
                3,
              ),
        ),
    });
    const result = await new TokenPlanAddonsService(api).list({
      edition: 'individual',
      pageSize: 2,
    });
    expect(result.items?.map((i) => i.addonId)).toEqual(['early', 'late']);
    expect(result.parent).toBeNull();
    expect(result.pagination).toEqual({ page: 1, pageSize: 2, totalCount: 3, hasMore: true });
    expect(result.completeness).toBe('complete');
    expect(result.exitCode).toBe(0);
    expect(api.callFlatApi).not.toHaveBeenCalled();
    expect(api.callEnvelopeApi).not.toHaveBeenCalled();
    expect(api.callOrchestrationApi).not.toHaveBeenCalled();
    expect(
      api.callCsDataApi.mock.calls
        .filter(([o]) => o.api === API_TOKENPLAN_SOLO_ADDONS)
        .map(([o]) => o.data),
    ).toEqual([
      {
        commodityCode: 'sfm_tokenplansoloaddon_public_cn',
        status: ['ACTIVE'],
        pageNum: 1,
        pageSize: 50,
      },
    ]);
  });
  it.each([1, 10, 50, 51, 100])(
    'individual: scans API pages of 50 with display size %i',
    async (pageSize) => {
      const items = Array.from({ length: 120 }, (_, i) => soloItem(`addon-${i}`, 1000 + i));
      const api = makeMockApiClient({
        csData: async (o) => {
          if (o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION) return o.parse(noSolo);
          const page = Number(o.data?.pageNum);
          expect(o.data?.pageSize).toBe(50);
          return o.parse(soloPage(items.slice((page - 1) * 50, page * 50), 120, page, 50));
        },
      });
      const query = new TokenPlanAddonsService(api).createQuery({
        edition: 'individual',
        pageSize,
      });
      const first = await query.loadPage(1);
      expect(first.items).toHaveLength(pageSize);
      expect(first.pagination).toEqual({ page: 1, pageSize, totalCount: 120, hasMore: true });
      expect(first.exitCode).toBe(0);
      const second = await query.loadPage(2);
      expect(second.items?.map((i) => i.addonId)).toEqual(
        items.slice(pageSize, pageSize * 2).map((i) => i.orderId),
      );
      expect(second.pagination.pageSize).toBe(pageSize);
      expect(second.pagination.hasMore).toBe(pageSize * 2 < 120);
      expect(api.callCsDataApi).toHaveBeenCalledTimes(4);
      query.close();
      const exact = await new TokenPlanAddonsService(api).list({
        edition: 'individual',
        pageSize,
        addonId: 'addon-119',
      });
      expect(exact.items?.map((i) => i.addonId)).toEqual(['addon-119']);
      expect(exact.pagination).toEqual({ page: 1, pageSize, totalCount: 1, hasMore: false });
    },
  );
  it.each([50, 51, 100])('individual: empty result preserves display size %i', async (pageSize) => {
    const api = makeMockApiClient({
      csData: async (o) =>
        o.parse(o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION ? noSolo : soloPage([], 0, 1, 50)),
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'individual', pageSize });
    expect(result.items).toBeNull();
    expect(result.pagination).toEqual({ page: 1, pageSize, totalCount: 0, hasMore: false });
    expect(result.exitCode).toBe(0);
  });
  it.each([51, 100])(
    'team: preserves transport page size %i and rejects clamped responses',
    async (pageSize) => {
      const api = makeMockApiClient({
        flat: async (o) =>
          o.action === 'GetUserInstanceSummary'
            ? []
            : teamPage([], 0, 1, Number(o.params?.PageSize)),
      });
      const service = new TokenPlanAddonsService(api);
      expect((await service.list({ edition: 'team', pageSize })).exitCode).toBe(0);
      expect(api.callFlatApi.mock.calls.at(-1)?.[0].params?.PageSize).toBe(pageSize);
      api.callFlatApi.mockResolvedValueOnce([]).mockResolvedValueOnce(teamPage([], 0, 1, 50));
      expect((await service.list({ edition: 'team', pageSize })).exitCode).toBe(4);
    },
  );
  it('individual: exact ID match across all pages', async () => {
    const items = [
      soloItem('prefix-target'),
      ...Array.from({ length: 49 }, (_, i) => soloItem(`filler-${i}`)),
      soloItem('target'),
    ];
    const api = makeMockApiClient({
      csData: async (o) =>
        o.parse(
          o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
            ? noSolo
            : soloPage(
                items.slice((Number(o.data?.pageNum) - 1) * 50, Number(o.data?.pageNum) * 50),
                51,
                Number(o.data?.pageNum),
              ),
        ),
    });
    const result = await new TokenPlanAddonsService(api).list({
      edition: 'individual',
      addonId: 'target',
      pageSize: 1,
    });
    expect(result.items?.map((i) => i.addonId)).toEqual(['target']);
    expect(result.pagination.totalCount).toBe(1);
  });
  it.each([
    { edition: 'individual' as const, prefix: 'sfm_tokenplansoloaddon_public_cn-' },
    { edition: 'team' as const, prefix: 'sfm_tokenplanteamsaddon_dp_cn-' },
  ])(
    '$edition: full and displayed short IDs select the same exact record',
    async ({ edition, prefix }) => {
      const ids = [prefix + 'demo-10', 'unrelated-demo-1', prefix + 'demo-1'];
      const api = makeMockApiClient({
        csData: async (o) =>
          o.parse(
            o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
              ? noSolo
              : soloPage(
                  ids.map((id) => soloItem(id)),
                  3,
                ),
          ),
        flat: async (o) =>
          o.action === 'GetUserInstanceSummary'
            ? []
            : teamPage([ids[Number(o.params?.PageNo) - 1]!], 3, Number(o.params?.PageNo), 1),
      });
      const service = new TokenPlanAddonsService(api);
      for (const addonId of ['demo-1', prefix + 'demo-1']) {
        const output = await service.list({ edition, addonId, pageSize: 1 });
        expect(output.items?.map((item) => item.addonId)).toEqual([prefix + 'demo-1']);
        expect(output.pagination).toEqual({ page: 1, pageSize: 1, totalCount: 1, hasMore: false });
        expect(output.exitCode).toBe(0);
      }
      if (edition === 'individual') expect(api.callFlatApi).not.toHaveBeenCalled();
      else expect(api.callCsDataApi).not.toHaveBeenCalled();
    },
  );
  it.each(['individual', 'team'] as const)(
    '%s: an exact opaque ID takes precedence over a prefixed alias',
    async (edition) => {
      const prefix =
        edition === 'individual'
          ? 'sfm_tokenplansoloaddon_public_cn-'
          : 'sfm_tokenplanteamsaddon_dp_cn-';
      const ids = ['demo-1', prefix + 'demo-1'];
      const api = makeMockApiClient({
        csData: async (o) =>
          o.parse(
            o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
              ? noSolo
              : soloPage(
                  ids.map((id) => soloItem(id)),
                  2,
                ),
          ),
        flat: async (o) => (o.action === 'GetUserInstanceSummary' ? [] : teamPage(ids, 2)),
      });
      const output = await new TokenPlanAddonsService(api).list({ edition, addonId: 'demo-1' });
      expect(output.items?.map((item) => item.addonId)).toEqual(['demo-1']);
      if (edition === 'team') expect(api.callFlatApi).toHaveBeenCalledTimes(2);
    },
  );
  it('team: retries a successful short-ID miss with the canonical ID and shares pagination/cache', async () => {
    const fullId = 'sfm_tokenplanteamsaddon_dp_cn-demo-1';
    const api = makeMockApiClient({
      flat: async (o) => {
        if (o.action === 'GetUserInstanceSummary') return [];
        if (o.params?.InstanceCode === 'demo-1') return teamPage([], 0, 1, 1);
        expect(o.params?.InstanceCode).toBe(fullId);
        return teamPage(
          [o.params?.PageNo === 1 ? fullId + '0' : fullId],
          2,
          Number(o.params?.PageNo),
          1,
        );
      },
    });
    const query = new TokenPlanAddonsService(api).createQuery({
      edition: 'team',
      addonId: 'demo-1',
      pageSize: 1,
      status: 'active',
    });
    expect((await query.loadPage(2)).items).toBeNull();
    expect((await query.loadPage(1)).items?.[0]?.addonId).toBe(fullId);
    expect(
      api.callFlatApi.mock.calls
        .filter(([o]) => o.action === 'PageQuerySubscriptionPackDetail')
        .map(([o]) => o.params),
    ).toEqual([
      {
        PageNo: 1,
        PageSize: 1,
        SortType: 'GMT_MODIFIED_DESC',
        InstanceCode: 'demo-1',
        statusListStr: '["NORMAL","LIMIT"]',
      },
      {
        PageNo: 1,
        PageSize: 1,
        SortType: 'GMT_MODIFIED_DESC',
        InstanceCode: fullId,
        statusListStr: '["NORMAL","LIMIT"]',
      },
      {
        PageNo: 2,
        PageSize: 1,
        SortType: 'GMT_MODIFIED_DESC',
        InstanceCode: fullId,
        statusListStr: '["NORMAL","LIMIT"]',
      },
    ]);
    expect(
      api.callFlatApi.mock.calls.filter(([o]) => o.action === 'GetUserInstanceSummary'),
    ).toHaveLength(1);
    query.close();
  });
  it.each([
    'sfm_tokenplansoloaddon_public_cn-demo-1',
    'sfm_tokenplanteamsaddon_dp_cn-demo-1',
    'sfm_unknown_product-demo-1',
  ])('team: never prepends another prefix to %s', async (addonId) => {
    const api = makeMockApiClient({
      flat: async (o) => (o.action === 'GetUserInstanceSummary' ? [] : teamPage([], 0)),
    });
    const output = await new TokenPlanAddonsService(api).list({ edition: 'team', addonId });
    expect(output.items).toBeNull();
    const requests = api.callFlatApi.mock.calls.filter(
      ([o]) => o.action === 'PageQuerySubscriptionPackDetail',
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]![0].params?.InstanceCode).toBe(addonId);
  });
  it('team: alias lookup stops after one canonical attempt and does not hide request failures', async () => {
    const api = makeMockApiClient({
      flat: async (o) => (o.action === 'GetUserInstanceSummary' ? [] : teamPage([], 0)),
    });
    const service = new TokenPlanAddonsService(api);
    const output = await service.list({ edition: 'team', addonId: 'missing' });
    expect(output.items).toBeNull();
    expect(output.pagination.totalCount).toBe(0);
    expect(
      api.callFlatApi.mock.calls.filter(([o]) => o.action === 'PageQuerySubscriptionPackDetail'),
    ).toHaveLength(2);
    api.callFlatApi.mockClear();
    api.callFlatApi.mockImplementation(async (o) => {
      if (o.action === 'GetUserInstanceSummary') return [];
      throw new CliError({ code: 'NETWORK_ERROR', message: 'Unavailable', exitCode: 3 });
    });
    const failed = await service.list({ edition: 'team', addonId: 'missing' });
    expect(failed.exitCode).toBe(3);
    expect(failed.pagination.totalCount).toBeNull();
    expect(
      api.callFlatApi.mock.calls.filter(([o]) => o.action === 'PageQuerySubscriptionPackDetail'),
    ).toHaveLength(1);
  });
  it('team: canonical fallback shares the original deadline', async () => {
    vi.useFakeTimers();
    const api = makeMockApiClient({
      flat: async (o) => {
        if (o.action === 'GetUserInstanceSummary') return [];
        if (o.params?.InstanceCode === 'demo-1') {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return teamPage([], 0);
        }
        return new Promise(() => {});
      },
    });
    const pending = new TokenPlanAddonsService(api, 30).list({
      edition: 'team',
      addonId: 'demo-1',
    });
    await vi.advanceTimersByTimeAsync(31);
    expect((await pending).exitCode).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('individual: lightweight parent without usage, renewal or Harness', async () => {
    const api = makeMockApiClient({
      csData: async (o) =>
        o.parse(
          o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
            ? {
                code: 'SUCCESS',
                success: true,
                data: {
                  status: 'VALID',
                  instanceCode: 'parent',
                  specCode: 'lite',
                  endTime: 1800000000000,
                },
              }
            : soloPage([], 0),
        ),
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'individual' });
    expect(result.parent).toEqual({
      subscriptionId: 'parent',
      commodityCode: 'sfm_tokenplansolo_public_cn',
      edition: 'individual',
      tier: 'lite',
      status: 'active',
      endAt: new Date(1800000000000).toISOString(),
    });
    expect(result.items).toBeNull();
    expect(api.callCsDataApi).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['active', ['NORMAL', 'LIMIT']],
    ['expired', ['RELEASE', 'STOP']],
    ['refunded', ['REFUNDED']],
    ['all', undefined],
  ] as const)(
    'team: %s mapping, parameter casing and server pagination',
    async (status, states) => {
      const api = makeMockApiClient({
        flat: async (o) =>
          o.action === 'GetUserInstanceSummary'
            ? []
            : teamPage([], 0, Number(o.params?.PageNo), 10),
      });
      const result = await new TokenPlanAddonsService(api).list({
        edition: 'team',
        status,
        page: 3,
      });
      expect(result.items).toBeNull();
      expect(api.callFlatApi).toHaveBeenCalledWith(
        expect.objectContaining({
          product: 'ModelStudio',
          action: 'PageQuerySubscriptionPackDetail',
          params: {
            PageNo: status === 'active' ? 1 : 3,
            PageSize: 10,
            SortType: 'GMT_MODIFIED_DESC',
            ...(states ? { statusListStr: JSON.stringify(states) } : {}),
          },
        }),
      );
      expect(api.callCsDataApi).not.toHaveBeenCalled();
    },
  );
  it('team: exact ID filtering and totals across all candidates', async () => {
    const api = makeMockApiClient({
      flat: async (o) =>
        o.action === 'GetUserInstanceSummary'
          ? []
          : teamPage(
              [o.params?.PageNo === 1 ? 'target-prefix' : 'target'],
              2,
              Number(o.params?.PageNo),
              1,
            ),
    });
    const result = await new TokenPlanAddonsService(api).list({
      edition: 'team',
      addonId: 'target',
      pageSize: 1,
    });
    expect(result.items?.map((i) => i.addonId)).toEqual(['target']);
    expect(result.pagination.totalCount).toBe(1);
    expect(
      api.callFlatApi.mock.calls.filter(([o]) => o.action === 'PageQuerySubscriptionPackDetail'),
    ).toHaveLength(2);
  });
  // Active add-on packs are ordered by purchase time before CLI pagination.
  it('team: defaults to NORMAL/LIMIT and sorts the full collection before cached CLI pages', async () => {
    const positive = Array.from({ length: 101 }, (_, n) => ({
      ...teamPage([`positive-${n}`], 1).Data.Items[0],
      StartTime: 10_000 + n,
      EquityList: [
        {
          EquityType: 'CREDITS',
          CycleTotalValue: '10',
          CycleSurplusValue: '1',
          CycleStartTime: 100_000 - n,
          CycleEndTime: 1800000000000,
        },
      ],
    }));
    const limited = {
      ...positive[0],
      InstanceCode: 'limited',
      Status: 'LIMIT',
      StartTime: 1000,
    };
    const zero = {
      ...positive[0],
      InstanceCode: 'real-zero',
      StartTime: 2000,
      EquityList: [{ ...positive[0]!.EquityList[0], CycleSurplusValue: '0' }],
    };
    const rows = [zero, limited, ...[...positive].reverse()];
    const before = structuredClone(rows);
    const api = makeMockApiClient({
      flat: async (o) => {
        if (o.action === 'GetUserInstanceSummary') return [];
        expect(o.params?.statusListStr).toBe('["NORMAL","LIMIT"]');
        const current = Number(o.params?.PageNo);
        const size = Number(o.params?.PageSize);
        const response = teamPage([], rows.length, current, size);
        return {
          ...response,
          Data: { ...response.Data, Items: rows.slice((current - 1) * size, current * size) },
        };
      },
    });
    const query = new TokenPlanAddonsService(api).createQuery({ edition: 'team', pageSize: 2 });
    try {
      const first = await query.loadPage(1);
      expect(first.items?.map((item) => item.addonId)).toEqual(['positive-0', 'positive-1']);
      expect(first.pagination).toEqual({ page: 1, pageSize: 2, totalCount: 103, hasMore: true });
      expect(first.items?.[0]).toEqual({
        addonId: 'positive-0',
        status: 'active',
        startAt: new Date(100_000).toISOString(),
        endAt: new Date(1800000000000).toISOString(),
        totalCredits: '10',
        remainingCredits: '1',
        remainingPct: 10,
      });
      const scannedCalls = api.callFlatApi.mock.calls.length;
      expect((await query.loadPage(2)).items?.map((item) => item.addonId)).toEqual([
        'positive-2',
        'positive-3',
      ]);
      const penultimate = await query.loadPage(51);
      const last = await query.loadPage(52);
      expect(
        [...(penultimate.items ?? []), ...(last.items ?? [])].map((item) => item.addonId),
      ).toEqual(['positive-100', 'limited', 'real-zero']);
      expect(last.items?.[0]).toMatchObject({ status: 'active', remainingCredits: '0' });
      expect(last.pagination).toEqual({ page: 52, pageSize: 2, totalCount: 103, hasMore: false });
      expect((await query.loadPage(1)).items).toEqual(first.items);
      expect(api.callFlatApi.mock.calls).toHaveLength(scannedCalls);
      expect(rows).toEqual(before);
    } finally {
      query.close();
    }
  });

  it('team: all retains CREATING as active and unknown Credits remain null', async () => {
    const rows = [
      { ...teamPage(['creating'], 1).Data.Items[0], Status: 'CREATING' },
      {
        ...teamPage(['unknown'], 1).Data.Items[0],
        EquityList: [{ EquityType: 'CREDITS', CycleTotalValue: '10' }],
      },
    ];
    const api = makeMockApiClient({
      flat: async (o) => {
        if (o.action === 'GetUserInstanceSummary') return [];
        expect(o.params).not.toHaveProperty('statusListStr');
        return { Success: true, Data: { Items: rows, Total: 2, PageNo: 1, PageSize: 10 } };
      },
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'team', status: 'all' });
    expect(result.items).toContainEqual(
      expect.objectContaining({ addonId: 'creating', status: 'active' }),
    );
    expect(result.items).toContainEqual(
      expect.objectContaining({ addonId: 'unknown', remainingCredits: null, remainingPct: null }),
    );
    expect(result.pagination.totalCount).toBe(2);
  });
  it.each(['wrong-page', 'changed-total', 'no-progress', 'conflict'])(
    'team active rejects incomplete full scans: %s',
    async (mode) => {
      const api = makeMockApiClient({
        flat: async (o) => {
          if (o.action === 'GetUserInstanceSummary') return [];
          const current = Number(o.params?.PageNo);
          const response = teamPage(
            [current === 1 || mode === 'no-progress' || mode === 'conflict' ? 'first' : 'second'],
            current > 1 && mode === 'changed-total' ? 3 : 2,
            current > 1 && mode === 'wrong-page' ? 99 : current,
            1,
          );
          if (current > 1 && mode === 'conflict')
            response.Data.Items[0]!.EquityList[0]!.CycleSurplusValue = '0';
          return response;
        },
      });
      const result = await new TokenPlanAddonsService(api).list({ edition: 'team', pageSize: 1 });
      expect(result.items).toBeNull();
      expect(result.pagination).toMatchObject({ totalCount: null, hasMore: null });
      expect(result.exitCode).toBe(4);
      expect(result.diagnostics.some((diagnostic) => diagnostic.scope === 'items')).toBe(true);
    },
  );
  it('team active aborts while a later scan page is waiting without exposing collected items', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const api = makeMockApiClient({
      flat: async (o) => {
        if (o.action === 'GetUserInstanceSummary') return [];
        return o.params?.PageNo === 1 ? teamPage(['first'], 2, 1, 1) : new Promise(() => {});
      },
    });
    const pending = new TokenPlanAddonsService(api).list({
      edition: 'team',
      status: 'active',
      pageSize: 1,
      signal: controller.signal,
    });
    const outcome = pending.then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      const requests = api.callFlatApi.mock.calls.filter(
        ([o]) => o.action === 'PageQuerySubscriptionPackDetail',
      );
      expect(requests.map(([o]) => o.params?.PageNo)).toEqual([1, 2]);
      controller.abort();
      const stopped = await outcome;
      expect(stopped).toMatchObject({ error: { exitCode: 130 } });
      expect(stopped).not.toHaveProperty('result');
      expect(requests.every(([o]) => o.signal?.aborted)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      controller.abort();
      await outcome;
    }
  });

  it('team active scan pages share one total timeout budget instead of resetting it per page', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const api = makeMockApiClient({
      flat: async (o) => {
        if (o.action === 'GetUserInstanceSummary') return [];
        if (o.params?.PageNo === 1) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return teamPage(['first'], 2, 1, 1);
        }
        return new Promise(() => {});
      },
    });
    let settled = false;
    const pending = new TokenPlanAddonsService(api, 30).list({
      edition: 'team',
      status: 'active',
      pageSize: 1,
      signal: controller.signal,
    });
    const outcome = pending.then(
      (result) => {
        settled = true;
        return { result };
      },
      (error: unknown) => {
        settled = true;
        return { error };
      },
    );
    try {
      await vi.advanceTimersByTimeAsync(20);
      const requests = api.callFlatApi.mock.calls.filter(
        ([o]) => o.action === 'PageQuerySubscriptionPackDetail',
      );
      expect(requests.map(([o]) => o.params?.PageNo)).toEqual([1, 2]);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(11);
      expect(settled).toBe(true);
      expect(await outcome).toMatchObject({
        result: { items: null, exitCode: 3, pagination: { totalCount: null, hasMore: null } },
      });
      expect(requests[1]![0].signal).toBe(requests[0]![0].signal);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      controller.abort();
      await outcome;
    }
  });
  it('team: parent identity without seat detail queries', async () => {
    const api = makeMockApiClient({
      flat: async (o) =>
        o.action === 'GetUserInstanceSummary'
          ? [{ SpecType: 'pro', Quantity: 1 }]
          : o.action === 'GetSeatSubscriptionSummary'
            ? { Success: true, Data: { EndTime: 1800000000000, SeatId: 'not-parent' } }
            : teamPage([], 0),
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'team' });
    expect(result.parent).toMatchObject({
      subscriptionId: null,
      tier: null,
      status: 'active',
      endAt: new Date(1800000000000).toISOString(),
    });
    expect(api.callFlatApi.mock.calls.map(([o]) => o.action).sort()).toEqual([
      'GetSeatSubscriptionSummary',
      'GetUserInstanceSummary',
      'PageQuerySubscriptionPackDetail',
    ]);
  });
  it('parent failure: preserve items with safe diagnostics and nonzero exit', async () => {
    const api = makeMockApiClient({
      csData: async (o) => {
        if (o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION) throw new Error('private backend detail');
        return o.parse(soloPage([soloItem('one')], 1));
      },
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'individual' });
    expect(result.items).toHaveLength(1);
    expect(result.completeness).toBe('partial');
    expect(result.exitCode).not.toBe(0);
    expect(result.diagnostics[0]?.scope).toBe('parent');
    expect(JSON.stringify(result)).not.toContain('private backend detail');
  });
  it.each(['wrong-page', 'conflict', 'no-progress', 'changed-total'])(
    'incomplete scan: %s with unknown pagination',
    async (mode) => {
      const first = [
        soloItem('one'),
        ...Array.from({ length: 49 }, (_, i) => soloItem(`filler-${i}`)),
      ];
      const api = makeMockApiClient({
        csData: async (o) => {
          if (o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION) return o.parse(noSolo);
          const page = Number(o.data?.pageNum);
          return o.parse(
            soloPage(
              page === 1 ? first : [soloItem('one', mode === 'conflict' ? 2000 : 1000)],
              mode === 'changed-total' && page > 1 ? 52 : 51,
              mode === 'wrong-page' ? 7 : page,
            ),
          );
        },
      });
      const result = await new TokenPlanAddonsService(api).list({
        edition: 'individual',
        pageSize: 1,
      });
      expect(result.items).toBeNull();
      expect(result.pagination).toMatchObject({ totalCount: null, hasMore: null });
      expect(result.diagnostics.some((d) => d.scope === 'items')).toBe(true);
      expect(result.exitCode).toBe(4);
      expect(
        api.callCsDataApi.mock.calls.filter(([o]) => o.api === API_TOKENPLAN_SOLO_ADDONS),
      ).toHaveLength(mode === 'wrong-page' ? 1 : 2);
    },
  );
  it('timeout: settle hanging requests and preserve completed parent', async () => {
    vi.useFakeTimers();
    const api = makeMockApiClient({
      csData: async (o) =>
        o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION ? o.parse(noSolo) : new Promise(() => {}),
    });
    const pending = new TokenPlanAddonsService(api, 30).list({ edition: 'individual' });
    await vi.advanceTimersByTimeAsync(31);
    const result = await pending;
    expect(result.exitCode).toBe(3);
    expect(result.pagination.totalCount).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('abort: reject promptly instead of returning an empty result', async () => {
    const controller = new AbortController();
    const api = makeMockApiClient({ csData: async () => new Promise(() => {}) });
    const pending = new TokenPlanAddonsService(api).list({
      edition: 'individual',
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
  });
  it('query cache: individual pages share a single scan and parent request', async () => {
    const api = makeMockApiClient({
      csData: async (o) =>
        o.parse(
          o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
            ? noSolo
            : soloPage([soloItem('item-1'), soloItem('item-2')], 2),
        ),
    });
    const service = new TokenPlanAddonsService(api);
    const query = service.createQuery({ edition: 'individual', pageSize: 1 });
    expect((await query.loadPage(1)).items?.[0]?.addonId).toBe('item-1');
    expect((await query.loadPage(2)).items?.[0]?.addonId).toBe('item-2');
    expect((await query.loadPage(1)).items?.[0]?.addonId).toBe('item-1');
    expect(api.callCsDataApi).toHaveBeenCalledTimes(2);
    expect((await query.loadPage(3)).items).toBeNull();
    expect(api.callCsDataApi).toHaveBeenCalledTimes(2);
    query.close();
    const independent = service.createQuery({ edition: 'individual', pageSize: 1 });
    await independent.loadPage(1);
    expect(api.callCsDataApi).toHaveBeenCalledTimes(4);
    independent.close();
  });
  it('query cache: team active pages keep filters and reuse the complete sorted collection', async () => {
    const api = makeMockApiClient({
      flat: async (o) =>
        o.action === 'GetUserInstanceSummary'
          ? []
          : teamPage([`item-${o.params?.PageNo}`], 2, Number(o.params?.PageNo), 1),
    });
    const query = new TokenPlanAddonsService(api).createQuery({
      edition: 'team',
      status: 'active',
      pageSize: 1,
    });
    await query.loadPage(1);
    await query.loadPage(2);
    await query.loadPage(1);
    expect(api.callFlatApi).toHaveBeenCalledTimes(3);
    expect(
      api.callFlatApi.mock.calls
        .filter(([o]) => o.action === 'PageQuerySubscriptionPackDetail')
        .map(([o]) => o.params),
    ).toEqual(
      [1, 2].map((PageNo) => ({
        PageNo,
        PageSize: 1,
        SortType: 'GMT_MODIFIED_DESC',
        statusListStr: '["NORMAL","LIMIT"]',
      })),
    );
    query.close();
  });
  it('query close: abort pending work, remove listeners and reject later pages', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const api = makeMockApiClient({ csData: async () => new Promise(() => {}) });
    const query = new TokenPlanAddonsService(api).createQuery({
      edition: 'individual',
      signal: controller.signal,
    });
    const pending = query.loadPage(1);
    const rejected = expect(pending).rejects.toThrow();
    query.close();
    query.close();
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(api.callCsDataApi.mock.calls.every(([o]) => o.signal?.aborted)).toBe(true);
    await expect(query.loadPage(2)).rejects.toMatchObject({ exitCode: 130 });
    expect(api.callCsDataApi).toHaveBeenCalledTimes(2);
  });
  it('pre-aborted query: no requests or timers', async () => {
    vi.useFakeTimers();
    const api = makeMockApiClient();
    const query = new TokenPlanAddonsService(api).createQuery({
      edition: 'team',
      signal: AbortSignal.abort(),
    });
    await expect(query.loadPage(1)).rejects.toThrow();
    expect(api.callFlatApi).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    query.close();
  });
  it.each([false, null, 'true'])(
    'team: explicit invalid parent success %s is not an empty subscription',
    async (Success) => {
      const api = makeMockApiClient({
        flat: async (o) =>
          o.action === 'GetUserInstanceSummary' ? { Success, Data: [] } : teamPage([], 0),
      });
      const result = await new TokenPlanAddonsService(api).list({ edition: 'team' });
      expect(result.exitCode).toBe(4);
      expect(result.diagnostics).toEqual([expect.objectContaining({ scope: 'parent' })]);
    },
  );
  it('team: parent end-time failure preserves active subscription and items', async () => {
    const api = makeMockApiClient({
      flat: async (o) => {
        if (o.action === 'GetUserInstanceSummary') return [{ SpecType: 'standard', Quantity: 1 }];
        if (o.action === 'GetSeatSubscriptionSummary')
          throw new CliError({ code: 'NETWORK_ERROR', message: 'Unavailable', exitCode: 3 });
        return teamPage(['item'], 1);
      },
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'team' });
    expect(result.parent).toMatchObject({ status: 'active', endAt: null, subscriptionId: null });
    expect(result.items).toHaveLength(1);
    expect(result.exitCode).toBe(3);
    expect(result.completeness).toBe('partial');
  });
  it('authentication failure takes precedence over another domain failure', async () => {
    const api = makeMockApiClient({
      csData: async (o) => {
        throw new CliError(
          o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
            ? { code: 'NETWORK_ERROR', message: 'Unavailable', exitCode: 3 }
            : { code: 'AUTH_REQUIRED', message: 'Not authenticated', exitCode: 2 },
        );
      },
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'individual' });
    expect(result.exitCode).toBe(2);
    expect(result.completeness).toBe('unknown');
    expect(result.diagnostics).toHaveLength(2);
  });
  it('identical overlapping records are deduplicated before pagination', async () => {
    const first = Array.from({ length: 50 }, (_, i) => soloItem(`item-${i}`, 1000 + i));
    const api = makeMockApiClient({
      csData: async (o) =>
        o.parse(
          o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
            ? noSolo
            : o.data?.pageNum === 1
              ? soloPage(first, 51)
              : soloPage([first[49], soloItem('last', 1050)], 51, 2),
        ),
    });
    const result = await new TokenPlanAddonsService(api).list({
      edition: 'individual',
      page: 26,
      pageSize: 2,
    });
    expect(result.items?.map((item) => item.addonId)).toEqual(['last']);
    expect(result.pagination.totalCount).toBe(51);
    expect(result.exitCode).toBe(0);
  });
  it('individual: orders positive Credits, real zero and unknown as separate groups', async () => {
    const api = makeMockApiClient({
      csData: async (o) =>
        o.parse(
          o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION
            ? noSolo
            : soloPage(
                [
                  { ...soloItem('unknown-first', 500), remainingCredits: null },
                  soloItem('zero-late', 4000, '0'),
                  soloItem('positive-late', 3000),
                  soloItem('zero-early', 1000, '0'),
                  soloItem('positive-early', 2000),
                ],
                5,
              ),
        ),
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'individual' });
    expect(result.items?.map((item) => [item.addonId, item.remainingCredits])).toEqual([
      ['positive-early', '1'],
      ['positive-late', '1'],
      ['zero-early', '0'],
      ['zero-late', '0'],
      ['unknown-first', null],
    ]);
    expect(result.pagination.totalCount).toBe(5);
  });
  it('validation: reject invalid options before requests', async () => {
    const api = makeMockApiClient();
    const service = new TokenPlanAddonsService(api);
    for (const options of [
      { edition: 'all' },
      { edition: 'individual', status: 'expired' },
      { edition: 'team', status: 'cancelled' },
      { edition: 'team', page: 0 },
      { edition: 'team', pageSize: 101 },
      { edition: 'team', addonId: ' ' },
    ]) {
      await expect(
        service.list(options as Parameters<typeof service.list>[0]),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    }
    expect(api.callFlatApi).not.toHaveBeenCalled();
    expect(api.callCsDataApi).not.toHaveBeenCalled();
  });
  it.each(['individual', 'team'] as const)(
    '%s: direct service calls reject page 10001 before requests',
    async (edition) => {
      const api = makeMockApiClient();
      await expect(
        new TokenPlanAddonsService(api).list({ edition, page: 10001 }),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      expect(api.callFlatApi).not.toHaveBeenCalled();
      expect(api.callCsDataApi).not.toHaveBeenCalled();
    },
  );
  it.each(['individual', 'team'] as const)(
    '%s: legal maximum display page preserves an empty page and the collected total',
    async (edition) => {
      const api = makeMockApiClient({
        csData: async (o) =>
          o.parse(
            o.api === API_TOKENPLAN_SOLO_SUBSCRIPTION ? noSolo : soloPage([soloItem('one')], 1),
          ),
        flat: async (o) =>
          o.action === 'GetUserInstanceSummary'
            ? []
            : teamPage(['one'], 1, Number(o.params?.PageNo), Number(o.params?.PageSize)),
      });
      const result = await new TokenPlanAddonsService(api).list({
        edition,
        page: 10000,
        pageSize: 100,
      });
      expect(result.items).toBeNull();
      expect(result.pagination).toEqual({
        page: 10000,
        pageSize: 100,
        totalCount: 1,
        hasMore: false,
      });
      expect(result.exitCode).toBe(0);
    },
  );
  it('validation: unsupported --status names the values allowed for the edition', () => {
    const individual = expectToFail({ edition: 'individual', status: 'expired' });
    expect(individual.message).toContain("--status 'expired' is not supported");
    expect(individual.message).toContain('--edition individual supports active, all');
    expect(individual.message).not.toContain('refunded');
    expect(expectToFail({ edition: 'individual', status: 'refunded' }).message).toContain(
      "--status 'refunded' is not supported",
    );
    // @ts-expect-error Deliberately unsupported status exercises runtime validation.
    const team = expectToFail({ edition: 'team', status: 'cancelled' });
    expect(team.message).toContain("--status 'cancelled' is not supported");
    expect(team.message).toContain('--edition team supports active, expired, refunded, all');
    for (const error of [individual, team]) {
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.exitCode).toBe(4);
      expect(error.message).not.toContain('page-size');
    }
  });
  it('validation: other invalid options keep dedicated messages', () => {
    // @ts-expect-error Deliberately unsupported edition exercises runtime validation.
    expect(expectToFail({ edition: 'all' }).message).toBe(
      'Invalid add-on options. Use --edition individual|team.',
    );
    expect(expectToFail({ edition: 'team', page: 0 }).message).toBe(
      'Invalid add-on options. Use a positive integer --page.',
    );
    expect(expectToFail({ edition: 'team', pageSize: 101 }).message).toBe(
      'Invalid add-on options. Use --page-size 1–100.',
    );
    expect(expectToFail({ edition: 'team', addonId: ' ' }).message).toBe(
      'Invalid add-on options. Use a non-empty --addon-id without leading or trailing spaces.',
    );
    expect(validateTokenPlanAddonsOptions({ edition: 'individual', status: 'all' })).toMatchObject({
      page: 1,
      pageSize: 10,
      status: 'all',
    });
  });
});

function expectToFail(options: Parameters<typeof validateTokenPlanAddonsOptions>[0]): CliError {
  try {
    validateTokenPlanAddonsOptions(options);
  } catch (error) {
    expect(error).toBeInstanceOf(CliError);
    return error as CliError;
  }
  throw new Error('expected validation to reject');
}
