import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { renderTextBillingOverview } from '../../output/text/billing.js';
import { createServices } from '../../services/index.js';
import {
  currentShanghaiMonth,
  validateBillingOverviewOptions,
} from '../../services/billing-account.js';
import type { BillingOverviewOptions } from '../../types/billing-account.js';
import { withSpinner } from '../../ui/spinner.js';
import { renderBillingOverviewInk } from '../../ui/BillingOverview.js';
import { registerCommandInterrupt } from '../../utils/command-interrupt.js';
import { CliError, handleError } from '../../utils/errors.js';
import { addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';
import {
  buildBillingOverviewViewModel,
  formatBillingOverviewJson,
} from '../../view-models/billing/overview.js';

export function registerBillingOverviewCommand(parent: Command): void {
  const cmd = parent
    .command('overview')
    .description('Show monthly PAYG, subscription and total billed amounts')
    .option('--from <YYYY-MM>', 'First billing month, inclusive (default: current month)')
    .option('--to <YYYY-MM>', 'Last billing month, inclusive (default: current month)')
    .option('--charge-type <type>', 'Filter by charge type (default: all)', 'all')
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(cmd, 'Show monthly PAYG, subscription and total billed amounts.');
  addHelpSection(cmd, 'Note', [
    'The start month must not be later than the end month.',
    'Amounts are grouped by month and currency. Zero is 0.00; unavailable is null.',
    'Data retrieval is limited to billing periods starting from April 2025. No future months.',
  ]);
  cmd.action(billingOverviewAction(cmd));
}

export function billingOverviewAction(cmd: Command) {
  return async function (this: Command): Promise<void> {
    const current = this ?? cmd;
    const format = resolveFormatFromCommand(current, getEffectiveConfig());
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    const unregister = registerCommandInterrupt(cancel);
    try {
      const raw = current.opts<{ from?: string; to?: string; chargeType: string }>();
      const validationTime = new Date();
      const month = currentShanghaiMonth(validationTime);
      const options = validateBillingOverviewOptions(
        {
          from: raw.from ?? month,
          to: raw.to ?? month,
          chargeType: raw.chargeType,
          signal: controller.signal,
        } as BillingOverviewOptions,
        validationTime,
      );
      ensureAuthenticated();
      const data = await withSpinner(
        'Fetching billing overview',
        () => createServices().billingService.getBillingOverview(options, validationTime),
        format,
      );
      controller.signal.throwIfAborted();
      if (format === 'json') outputJSON(formatBillingOverviewJson(data, options.chargeType));
      else {
        const vm = buildBillingOverviewViewModel(data, options.chargeType);
        if (format === 'text') renderTextBillingOverview(vm);
        else await renderBillingOverviewInk(vm, { signal: controller.signal, onInterrupt: cancel });
      }
      controller.signal.throwIfAborted();
    } catch (error) {
      handleError(
        controller.signal.aborted
          ? new CliError({
              code: 'INTERRUPTED',
              message: 'Billing query cancelled.',
              exitCode: 130,
            })
          : error,
        format,
      );
    } finally {
      process.off('SIGINT', cancel);
      unregister();
      controller.abort();
    }
  };
}
