import type {
  BillingPaygBreakdown,
  BillingPaygDayItem,
  BillingPaygGranularity,
  BillingPaygOptions,
} from '../../types/billing-payg.js';
import { formatPaginationSummary } from '../pagination.js';
import {
  BILLING_PAYG_SERVICE_LABELS,
  BILLING_PAYG_SERVICE_ALIASES,
} from '../../types/billing-payg.js';

const HUMAN_SERVICE_NAMES = new Map<string, string>([
  ...[...BILLING_PAYG_SERVICE_LABELS].flatMap(
    ([code, label]): Array<[string, string]> => [
      [code, label],
      [BILLING_PAYG_SERVICE_ALIASES.get(code) ?? code, label],
    ],
  ),
]);

export interface BillingPaygBreakdownViewModel {
  data: BillingPaygBreakdown;
  granularity: BillingPaygGranularity;
  title: string;
  period: string;
  region: string;
  filters: string;
  headers: string[];
  rows: string[][];
  footer: string;
  emptyMessage: string;
  notes: string[];
}

function display(value: unknown): string {
  return value === null || value === undefined || value === '' ? '—' : String(value);
}

function money(value: string | null, currency: string | null): string {
  return value == null
    ? '—'
    : currency === 'CNY'
      ? `¥${value}`
      : `${value}${currency ? ` ${currency}` : ''}`;
}

/** Format exact strings without routing prices or quantities through Number. */
export function buildBillingPaygBreakdownViewModel(
  data: BillingPaygBreakdown,
  granularity: BillingPaygGranularity,
  options: Pick<
    BillingPaygOptions,
    'service' | 'model' | 'apiKeyId' | 'workspaceId' | 'feeType' | 'productionStep'
  > = {},
): BillingPaygBreakdownViewModel {
  const day = granularity === 'day';
  const filters =
    Object.entries(options)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${Array.isArray(value) ? `[${value.join(', ')}]` : value}`)
      .join(', ') || 'none';
  const rows = data.items.map((item) => {
    if (!day)
      return [
        display(item.billingMonth),
        display(
          item.serviceDisplayName ??
            HUMAN_SERVICE_NAMES.get(item.serviceName ?? '') ??
            item.serviceName,
        ),
        display(item.model),
        display(item.payableAmount),
        display(item.currency),
      ];
    const record = item as BillingPaygDayItem;
    return [
      display(record.billDate),
      display(
        record.serviceDisplayName ??
          HUMAN_SERVICE_NAMES.get(record.serviceName ?? '') ??
          record.serviceName,
      ),
      display(record.model),
      display(record.usageType),
      display(record.tokenTypeName ?? record.tokenType),
      record.feeType === 'WipeZero'
        ? ''
        : record.usageQuantity === null
          ? '—'
          : `${record.usageQuantity}${record.usageUnit ? ` ${record.usageUnit}` : ''}`,
      display(record.workspaceName),
      display(record.apiKeyDescription),
      display(record.apiKeyId),
      display(record.feeTypeName === undefined ? record.feeType : record.feeTypeName?.trim()),
      display(record.region),
      money(record.payableAmount, record.currency),
    ];
  });
  const notes: string[] = [];
  if (data.diagnostics?.some((item) => item.errorCode === 'AMOUNT_RECONCILIATION'))
    notes.push(
      'The price breakdown does not add up to the payable amount. Use the payable amount shown.',
    );
  return {
    data,
    granularity,
    title: day ? 'DAILY PAYG DETAILS' : 'MONTHLY PAYG BILLS',
    period: `Period: ${data.period.from} → ${data.period.to}`,
    region: `Region: ${display(data.region)}`,
    filters: `Filters: ${filters}`,
    headers: day
      ? [
          'Bill Date',
          'Service',
          'Model',
          'Usage Type',
          'Token Type',
          'Usage',
          'Workspace Name',
          'API Key Description',
          'API Key ID',
          'Fee Type',
          'Region',
          'Payable Amount',
        ]
      : ['Month', 'Service', 'Model', 'Payable Amount', 'Currency'],
    rows,
    footer: formatPaginationSummary({ ...data.pagination, itemCount: data.items.length }),
    emptyMessage:
      data.pagination.totalCount === 0
        ? 'No billing items matched the selected filters.'
        : 'No billing items on the requested page.',
    notes,
  };
}
