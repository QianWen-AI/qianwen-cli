import {
  commercialTableLayout,
  commercialFooterLines,
  commercialNoteLines,
  COMMERCIAL_MIN_WIDTHS,
} from '../../ui/commercialOutput.js';
import React from 'react';
import { isCompleteSinglePage } from '../../view-models/pagination.js';
import type { Command } from 'commander';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { withSpinner } from '../../ui/spinner.js';
import { createServices } from '../../services/index.js';
import { buildSubscriptionOrdersViewModel } from '../../view-models/subscription/index.js';
import {
  renderSubscriptionOrdersInk,
  SUBSCRIPTION_ORDERS_COLUMNS,
  buildSubscriptionOrdersRows,
  subscriptionOrderPageLines,
  subscriptionOrderSpec,
} from '../../ui/SubscriptionOrders.js';
import { renderTextSubscriptionOrders } from '../../output/text/subscription.js';
import { handleError, CliError, HandledError } from '../../utils/errors.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import type { OrderType } from '../../types/subscription.js';
import { InteractiveTable } from '../../ui/InteractiveTable.js';
import { renderInteractive } from '../../ui/render.js';
import { site } from '../../site.js';
import { TOKENPLAN_SOLO_ADDON_COMMODITY } from '../../types/api-routes.js';
import { BillingQueryContext } from '../../services/billing-query.js';
import { registerCommandInterrupt } from '../../utils/command-interrupt.js';
import { formatAsiaShanghaiDate } from '../../utils/date.js';
import { formatSubscriptionOrdersJson } from '../../view-models/subscription/orders.js';
import { addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';
import { integerOption } from '../../utils/integer-option.js';

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const DEFAULT_DATE_NOTE = 'Displays data from the last 30 days by default.';

const VALID_TYPE: OrderType[] = ['purchase', 'renew', 'upgrade', 'refund'];
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function invalidArgument(message: string, format: 'json' | 'table' | 'text'): never {
  return handleError(
    new CliError({
      code: 'INVALID_ARGUMENT',
      message,
      exitCode: EXIT_CODES.INVALID_ARGUMENT,
    }),
    format,
  );
}

function validateDateOption(
  name: '--from' | '--to',
  value: unknown,
  format: 'json' | 'table' | 'text',
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) {
    invalidArgument(`${name} must be a valid date in YYYY-MM-DD format.`, format);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    invalidArgument(`${name} must be a valid date in YYYY-MM-DD format.`, format);
  }
  const today = formatAsiaShanghaiDate(Date.now());
  const current = new Date(`${today}T00:00:00.000Z`);
  const earliest = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - 11, 1))
    .toISOString()
    .slice(0, 10);
  if (value < earliest || value > today) {
    invalidArgument(`${name} must be within the latest 12 months and not in the future.`, format);
  }
  return value;
}

export function registerSubscriptionOrdersCommand(parent: Command): void {
  const orders = parent
    .command('orders')
    .description("List subscription orders or expand an order's details")
    .option('--from <date>', 'Start date, inclusive (YYYY-MM-DD)')
    .option('--to <date>', 'End date, inclusive (YYYY-MM-DD)')
    .option('--type <kind>', 'Filter by order type')
    .option('--order-id <id>', 'Exact order ID (1-19 digits); no default date restriction')
    .option(
      '--payment-status <state>',
      'Filter by payment status; paid excludes refunds, including those shown as paid',
    )
    .option('--detail', 'Expand order details (requires --order-id)')
    .option('--page <n>', 'Page number, 1-10000 (default: 1)', String(DEFAULT_PAGE))
    .option(
      '--page-size <n>',
      `Rows per page, 1-${MAX_PAGE_SIZE} (default: ${DEFAULT_PAGE_SIZE})`,
      String(DEFAULT_PAGE_SIZE),
    )
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(
    orders,
    "List subscription orders or expand an order's details. A paid order does not mean the subscription is active.",
  );
  addHelpSection(orders, 'Date range', [
    'Dates filter order creation time, not payment time (Asia/Shanghai).',
    'Default: last 30 days, including today, unless a date or --order-id is supplied.',
    'Dates: last 12 months only; no future dates; --from <= --to.',
  ]);
  addHelpSection(orders, 'Order filters', [
    '--type refund cannot be combined with --payment-status paid.',
  ]);
  orders.action(subscriptionOrdersAction(orders));
}

