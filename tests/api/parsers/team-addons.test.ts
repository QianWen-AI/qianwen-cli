import { describe, expect, it } from 'vitest';
import { parseTeamAddons } from '../../../src/api/parsers/team-addons.js';

const credits = {
  EquityType: 'CREDITS',
  CycleTotalValue: '9007199254740993',
  CycleSurplusValue: '1',
  CycleStartTime: 1793005236000,
  CycleEndTime: 1795708800000,
};
const response = (Status = 'NORMAL', EquityList: unknown[] = [credits], extra = {}) => ({
  Success: true,
  Data: {
    PageNo: 1,
    PageSize: 10,
    Total: 1,
    Items: [{ InstanceCode: 'pack-1', Status, EquityList, ...extra }],
  },
});

describe('parseTeamAddons', () => {
  it.each(
    ['RELEASE', 'STOP', 'REFUNDED'].flatMap((status) =>
      [undefined, null, []].map((EquityList) => ({ status, EquityList })),
    ),
  )(
    'keeps missing credit amounts unknown without diagnostics for historical add-ons %#',
    ({ status, EquityList }) => {
      const result = parseTeamAddons(response(status, [], { EquityList }));
      expect(result.items[0]).toEqual({
        addonId: 'pack-1',
        status: status === 'REFUNDED' ? 'refunded' : 'expired',
        startAt: null,
        endAt: null,
        totalCredits: null,
        remainingCredits: null,
        remainingPct: null,
      });
      expect(result.totalCount).toBe(1);
      expect(result.diagnostics).toEqual([]);
    },
  );

  it.each(
    ['RELEASE', 'STOP', 'REFUNDED'].flatMap((status) =>
      [
        { EquityList: {} },
        { EquityList: [{ EquityType: 'TOKENS' }] },
        { EquityList: [credits, credits] },
        { EquityList: [{ ...credits, Unit: 'tokens' }] },
        { EquityList: [{ ...credits, CycleTotalValue: 'bad' }] },
        { EquityList: [{ ...credits, CycleSurplusValue: '9007199254740994' }] },
        { EquityList: [{ ...credits, CycleStartTime: 'bad' }] },
        { EquityList: [], Unit: 'tokens' },
      ].map((fields) => ({ status, fields })),
    ),
  )(
    'reports invalid credit amounts or units even for historical add-ons %#',
    ({ status, fields }) => {
      const result = parseTeamAddons(response(status, [], fields));
      expect(result.totalCount).toBe(1);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ errorCode: 'UNVERIFIED_ADDON_FIELDS' }),
      ]);
    },
  );

  it.each(['CREATING', 'NORMAL', 'LIMIT', 'NEW'])(
    'reports missing credit amounts for non-historical status %s',
    (status) => {
      expect(parseTeamAddons(response(status, [])).diagnostics).toEqual([
        expect.objectContaining({ errorCode: 'UNVERIFIED_ADDON_FIELDS' }),
      ]);
    },
  );

  it.each(
    ['Unit', 'UnitName', 'EquityUnit'].flatMap((field) =>
      [false, true].flatMap((outer) =>
        ['Requests', 0, false, ''].map((value) => ({ field, outer, value })),
      ),
    ),
  )(
    'keeps credit amounts unknown when their unit conflicts with the enclosing unit %#',
    ({ field, outer, value }) => {
      const invalid = { [field]: value };
      const result = parseTeamAddons(
        response(
          'NORMAL',
          [{ ...credits, Unit: 'Credits', ...(outer ? {} : invalid) }],
          outer ? invalid : {},
        ),
      );
      expect(result.items[0]).toMatchObject({
        totalCredits: null,
        remainingCredits: null,
        remainingPct: null,
        status: 'active',
      });
      expect(result.totalCount).toBe(1);
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([expect.objectContaining({ errorCode: 'UNVERIFIED_ADDON_FIELDS' })]),
      );
    },
  );

  it('preserves a real zero with a valid Credits alias or an omitted unit', () => {
    const result = parseTeamAddons(
      response(
        'NORMAL',
        [
          {
            ...credits,
            Unit: ' Credit ',
            UnitName: null,
            EquityUnit: 'CREDITS',
            CycleSurplusValue: 0,
          },
        ],
        { Unit: 'credits', EquityUnit: null },
      ),
    );
    expect(result.items[0].remainingCredits).toBe('0');
    expect(result.diagnostics).toEqual([]);
  });

  it.each([
    ['CREATING', 'active'],
    ['NORMAL', 'active'],
    ['LIMIT', 'active'],
    ['RELEASE', 'expired'],
    ['STOP', 'expired'],
    ['REFUNDED', 'refunded'],
    ['NEW', 'unknown'],
  ])('status %s maps to %s', (status, expected) => {
    expect(parseTeamAddons(response(status)).items[0].status).toBe(expected);
  });
  it('unique CREDITS and Cycle timestamps', () => {
    const result = parseTeamAddons(
      response('LIMIT', [{ EquityType: 'TOKENS', CycleTotalValue: 12 }, credits], { EndTime: 1 }),
    );
    expect(result.items[0]).toMatchObject({
      addonId: 'pack-1',
      totalCredits: '9007199254740993',
      remainingCredits: '1',
      endAt: new Date(credits.CycleEndTime).toISOString(),
    });
  });
  it.each(
    [[], [{ EquityType: 'TOKENS' }], [credits, credits], [{ ...credits, Unit: 'tokens' }]].map(
      (rights) => ({ rights }),
    ),
  )('missing CREDITS, conflicting rights or invalid units', ({ rights }) => {
    const result = parseTeamAddons(response('NORMAL', rights));
    expect(result.items[0]).toMatchObject({ totalCredits: null, remainingCredits: null });
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });
  it('zero values and all explicit units', () => {
    expect(
      parseTeamAddons(response('NORMAL', [{ ...credits, CycleSurplusValue: 0 }])).items[0]
        .remainingCredits,
    ).toBe('0');
    expect(
      parseTeamAddons(response('NORMAL', [credits], { UnitName: 'tokens' })).items[0].totalCredits,
    ).toBeNull();
  });
  it('business failure, legacy BSS arrays and wrong commodity', () => {
    for (const raw of [
      { ...response(), Success: false },
      { Success: true, Data: [] },
      response('NORMAL', [credits], { ProductCode: 'wrong' }),
    ])
      expect(() => parseTeamAddons(raw)).toThrow();
  });
});
