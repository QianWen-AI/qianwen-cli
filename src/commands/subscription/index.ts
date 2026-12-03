import type { Command } from 'commander';
import { registerSubscriptionStatusCommand } from './status.js';
import { registerSubscriptionOrdersCommand } from './orders.js';
import { registerSubscriptionTokenPlanCommands } from './tokenplan/index.js';
import { addExamples, setAllowedValuesHelp } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export function registerSubscriptionCommands(program: Command): void {
  const subscription = program
    .command('subscription')
    .description('Inspect subscription status and orders');

  registerSubscriptionStatusCommand(subscription);
  registerSubscriptionOrdersCommand(subscription);
  registerSubscriptionTokenPlanCommands(subscription);
  setAllowedValuesHelp(subscription, {
    'subscription orders': {
      '--type': ['purchase', 'renew', 'upgrade', 'refund'],
      '--payment-status': ['paid', 'unpaid', 'canceled'],
    },
    'subscription tokenplan addons list': {
      '--edition': ['individual', 'team'],
      '--status': ['active', 'expired', 'refunded', 'all'],
    },
  });

  const status = subscription.commands.find((c) => c.name() === 'status');
  if (status) {
    addExamples(status, [
      formatCmd('subscription status'),
      formatCmd('subscription status --plan token'),
    ]);
  }

  const tokenplan = subscription.commands.find((c) => c.name() === 'tokenplan');
  if (tokenplan) {
    const tpSeats = tokenplan.commands.find((c) => c.name() === 'seats');
    if (tpSeats) {
      addExamples(tpSeats, [
        formatCmd('subscription tokenplan seats'),
        formatCmd('subscription tokenplan seats --format json'),
        formatCmd('subscription tokenplan seats --assignment unassigned --format json'),
      ]);
    }
  }

  subscription.action(() => {
    subscription.outputHelp();
    process.stdout.write('\n');
  });
}
