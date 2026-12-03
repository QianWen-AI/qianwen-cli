import type {
  SeatStatusColor,
  TokenPlanSeatItem,
  TokenPlanSeatsFooter,
  TokenPlanSeatsHeader,
  TokenPlanSeatsResult,
  TokenPlanSeatsRow,
  TokenPlanSeatsSection,
  TokenPlanSeatsViewModel,
} from '../../types/tokenplan-subscription.js';
import { stripVTControlCharacters } from 'node:util';
import { formatAsiaShanghaiDate } from '../../utils/date.js';
import { formatPaginationSummary } from '../pagination.js';
import { formatDiagnosticMessage, NA, PARTIAL_FAILURE_NOTE_TEMPLATE } from './shared.js';

const SEAT_STATUS_GROUP: Record<string, string> = {
  CREATING: 'active',
  NORMAL: 'active',
  LIMIT: 'active',
  RELEASE: 'expired',
  STOP: 'expired',
  REFUNDED: 'refunded',
};

const SEAT_STATUS_LABEL: Record<string, string> = {
  active: 'Active',
  expired: 'Expired',
  refunded: 'Refunded',
};

const SEAT_STATUS_COLOR: Record<string, SeatStatusColor> = {
  active: 'green',
  expired: 'gray',
  refunded: 'orange',
};

/** Build view model for the tokenplan seats command. */
export function buildTokenPlanSeatsViewModel(
  result: TokenPlanSeatsResult,
  format: 'tui' | 'text' | 'json',
): TokenPlanSeatsViewModel {
  const { diagnostics } = result;
  const footnote =
    diagnostics.length > 0 ? PARTIAL_FAILURE_NOTE_TEMPLATE(diagnostics.length) : null;

  const warnings =
    diagnostics.length > 0
      ? diagnostics.map((diagnostic) => `⚠ ${formatDiagnosticMessage(diagnostic)}`)
      : undefined;

  const items: TokenPlanSeatItem[] =
    format === 'json' ? result.items : result.items.map((it) => ({ ...it }));

  let header: TokenPlanSeatsHeader | undefined;
  let rows: TokenPlanSeatsRow[] | undefined;
  let sections: TokenPlanSeatsSection[] | undefined;
  let footer: TokenPlanSeatsFooter | undefined;
  let emptyPlaceholder: string | undefined;

  if (format !== 'json') {
    header = buildHeader(result);
    rows = buildRows(result.items);
    sections = buildSections(result.items, rows);
    footer = buildFooter(result, warnings ?? []);
    if (rows.length === 0) {
      emptyPlaceholder =
        result.page.total > 0 &&
        result.page.current > computeTotalPages(result.page.total, result.page.size)
          ? 'No results to display on the requested page.'
          : 'No seats matched the selected filters.';
    }
  }

  return {
    format,
    page: result.page,
    filter: result.filter,
    items,
    header,
    rows,
    sections,
    footer,
    emptyPlaceholder,
    warnings,
    diagnostics,
    footnote,
  };
}

function buildHeader(result: TokenPlanSeatsResult): TokenPlanSeatsHeader {
  const filterLabel = [
    `seat-type=${result.filter.specType ?? 'all'}`,
    `status=${result.filter.status ?? 'all'}`,
    ...(result.filter.assignment ? [`assignment=${result.filter.assignment}`] : []),
    ...(result.filter.memberId ? [`member-id=${safe(result.filter.memberId)}`] : []),
  ].join(' · ');
  return {
    total: String(result.page.total),
    filter: filterLabel,
  };
}

