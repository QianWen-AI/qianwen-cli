import type { Command } from 'commander';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import {
  renderTextBillingFeeTypes,
  renderTextBillingPaygBreakdown,
} from '../../output/text/billing.js';
import { createServices } from '../../services/index.js';
import {
  validateBillingPaygOptions,
  type BillingPaygCollectionCache,
} from '../../services/billing-payg-service.js';
import {
  BILLING_FILTER_DIMENSIONS,
  type BillingFilterSelector,
  type BillingPaygFilter,
  type BillingPaygOptions,
} from '../../types/billing-payg.js';
import { withSpinner } from '../../ui/spinner.js';
import { renderBillingPaygBreakdown } from '../../ui/BillingPaygBreakdown.js';
import { renderBillingFeeTypes } from '../../ui/BillingFeeTypes.js';
import { registerCommandInterrupt } from '../../utils/command-interrupt.js';
import { addExamples, addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';
import { CliError, HandledError, handleError } from '../../utils/errors.js';
import { integerOption } from '../../utils/integer-option.js';
import { buildBillingPaygBreakdownViewModel } from '../../view-models/billing/payg-breakdown.js';
import { buildBillingFilterValuesViewModel } from '../../view-models/billing/filter-options.js';

function collectFilter(value: string, previous: BillingPaygFilter | undefined): BillingPaygFilter {
  return previous === undefined
    ? value
    : [...(typeof previous === 'string' ? [previous] : previous), value];
}

export function registerBillingPaygBreakdownCommand(parent: Command): void {
  const cmd = parent
    .command('payg-breakdown')
    .description('Show monthly PAYG bills or daily charge items')
    .option('--granularity <unit>', 'Aggregation granularity (required for bills)')
    .option('--from <date>', 'Start date, inclusive (YYYY-MM / YYYY-MM-DD)')
    .option('--to <date>', 'End date, inclusive (YYYY-MM / YYYY-MM-DD)')
    .option(
      '--service <name-or-code>',
      'Service name or commodity code (names ignore case); repeatable; e.g. "Model Inference"',
      collectFilter,
    )
    .option('--model <name>', 'Base model name; e.g. qwen3.8-max', collectFilter)
    .option('--api-key-id <id>', 'Filter by exact API Key ID (day only); repeatable', collectFilter)
    .option('--workspace-id <id>', 'Filter by exact workspace ID (day only)')
    .option(
      '--fee-type <type>',
      'Fee category code (day only); checked against available values; repeatable',
      collectFilter,
    )
    .option(
      '--list-filter-values <dimension>',
      'List filter codes and names; use alone with --format',
    )
    .option(
      '--production-step <code>',
      'Filter by production step code (day only); repeatable',
      collectFilter,
    )
    .option('--page <n>', 'Page number, 1-10000 (default: 1)', '1')
    .option('--page-size <n>', 'Rows per page, 1-100 (default: 20)', '20')
    .option('--format <fmt>', 'Output format (default: auto)');
  addExamples(cmd, [
    'qianwen billing payg-breakdown --granularity month',
    'qianwen billing payg-breakdown --granularity day --format json',
  ]);
  setLongDescription(cmd, 'Show monthly PAYG bills or daily charge items.');
  addHelpSection(cmd, 'Date range', [
    'Dates use Asia/Shanghai. Month: YYYY-MM, last 12 months. Day: YYYY-MM-DD, last 30 days or the current month, including today.',
    'Default range: this month. Daily details include the first day of this month through today.',
    'Default end: this month / today (month / day).',
  ]);
  addHelpSection(cmd, 'Pagination', [
    'Day: fetch only the requested page.',
    'Month: group bills by service and model before paginating.',
  ]);
  addHelpSection(cmd, 'Filter values', [
    'Provided service, model, fee type and production step filters are automatically validated against available account values before bills are queried.',
    'Invalid values report the available codes and names.',
    'API key IDs and workspace IDs are sent as exact filters. A successful query with no matches returns an empty result.',
    'Use --list-filter-values service|model|api-key|production-step|fee-type without granularity, dates, filters or pagination flags.',
    'Options come from the last 12 months of account history.',
  ]);
  cmd.action(billingPaygBreakdownAction(cmd));
}

export function billingPaygBreakdownAction(cmd: Command) {
  return async function (this: Command): Promise<void> {
    const current = this ?? cmd;
    const format = resolveFormatFromCommand(current, getEffectiveConfig());
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    const unregister = registerCommandInterrupt(cancel);
    const collection: BillingPaygCollectionCache = {};
    try {
      const raw = current.opts<
        Omit<BillingPaygOptions, 'page' | 'pageSize'> & {
          page?: string;
          pageSize?: string;
          listFilterValues?: string;
        }
      >();
      const selector = raw.listFilterValues;
      if (selector !== undefined) {
        if (!Object.hasOwn(BILLING_FILTER_DIMENSIONS, selector))
          throw new CliError({
            code: 'INVALID_ARGUMENT',
            message:
              '--list-filter-values must be service, model, api-key, production-step or fee-type.',
            exitCode: 4,
          });
        const conflicting = current.options.find((option) => {
          const name = option.attributeName();
          return (
            name !== 'listFilterValues' &&
            name !== 'format' &&
            current.getOptionValue(name) !== undefined &&
            current.getOptionValueSource(name) !== 'default'
          );
        });
        if (conflicting)
          throw new CliError({
            code: 'INVALID_ARGUMENT',
            message: `--list-filter-values cannot be combined with ${conflicting.long}. Use it alone with --format.`,
            exitCode: 4,
          });
        ensureAuthenticated();
        const result = await withSpinner(
          'Fetching filter values...',
          () =>
            createServices().billingService.getPaygFilterValues(
              BILLING_FILTER_DIMENSIONS[selector as BillingFilterSelector],
              controller.signal,
            ),
          format === 'table' ? 'table' : 'json',
        );
        controller.signal.throwIfAborted();
        if (format === 'json') outputJSON(result);
        else {
          const vm = buildBillingFilterValuesViewModel(result, selector as BillingFilterSelector);
          if (format === 'text') renderTextBillingFeeTypes(vm);
          else await renderBillingFeeTypes(vm);
        }
        controller.signal.throwIfAborted();
        return;
      }
      const validationTime = new Date();
      const options = validateBillingPaygOptions(
        {
          ...raw,
          page: integerOption(raw.page, '--page', 1, 10000),
          pageSize: integerOption(raw.pageSize, '--page-size', 20, 100),
          signal: controller.signal,
        },
        validationTime,
        undefined,
        true,
      );
      ensureAuthenticated();
      const service = createServices().billingService;
      const loadPage = (page: number) =>
        service.getPaygBillBreakdown({ ...options, page }, validationTime, collection);
      const result = await withSpinner(
        'Fetching PAYG bills...',
        () => loadPage(options.page),
        format === 'table' ? 'table' : 'json',
      );
      controller.signal.throwIfAborted();
      if (format === 'json') outputJSON(result);
      else {
        const displayFilters = {
          service: raw.service,
          model: options.model,
          apiKeyId: options.apiKeyId,
          workspaceId: options.workspaceId,
          feeType: options.feeType,
          productionStep: options.productionStep,
        };
        const vm = buildBillingPaygBreakdownViewModel(result, options.granularity, displayFilters);
        if (format === 'text') renderTextBillingPaygBreakdown(vm);
        else
          await renderBillingPaygBreakdown(vm, {
            loadPage: async (page) =>
              buildBillingPaygBreakdownViewModel(
                await loadPage(page),
                options.granularity,
                displayFilters,
              ),
            signal: controller.signal,
            onInterrupt: cancel,
          });
      }
      controller.signal.throwIfAborted();
    } catch (error) {
      if (error instanceof HandledError) throw error;
      if (controller.signal.aborted)
        handleError(
          new CliError({
            code: 'INTERRUPTED',
            message: 'PAYG bill query cancelled.',
            exitCode: 130,
          }),
          format,
        );
      handleError(error, format);
    } finally {
      controller.abort();
      delete collection.rows;
      delete collection.dayPages;
      delete collection.nbid;
      delete collection.filterOptions;
      delete collection.names;
      delete collection.budget;
      process.off('SIGINT', cancel);
      unregister();
    }
  };
}
