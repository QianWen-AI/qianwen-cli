import type { ApiClient } from '../api/api-client.js';
import type {
  AccountBalanceDto,
  BillingOverview,
  BillingOverviewOptions,
  BillingTotalDue,
} from '../types/billing-account.js';
import { CliError } from '../utils/errors.js';
import {
  BillingQueryContext,
  loadBillingNbid,
  protocolError,
  queryRecord,
  safeQueryDiagnostic,
  strictAmount,
  strictCurrency,
  type BillingQueryDiagnostic,
  sumQueryAmounts,
} from './billing-query.js';

function diagnostic(api: string, errorCode: string, errorMessage: string): BillingQueryDiagnostic {
  return { api, errorCode, errorMessage };
}

function responseObject(raw: unknown, api: string): Record<string, unknown> {
  const object = queryRecord(raw);
  if (!object || object.Success === false || object.success === false || object.failed === true)
    throw protocolError(`${api} did not return a valid successful response.`);
  const code = object.Code ?? object.code;
  if (code !== undefined && !['Success', 'SUCCESS', '200', 'OK'].includes(String(code)))
    throw protocolError(`${api} did not confirm business success.`);
  return object;
}

function confirmsNoData(value: unknown): boolean {
  const raw = queryRecord(value);
  return (
    raw !== null &&
    raw.Success !== false &&
    raw.success !== false &&
    raw.failed !== true &&
    (raw.Code ?? raw.code) === 'OPENAPI_NO_DATA'
  );
}

export function currentShanghaiMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  return `${parts.find((part) => part.type === 'year')!.value}-${parts.find((part) => part.type === 'month')!.value}`;
}

function monthIndex(value: string): number {
  if (value.length !== 7) return NaN;
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  if (!match) return NaN;
  return Number(match[1]) * 12 + Number(match[2]) - 1;
}

export function validateBillingOverviewOptions(
  options: BillingOverviewOptions,
  now = new Date(),
): BillingOverviewOptions {
  const current = monthIndex(currentShanghaiMonth(now));
  const from = monthIndex(options.from);
  const to = monthIndex(options.to);
  const invalidArgument = (message: string) =>
    new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: 4 });
  if (!['all', 'payg', 'subscription'].includes(options.chargeType))
    throw invalidArgument('--charge-type must be all, payg or subscription.');
  if (!Number.isFinite(from) || !Number.isFinite(to))
    throw invalidArgument('Months must be valid YYYY-MM values.');
  const first = monthIndex('2025-04');
  if (from < first || from > current || to < first || to > current)
    throw invalidArgument('Billing periods must be from April 2025 through the current month.');
  if (from > to) throw invalidArgument('--from must not be later than --to.');
  return options;
}

