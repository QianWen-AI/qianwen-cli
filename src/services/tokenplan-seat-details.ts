import type { ApiClient } from '../api/api-client.js';
import { site } from '../site.js';
import type {
  TokenPlanEditionStatus,
  TokenPlanSeatDetail,
  TokenPlanSeatDetails,
} from '../types/tokenplan-subscription.js';
import {
  safeSubscriptionDiagnostic,
  safeSubscriptionError,
  subscriptionProtocolDiagnostic,
} from './subscription-diagnostics.js';
import { BillingQueryContext, protocolError } from './billing-query.js';
import { CliError } from '../utils/errors.js';
import { DecimalAmount } from '../utils/decimal-amount.js';
import { hasConsistentCreditUnits } from '../utils/tokenplan-credit-units.js';
import type {
  ListTokenPlanSeatsParams,
  TokenPlanSeatItem,
  TokenPlanSeatConfig,
  TokenPlanSeatCycle,
  TokenPlanSeatsResult,
  TokenPlanSeatStatusFilter,
} from '../types/tokenplan-subscription.js';
import type { SubscriptionDiagnostic } from '../types/subscription.js';
import {
  subscriptionDecimal,
  subscriptionInteger,
  subscriptionObject,
  subscriptionTimestamp,
} from './tokenplan-service.js';

const API = 'GetSubscriptionDetail';
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const SEAT_API = 'GetSubscriptionSeatDetails';
const SPEC_TYPES = new Set(['standard', 'pro', 'max']);
const STATUSES = new Set(['CREATING', 'NORMAL', 'LIMIT', 'RELEASE', 'STOP', 'REFUNDED']);
const HISTORICAL_STATUSES = new Set(['RELEASE', 'STOP', 'REFUNDED']);
const SEAT_STATUS_FILTERS: Record<Exclude<TokenPlanSeatStatusFilter, 'all'>, readonly string[]> = {
  active: ['CREATING', 'NORMAL', 'LIMIT'],
  expired: ['RELEASE', 'STOP'],
  refunded: ['REFUNDED'],
};

function withFieldCompleteness(details: TokenPlanSeatDetails): TokenPlanSeatDetails {
  const missingFields = details.items.some(
    (item) =>
      item.specType === null ||
      item.status === null ||
      item.assignment === 'unknown' ||
      item.totalValue === null ||
      item.surplusValue === null,
  );
  return {
    ...details,
    completeness:
      details.collectionCompleteness !== 'complete'
        ? details.collectionCompleteness
        : missingFields || details.diagnostics.length > 0
          ? 'partial'
          : 'complete',
  };
}

/** Only a fully matched, uniformly assigned group can resolve a missing per-seat assignment. */
export function resolveTokenPlanSeatAssignments(
  details: TokenPlanSeatDetails | undefined,
  team: TokenPlanEditionStatus,
): TokenPlanSeatDetails | undefined {
  if (!details) return undefined;
  const groups = team.seatSummary?.groups ?? [];
  const total = subscriptionInteger(team.seatSummary?.total?.seats);
  const specs = groups.map((group) => group.specType.toLowerCase());
  const comparable =
    team.status === 'active' &&
    details.collectionCompleteness === 'complete' &&
    !team.diagnostics.some((d) =>
      ['GetSeatSubscriptionSummary', 'GetSubscriptionSummary'].includes(d.api),
    ) &&
    details.items.every((item) => item.status !== null);
  const validGroups =
    new Set(specs).size === groups.length &&
    groups.every(
      (group, index) => SPEC_TYPES.has(specs[index]) && subscriptionInteger(group.seats) !== null,
    );
  const knownSpecs = details.items.every((item) => item.specType !== null);
  const groupsMatch =
    groups.reduce((sum, group) => sum + group.seats!, 0) === details.items.length &&
    groups.every(
      (group, index) =>
        details.items.filter((item) => item.specType === specs[index]).length === group.seats,
    );
  if (
    comparable &&
    ((total !== null && total !== details.items.length) ||
      (validGroups && groups.length > 0 && knownSpecs && !groupsMatch))
  ) {
    return withFieldCompleteness({
      ...details,
      diagnostics: [
        ...details.diagnostics.filter((d) => d.errorCode !== 'SeatSummaryMismatch'),
        subscriptionProtocolDiagnostic(
          API,
          'SeatSummaryMismatch',
          'Seat details do not match the seat summary. Please try again later.',
        ),
      ],
    });
  }
  const verified =
    comparable &&
    total !== null &&
    total === details.items.length &&
    validGroups &&
    knownSpecs &&
    groupsMatch &&
    groups.every(
      (group) => subscriptionInteger(group.assigned) !== null && group.assigned! <= group.seats!,
    );
  if (!verified) return details;

  const items = details.items.map((item) => ({ ...item }));
  const diagnostics = [...details.diagnostics];
  for (const [index, group] of groups.entries()) {
    const matching = items.filter((item) => item.specType === specs[index]);
    const assigned = matching.filter((item) => item.assignment === 'assigned').length;
    const unassigned = matching.filter((item) => item.assignment === 'unassigned').length;
    if (assigned > group.assigned! || unassigned > group.seats! - group.assigned!) {
      if (!diagnostics.some((d) => d.errorCode === 'AssignmentConflict')) {
        diagnostics.push(
          subscriptionProtocolDiagnostic(
            API,
            'AssignmentConflict',
            'Seat assignments disagree with the current seat summary.',
          ),
        );
      }
      continue;
    }
    const assignment =
      group.assigned === 0 ? 'unassigned' : group.assigned === group.seats ? 'assigned' : null;
    if (assignment) {
      for (const item of matching) if (item.assignment === 'unknown') item.assignment = assignment;
    }
  }
  return withFieldCompleteness({ ...details, items, diagnostics });
}

