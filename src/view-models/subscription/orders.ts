import type {
  SubscriptionOrder,
  SubscriptionOrders,
  SubscriptionDiagnostic,
  OrderCommercialFields,
  OrderDetail,
} from '../../types/subscription.js';
import { CURRENCY_SYMBOL, NA, type ViewContext } from './shared.js';
import { formatAmount } from '../../output/humanize.js';
import { formatAsiaShanghaiDate } from '../../utils/date.js';
import { formatPaginationSummary } from '../pagination.js';

export type OrderStatusColor = 'green' | 'orange' | 'gray';

export interface SubscriptionOrderRowViewModel extends OrderCommercialFields {
  orderId: string;
  /** Lowercase canonical order type. */
  orderType: string;
  orderTypeLabel: string;
  orderTime: string;
  amountDisplay: string;
  amountRaw: string;
  /** @deprecated alias for amountDisplay. */
  amount: string;
  currency: string;
  status: string;
  statusLabel: string;
  statusColor: OrderStatusColor;
  detailError: string | null;
  payableAmountDisplay?: string;
  createdAtDisplay?: string;
  paidAtDisplay?: string;
  subscriptionNameDisplay?: string;
  planOrSeatNameDisplay?: string;
  billingTermDisplay?: string;
  orderTypeDisplay?: string;
  statusDisplay?: string;
  detailFields?: { label: string; value: string }[];
}

export interface SubscriptionOrdersColumn {
  key: keyof SubscriptionOrderRowViewModel;
  header: string;
}

export interface SubscriptionOrdersPaginationViewModel {
  page: number;
  pageSize: number;
  total: number;
  totalCount?: number;
  hasMore?: boolean;
}

export interface SubscriptionOrdersViewModel {
  rows: SubscriptionOrderRowViewModel[];
  note?: string;
  columns: SubscriptionOrdersColumn[];
  pagination: SubscriptionOrdersPaginationViewModel;
  diagnostics: SubscriptionDiagnostic[];
  diagnosticNote: string | null;
  isEmpty: boolean;
  emptyPlaceholder: string;
  pagingNote: string;
  summaryLine: string;
  /** @deprecated kept for legacy renderers; prefer `pagination.page`. */
  page: number;
  /** @deprecated kept for legacy renderers; prefer `pagination.pageSize`. */
  pageSize: number;
  /** @deprecated kept for legacy renderers; prefer `pagination.total`. */
  totalCount: number;
}

export const TYPE_LABEL: Record<string, string> = {
  buy: 'Purchase',
  purchase: 'Purchase',
  renew: 'Renew',
  upgrade: 'Upgrade',
  downgrade: 'Downgrade',
  remedy: 'Remedy',
  canceled: 'Canceled',
  refund: 'Refund',
  ri_modification: 'RI Modification',
  resize: 'Resize',
  convert: 'Convert',
  exchange: 'Exchange',
  temp_upgrade: 'Temp Upgrade',
  unknown: '—',
};

export const ORDER_STATUS_LABEL: Record<string, string> = {
  PAID: 'Paid',
  UNPAID: 'Unpaid',
  CANCELED: 'Canceled',
};

export const ORDER_STATUS_COLOR: Record<string, OrderStatusColor> = {
  PAID: 'green',
  UNPAID: 'orange',
  CANCELED: 'gray',
};

const COLUMNS: SubscriptionOrdersColumn[] = [
  { key: 'orderId', header: 'Order ID' },
  { key: 'subscriptionName', header: 'Subscription Name' },
  { key: 'planOrSeatName', header: 'Plan/Seat Name' },
  { key: 'orderTypeLabel', header: 'Type' },
  { key: 'billingTerm', header: 'Term' },
  { key: 'createdAtDisplay', header: 'Created At' },
  { key: 'paidAtDisplay', header: 'Paid At' },
  { key: 'statusLabel', header: 'Status' },
  { key: 'payableAmountDisplay', header: 'Payable' },
];

