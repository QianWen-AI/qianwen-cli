import React from 'react';
import { SHANGHAI_TIME_NOTE } from '../utils/date.js';
import { Box, Text } from 'ink';
import { renderWithInk } from './render.js';
import { theme } from './theme.js';
import { useTerminalSize } from './useTerminalSize.js';
import type { SeatStatusColor, TokenPlanSeatsViewModel } from '../types/tokenplan-subscription.js';
import { renderPaginatedTable } from './paginated-table.js';
import { visibleWidth, wrapText } from './textWrap.js';
import {
  commercialTableLayout,
  commercialOutputLines,
  commercialFooterLines,
  commercialNoteLines,
  COMMERCIAL_MIN_WIDTHS,
} from './commercialOutput.js';

export interface SubscriptionTokenPlanSeatsInkProps {
  vm: TokenPlanSeatsViewModel;
}

export const TOKEN_PLAN_SEAT_COLUMNS = [
  // The frontend displays InstanceCode as Seat ID; backend SeatId stays in JSON only.
  { key: 'instanceCode', header: 'SEAT ID' },
  { key: 'specType', header: 'SEAT TYPE' },
  { key: 'status', header: 'SEAT STATUS' },
  { key: 'assignment', header: 'ASSIGNMENT' },
  { key: 'memberIdMasked', header: 'MEMBER' },
  { key: 'memberId', header: 'MEMBER ID' },
  { key: 'totalValue', header: 'TOTAL CREDITS', align: 'right' as const },
  { key: 'surplusValue', header: 'REMAINING CREDITS', align: 'right' as const },
  { key: 'seatStartAt', header: 'SEAT START AT' },
  { key: 'seatEndAt', header: 'SEAT END AT' },
];
const COLUMNS = TOKEN_PLAN_SEAT_COLUMNS;

function seatColumnWidths(rows: NonNullable<TokenPlanSeatsViewModel['rows']>): number[] {
  return COLUMNS.map((column, index) =>
    Math.max(
      COMMERCIAL_MIN_WIDTHS.seats[index],
      ...(column.key !== 'memberIdMasked'
        ? rows.map((row) =>
            visibleWidth(row[column.key as Exclude<keyof typeof row, 'statusColor'>] ?? '—'),
          )
        : []),
    ),
  );
}

function hasVisibleTimes(vm: TokenPlanSeatsViewModel): boolean {
  return (
    (vm.sections ?? []).some((section) =>
      section.fields.some((field) => field.label.endsWith('At')),
    ) ||
    (vm.rows ?? []).some((row) =>
      [row.seatStartAt, row.seatEndAt].some((value) => value !== undefined && value !== '—'),
    )
  );
}

function colorizeStatus(label: string, color: SeatStatusColor): string {
  switch (color) {
    case 'green':
      return theme.success(label);
    case 'orange':
      return theme.warning(label);
    case 'gray':
      return theme.muted(label);
    default:
      return label;
  }
}

function matrix(rows: NonNullable<TokenPlanSeatsViewModel['rows']>, styled: boolean) {
  return rows.map((row) =>
    COLUMNS.map((column) =>
      column.key === 'status' && styled
        ? colorizeStatus(row.status, row.statusColor)
        : (row[column.key as Exclude<keyof typeof row, 'statusColor'>] ?? '—'),
    ),
  );
}

function seatTableLayout(
  rows: NonNullable<TokenPlanSeatsViewModel['rows']>,
  width: number,
  styled = false,
  itemOffset = 0,
) {
  return commercialTableLayout(
    COLUMNS.map((column) => column.header),
    matrix(rows, styled),
    width,
    {
      minWidths: seatColumnWidths(rows),
      itemOffset,
      styled,
    },
  );
}

function isSeatPageNarrow(vm: TokenPlanSeatsViewModel, width: number): boolean {
  return (vm.sections ?? []).some((section) => seatTableLayout(section.rows, width).narrow);
}