function nonempty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function seatCredits(value: unknown): string | null {
  if (typeof value !== 'number') return subscriptionDecimal(value);
  // Preserve exact strings; numeric Credits use the existing bounded API decimal parser.
  if (value === 0) return '0';
  try {
    return DecimalAmount.fromApi(value).toCanonicalString();
  } catch {
    return null;
  }
}

function exceeds(remaining: string, total: string): boolean {
  const [ri = '0', rf = ''] = remaining.split('.');
  const [ti = '0', tf = ''] = total.split('.');
  if (ri.length !== ti.length) return ri.length > ti.length;
  if (ri !== ti) return ri > ti;
  const precision = Math.max(rf.length, tf.length);
  return rf.padEnd(precision, '0') > tf.padEnd(precision, '0');
}

interface CanonicalSeat {
  source: Record<string, unknown>;
  detail: TokenPlanSeatDetail;
  equity: Record<string, unknown> | null;
  legacy?: Record<string, unknown>;
}

function diagnostic(api: string, code: string): SubscriptionDiagnostic {
  const messages: Record<string, string> = {
    EquityListEmpty: 'Seat Credits entitlement is unavailable.',
    IncompleteFields: 'Seat type, status or assignment could not be verified.',
    IncompleteCredits: 'Seat Credits amounts could not be verified.',
    MemberNameUnavailable: 'Some member display names are unavailable; member IDs are shown.',
    LegacySeatConflict: 'Seat details disagree with the compatibility response.',
    MissingLegacySeat: 'Some compatibility seat details are unavailable.',
    ConfigParseFailed: 'Seat subscription configuration could not be read.',
    SeatTimeUnavailable: 'Some seat validity times could not be verified.',
  };
  return subscriptionProtocolDiagnostic(
    api,
    code,
    messages[code] ?? 'Seat information could not be verified.',
  );
}

function addDiagnostic(list: SubscriptionDiagnostic[], api: string, code: string): void {
  if (!list.some((item) => item.api === api && item.errorCode === code)) {
    list.push(diagnostic(api, code));
  }
}

/** Shared Credits and assignment parser for the seats list and both status commands. */
function parseSeat(entry: Record<string, unknown>): CanonicalSeat {
  const equities = Array.isArray(entry.EquityList)
    ? entry.EquityList.map(subscriptionObject).filter((item) => item !== null)
    : [];
  const credits = equities.filter(
    (item) =>
      item.EquityType === 'CREDITS' ||
      (item.EquityType === undefined && item.EquityCode === 'CREDITS'),
  );
  const candidate = credits.length === 1 ? credits[0] : null;
  const equity = candidate && hasConsistentCreditUnits(candidate, entry) ? candidate : null;
  // Cycle values never borrow the lifetime amount or the seat validity interval.
  const totalValue = seatCredits(equity?.CycleTotalValue);
  let surplusValue = seatCredits(equity?.CycleSurplusValue);
  if (totalValue !== null && surplusValue !== null && exceeds(surplusValue, totalValue))
    surplusValue = null;
  const spec = nonempty(entry.SpecType)?.toLowerCase() ?? null;
  const status = nonempty(entry.Status)?.toUpperCase() ?? null;
  const assigned = nonempty(entry.AssignedStatus)?.toUpperCase();
  return {
    source: entry,
    equity,
    detail: {
      instanceCode: nonempty(entry.InstanceCode)!,
      specType: spec && SPEC_TYPES.has(spec) ? spec : null,
      // Unknown future statuses remain visible in the list and status collector.
      status: status && STATUSES.has(status) ? status : null,
      assignment:
        assigned === 'ASSIGNED' ? 'assigned' : assigned === 'UNASSIGNED' ? 'unassigned' : 'unknown',
      totalValue,
      surplusValue,
    },
  };
}