const HUMAN_TYPE_LABEL: Record<string, string> = {
  buy: '新购',
  purchase: '新购',
  renew: '续费',
  upgrade: '升级',
  downgrade: '降级',
  remedy: '补偿续订',
  canceled: '退订',
  refund: '退款',
  ri_modification: '预留实例调整',
  resize: '磁盘扩容',
  convert: '转换',
  exchange: '换购',
  temp_upgrade: '临时升级',
};
const HUMAN_STATUS_LABEL: Record<string, string> = {
  PAID: '已支付',
  UNPAID: '未支付',
  CANCELED: '已取消',
};
const HUMAN_TERM_LABEL: Record<string, string> = {
  monthly: '月付',
  quarterly: '季付',
  yearly: '年付',
};

/** Localize human labels only; JSON retains its established names and enum labels. */
function humanOrderName(value: string | null | undefined, compactAddon = false): string {
  let name = value || NA;
  if (compactAddon)
    for (const raw of [
      'Token Plan Team Edition - Add-On Pack',
      'Token Plan Personal Edition - Add-On Pack',
      '团队版加油包',
      '个人版加油包',
    ])
      name = name.replaceAll(raw, '加油包');
  for (const [raw, label] of [
    ['Token Plan Team Edition - Add-On Pack', '团队版加油包'],
    ['Token Plan Personal Edition - Add-On Pack', '个人版加油包'],
    ['Token Plan Team Edition', 'Token Plan 团队版'],
    ['Token Plan Personal Edition', 'Token Plan 个人版'],
    ['Standard Seat', '标准席位'],
    ['Pro Seat', '高级席位'],
    ['Max Seat', '尊享席位'],
    ['extrabundle', '加油包'],
  ])
    name = name.replaceAll(raw, label);
  return name;
}

function orderDetailFields(
  order: SubscriptionOrder,
): { label: string; value: string }[] | undefined {
  if (order.detail === undefined && !order.detailError) return undefined;
  if (!order.detail) return [{ label: '详情不可用', value: order.detailError || NA }];
  const detail = order.detail;
  const hidden = order.priceHidden === true || detail.priceHidden === true;
  const currency = order.paymentCurrency;
  const money = (value: string | null | undefined, code: string | null | undefined) =>
    hidden
      ? `****${code ? ` ${code}` : ''}`
      : value == null || value === ''
        ? NA
        : `${value}${code ? ` ${code}` : ''}`;
  const supplementalMoney = (
    listValue: string | null | undefined,
    listCurrency: string | null | undefined,
    detailValue: string | null | undefined,
    detailCurrency: string | null | undefined,
  ) =>
    hidden || (listValue != null && listValue !== '')
      ? money(listValue, listCurrency)
      : money(detailValue, detailCurrency);
  const fields = [
    {
      label: '官网目录总价',
      value: supplementalMoney(
        order.listPrice,
        order.listPriceCurrency === undefined ? currency : order.listPriceCurrency,
        detail.listPrice,
        detail.listPriceCurrency,
      ),
    },
    {
      label: '优惠金额',
      value: supplementalMoney(
        order.discountAmount,
        currency,
        detail.discountAmount,
        detail.discountAmountCurrency,
      ),
    },
    {
      label: '优惠券金额',
      value: supplementalMoney(
        order.couponAmount,
        currency,
        detail.couponAmount,
        detail.couponAmountCurrency,
      ),
    },
  ];
  const seenIds = new Set<string>();
  for (const [index, entry] of (detail.seatEntries ?? []).entries()) {
    const name =
      entry.seatName ??
      { standard: '标准席位', pro: '高级席位', max: '尊享席位' }[entry.seatType] ??
      entry.seatType;
    fields.push({
      label: `席位 ${index + 1}`,
      value: `${humanOrderName(name)}${entry.quantity === null ? '' : ` ×${entry.quantity}`}`,
    });
    for (const id of entry.instanceIds ?? []) {
      fields.push({ label: '关联实例 ID', value: id });
      seenIds.add(id);
    }
  }
  for (const id of detail.instanceIds ?? [])
    if (!seenIds.has(id)) {
      fields.push({ label: '关联实例 ID', value: id });
      seenIds.add(id);
    }
  for (const [index, item] of detail.items.entries())
    fields.push({
      label: `项目 ${index + 1}`,
      value: `${humanOrderName(item.name)} ×${item.quantity} | ${money(item.amount, order.currency)}`,
    });
  if (detail.invoiceUrl) fields.push({ label: '发票', value: detail.invoiceUrl });
  return fields;
}