export function subscriptionOrdersAction(cmd: Command) {
  return async function (this: Command, options: Record<string, unknown>) {
    const config = getEffectiveConfig();
    const format = resolveFormatFromCommand(this ?? cmd, config);

    let page: number;
    let pageSize: number;
    try {
      page = integerOption(options.page, '--page', DEFAULT_PAGE, 10_000);
      pageSize = integerOption(options.pageSize, '--page-size', DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    } catch (error) {
      handleError(error, format);
      return;
    }
    let type: OrderType | undefined;
    if (options.type !== undefined) {
      if (typeof options.type !== 'string' || !(VALID_TYPE as string[]).includes(options.type)) {
        invalidArgument('--type must be purchase, renew, upgrade or refund.', format);
      }
      type = options.type as OrderType;
    }
    let from = validateDateOption('--from', options.from, format);
    let to = validateDateOption('--to', options.to, format);
    if (from && to && from > to) {
      invalidArgument('--from must be earlier than or equal to --to.', format);
    }
    let orderId: string | undefined;
    if (options.orderId !== undefined) {
      if (typeof options.orderId !== 'string' || !/^[0-9]{1,19}$/.test(options.orderId.trim()))
        invalidArgument('--order-id must contain 1-19 digits.', format);
      orderId = options.orderId.trim();
    }
    if (options.detail && !orderId)
      invalidArgument('--detail requires a non-empty --order-id.', format);
    const usesDefaultDateRange = !from && !to && !orderId;
    if (usesDefaultDateRange) {
      to = formatAsiaShanghaiDate(Date.now());
      from = new Date(Date.parse(`${to}T00:00:00.000Z`) - 29 * 86_400_000)
        .toISOString()
        .slice(0, 10);
    }
    const paymentStatus = options.paymentStatus;
    if (
      paymentStatus !== undefined &&
      (typeof paymentStatus !== 'string' || !['paid', 'unpaid', 'canceled'].includes(paymentStatus))
    )
      invalidArgument('--payment-status must be paid, unpaid or canceled.', format);
    if (type === 'refund' && paymentStatus === 'paid')
      invalidArgument('--type refund cannot be combined with --payment-status paid.', format);
    const commodityCodeList = [
      site.features.tokenPlanCommodityCodes.teams,
      site.features.tokenPlanCommodityCodes.addon,
      site.features.tokenPlanCommodityCodes.soloBuy,
      TOKENPLAN_SOLO_ADDON_COMMODITY,
    ]
      .filter(Boolean)
      .join(',');

    const controller = new AbortController();
    const cancel = () => controller.abort();
    const unregister = registerCommandInterrupt(cancel);
    process.on('SIGINT', cancel);
    try {
      ensureAuthenticated();
      const { subscriptionService } = createServices();
      const queryOptions = {
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(type ? { type } : {}),
        ...(orderId ? { orderId } : {}),
        ...(paymentStatus
          ? { paymentStatus: paymentStatus as 'paid' | 'unpaid' | 'canceled' }
          : {}),
        ...(options.detail ? { detail: true } : {}),
        pageSize,
        commodityCodeList,
        signal: controller.signal,
      };
      // The deadline bounds a page fetch, not the user's time reading the table.
      const fetchPage = async (p: number) => {
        const context = new BillingQueryContext(controller.signal);
        try {
          const result = await subscriptionService.listOrders(
            { ...queryOptions, page: p },
            context,
          );
          return usesDefaultDateRange ? { ...result, note: DEFAULT_DATE_NOTE } : result;
        } finally {
          context.close();
        }
      };
      const result = await withSpinner(
        'Fetching subscription orders',
        () => fetchPage(page),
        format,
      );
      controller.signal.throwIfAborted();

      if (format === 'json') {
        outputJSON(formatSubscriptionOrdersJson(result));
        return;
      }

      const vm = buildSubscriptionOrdersViewModel(result);
      if (format === 'text') {
        renderTextSubscriptionOrders(vm);
      } else if (
        process.stdin.isTTY &&
        process.stdout.isTTY &&
        !vm.isEmpty &&
        !isCompleteSinglePage({
          ...vm.pagination,
          totalCount: vm.pagination.total,
          itemCount: vm.rows.length,
        })
      ) {
        let pageError: unknown;
        let staticPage: number | undefined;
        const initialRows = buildSubscriptionOrdersRows(vm);
        const pageSummaries = new Map([[page, vm.pagingNote]]);
        const pageDetails = new Map([[page, vm]]);
        const loadPage = async (p: number): Promise<Record<string, string>[]> => {
          if (p === page) return initialRows;
          const r = await fetchPage(p);
          controller.signal.throwIfAborted();
          const next = buildSubscriptionOrdersViewModel(r);
          pageSummaries.set(p, next.pagingNote);
          pageDetails.set(p, next);
          return buildSubscriptionOrdersRows(next);
        };
        await renderInteractive(
          React.createElement(InteractiveTable, {
            columns: SUBSCRIPTION_ORDERS_COLUMNS,
            totalItems: vm.pagination.total,
            perPage: pageSize,
            loadPage,
            initialPage: page,
            initialRows,
            title: 'SUBSCRIPTION ORDERS',
            contentPadding: 0,
            formatSummary: (summary: string, _p: number, width: number) =>
              commercialFooterLines(
                summary,
                width,
                commercialTableLayout(
                  SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
                  [[]],
                  width,
                  { minWidths: COMMERCIAL_MIN_WIDTHS.orders },
                ).narrow,
              ),
            footerNotes: (p: number, width: number) => {
              const narrow = commercialTableLayout(
                SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
                [[]],
                width,
                { minWidths: COMMERCIAL_MIN_WIDTHS.orders },
              ).narrow;
              const notes = [
                ...(narrow
                  ? ['Widen the terminal and rerun the command to view this section as a table.']
                  : []),
                ...(pageDetails.get(p)
                  ? (subscriptionOrderSpec(pageDetails.get(p)!).notes ?? [])
                  : []),
              ];
              return notes.length ? ['', ...commercialNoteLines(notes, width)] : [];
            },
            paginationSummary: (p: number) => pageSummaries.get(p),
            renderPageLines: (rows: Record<string, string>[], width: number, p?: number) =>
              subscriptionOrderPageLines(
                rows,
                width,
                ((p ?? page) - 1) * pageSize,
                pageDetails.get(p ?? page),
              ),
            signal: controller.signal,
            onInterrupt: cancel,
            onStaticFallback: (p: number) => {
              staticPage = p;
            },
            onLoadError: (error: unknown) => {
              pageError = error;
            },
          }),
          { repaintOnResize: true },
        );
        if (pageError) throw pageError;
        controller.signal.throwIfAborted();
        if (staticPage !== undefined)
          await renderSubscriptionOrdersInk(pageDetails.get(staticPage)!);
      } else {
        await renderSubscriptionOrdersInk(vm);
      }
    } catch (error) {
      if (error instanceof HandledError) throw error;
      if (controller.signal.aborted)
        handleError(
          new CliError({
            code: 'INTERRUPTED',
            message: 'Subscription order query cancelled.',
            exitCode: 130,
          }),
          format,
        );
      handleError(error, format);
    } finally {
      controller.abort();
      process.off('SIGINT', cancel);
      unregister();
    }
  };
}