export async function getBillingOverview(
  api: ApiClient,
  input: BillingOverviewOptions,
  now = new Date(),
): Promise<BillingOverview> {
  const options = validateBillingOverviewOptions(input, now);
  const ctx = new BillingQueryContext(options.signal);
  const diagnostics: BillingQueryDiagnostic[] = [];
  try {
    const nbid = await loadBillingNbid(api, ctx);
    const scopes = (
      [
        { type: 'all', charge: '', field: 'totalAmount' },
        { type: 'payg', charge: 'postpaid', field: 'paygAmount' },
        { type: 'subscription', charge: 'prepaid', field: 'subscriptionAmount' },
      ] as const
    ).filter((scope) => options.chargeType === 'all' || scope.type === options.chargeType);
    const results = await Promise.allSettled(
      scopes.map(async (scope) => {
        let raw: unknown;
        try {
          raw = await ctx.run((signal) =>
            api.callFlatApi<unknown>({
              product: 'BssOpenAPI-V3',
              action: 'ListSettleBillTotalSummary',
              signal,
              params: {
                StartBillingCycle: options.from.replace('-', ''),
                EndBillingCycle: options.to.replace('-', ''),
                ChargeType: scope.charge,
                Nbid: nbid,
              },
            }),
          );
        } catch (error) {
          if (confirmsNoData(error)) return [];
          throw error;
        }
        if (confirmsNoData(raw)) return [];
        const response = responseObject(raw, 'ListSettleBillTotalSummary');
        if (!Array.isArray(response.Data))
          throw protocolError('Bill summary response is missing Data rows.');
        ctx.consumeRecords(response.Data.length);
        return response.Data;
      }),
    );
    ctx.throwIfStopped();
    if (results.every((result) => result.status === 'rejected')) {
      const failures = results
        .filter((result) => result.status === 'rejected')
        .map((result) => safeQueryDiagnostic('ListSettleBillTotalSummary', result.reason));
      throw new CliError({
        code: 'BILLING_QUERY_FAILED',
        message: 'No billing summary query succeeded.',
        exitCode: failures.some((item) => item.errorCode === 'AUTH_REQUIRED')
          ? 2
          : failures.some((item) => item.errorCode === 'NETWORK_ERROR')
            ? 3
            : 1,
      });
    }
    const cycles = new Map<string, BillingOverview['cycles'][number]>();
    const queriedMonths = new Map<BillingOverviewOptions['chargeType'], Set<string>>();
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      const field = scopes[i].field;
      if (result.status === 'rejected') {
        diagnostics.push(
          safeQueryDiagnostic(
            `ListSettleBillTotalSummary/${scopes[i].charge || 'all'}`,
            result.reason,
          ),
        );
        continue;
      }
      const seen = new Map<string, string | null>();
      const months = new Set<string>();
      let identitiesComplete = true;
      for (const value of result.value) {
        const row = queryRecord(value);
        const cycle = row?.BillingCycle;
        const billingMonth =
          typeof cycle === 'string' && /^\d{6}$/.test(cycle)
            ? `${cycle.slice(0, 4)}-${cycle.slice(4)}`
            : typeof cycle === 'string'
              ? cycle
              : '';
        const currency = strictCurrency(row?.Currency);
        if (
          !currency ||
          !Number.isFinite(monthIndex(billingMonth)) ||
          billingMonth < options.from ||
          billingMonth > options.to
        ) {
          identitiesComplete = false;
          diagnostics.push(
            diagnostic(
              'ListSettleBillTotalSummary',
              'INVALID_CYCLE_IDENTITY',
              'A billing row has an invalid month or currency.',
            ),
          );
          continue;
        }
        months.add(billingMonth);
        const key = `${billingMonth}/${currency}`;
        let amount = strictAmount(row?.TotalPricePostTaxFee);
        if (amount === null)
          diagnostics.push(
            diagnostic(
              'ListSettleBillTotalSummary',
              'INCOMPLETE_AMOUNT',
              `The ${field} value for ${billingMonth} ${currency} is unavailable.`,
            ),
          );
        if (seen.has(key) && seen.get(key) !== amount) {
          amount = null;
          diagnostics.push(
            diagnostic(
              'ListSettleBillTotalSummary',
              'CONFLICTING_AMOUNT',
              `Conflicting summary rows for ${billingMonth} ${currency}.`,
            ),
          );
        }
        seen.set(key, amount);
        const item = cycles.get(key) ?? {
          billingMonth,
          currency,
          paygAmount: null,
          subscriptionAmount: null,
          totalAmount: null,
        };
        item[field] = amount;
        cycles.set(key, item);
      }
      if (identitiesComplete) queriedMonths.set(scopes[i].type, months);
    }
    for (const item of cycles.values()) {
      // A missing row after a successful query is distinct from an unknown amount in a returned row.
      // Check the whole month so a different currency cannot be mistaken for no consumption.
      const emptyChargeTypes = (['payg', 'subscription'] as const).filter(
        (type) => queriedMonths.has(type) && !queriedMonths.get(type)!.has(item.billingMonth),
      );
      if (emptyChargeTypes.length) item.emptyChargeTypes = emptyChargeTypes;
      if (
        item.paygAmount !== null &&
        item.subscriptionAmount !== null &&
        item.totalAmount !== null &&
        sumQueryAmounts([item.paygAmount, item.subscriptionAmount]) !== item.totalAmount
      )
        diagnostics.push(
          diagnostic(
            'ListSettleBillTotalSummary',
            'SUMMARY_AMOUNT_MISMATCH',
            `The split amounts differ from the authoritative total for ${item.billingMonth} ${item.currency}.`,
          ),
        );
    }
    const emptyMonths: string[] = [];
    if (cycles.size > 0 && queriedMonths.size === scopes.length) {
      const billedMonths = new Set(Array.from(cycles.values(), (row) => row.billingMonth));
      const end = monthIndex(options.to);
      for (let index = monthIndex(options.from); index <= end; index++) {
        const year = Math.floor(index / 12);
        const month = String((index % 12) + 1).padStart(2, '0');
        const billingMonth = `${year}-${month}`;
        if (!billedMonths.has(billingMonth)) emptyMonths.push(billingMonth);
      }
    }
    return {
      period: { from: options.from, to: options.to },
      cycles: [...cycles.values()].sort(
        (a, b) =>
          b.billingMonth.localeCompare(a.billingMonth) || a.currency.localeCompare(b.currency),
      ),
      ...(emptyMonths.length ? { emptyMonths } : {}),
      ...(diagnostics.length ? { diagnostics } : {}),
    };
  } finally {
    ctx.close();
  }
}

