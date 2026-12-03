import type { Command } from 'commander';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { withSpinner } from '../../ui/spinner.js';
import { buildBillingLimitViewModel, defaultViewContext } from '../../view-models/billing/index.js';
import { renderBillingLimitInk } from '../../ui/BillingLimit.js';
import { renderTextBillingLimit } from '../../output/text/billing.js';
import { handleError } from '../../utils/errors.js';
import { createServices } from '../../services/index.js';
import { addExamples, addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export function registerBillingLimitCommand(parent: Command): void {
  const limit = parent
    .command('limit')
    .description('Show the current PAYG spending limit and alert threshold')
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(limit, 'Show the current PAYG spending limit and alert threshold.');

  addExamples(limit, [formatCmd('billing limit'), formatCmd('billing limit --format json')]);
  addHelpSection(limit, 'Notes', [
    'This command is read-only and uses the current account.',
    'The billing limit is exclusively applicable to Pay-as-you-go (PAYG) billing and excludes any charges generated from subscriptions.',
  ]);
  limit.action(billingLimitAction(limit));
}

export function billingLimitAction(cmd: Command) {
  return async function (this: Command) {
    const config = getEffectiveConfig();
    const format = resolveFormatFromCommand(this ?? cmd, config);

    try {
      ensureAuthenticated();
      const services = createServices();
      const data = await withSpinner(
        'Fetching usage limit',
        () => services.billingService.getUsageLimit(),
        format,
      );

      if (format === 'json') {
        outputJSON(data);
        return;
      }

      const vm = buildBillingLimitViewModel(data, defaultViewContext());
      if (format === 'text') {
        renderTextBillingLimit(vm);
      } else {
        await renderBillingLimitInk(vm);
      }
    } catch (error) {
      handleError(error, format);
    }
  };
}
