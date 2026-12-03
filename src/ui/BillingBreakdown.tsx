import React from 'react';
import { Box, Text } from 'ink';
import { Section } from './Section.js';
import { Table } from './Table.js';
import { renderWithInk } from './render.js';
import type { BillingBreakdownViewModel } from '../view-models/billing/index.js';
import type { ViewContext } from '../view-models/billing/shared.js';
import type { ConsumeBreakdownByPeriods } from '../types/billing-extra.js';
import { formatMoney } from '../view-models/billing/shared.js';
import { renderCollectedTable, renderPaginatedTable, tablePageLines } from './paginated-table.js';

export interface BillingBreakdownInkProps {
  vm: BillingBreakdownViewModel;
}

export function BillingBreakdownInk({ vm }: BillingBreakdownInkProps) {
  const data = vm.rows.map((r) => ({
    label: r.cells.label,
    amount: r.cells.amount,
  }));

  const columns = vm.columns.map((c) => ({
    key: c.key as string,
    header: c.header,
  }));

  const groupByHeader = vm.columns[0]?.header ?? '';
  const subtitle = `${groupByHeader} \u00B7 ${vm.period} \u00B7 ${vm.chargeType}`;

  return (
    <Section title="Consumption Breakdown" subtitle={subtitle}>
      <Box flexDirection="column">
        {data.length > 0 ? (
          <Table columns={columns} data={data} paddingLeft={0} />
        ) : (
          <Text>No data.</Text>
        )}
        <Text>TOTAL: {vm.total.display}</Text>
        {vm.truncationNotice && <Text>{vm.truncationNotice}</Text>}
      </Box>
    </Section>
  );
}

export async function renderBillingBreakdownInk(vm: BillingBreakdownViewModel): Promise<void> {
  if (
    await renderCollectedTable(
      'Consumption Breakdown',
      vm.columns.map((column) => column.header),
      vm.rows.map((row) => [row.cells.label, row.cells.amount]),
      [`${vm.columns[0]?.header ?? ''} · ${vm.period} · ${vm.chargeType}`],
      [],
      undefined,
      {
        totals: [`TOTAL: ${vm.total.display}`],
        notes: vm.truncationNotice ? [vm.truncationNotice] : [],
      },
    )
  )
    return;
  await renderWithInk(<BillingBreakdownInk vm={vm} />);
}

export async function renderBillingBreakdownByPeriodsInk(
  data: ConsumeBreakdownByPeriods,
  ctx: ViewContext,
): Promise<void> {
  const { slices, groupBy } = data;
  const groupHeader = groupBy === 'api-key' ? 'API Key' : 'Model';

  const columns = [
    { key: 'label', header: groupHeader },
    { key: 'amount', header: 'Amount' },
  ];

  // Each page = one period slice; perPage = max rows across slices
  const maxRows = Math.max(1, ...slices.map((s) => s.rows.length));
  const totalItems = slices.length * maxRows;

  const buildPageRows = (page: number): string[][] => {
    const slice = slices[page - 1];
    if (!slice) return [];
    const rows = slice.rows.map((r) => [
      r.groupLabel || r.groupKey || '',
      formatMoney(r.amount, ctx),
    ]);
    return rows;
  };

  const title = 'Consumption Breakdown';
  const granLabel = data.granularity === 'month' ? 'Monthly' : 'Daily';
  const subtitle = `${groupHeader} \u00b7 ${data.dateRange.from} \u2192 ${data.dateRange.to} \u00b7 ${granLabel}`;
  const pageLabels = slices.map((s) => s.period);

  const headers = columns.map((column) => column.header);
  const tablePage = (page: number) => ({
    rows: buildPageRows(page),
    before: [subtitle, slices[page - 1]?.period ?? ''],
    totals: slices[page - 1] ? [`TOTAL: ${formatMoney(slices[page - 1].totalAmount, ctx)}`] : [],
  });
  if (
    slices.length > 1 &&
    (await renderPaginatedTable({
      title,
      headers,
      total: totalItems,
      pageSize: maxRows,
      page: 1,
      initial: tablePage(1),
      loadPage: async (page) => tablePage(page),
      pageLabels,
    }))
  )
    return;
  const width = Math.max(1, (process.stdout.columns || 80) - 4);
  await renderWithInk(
    <Section title={title} subtitle={subtitle}>
      <Box flexDirection="column">
        {slices.map((slice, index) => (
          <Box key={slice.period} flexDirection="column" marginBottom={1}>
            <Text>{slice.period}</Text>
            {tablePageLines(headers, buildPageRows(index + 1), width).map((line, row) => (
              <Text key={row}>{line}</Text>
            ))}
            <Text>TOTAL: {formatMoney(slice.totalAmount, ctx)}</Text>
          </Box>
        ))}
        {!slices.length && <Text>No data.</Text>}
      </Box>
    </Section>,
  );
}
