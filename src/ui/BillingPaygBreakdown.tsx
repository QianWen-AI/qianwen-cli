import React from 'react';
import type { BillingPaygBreakdownViewModel } from '../view-models/billing/payg-breakdown.js';
import { CommercialOutput } from './CommercialDisplay.js';
import { billingPaygSpec } from './billingCommercial.js';
import { renderWithInk } from './render.js';
import { renderPaginatedTable } from './paginated-table.js';
import { commercialHeading, commercialTableLayout } from './commercialOutput.js';

export function BillingPaygBreakdown({
  vm,
  width,
}: {
  vm: BillingPaygBreakdownViewModel;
  width: number;
}) {
  return <CommercialOutput spec={billingPaygSpec(vm)} width={width} />;
}

export async function renderBillingPaygBreakdown(
  vm: BillingPaygBreakdownViewModel,
  navigation?: {
    loadPage: (page: number) => Promise<BillingPaygBreakdownViewModel>;
    signal: AbortSignal;
    onInterrupt: () => void;
  },
): Promise<void> {
  const tablePage = (value: BillingPaygBreakdownViewModel) => {
    const spec = billingPaygSpec(value);
    return {
      rows: spec.rows,
      before: [spec.metadata!.join('    '), ...(spec.before ?? [])],
      after: spec.after,
      notes: spec.notes,
      emptyMessage: spec.emptyMessage,
      renderLines: spec.bodyTitle
        ? (width: number) => [
            ...commercialHeading(spec.bodyTitle!, width, '-', true),
            ...commercialTableLayout(spec.headers, spec.rows, width, {
              minWidths: spec.minWidths,
              itemOffset: spec.itemOffset,
              styled: true,
            }).lines,
            ...(!spec.rows.length ? [spec.emptyMessage!] : []),
          ]
        : undefined,
    };
  };
  if (
    navigation &&
    (await renderPaginatedTable({
      title: vm.title,
      titleDivider: billingPaygSpec(vm).titleDivider,
      headers: vm.headers,
      total: vm.data.pagination.totalCount,
      pageSize: vm.data.pagination.pageSize,
      page: vm.data.pagination.page,
      hasMore: vm.data.pagination.hasMore,
      summaryFooter: true,
      minWidths: billingPaygSpec(vm).minWidths,
      initial: tablePage(vm),
      loadPage: async (page) => tablePage(await navigation.loadPage(page)),
      signal: navigation.signal,
      onInterrupt: navigation.onInterrupt,
    }))
  )
    return;
  await renderWithInk(<CommercialOutput spec={billingPaygSpec(vm)} />);
}
