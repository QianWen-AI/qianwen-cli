import { site } from '../../site.js';
import type { BillingOverview, BillingOverviewOptions } from '../../types/billing-account.js';

export interface BillingOverviewViewModel {
  period: string;
  chargeType: string;
  headers: string[];
  rows: string[][];
  notes: string[];
}

function selectedAmounts(chargeType: BillingOverviewOptions['chargeType']) {
  return chargeType === 'all'
    ? ([
        ['PAYG', 'paygAmount'],
        ['Subscription', 'subscriptionAmount'],
        ['Total', 'totalAmount'],
      ] as const)
    : chargeType === 'payg'
      ? ([['PAYG', 'paygAmount']] as const)
      : ([['Subscription', 'subscriptionAmount']] as const);
}

export function formatBillingOverviewJson(
  data: BillingOverview,
  chargeType: BillingOverviewOptions['chargeType'],
) {
  return {
    chargeType,
    period: data.period,
    cycles: data.cycles.map((row) => ({
      billingMonth: row.billingMonth,
      currency: row.currency,
      ...Object.fromEntries(selectedAmounts(chargeType).map(([, key]) => [key, row[key]])),
    })),
    ...(data.diagnostics ? { diagnostics: data.diagnostics } : {}),
  };
}

export function buildBillingOverviewViewModel(
  data: BillingOverview,
  chargeType: BillingOverviewOptions['chargeType'],
): BillingOverviewViewModel {
  const amounts = selectedAmounts(chargeType);
  const rows = data.cycles.map<[string, ...string[]]>((row) => [
    row.billingMonth,
    ...amounts.map(
      ([, key]) =>
        row[key] ??
        (key !== 'totalAmount' &&
        row.emptyChargeTypes?.includes(key === 'paygAmount' ? 'payg' : 'subscription')
          ? '0.00'
          : '—'),
    ),
    row.currency,
  ]);
  if (data.emptyMonths?.length) {
    const zeroAmounts = amounts.map(() => '0.00');
    for (const month of data.emptyMonths) {
      rows.push([month, ...zeroAmounts, site.features.currency]);
    }
    rows.sort(([a], [b]) => b.localeCompare(a));
  }

  return {
    period: `${data.period.from} → ${data.period.to}`,
    chargeType,
    headers: ['Month', ...amounts.map(([label]) => label), 'Currency'],
    rows,
    notes: [
      ...new Set(
        (data.diagnostics ?? []).map(
          (item) =>
            (
              ({
                INCOMPLETE_AMOUNT: 'Some billed amounts could not be verified.',
                INVALID_CYCLE_IDENTITY: 'Some billing records have an invalid month or currency.',
                CONFLICTING_AMOUNT:
                  'Conflicting billed amounts were returned for the same month and currency.',
                SUMMARY_AMOUNT_MISMATCH:
                  'The PAYG and subscription amounts do not add up to the billed total.',
                NETWORK_ERROR: 'Some billing information could not be retrieved. Try again later.',
                AUTH_REQUIRED:
                  'Some billing information could not be retrieved. Sign in again to retry.',
              }) as Record<string, string>
            )[item.errorCode] ?? 'Some billing information could not be verified.',
        ),
      ),
    ],
  };
}
