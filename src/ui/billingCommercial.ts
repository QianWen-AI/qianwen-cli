import type { BillingOverviewViewModel } from '../view-models/billing/overview.js';
import type { BillingTotalDueViewModel } from '../view-models/billing/total-due.js';
import type { BillingPaygBreakdownViewModel } from '../view-models/billing/payg-breakdown.js';
import type { BillingFeeTypesViewModel } from '../view-models/billing/filter-options.js';
import type { BillingLimitViewModel } from '../view-models/billing/limit.js';
import type { AccountBalanceViewModel } from '../view-models/billing/balance.js';
import { formatPaginationSummary } from '../view-models/pagination.js';
import { COMMERCIAL_MIN_WIDTHS, type CommercialOutputSpec } from './commercialOutput.js';
import { SHANGHAI_TIME_NOTE } from '../utils/date.js';

export function billingOverviewSpec(vm: BillingOverviewViewModel): CommercialOutputSpec {
  return {
    title: 'BILLING OVERVIEW',
    metadata: [`Period: ${vm.period}`, `Charge type: ${vm.chargeType}`],
    headers: vm.headers,
    rows: vm.rows,
    minWidths: vm.headers.length === 5 ? COMMERCIAL_MIN_WIDTHS.overview : [7, 8, 8],
    emptyMessage: 'No billed consumption found for the selected period.',
    footer: formatPaginationSummary({
      page: 1,
      pageSize: vm.rows.length || 20,
      totalCount: vm.rows.length,
      itemCount: vm.rows.length,
    }),
    wideFooter: `Page 1/1 (${vm.rows.length} items)`,
    notes: [...vm.notes, SHANGHAI_TIME_NOTE],
  };
}

export function billingTotalDueSpec(vm: BillingTotalDueViewModel): CommercialOutputSpec {
  return {
    title: 'TOTAL DUE',
    headers: ['Unpaid Amount', 'Currency'],
    rows: vm.rows,
    minWidths: COMMERCIAL_MIN_WIDTHS.totalDue,
    emptyMessage: 'No verified unpaid balances were returned.',
    notes: vm.notes,
  };
}

export function billingPaygSpec(vm: BillingPaygBreakdownViewModel): CommercialOutputSpec {
  const day = vm.granularity === 'day';
  return {
    title: vm.title,
    titleDivider: day ? '=' : undefined,
    bodyTitle: day ? 'CHARGE ITEM DETAILS' : undefined,
    metadata: day ? [vm.period] : [vm.period, vm.region],
    before: day ? [...(vm.filters !== 'Filters: none' ? [vm.filters] : []), ''] : [vm.filters],
    headers: vm.headers,
    rows: vm.rows,
    minWidths: day ? COMMERCIAL_MIN_WIDTHS.paygDay : COMMERCIAL_MIN_WIDTHS.paygMonth,
    itemOffset: (vm.data.pagination.page - 1) * vm.data.pagination.pageSize,
    emptyMessage: vm.emptyMessage,
    footer: vm.footer,
    notes: [...(day ? ['`—` represents null.'] : []), ...vm.notes, SHANGHAI_TIME_NOTE],
  };
}

export function billingFilterSpec(vm: BillingFeeTypesViewModel): CommercialOutputSpec {
  return {
    title: vm.title,
    headers: vm.headers,
    rows: vm.rows,
    minWidths: COMMERCIAL_MIN_WIDTHS.filterValues,
    emptyMessage: vm.emptyMessage,
    notes: vm.notes,
  };
}

export function billingLimitSpec(vm: BillingLimitViewModel): CommercialOutputSpec {
  return {
    headers: [...vm.fields.map((field) => field.label), 'Currency'],
    rows: [[...vm.fields.map((field) => field.value), vm.currency]],
    minWidths: COMMERCIAL_MIN_WIDTHS.limit,
  };
}

export const BALANCE_RECHARGE_NOTE =
  'Insufficient balance may affect your service. You can run qianwen billing balance recharge to top up.';

export function billingBalanceSpec(vm: AccountBalanceViewModel): CommercialOutputSpec {
  return {
    title: 'ACCOUNT BALANCE',
    headers: [],
    rows: [],
    minWidths: [],
    fields: vm.fields,
    notes: [
      BALANCE_RECHARGE_NOTE,
      ...vm.notes,
      ...(vm.fields.some((field) => field.label === 'As of' && field.value !== '—')
        ? [SHANGHAI_TIME_NOTE]
        : []),
    ],
  };
}