function seatFailure(code = 'TOKENPLAN_SEATS_UNAVAILABLE'): CliError {
  return new CliError({
    code,
    message: 'Token Plan seats could not be loaded. Try again later.',
    exitCode: 1,
  });
}

async function requestSeatsPage(
  api: ApiClient,
  ctx: BillingQueryContext,
  page: number,
  size: number,
  seatType?: string,
  statusList?: readonly string[],
): Promise<Record<string, unknown>> {
  const raw = subscriptionObject(
    await ctx.run((signal) =>
      api.callFlatApi<unknown>({
        product: 'ModelStudio',
        action: SEAT_API,
        signal,
        params: {
          PageNo: page,
          PageSize: size,
          ...(seatType ? { SeatType: seatType } : {}),
          ...(statusList ? { StatusListStr: JSON.stringify(statusList) } : {}),
          SortType: 'GMT_MODIFIED_DESC',
          Locale: 'zh-CN',
        },
      }),
    ),
  );
  if (!raw || raw.Success !== true || (raw.Code !== undefined && raw.Code !== 'Success'))
    throw seatFailure();
  const inner = subscriptionObject(raw.Data);
  if (!inner || !Array.isArray(inner.Items))
    throw protocolError('Seat response does not contain an Items array.');
  return inner;
}

function addSeats(
  items: CanonicalSeat[],
  list: unknown[],
  ctx: BillingQueryContext,
  seatType?: string,
  statusList?: readonly string[],
): void {
  ctx.consumeRecords(list.length);
  const codes = new Set(items.map((item) => item.detail.instanceCode));
  const seatIds = new Set(
    items.map((item) => nonempty(item.source.SeatId)).filter((value) => value !== null),
  );
  for (const value of list) {
    const entry = subscriptionObject(value);
    const code = nonempty(entry?.InstanceCode);
    const seatId = nonempty(entry?.SeatId);
    if (
      !entry ||
      !code ||
      (entry.ProductCode !== undefined &&
        entry.ProductCode !== site.features.tokenPlanCommodityCodes.teams)
    ) {
      throw protocolError('Seat identity could not be verified.');
    }
    if (seatType && nonempty(entry.SpecType)?.toLowerCase() !== seatType)
      throw protocolError('Seat type filter could not be verified.');
    if (statusList && !statusList.includes(nonempty(entry.Status)?.toUpperCase() ?? ''))
      throw protocolError('Seat status filter could not be verified.');
    if (codes.has(code) || (seatId !== null && seatIds.has(seatId))) {
      throw protocolError('Duplicate or conflicting seat identities were returned.');
    }
    codes.add(code);
    if (seatId) seatIds.add(seatId);
    items.push(parseSeat(entry));
  }
}

function pageTotal(inner: Record<string, unknown>, page: number, size: number): number {
  const total = subscriptionInteger(inner.Total);
  if (total === null) throw protocolError('Seat total could not be verified.');
  if (
    inner.PageNo !== page ||
    inner.PageSize !== size ||
    (inner.Items as unknown[]).length > size
  ) {
    throw protocolError('Seat pagination could not be verified.');
  }
  return total;
}

async function scanSeats(
  api: ApiClient,
  ctx: BillingQueryContext,
  items: CanonicalSeat[],
  seatType?: string,
  state?: { total: number | null },
  statusList?: readonly string[],
): Promise<number> {
  let total: number | null = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const inner = await requestSeatsPage(api, ctx, page, PAGE_SIZE, seatType, statusList);
    const list = inner.Items as unknown[];
    addSeats(items, list, ctx, seatType, statusList);
    const currentTotal = pageTotal(inner, page, PAGE_SIZE);
    if (total !== null && currentTotal !== total) {
      if (state) state.total = null;
      throw protocolError('Seat total changed during collection.');
    }
    total = currentTotal;
    if (state) state.total = total;
    if (items.length > total || (items.length < total && list.length < PAGE_SIZE)) {
      throw protocolError('Seat collection ended before the declared total.');
    }
    if (items.length === total) return total;
  }
  throw protocolError('Seat collection exceeded the page budget.');
}

