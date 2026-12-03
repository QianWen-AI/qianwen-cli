import type { Command } from 'commander';
import { resolveFormatFromCommand, outputJSON } from '../../../output/format.js';
import { getEffectiveConfig } from '../../../config/manager.js';
import { ensureAuthenticated } from '../../../auth/credentials.js';
import { withSpinner } from '../../../ui/spinner.js';
import { buildAccountBalanceViewModel } from '../../../view-models/billing/balance.js';
import { renderBalanceSummaryInk } from '../../../ui/BillingBalanceSummary.js';
import { BALANCE_RECHARGE_NOTE } from '../../../ui/billingCommercial.js';
import { renderTextAccountBalance } from '../../../output/text/billing.js';
import { CliError, handleError } from '../../../utils/errors.js';
import { createServices } from '../../../services/index.js';
import { registerCommandInterrupt } from '../../../utils/command-interrupt.js';
import {
  addExamples,
  addHelpSection,
  setLongDescription,
} from '../../../utils/commander-helpers.js';
import { formatCmd } from '../../../utils/runtime-mode.js';

export function registerBillingBalanceSummaryCommand(parent: Command): void {
  const summary = parent
    .command('summary')
    .description('Show your available balance and its funding components')
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(summary, 'Show your available balance and its funding components.');
  addHelpSection(summary, 'Note', [
    BALANCE_RECHARGE_NOTE,
    'Returns the current account snapshot, including cash, credit, refund ledger and current/prior uncleared amounts.',
  ]);
  addExamples(summary, [
    formatCmd('billing balance summary'),
    formatCmd('billing balance summary --format json'),
  ]);
  summary.action(balanceSummaryAction(summary));
}

export function balanceSummaryAction(cmd: Command) {
  return async function (this: Command) {
    const config = getEffectiveConfig();
    const format = resolveFormatFromCommand(this ?? cmd, config);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    const unregister = registerCommandInterrupt(cancel);

    try {
      ensureAuthenticated();
      const services = createServices();
      const data = await withSpinner(
        'Fetching balance',
        () => services.billingService.getAccountBalance(controller.signal),
        format,
      );

      controller.signal.throwIfAborted();
      if (format === 'json') {
        outputJSON(data);
        return;
      }

      const vm = buildAccountBalanceViewModel(data);
      if (format === 'text') {
        renderTextAccountBalance(vm);
      } else {
        await renderBalanceSummaryInk(vm);
      }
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