export function buildSubscriptionOrdersViewModel(
  data: SubscriptionOrders,
  diagnostics: SubscriptionDiagnostic[] = [],
  _ctx?: ViewContext,
): SubscriptionOrdersViewModel {
  const rows = data.orders.map(toRow);
  const allDiagnostics = [...(data.diagnostics ?? []), ...diagnostics];
  const { page, pageSize, total } = data.pagination;
  const pagingNote =
    total === 0
      ? 'No orders'
      : formatPaginationSummary({ page, pageSize, totalCount: total, itemCount: rows.length });

  return {
    rows,
    note: data.note,
    columns: COLUMNS,
    pagination: { ...data.pagination },
    diagnostics: allDiagnostics,
    diagnosticNote: allDiagnostics.length
      ? `${allDiagnostics.length} diagnostic(s) — see --format json`
      : null,
    isEmpty: rows.length === 0,
    emptyPlaceholder: 'No orders matched the selected filters.',
    pagingNote,
    summaryLine: pagingNote,
    page,
    pageSize,
    totalCount: total,
  };
}

function toRow(order: SubscriptionOrder): SubscriptionOrderRowViewModel {
  const hidden = order.priceHidden === true || order.detail?.priceHidden === true;
  const amountRaw = order.amount;
  const hiddenCurrency = order.paymentCurrency ?? order.currency;
  const n = Number(amountRaw);
  const amountDisplay = hidden
    ? `${orderCurrencySymbol(order.currency)}****`
    : Number.isFinite(n) && amountRaw !== ''
      ? `${CURRENCY_SYMBOL}${formatAmount(n)}`
      : NA;
  const lcType = (order.orderType ?? '').toLowerCase();
  const rawStatus = (order.status ?? '').toUpperCase();
  return {
    orderId: order.orderId || NA,
    orderType: lcType || 'unknown',
    orderTypeLabel: TYPE_LABEL[lcType] ?? order.orderType ?? NA,
    orderTime: order.orderTime || NA,
    amountDisplay,
    amountRaw,
    amount: amountDisplay,
    currency: order.currency ?? '',
    status: order.status || NA,
    statusLabel: ORDER_STATUS_LABEL[rawStatus] ?? order.status ?? NA,
    statusColor: ORDER_STATUS_COLOR[rawStatus] ?? 'gray',
    detailError: order.detailError ?? null,
    detailFields: orderDetailFields(order),
    subscriptionNameDisplay: humanOrderName(order.subscriptionName),
    planOrSeatNameDisplay: humanOrderName(order.planOrSeatName, true),
    billingTermDisplay: HUMAN_TERM_LABEL[order.billingTerm ?? ''] ?? order.billingTerm ?? NA,
    orderTypeDisplay: HUMAN_TYPE_LABEL[lcType] ?? TYPE_LABEL[lcType] ?? order.orderType ?? NA,
    statusDisplay: HUMAN_STATUS_LABEL[rawStatus] ?? order.status ?? NA,
    subscriptionName: order.subscriptionName ?? null,
    planOrSeatName: order.planOrSeatName ?? null,
    billingTerm: order.billingTerm ?? null,
    transactionType: order.transactionType ?? null,
    paymentStatus: order.paymentStatus ?? null,
    createdAt: order.createdAt ?? null,
    paidAt: order.paidAt ?? null,
    listPrice: hidden ? null : (order.listPrice ?? null),
    discountAmount: hidden ? null : (order.discountAmount ?? null),
    couponAmount: hidden ? null : (order.couponAmount ?? null),
    payableAmount: hidden ? null : (order.payableAmount ?? null),
    ...(order.listPriceCurrency !== undefined
      ? { listPriceCurrency: order.listPriceCurrency }
      : {}),
    paymentCurrency: order.paymentCurrency ?? null,
    priceHidden: hidden,
    payableAmountDisplay: hidden
      ? `****${hiddenCurrency ? ` ${hiddenCurrency}` : ''}`
      : order.payableAmount === undefined
        ? /^-?\d+(?:\.\d+)?$/.test(amountRaw)
          ? `${amountRaw}${order.currency ? ` ${order.currency}` : ''}`
          : NA
        : order.payableAmount === null
          ? NA
          : `${order.payableAmount}${order.paymentCurrency ? ` ${order.paymentCurrency}` : ''}`,
    createdAtDisplay:
      order.createdAt === undefined ? order.orderTime || NA : displayTime(order.createdAt),
    paidAtDisplay: displayTime(order.paidAt),
  };
}