/** Fetch only needed compatibility records; never zip pages or join by SeatId. */
async function enrichLegacy(
  api: ApiClient,
  ctx: BillingQueryContext,
  seats: CanonicalSeat[],
  diagnostics: SubscriptionDiagnostic[],
): Promise<void> {
  const targets = new Map(seats.map((seat) => [seat.detail.instanceCode, seat]));
  if (!targets.size) return;
  const seen = new Set<string>();
  let total: number | null = null;
  let fetched = 0;
  try {
    for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo++) {
      const raw = subscriptionObject(
        await ctx.run((signal) =>
          api.callFlatApi<unknown>({
            product: 'BssOpenAPI-V3',
            action: API,
            signal,
            params: {
              productCode: site.features.tokenPlanCommodityCodes.teams,
              pageNo,
              pageSize: PAGE_SIZE,
            },
          }),
        ),
      );
      if (
        !raw ||
        raw.Success === false ||
        (raw.Code !== undefined && !['Success', 'SUCCESS', '200'].includes(String(raw.Code)))
      )
        throw seatFailure();
      const inner = subscriptionObject(raw.Data);
      const list = Array.isArray(raw.Data) ? raw.Data : inner?.SubscriptionList;
      if (!Array.isArray(list))
        throw protocolError('Legacy seat compatibility response is invalid.');
      ctx.consumeRecords(list.length);
      const currentTotal = subscriptionInteger(inner?.TotalCount ?? raw.TotalCount);
      if (
        currentTotal === null ||
        (total !== null && total !== currentTotal) ||
        list.length > PAGE_SIZE
      )
        throw protocolError('Legacy seat pagination is invalid.');
      total = currentTotal;
      if (
        [raw, ...(inner ? [inner] : [])].some(
          (meta) =>
            ['CurrentPage', 'PageNo'].some(
              (key) => meta[key] !== undefined && meta[key] !== pageNo,
            ) ||
            (meta.PageSize !== undefined && meta.PageSize !== PAGE_SIZE),
        )
      )
        throw protocolError('Legacy seat page identity is invalid.');
      for (const value of list) {
        const entry = subscriptionObject(value);
        const code = nonempty(entry?.InstanceCode);
        if (
          !entry ||
          !code ||
          seen.has(code) ||
          (entry.ProductCode !== undefined &&
            entry.ProductCode !== site.features.tokenPlanCommodityCodes.teams)
        )
          throw protocolError('Legacy seat identity is invalid.');
        seen.add(code);
        fetched += 1;
        const seat = targets.get(code);
        if (!seat) continue;
        seat.legacy = entry;
        for (const key of [
          'SpecType',
          'Status',
          'Config',
          'PayMode',
          'ProductType',
          'Assignable',
        ]) {
          if (
            seat.source[key] !== undefined &&
            entry[key] !== undefined &&
            seat.source[key] !== entry[key]
          ) {
            addDiagnostic(diagnostics, API, 'LegacySeatConflict');
          }
        }
        const newMember = nonempty(seat.source.AccountId);
        const oldMember = nonempty(entry.MemberId);
        if (newMember && oldMember && newMember !== oldMember)
          addDiagnostic(diagnostics, API, 'LegacySeatConflict');
        if (
          (seat.detail.assignment === 'unassigned' && oldMember) ||
          (seat.detail.assignment === 'assigned' && entry.MemberId === '')
        )
          addDiagnostic(diagnostics, API, 'LegacySeatConflict');
        const oldCredits = parseSeat(entry).detail;
        if (
          (oldCredits.totalValue !== null &&
            seat.detail.totalValue !== null &&
            oldCredits.totalValue !== seat.detail.totalValue) ||
          (oldCredits.surplusValue !== null &&
            seat.detail.surplusValue !== null &&
            oldCredits.surplusValue !== seat.detail.surplusValue)
        )
          addDiagnostic(diagnostics, API, 'LegacySeatConflict');
        targets.delete(code);
      }
      if (!targets.size) return;
      if (fetched === total) break;
      if (fetched > total || list.length < PAGE_SIZE)
        throw protocolError('Legacy seat collection is incomplete.');
    }
    addDiagnostic(diagnostics, API, 'MissingLegacySeat');
  } catch (error) {
    ctx.throwIfStopped();
    diagnostics.push(safeSubscriptionDiagnostic(API, error));
  }
}