function buildRows(items: TokenPlanSeatItem[]): TokenPlanSeatsRow[] {
  return items.map((it) => {
    const group = SEAT_STATUS_GROUP[(it.status ?? '').toUpperCase()];
    return {
      instanceCode: safe(it.instanceCode || NA),
      seatId: safe(it.seatId || NA),
      specType: it.specType ? capitalizeFirst(it.specType) : NA,
      status: (group ? SEAT_STATUS_LABEL[group] : null) ?? safe(it.status || NA),
      statusColor: (group ? SEAT_STATUS_COLOR[group] : null) ?? 'gray',
      memberIdMasked: safe(it.memberDisplayName ?? (it.memberId ? maskMemberId(it.memberId) : NA)),
      memberId: safe(it.memberId || NA),
      seatStartAt: contextDate(it.seatStartAt),
      seatEndAt: contextDate(it.seatEndAt),
      totalValue: formatAmount(
        it.totalCredits === undefined ? (it.cycle?.totalValue ?? null) : it.totalCredits,
      ),
      surplusValue: formatAmount(
        it.remainingCredits === undefined ? (it.cycle?.surplusValue ?? null) : it.remainingCredits,
      ),
      assignment: safe(it.assignment),
    };
  });
}

function buildSections(
  items: TokenPlanSeatItem[],
  rows: TokenPlanSeatsRow[],
): TokenPlanSeatsSection[] {
  const sections: TokenPlanSeatsSection[] = [];
  let previousKey: string | undefined;
  items.forEach((item, index) => {
    const context = [
      item.subscriptionId ?? null,
      item.commodityCode ?? null,
      item.edition ?? null,
      item.subscriptionTier ?? null,
      item.subscriptionStatus ?? null,
      item.subscriptionStartAt ?? null,
      item.subscriptionEndAt ?? null,
      item.remainingDays ?? null,
    ];
    const key = JSON.stringify(context);
    // Only adjacent rows with identical context share a summary; preserve server ordering.
    if (key !== previousKey) {
      sections.push({
        fields: [
          { label: 'Subscription ID', value: safe(item.subscriptionId ?? NA) },
          { label: 'Commodity', value: safe(item.commodityCode ?? NA) },
          { label: 'Edition', value: safe(item.edition ?? NA) },
          { label: 'Subscription Tier', value: safe(item.subscriptionTier ?? NA) },
          { label: 'Subscription Status', value: safe(item.subscriptionStatus ?? NA) },
          { label: 'Subscription Start At', value: contextDate(item.subscriptionStartAt) },
          { label: 'Subscription End At', value: contextDate(item.subscriptionEndAt) },
          {
            label: 'Remaining Days',
            value: item.remainingDays == null ? NA : String(item.remainingDays),
          },
        ].filter((field) => field.value !== NA),
        rows: [],
      });
      previousKey = key;
    }
    sections[sections.length - 1].rows.push(rows[index]);
  });
  return sections;
}

function contextDate(value: string | null | undefined): string {
  return value && Number.isFinite(Date.parse(value))
    ? formatAsiaShanghaiDate(value, 'datetime')
    : NA;
}

function buildFooter(result: TokenPlanSeatsResult, warnings: string[]): TokenPlanSeatsFooter {
  return {
    pagination: formatPaginationSummary({
      page: result.page.current,
      pageSize: result.page.size,
      totalCount: result.page.total,
      itemCount: result.items.length,
    }),
    total: `Total: ${result.page.total}`,
    warnings,
  };
}

function computeTotalPages(total: number, size: number): number {
  if (size <= 0) return 1;
  if (total <= 0) return 1;
  return Math.max(1, Math.ceil(total / size));
}

// ────────────────────────────────────────────────────────────────────
// Formatting helpers
// ────────────────────────────────────────────────────────────────────

/** Mask a memberId to first 8 + last 4 chars. Short values are returned verbatim. */
export function maskMemberId(value: string): string {
  if (!value) return '';
  if (value.length <= 12) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

function safe(value: string): string {
  return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
}

function formatAmount(value: string | null): string {
  if (value === null) return NA;
  if (!value) return NA;
  const trimmed = value.trim();
  if (!trimmed) return NA;
  if (trimmed === '0') return '0';
  const negative = trimmed.startsWith('-');
  const body = negative ? trimmed.slice(1) : trimmed;
  const parts = body.split('.');
  const intPart = parts[0] ?? '0';
  const decPart = parts[1];
  const formatted = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const head = decPart ? `${formatted}.${decPart}` : formatted;
  return negative ? `-${head}` : head;
}

function capitalizeFirst(str: string): string {
  if (!str) return str;
  return str.charAt(0).toUpperCase() + str.slice(1);
}