export function tokenPlanSeatSectionLines(
  vm: TokenPlanSeatsViewModel,
  width: number,
  styled = false,
): string[] {
  let offset = (vm.page.current - 1) * vm.page.size;
  return (vm.sections ?? []).flatMap((section, index) => {
    const lines = [
      ...(index ? [''] : []),
      ...section.fields.flatMap((field) => wrapText(`${field.label}: ${field.value}`, width)),
      ...seatTableLayout(section.rows, width, styled, offset).lines,
    ];
    offset += section.rows.length;
    return lines;
  });
}

export function tokenPlanSeatsLines(
  vm: TokenPlanSeatsViewModel,
  width: number,
  styled = false,
): string[] {
  const rows = vm.rows ?? [];
  const narrow = isSeatPageNarrow(vm, width);
  const notes = [
    ...(hasVisibleTimes(vm) ? [SHANGHAI_TIME_NOTE] : []),
    ...(narrow
      ? ['Widen the terminal and rerun the command to view this section as a table.']
      : []),
    ...(rows.length ? ['— represents null.'] : []),
    ...(vm.warnings ?? []),
  ];
  return [
    ...commercialOutputLines(
      {
        title: 'TEAM TOKEN PLAN SEATS',
        metadata: vm.header ? [`Total: ${vm.header.total}   Filter: ${vm.header.filter}`] : [],
        headers: [],
        rows: [],
        minWidths: [],
        fields: [],
      },
      width,
      styled,
    ),
    ...(!rows.length
      ? wrapText(vm.emptyPlaceholder ?? 'No seats matched the selected filters.', width)
      : tokenPlanSeatSectionLines(vm, width, styled)),
    ...(vm.footer ? commercialFooterLines(vm.footer.pagination, width, narrow) : []),
    ...(notes.length ? ['', ...commercialNoteLines(notes, width)] : []),
  ];
}

export function SubscriptionTokenPlanSeatsInk({ vm }: SubscriptionTokenPlanSeatsInkProps) {
  const { columns } = useTerminalSize();
  const width = columns;
  return (
    <Box flexDirection="column" width={width}>
      {tokenPlanSeatsLines(vm, width, true).map((line, index) => (
        <Text key={index} wrap="truncate-end">
          {line || ' '}
        </Text>
      ))}
    </Box>
  );
}

export async function renderSubscriptionTokenPlanSeatsInk(
  vm: TokenPlanSeatsViewModel,
  navigation?: {
    loadPage: (page: number) => Promise<TokenPlanSeatsViewModel>;
    signal: AbortSignal;
    onInterrupt: () => void;
  },
): Promise<void> {
  const tablePage = (value: TokenPlanSeatsViewModel) => ({
    rows: matrix(value.rows ?? [], true),
    pagination: { page: value.page.current, pageSize: value.page.size, total: value.page.total },
    before: value.header ? [`Total: ${value.header.total}   Filter: ${value.header.filter}`] : [],
    notes: [
      ...(value.rows?.length ? ['— represents null.'] : []),
      ...(value.warnings ?? []),
      ...(hasVisibleTimes(value) ? [SHANGHAI_TIME_NOTE] : []),
    ],
    renderLines: (width: number) =>
      value.rows?.length
        ? tokenPlanSeatSectionLines(value, width, true)
        : wrapText(value.emptyPlaceholder ?? 'No seats matched the selected filters.', width),
    isNarrow: (width: number) => isSeatPageNarrow(value, width),
  });
  if (
    navigation &&
    (await renderPaginatedTable({
      title: 'TEAM TOKEN PLAN SEATS',
      headers: COLUMNS.map((column) => column.header),
      total: vm.page.total,
      pageSize: vm.page.size,
      page: vm.page.current,
      summaryFooter: true,
      minWidths: COMMERCIAL_MIN_WIDTHS.seats,
      initial: tablePage(vm),
      loadPage: async (page) => tablePage(await navigation.loadPage(page)),
      signal: navigation.signal,
      onInterrupt: navigation.onInterrupt,
    }))
  )
    return;
  await renderWithInk(<SubscriptionTokenPlanSeatsInk vm={vm} />);
}