function parseConfig(
  raw: unknown,
  diagnostics: SubscriptionDiagnostic[],
): TokenPlanSeatConfig | null {
  if (raw === null || raw === undefined || (typeof raw === 'string' && !raw.trim())) return null;
  try {
    if (typeof raw !== 'string') throw new Error('Invalid config type');
    let parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'string') parsed = JSON.parse(parsed);
    const obj = subscriptionObject(parsed);
    if (!obj) throw new Error('Invalid config');
    return {
      planType: typeof obj.plan_type === 'string' ? obj.plan_type : null,
      creditValue:
        typeof obj.credit_value === 'number' && Number.isFinite(obj.credit_value)
          ? obj.credit_value
          : null,
      seatNum: subscriptionInteger(obj.seat_num),
      quotaCycle: typeof obj.quota_cycle === 'string' ? obj.quota_cycle : null,
    };
  } catch {
    addDiagnostic(diagnostics, API, 'ConfigParseFailed');
    return null;
  }
}

const STATUS_GROUP: Record<string, string> = {
  CREATING: 'active',
  NORMAL: 'active',
  LIMIT: 'active',
  RELEASE: 'expired',
  STOP: 'expired',
  REFUNDED: 'refunded',
};

const organizationQueries = new WeakMap<BillingQueryContext, Promise<Set<string>>>();