export async function getBillingTotalDue(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<BillingTotalDue> {
  const ctx = new BillingQueryContext(signal);
  try {
    const nbid = await loadBillingNbid(api, ctx);
    let raw: unknown;
    try {
      raw = await ctx.run((current) =>
        api.callFlatApi<unknown>({
          product: 'BssOpenAPI-V3',
          action: 'QueryRepaymentInfo',
          params: { Nbid: nbid },
          signal: current,
        }),
      );
    } catch (error) {
      ctx.throwIfStopped();
      if (confirmsNoData(error)) return { balances: [] };
      throw error;
    }
    if (confirmsNoData(raw)) return { balances: [] };
    const response = responseObject(raw, 'QueryRepaymentInfo');
    const rows = queryRecord(response.Data)?.RepaymentInfoList;
    if (!Array.isArray(rows))
      throw protocolError('Repayment response is missing RepaymentInfoList.');
    ctx.consumeRecords(rows.length);
    const balances = new Map<string, { currency: string | null; amounts: Array<string | null> }>();
    const diagnostics: BillingQueryDiagnostic[] = [];
    rows.forEach((value, index) => {
      const row = queryRecord(value);
      if (!row) throw protocolError('Repayment response contains an invalid row.');
      const currency = strictCurrency(row.Currency);
      const amount = strictAmount(row.CanWriteoffAmount);
      if (currency === null || amount === null)
        diagnostics.push(
          diagnostic(
            'QueryRepaymentInfo',
            'INCOMPLETE_AMOUNT',
            'An unpaid amount or its currency is unavailable.',
          ),
        );
      const key = currency ?? `unknown/${index}`;
      const balance = balances.get(key) ?? { currency, amounts: [] };
      balance.amounts.push(amount);
      balances.set(key, balance);
    });
    return {
      balances: [...balances.values()].map((item) => ({
        currency: item.currency,
        unpaidAmount: item.amounts.some((amount) => amount === null)
          ? null
          : sumQueryAmounts(item.amounts as string[]),
      })),
      ...(diagnostics.length ? { diagnostics } : {}),
    };
  } finally {
    ctx.close();
  }
}

export async function getAccountBalance(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<AccountBalanceDto> {
  const ctx = new BillingQueryContext(signal);
  try {
    const nbid = await loadBillingNbid(api, ctx);
    const raw = responseObject(
      await ctx.run((current) =>
        api.callFlatApi<unknown>({
          product: 'BssOpenAPI-V3',
          action: 'GetBillingAccountAvailableAmount',
          params: { Nbid: nbid },
          signal: current,
        }),
      ),
      'GetBillingAccountAvailableAmount',
    );
    if (
      ![
        'AvailableAmount',
        'Currency',
        'TotalCashAmount',
        'CreditAmount',
        'CreditRefundAmount',
        'UnclearedAmount',
      ].some((key) => key in raw)
    )
      throw protocolError('Account balance response is missing its top-level fields.');
    const diagnostics: BillingQueryDiagnostic[] = [];
    const money = (key: string) => {
      const value = strictAmount(raw[key]);
      if (value === null)
        diagnostics.push(
          diagnostic(
            'GetBillingAccountAvailableAmount',
            'INCOMPLETE_AMOUNT',
            `${key} is unavailable.`,
          ),
        );
      return value;
    };
    const timestamp =
      typeof raw.TimeStamp === 'number'
        ? raw.TimeStamp
        : typeof raw.TimeStamp === 'string' && /^\d+$/.test(raw.TimeStamp)
          ? Number(raw.TimeStamp)
          : NaN;
    const asOf =
      Number.isSafeInteger(timestamp) && timestamp >= 0 && timestamp <= 8.64e15
        ? new Date(timestamp).toISOString()
        : null;
    const currency = strictCurrency(raw.Currency);
    if (!currency)
      diagnostics.push(
        diagnostic(
          'GetBillingAccountAvailableAmount',
          'INCOMPLETE_CURRENCY',
          'Account currency is unavailable.',
        ),
      );
    const snapshotAbsent =
      raw.TimeStamp === null ||
      raw.TimeStamp === undefined ||
      (typeof raw.TimeStamp === 'string' && raw.TimeStamp.trim() === '');
    if (!asOf && !snapshotAbsent)
      diagnostics.push(
        diagnostic(
          'GetBillingAccountAvailableAmount',
          'INCOMPLETE_SNAPSHOT',
          'The account snapshot time is unavailable.',
        ),
      );
    let extendAccountBookList: AccountBalanceDto['extendAccountBookList'] = null;
    const books = raw.ExtendAccountBookList;
    const invalidBook = () =>
      diagnostics.push(
        diagnostic(
          'GetBillingAccountAvailableAmount',
          'INCOMPLETE_ACCOUNT_BOOKS',
          'Some extended account books could not be verified.',
        ),
      );
    if (Array.isArray(books)) {
      extendAccountBookList = books.flatMap((value) => {
        const book = queryRecord(value);
        if (!book) {
          invalidBook();
          return [];
        }
        const bookItemName =
          typeof book.BookItemName === 'string' && book.BookItemName.trim()
            ? book.BookItemName.trim()
            : null;
        const amount = strictAmount(book.Amount);
        if (
          (book.Amount != null && amount === null) ||
          (book.BookItemName != null && bookItemName === null)
        )
          invalidBook();
        return [{ bookItemName, amount }];
      });
    } else if (books != null) invalidBook();
    const result: AccountBalanceDto = {
      availableAmount: money('AvailableAmount'),
      currency,
      cashAmount: money('TotalCashAmount'),
      creditAmount: money('CreditAmount'),
      refundLedgerAmount: money('CreditRefundAmount'),
      currentMonthUnclearedAmount: money('CurrentUnclearAmount'),
      historyUnclearedAmount: money('HistoryUnclearAmount'),
      asOf,
      extendAccountBookList,
    };
    return { ...result, ...(diagnostics.length ? { diagnostics } : {}) };
  } finally {
    ctx.close();
  }
}