function displayTime(value: string | null | undefined): string {
  return value && /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) && Number.isFinite(Date.parse(value))
    ? formatAsiaShanghaiDate(value, 'datetime')
    : NA;
}

export function orderCurrencySymbol(currency: string | null | undefined): string {
  return (
    ({ CNY: '¥', JPY: '¥', USD: '$', EUR: '€', GBP: '£' } as Record<string, string>)[
      currency ?? ''
    ] ?? (currency ? `${currency} ` : '')
  );
}

function orderSupplement(detail: OrderDetail, row: SubscriptionOrderRowViewModel, hidden: boolean) {
  const mask = `${orderCurrencySymbol(row.currency)}****`;
  return {
    items: detail.items.map(({ name, quantity, amount }) => ({
      name,
      quantity,
      amount: hidden ? mask : amount,
    })),
    invoiceUrl: detail.invoiceUrl,
    ...(detail.instanceIds !== undefined ? { instanceIds: detail.instanceIds } : {}),
    ...(detail.seatEntries !== undefined
      ? {
          seatEntries:
            detail.seatEntries?.map(({ seatType, seatName, quantity, instanceIds }) => ({
              seatType,
              seatName,
              quantity,
              instanceIds,
            })) ?? null,
        }
      : {}),
    ...(detail.discountAmountCurrency !== undefined
      ? {
          discountAmountCurrency:
            row.discountAmount == null ? detail.discountAmountCurrency : row.paymentCurrency,
        }
      : {}),
    ...(detail.couponAmountCurrency !== undefined
      ? {
          couponAmountCurrency:
            row.couponAmount == null ? detail.couponAmountCurrency : row.paymentCurrency,
        }
      : {}),
  };
}

/** Supplement each order through a whitelist, using verified list amounts first. */
export function formatSubscriptionOrdersJson(data: SubscriptionOrders): Record<string, unknown> {
  const vm = buildSubscriptionOrdersViewModel(data);
  return {
    orders: vm.rows.map((row, index) => {
      const source = data.orders[index];
      const detail = source.detail;
      const hidden = row.priceHidden === true || detail?.priceHidden === true;
      const listPriceCurrency =
        row.listPrice == null && detail?.listPrice != null
          ? detail.listPriceCurrency
          : row.listPriceCurrency === undefined
            ? detail?.listPriceCurrency
            : row.listPriceCurrency;
      return {
        orderId: row.orderId,
        orderType: row.orderTypeLabel,
        orderTime: row.orderTime,
        amount: hidden ? `${orderCurrencySymbol(row.currency)}****` : row.amountDisplay,
        currency: row.currency,
        status: row.statusLabel,
        subscriptionName: row.subscriptionName,
        planOrSeatName: row.planOrSeatName,
        transactionType: row.transactionType,
        billingTerm: row.billingTerm,
        createdAt: row.createdAt,
        paidAt: row.paidAt,
        paymentStatus: row.paymentStatus,
        listPrice: hidden ? null : (row.listPrice ?? detail?.listPrice ?? null),
        discountAmount: hidden ? null : (row.discountAmount ?? detail?.discountAmount ?? null),
        couponAmount: hidden ? null : (row.couponAmount ?? detail?.couponAmount ?? null),
        payableAmount: hidden ? null : row.payableAmount,
        ...(listPriceCurrency !== undefined ? { listPriceCurrency } : {}),
        paymentCurrency: row.paymentCurrency,
        priceHidden: hidden,
        ...(detail ? orderSupplement(detail, row, hidden) : {}),
        ...(source.detailError !== undefined ? { detailError: row.detailError } : {}),
      };
    }),
    pagination: vm.pagination,
    diagnostics: vm.diagnostics,
    ...(data.note ? { note: data.note } : {}),
  };
}
