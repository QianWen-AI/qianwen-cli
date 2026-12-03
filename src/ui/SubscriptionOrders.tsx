import React from 'react';
import { SHANGHAI_TIME_NOTE } from '../utils/date.js';
import type { Column } from './Table.js';
import { renderWithInk } from './render.js';
import { CommercialOutput } from './CommercialDisplay.js';
import {
  commercialTableLayout,
  COMMERCIAL_MIN_WIDTHS,
  type CommercialOutputSpec,
} from './commercialOutput.js';
import { theme } from './theme.js';
import { wrapText } from './textWrap.js';
import type {
  OrderStatusColor,
  SubscriptionOrdersViewModel,
} from '../view-models/subscription/index.js';

export const SUBSCRIPTION_ORDERS_COLUMNS: Column[] = [
  { key: 'orderId', header: 'Order ID' },
  { key: 'subscriptionName', header: 'Subscription Name' },
  { key: 'planOrSeatName', header: 'Plan/Seat Name' },
  { key: 'orderTypeLabel', header: 'Type' },
  { key: 'billingTerm', header: 'Term' },
  { key: 'createdAt', header: 'Created At' },
  { key: 'paidAt', header: 'Paid At' },
  { key: 'statusLabel', header: 'Status' },
  { key: 'amount', header: 'Payable' },
];

function colorizeOrderStatus(label: string, color: OrderStatusColor): string {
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

export function buildSubscriptionOrdersRows(
  vm: SubscriptionOrdersViewModel,
): Record<string, string>[] {
  return vm.rows.map((r) => ({
    orderId: r.orderId,
    subscriptionName: r.subscriptionNameDisplay ?? r.subscriptionName ?? '—',
    planOrSeatName: r.planOrSeatNameDisplay ?? r.planOrSeatName ?? '—',
    orderTypeLabel: r.orderTypeDisplay ?? r.orderTypeLabel,
    billingTerm: r.billingTermDisplay ?? r.billingTerm ?? '—',
    createdAt: r.createdAtDisplay ?? r.orderTime,
    paidAt: r.paidAtDisplay ?? '—',
    amount: r.payableAmountDisplay ?? r.amountDisplay,
    statusLabel: colorizeOrderStatus(
      r.detailError
        ? `${r.statusDisplay ?? r.statusLabel} (!)`
        : (r.statusDisplay ?? r.statusLabel),
      r.statusColor,
    ),
  }));
}

function orderDetailsLines(vm: SubscriptionOrdersViewModel): string[] {
  return vm.rows.flatMap((row) =>
    row.detailFields
      ? [
          '',
          `订单详情 — ${row.orderId}`,
          ...row.detailFields.map(({ label, value }) => `${label}: ${value}`),
        ]
      : [],
  );
}

/** Preserve every order field when the nine-column layout cannot fit. */
export function subscriptionOrderPageLines(
  rows: Record<string, string>[],
  width: number,
  itemOffset = 0,
  vm?: SubscriptionOrdersViewModel,
): string[] | undefined {
  const lines = commercialTableLayout(
    SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
    rows.map((row) => SUBSCRIPTION_ORDERS_COLUMNS.map((column) => row[column.key] ?? '—')),
    width,
    { minWidths: COMMERCIAL_MIN_WIDTHS.orders, styled: true, itemOffset },
  ).lines;
  return [...lines, ...(vm ? orderDetailsLines(vm).flatMap((line) => wrapText(line, width)) : [])];
}

export function subscriptionOrderSpec(vm: SubscriptionOrdersViewModel): CommercialOutputSpec {
  return {
    title: 'SUBSCRIPTION ORDERS',
    headers: SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
    rows: (vm.isEmpty ? [] : buildSubscriptionOrdersRows(vm)).map((row) =>
      SUBSCRIPTION_ORDERS_COLUMNS.map((column) => row[column.key]),
    ),
    minWidths: COMMERCIAL_MIN_WIDTHS.orders,
    itemOffset: (vm.pagination.page - 1) * vm.pagination.pageSize,
    emptyMessage: vm.emptyPlaceholder,
    footer: vm.pagingNote,
    after: orderDetailsLines(vm),
    notes: [
      ...(vm.note ? [vm.note] : []),
      ...(vm.diagnosticNote ? [vm.diagnosticNote] : []),
      ...(vm.rows.some(
        (row) =>
          (row.createdAt != null && row.createdAtDisplay !== '—') ||
          (row.paidAt != null && row.paidAtDisplay !== '—'),
      )
        ? [SHANGHAI_TIME_NOTE]
        : []),
    ],
  };
}

export interface SubscriptionOrdersInkProps {
  vm: SubscriptionOrdersViewModel;
}

export function SubscriptionOrdersInk({ vm }: SubscriptionOrdersInkProps) {
  return <CommercialOutput spec={subscriptionOrderSpec(vm)} />;
}

export async function renderSubscriptionOrdersInk(vm: SubscriptionOrdersViewModel): Promise<void> {
  await renderWithInk(<SubscriptionOrdersInk vm={vm} />);
}
