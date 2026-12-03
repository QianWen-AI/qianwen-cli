import type { BillingQueryDiagnostic } from './billing-query.js';

export interface BillingOverviewOptions {
  from: string;
  to: string;
  chargeType: 'all' | 'payg' | 'subscription';
  signal?: AbortSignal;
}

export interface BillingOverview {
  period: { from: string; to: string };
  cycles: Array<{
    billingMonth: string;
    currency: string;
    paygAmount: string | null;
    subscriptionAmount: string | null;
    totalAmount: string | null;
    /** Successful queries confirmed no charges for these types in this month; human output only. */
    emptyChargeTypes?: Array<'payg' | 'subscription'>;
  }>;
  /** Months with no rows across all selected scopes, for human output only. */
  emptyMonths?: string[];
  diagnostics?: BillingQueryDiagnostic[];
}

export interface BillingTotalDue {
  balances: Array<{ unpaidAmount: string | null; currency: string | null }>;
  diagnostics?: BillingQueryDiagnostic[];
}

export interface AccountBalanceDto {
  availableAmount: string | null;
  currency: string | null;
  cashAmount: string | null;
  creditAmount: string | null;
  refundLedgerAmount: string | null;
  currentMonthUnclearedAmount: string | null;
  historyUnclearedAmount: string | null;
  asOf: string | null;
  extendAccountBookList?: Array<{ bookItemName: string | null; amount: string | null }> | null;
  diagnostics?: BillingQueryDiagnostic[];
}
