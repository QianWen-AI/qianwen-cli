import type { BalanceSummaryDto } from '../../types/balance.js';
import type { AccountBalanceDto } from '../../types/billing-account.js';
import { formatMoney, type ViewContext } from './shared.js';
import { formatAsiaShanghaiDate } from '../../utils/date.js';

export interface BalanceSummaryViewModel {
  availableAmount: string;
  displayAmount: string;
  currency: string;
}

export interface AccountBalanceViewModel {
  fields: Array<{ label: string; value: string }>;
  notes: string[];
}

export function buildAccountBalanceViewModel(data: AccountBalanceDto): AccountBalanceViewModel {
  return {
    fields: [
      { label: 'Currency', value: data.currency ?? '—' },
      {
        label: 'As of',
        value:
          data.asOf && Number.isFinite(Date.parse(data.asOf))
            ? formatAsiaShanghaiDate(data.asOf, 'datetime')
            : '—',
      },
      { label: 'Available Balance', value: data.availableAmount ?? '—' },
      { label: 'Cash Amount', value: data.cashAmount ?? '—' },
      { label: 'Credit Amount', value: data.creditAmount ?? '—' },
      { label: 'Refund Ledger', value: data.refundLedgerAmount ?? '—' },
      ...(data.extendAccountBookList ?? []).flatMap((book) =>
        book.amount !== null && !book.amount.startsWith('-') && /[1-9]/.test(book.amount)
          ? [{ label: book.bookItemName ?? 'Extended Balance', value: book.amount }]
          : [],
      ),
      { label: 'Current Month Uncleared', value: data.currentMonthUnclearedAmount ?? '—' },
      { label: 'Prior Months Uncleared', value: data.historyUnclearedAmount ?? '—' },
    ],
    notes: [
      ...new Set(
        (data.diagnostics ?? []).map(
          (item) =>
            (
              ({
                INCOMPLETE_AMOUNT: 'Some balance amounts could not be verified.',
                INCOMPLETE_CURRENCY: 'The account currency could not be verified.',
                INCOMPLETE_ACCOUNT_BOOKS: 'Some extended balances could not be verified.',
                INCOMPLETE_SNAPSHOT: 'The account snapshot time could not be verified.',
              }) as Record<string, string>
            )[item.errorCode] ?? 'Some balance information could not be verified.',
        ),
      ),
    ],
  };
}

export function buildBalanceSummaryViewModel(
  data: BalanceSummaryDto,
  ctx: ViewContext,
): BalanceSummaryViewModel {
  return {
    availableAmount: data.availableAmount,
    displayAmount: formatMoney(data.availableAmount, ctx),
    currency: data.currency,
  };
}
