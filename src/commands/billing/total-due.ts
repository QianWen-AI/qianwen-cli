import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { renderTextBillingTotalDue } from '../../output/text/billing.js';
import { createServices } from '../../services/index.js';
import { withSpinner } from '../../ui/spinner.js';
import { renderBillingTotalDueInk } from '../../ui/BillingTotalDue.js';
import { registerCommandInterrupt } from '../../utils/command-interrupt.js';
import { CliError, handleError } from '../../utils/errors.js';
import { addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';
import { buildBillingTotalDueViewModel } from '../../view-models/billing/total-due.js';

export function registerBillingTotalDueCommand(parent: Command): void {
  const cmd = parent
    .command('total-due')
    .description('Show outstanding billed amounts for the current account')
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(cmd, 'Show outstanding billed amounts for the current account.');
  addHelpSection(cmd, 'Notes', ['Amounts are grouped by currency.']);
  cmd.action(billingTotalDueAction(cmd));
}

export function billingTotalDueAction(cmd: Command) {
  return async function (this: Command): Promise<void> {
    const format = resolveFormatFromCommand(this ?? cmd, getEffectiveConfig());
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    const unregister = registerCommandInterrupt(cancel);
    try {
      ensureAuthenticated();
      const data = await withSpinner(
        'Fetching unpaid balances',
        () => createServices().billingService.getBillingTotalDue(controller.signal),
        format,
      );
      controller.signal.throwIfAborted();
      if (format === 'json') outputJSON(data);
      else {
        const vm = buildBillingTotalDueViewModel(data);
        if (format === 'text') renderTextBillingTotalDue(vm);
        else await renderBillingTotalDueInk(vm, { signal: controller.signal, onInterrupt: cancel });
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
