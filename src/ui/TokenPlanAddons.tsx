import React from 'react';
import type { TokenPlanAddonsViewModel } from '../view-models/subscription/tokenplan-addons.js';
import { CommercialOutput } from './CommercialDisplay.js';
import {
  commercialTableLayout,
  COMMERCIAL_MIN_WIDTHS,
  type CommercialOutputSpec,
} from './commercialOutput.js';
import { wrapText } from './textWrap.js';
import { renderWithInk } from './render.js';
import { renderPaginatedTable } from './paginated-table.js';

export interface TokenPlanAddonsProps {
  vm: TokenPlanAddonsViewModel;
  width: number;
}

export function tokenPlanAddonSpec(vm: TokenPlanAddonsViewModel): CommercialOutputSpec {
  return {
    title: 'TOKEN PLAN ADD-ONS',
    before: [...vm.parentLines, ''],
    headers: vm.columns,
    rows: vm.rows,
    wideRows: vm.tableRows,
    minWidths: COMMERCIAL_MIN_WIDTHS.addons,
    itemOffset: (vm.data.pagination.page - 1) * vm.data.pagination.pageSize,
    emptyMessage: vm.empty,
    footer: vm.footer,
    notes: vm.notes,
    wideNotes: vm.tableIdPrefix
      ? [`Add-on ID prefix: ${vm.tableIdPrefix} (--addon-id accepts full or short ID).`]
      : [],
  };
}

export function TokenPlanAddons({ vm, width }: TokenPlanAddonsProps) {
  return <CommercialOutput spec={tokenPlanAddonSpec(vm)} width={width} />;
}

export async function renderTokenPlanAddons(
  vm: TokenPlanAddonsViewModel,
  navigation?: {
    loadPage: (page: number) => Promise<TokenPlanAddonsViewModel>;
    signal: AbortSignal;
    onInterrupt: () => void;
  },
): Promise<void> {
  const tablePage = (value: TokenPlanAddonsViewModel) => ({
    rows: value.rows,
    pagination: {
      page: value.data.pagination.page,
      pageSize: value.data.pagination.pageSize,
      total: value.data.pagination.totalCount,
    },
    before: [...value.parentLines, ''],
    notes: value.notes,
    wideNotes: tokenPlanAddonSpec(value).wideNotes,
    renderLines: (width: number) => {
      if (!value.rows.length) return wrapText(value.empty, width);
      const options = {
        minWidths: COMMERCIAL_MIN_WIDTHS.addons,
        itemOffset: (value.data.pagination.page - 1) * value.data.pagination.pageSize,
        styled: true,
      };
      const layout = commercialTableLayout(value.columns, value.tableRows, width, options);
      return layout.narrow
        ? commercialTableLayout(value.columns, value.rows, width, options).lines
        : layout.lines;
    },
  });
  if (
    navigation &&
    vm.data.pagination.totalCount !== null &&
    (await renderPaginatedTable({
      title: 'TOKEN PLAN ADD-ONS',
      headers: vm.columns,
      total: vm.data.pagination.totalCount,
      pageSize: vm.data.pagination.pageSize,
      page: vm.data.pagination.page,
      hasMore: vm.data.pagination.hasMore,
      summaryFooter: true,
      minWidths: COMMERCIAL_MIN_WIDTHS.addons,
      initial: tablePage(vm),
      loadPage: async (page) => tablePage(await navigation.loadPage(page)),
      signal: navigation.signal,
      onInterrupt: navigation.onInterrupt,
    }))
  )
    return;
  await renderWithInk(<CommercialOutput spec={tokenPlanAddonSpec(vm)} />);
}