/** Context association must not normalize an invalid calendar day into another window. */
function contextTimestamp(value: unknown): string | null {
  if (typeof value === 'number') return subscriptionTimestamp(value);
  if (typeof value !== 'string') return null;
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59)
    return null;
  const day = new Date(`${match[1]}T00:00:00.000Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== match[1]) return null;
  return subscriptionTimestamp(value);
}

async function seatOrganization(
  api: ApiClient,
  ctx: BillingQueryContext,
  seats: CanonicalSeat[],
): Promise<string> {
  let query = organizationQueries.get(ctx);
  if (!query) {
    query = ctx
      .run((signal) =>
        api.callFlatApi<unknown>({
          product: 'ModelStudio',
          action: 'UacGetAccountDetail',
          signal,
          params: {},
        }),
      )
      .then((value) => {
        const raw = subscriptionObject(value);
        const memberships = subscriptionObject(raw?.Data)?.OrgMemberships;
        if (raw?.Success !== true || !Array.isArray(memberships))
          throw protocolError('Organization membership is unavailable.');
        return new Set(
          memberships
            .map((item) => nonempty(subscriptionObject(item)?.OrgId))
            .filter((id): id is string => id !== null),
        );
      });
    organizationQueries.set(ctx, query);
  }
  const orgIds = await query;
  const rowOrgs = new Set(
    seats.map((seat) => nonempty(seat.source.OrgId)).filter((id): id is string => id !== null),
  );
  const orgId =
    orgIds.size === 1
      ? [...orgIds][0]
      : rowOrgs.size === 1 && orgIds.has([...rowOrgs][0])
        ? [...rowOrgs][0]
        : null;
  if (!orgId || (rowOrgs.size > 0 && (rowOrgs.size !== 1 || !rowOrgs.has(orgId))))
    throw protocolError('A unique seat organization could not be verified.');
  return orgId;
}

/** A matching organization, type and exact lifecycle window can confirm current context. */
async function enrichSubscriptionContext(
  api: ApiClient,
  ctx: BillingQueryContext,
  seats: CanonicalSeat[],
  items: TokenPlanSeatItem[],
  diagnostics: SubscriptionDiagnostic[],
): Promise<void> {
  const candidates = seats.filter(
    (seat) =>
      nonempty(seat.source.OrgId) &&
      STATUS_GROUP[String(seat.source.Status).toUpperCase()] === 'active',
  );
  if (!candidates.length) return;
  try {
    const orgId = await seatOrganization(api, ctx, candidates);
    const raw = subscriptionObject(
      await ctx.run((signal) =>
        api.callFlatApi<unknown>({
          product: 'ModelStudio',
          action: 'QuerySubscription',
          params: { OrgId: orgId, Locale: 'zh-CN' },
          signal,
        }),
      ),
    );
    const data = subscriptionObject(raw?.Data);
    if (raw?.Success !== true || !data || !Array.isArray(data.Items))
      throw protocolError('Organization subscription could not be verified.');
    const start = contextTimestamp(data.SubscriptionStartTime);
    const end = contextTimestamp(data.SubscriptionEndTime);
    if (!start || !end || Date.parse(start) > Date.parse(end))
      throw protocolError('Organization subscription window is unavailable.');
    for (let index = 0; index < seats.length; index++) {
      const seat = seats[index];
      if (
        seat.source.OrgId !== orgId ||
        STATUS_GROUP[String(seat.source.Status).toUpperCase()] !== 'active' ||
        contextTimestamp(seat.source.StartTime) !== start ||
        contextTimestamp(seat.source.EndTime) !== end
      )
        continue;
      const matched = data.Items.map(subscriptionObject).filter(
        (row) => nonempty(row?.SeatType)?.toLowerCase() === seat.detail.specType,
      );
      if (matched.length !== 1) continue;
      items[index].subscriptionStartAt = start;
      items[index].subscriptionEndAt = end;
      items[index].remainingDays = Math.max(
        0,
        Math.ceil((Date.parse(end) - Date.now()) / 86_400_000),
      );
      // QuerySubscription's verified DTO has no ID, tier or status. Keep those unknown.
    }
  } catch (error) {
    ctx.throwIfStopped();
    diagnostics.push(safeSubscriptionDiagnostic('QuerySubscription', error));
  }
}

/** Legacy fields keep their existing labels; new machine fields are independent. */
function projectSeat(
  seat: CanonicalSeat,
  diagnostics: SubscriptionDiagnostic[],
): TokenPlanSeatItem {
  const { source, legacy, detail, equity } = seat;
  const compatible = { ...legacy, ...source };
  let seatStartAt = contextTimestamp(source.StartTime);
  let seatEndAt = contextTimestamp(source.EndTime);
  const reversedWindow =
    seatStartAt !== null && seatEndAt !== null && Date.parse(seatStartAt) > Date.parse(seatEndAt);
  if (
    (source.StartTime != null && seatStartAt === null) ||
    (source.EndTime != null && seatEndAt === null) ||
    reversedWindow
  )
    addDiagnostic(diagnostics, SEAT_API, 'SeatTimeUnavailable');
  if (reversedWindow) {
    seatStartAt = null;
    seatEndAt = null;
  }
  const memberId =
    detail.assignment === 'unassigned'
      ? ''
      : (nonempty(source.AccountId) ?? nonempty(legacy?.MemberId) ?? '');
  const cycle: TokenPlanSeatCycle | null = equity
    ? {
        startTime: subscriptionTimestamp(equity.CycleStartTime),
        endTime: subscriptionTimestamp(equity.CycleEndTime),
        totalValue: detail.totalValue,
        surplusValue: detail.surplusValue,
        unit: 'Credits',
      }
    : null;
  const historical = HISTORICAL_STATUSES.has(nonempty(source.Status)?.toUpperCase() ?? '');
  const equitiesAbsent =
    source.EquityList === null ||
    source.EquityList === undefined ||
    (Array.isArray(source.EquityList) && source.EquityList.length === 0);
  const assignmentAbsent =
    source.AssignedStatus === null ||
    source.AssignedStatus === undefined ||
    (typeof source.AssignedStatus === 'string' && !source.AssignedStatus.trim());
  // Ended seats return a Credits marker without a current cycle; supplied amounts remain strict.
  const historicalCreditsAbsent =
    (historical && equitiesAbsent) ||
    (['REFUNDED', 'RELEASE'].includes(nonempty(source.Status)?.toUpperCase() ?? '') &&
      equity !== null &&
      !Object.hasOwn(equity, 'CycleTotalValue') &&
      !Object.hasOwn(equity, 'CycleSurplusValue'));
  // Historical seats may have no current entitlement or allocation; malformed supplied fields remain diagnostic.
  if (!equity && !(historical && equitiesAbsent))
    addDiagnostic(diagnostics, SEAT_API, 'EquityListEmpty');
  if (
    detail.specType === null ||
    detail.status === null ||
    (detail.assignment === 'unknown' && !(historical && assignmentAbsent))
  )
    addDiagnostic(diagnostics, SEAT_API, 'IncompleteFields');
  if (!historicalCreditsAbsent && (detail.totalValue === null || detail.surplusValue === null))
    addDiagnostic(diagnostics, SEAT_API, 'IncompleteCredits');
  return {
    instanceCode: detail.instanceCode,
    specType: nonempty(source.SpecType) ?? '',
    status: nonempty(source.Status) ?? '',
    memberId,
    assignable: typeof compatible.Assignable === 'boolean' ? compatible.Assignable : null,
    assignment:
      detail.assignment === 'assigned'
        ? 'Assigned'
        : detail.assignment === 'unassigned'
          ? 'Unassigned'
          : 'Unknown',
    payMode: nonempty(compatible.PayMode) ?? '',
    productType: nonempty(compatible.ProductType) ?? '',
    cycle,
    config: parseConfig(compatible.Config, diagnostics),
    subscriptionId: null,
    commodityCode: nonempty(source.ProductCode) ?? nonempty(legacy?.ProductCode),
    edition: 'team',
    subscriptionTier: null,
    subscriptionStatus: null,
    subscriptionStartAt: null,
    subscriptionEndAt: null,
    remainingDays: null,
    seatId: nonempty(source.SeatId),
    seatStartAt,
    seatEndAt,
    seatType: detail.specType,
    seatStatus: STATUS_GROUP[nonempty(source.Status)?.toUpperCase() ?? ''] ?? null,
    assignmentStatus: detail.assignment,
    memberDisplayName: detail.assignment === 'unassigned' ? null : nonempty(source.AccountName),
    totalCredits: detail.totalValue,
    remainingCredits: detail.surplusValue,
  };
}

async function enrichMemberNames(
  api: ApiClient,
  ctx: BillingQueryContext,
  seats: CanonicalSeat[],
  items: TokenPlanSeatItem[],
  diagnostics: SubscriptionDiagnostic[],
): Promise<void> {
  const pending = new Set(
    items.filter((item) => item.memberId && !item.memberDisplayName).map((item) => item.memberId),
  );
  if (!pending.size) return;
  try {
    if (!ctx.reserveNameRequest()) throw protocolError('Member name query budget exceeded.');
    const orgId = await seatOrganization(api, ctx, seats);
    let total: number | null = null;
    const seen = new Set<string>();
    for (let pageNum = 1; pageNum <= 100 && pending.size; pageNum++) {
      if (!ctx.reserveNameRequest()) throw protocolError('Member name query budget exceeded.');
      const members = subscriptionObject(
        await ctx.run((signal) =>
          api.callFlatApi<unknown>({
            product: 'ModelStudio',
            action: 'UacListOrgMembersWithSeat',
            signal,
            params: { OrgId: orgId, PageNum: pageNum, PageSize: 100, Locale: 'zh-CN' },
          }),
        ),
      );
      if (
        !members ||
        members.Success !== true ||
        !Array.isArray(members.Data) ||
        members.PageNo !== pageNum
      )
        throw protocolError('Member response could not be verified.');
      const currentTotal = subscriptionInteger(members.Total);
      if (
        currentTotal === null ||
        (total !== null && total !== currentTotal) ||
        members.Data.length > 100
      )
        throw protocolError('Member pagination could not be verified.');
      total = currentTotal;
      ctx.consumeRecords(members.Data.length);
      for (const value of members.Data) {
        const member = subscriptionObject(value);
        const id = nonempty(member?.AccountId);
        if (
          !member ||
          !id ||
          seen.has(id) ||
          (member.OrgId !== undefined && member.OrgId !== orgId)
        )
          throw protocolError('Member identity could not be verified.');
        seen.add(id);
        const name = nonempty(member.AccountName);
        if (pending.has(id) && name) {
          for (const item of items)
            if (item.memberId === id && !item.memberDisplayName) item.memberDisplayName = name;
          pending.delete(id);
        }
      }
      if (seen.size >= total || members.Data.length < 100) break;
    }
    if (pending.size)
      addDiagnostic(diagnostics, 'UacListOrgMembersWithSeat', 'MemberNameUnavailable');
  } catch (error) {
    ctx.throwIfStopped();
    diagnostics.push(safeSubscriptionDiagnostic('UacListOrgMembersWithSeat', error));
  }
}

/** Complete candidate scans are required only for assignment/member filtering. */
export async function loadTokenPlanSeats(
  api: ApiClient,
  params: ListTokenPlanSeatsParams = {},
): Promise<TokenPlanSeatsResult> {
  const status = params.status ?? 'all';
  if (status !== 'all' && !Object.hasOwn(SEAT_STATUS_FILTERS, status))
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: '--status must be one of: active, expired, refunded, all',
      exitCode: 4,
    });
  const statusList = status === 'all' ? undefined : SEAT_STATUS_FILTERS[status];
  const ctx = new BillingQueryContext(params.signal);
  const diagnostics: SubscriptionDiagnostic[] = [];
  const seats: CanonicalSeat[] = [];
  const page = Math.max(1, Math.trunc(Number.isFinite(params.page) ? params.page! : 1));
  const size = Math.max(
    1,
    Math.min(100, Math.trunc(Number.isFinite(params.pageSize) ? params.pageSize! : 20)),
  );
  const seatType = params.seatType ?? params.specType;
  try {
    let total: number;
    let current = page;
    let visible: CanonicalSeat[];
    if (params.assignment || params.memberId) {
      await scanSeats(api, ctx, seats, seatType, undefined, statusList);
      const matching = seats.filter((seat) => {
        const assignment = seat.detail.assignment;
        if ((params.assignment || params.memberId) && assignment === 'unknown')
          throw protocolError('Seat assignment filter could not be verified.');
        const member = nonempty(seat.source.AccountId);
        if (params.memberId && !member && assignment !== 'unassigned')
          throw protocolError('Seat member filter could not be verified.');
        return (
          (!params.assignment || assignment === params.assignment) &&
          (!params.memberId || (assignment === 'assigned' && member === params.memberId))
        );
      });
      total = matching.length;
      if (params.clampToLastPage && total > 0) current = Math.min(page, Math.ceil(total / size));
      visible = matching.slice((current - 1) * size, current * size);
    } else {
      const inner = await requestSeatsPage(api, ctx, page, size, seatType, statusList);
      addSeats(seats, inner.Items as unknown[], ctx, seatType, statusList);
      total = pageTotal(inner, page, size);
      let firstPageSeats: CanonicalSeat[] | undefined;
      if (page > 1 && total === 0 && seats.length === 0) {
        // Out-of-range responses may report zero; probe with the same filter before trusting it.
        const first = await requestSeatsPage(api, ctx, 1, size, seatType, statusList);
        total = pageTotal(first, 1, size);
        firstPageSeats = [];
        addSeats(firstPageSeats, first.Items as unknown[], ctx, seatType, statusList);
        if (firstPageSeats.length !== Math.min(size, total))
          throw protocolError('Seat first page does not match the declared total.');
      }
      const expected = Math.max(0, Math.min(size, total - (page - 1) * size));
      if (seats.length !== expected)
        throw protocolError('Seat display page does not match the declared total.');
      if (params.clampToLastPage && total > 0 && page > Math.ceil(total / size)) {
        current = Math.ceil(total / size);
        seats.length = 0;
        if (current === 1 && firstPageSeats) seats.push(...firstPageSeats);
        else {
          const last = await requestSeatsPage(api, ctx, current, size, seatType, statusList);
          if (pageTotal(last, current, size) !== total)
            throw protocolError('Seat total changed during pagination.');
          addSeats(seats, last.Items as unknown[], ctx, seatType, statusList);
        }
        if (seats.length !== total - (current - 1) * size)
          throw protocolError('Seat last page could not be verified.');
      }
      visible = seats;
    }
    await enrichLegacy(api, ctx, visible, diagnostics);
    const items = visible.map((seat) => projectSeat(seat, diagnostics));
    await enrichSubscriptionContext(api, ctx, visible, items, diagnostics);
    await enrichMemberNames(api, ctx, visible, items, diagnostics);
    ctx.throwIfStopped();
    return {
      page: { current, size, total },
      filter: {
        specType: seatType ?? null,
        status,
        ...(params.seatType ? { seatType: params.seatType } : {}),
        ...(params.assignment ? { assignment: params.assignment } : {}),
        ...(params.memberId ? { memberId: params.memberId } : {}),
      },
      items,
      diagnostics,
      pagination: {
        page: current,
        pageSize: size,
        totalCount: total,
        hasMore: current * size < total,
      },
    };
  } catch (error) {
    ctx.throwIfStopped();
    if (
      error instanceof CliError &&
      (error.code === 'PROTOCOL_ERROR' || error.code === 'TOKENPLAN_SEATS_UNAVAILABLE')
    )
      throw error;
    throw safeSubscriptionError(error, 'Token Plan seats could not be loaded. Try again later.');
  } finally {
    ctx.close();
  }
}

/** Status keeps a partial snapshot on failure and hides only confirmed historical seats. */
export async function fetchTokenPlanSeatDetails(
  api: ApiClient,
  parent?: AbortSignal,
): Promise<TokenPlanSeatDetails> {
  const ctx = new BillingQueryContext(parent);
  const seats: CanonicalSeat[] = [];
  const diagnostics: SubscriptionDiagnostic[] = [];
  const state: { total: number | null } = { total: null };
  let covered = false;
  try {
    await scanSeats(api, ctx, seats, undefined, state);
    covered = true;
  } catch (error) {
    diagnostics.push(safeSubscriptionDiagnostic(SEAT_API, error));
  } finally {
    ctx.close();
  }
  const current = seats.filter(
    (seat) => !HISTORICAL_STATUSES.has(nonempty(seat.source.Status)?.toUpperCase() ?? ''),
  );
  const items = current.map((seat) => seat.detail);
  const collectionCompleteness = covered ? 'complete' : seats.length ? 'partial' : 'unknown';
  if (items.some((item) => item.totalValue === null || item.surplusValue === null)) {
    addDiagnostic(diagnostics, SEAT_API, 'IncompleteCredits');
  }
  return withFieldCompleteness({
    items,
    fetchedCount: seats.length,
    totalCount: state.total,
    historicalCount: seats.length - current.length,
    collectionCompleteness,
    completeness: collectionCompleteness,
    diagnostics,
  });
}
