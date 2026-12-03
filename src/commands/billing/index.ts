import type { Command } from 'commander';
import { registerBillingLimitCommand } from './limit.js';
import { registerBillingBreakdownCommand } from './breakdown.js';
import { registerBillingSummaryCommand } from './summary.js';
import { registerBillingBalanceCommands } from './balance/index.js';
import { registerBillingOverviewCommand } from './overview.js';
import { registerBillingTotalDueCommand } from './total-due.js';
import { registerBillingPaygBreakdownCommand } from './payg-breakdown.js';
import { addExamples, setAllowedValuesHelp } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export function registerBillingCommands(program: Command): void {
  const billing = program
    .command('billing')
    .description('Inspect billed amounts, PAYG details, outstanding balances and spending limits');

  // Registration order drives `billing --help`: list the supported commands
  // first so the deprecated pair is not what users reach for.
  registerBillingOverviewCommand(billing);
  registerBillingTotalDueCommand(billing);
  registerBillingPaygBreakdownCommand(billing);
  registerBillingLimitCommand(billing);
  registerBillingBalanceCommands(billing);
  registerBillingBreakdownCommand(billing);
  registerBillingSummaryCommand(billing);
  setAllowedValuesHelp(billing, {
    'billing overview': { '--charge-type': ['all', 'payg', 'subscription'] },
    'billing total-due': {},
    'billing limit': {},
    'billing balance summary': {},
    'billing summary': { '--charge-type': ['all', 'subscription', 'payg'] },
    'billing breakdown': {
      '--granularity': ['day', 'month'],
      '--group-by': ['model', 'api-key'],
      '--charge-type': ['all', 'subscription', 'payg'],
      '--period': [
        'today',
        'yesterday',
        'week',
        'this-week',
        'month',
        'this-month',
        'last-month',
        'quarter',
        'year',
      ],
    },
    'billing payg-breakdown': {
      '--granularity': ['month', 'day'],
      '--list-filter-values': ['service', 'model', 'api-key', 'production-step', 'fee-type'],
    },
  });

  const newExamples: Record<string, string[]> = {
    overview: ['billing overview', 'billing overview --from 2026-10 --to 2026-10 --format json'],
    'total-due': ['billing total-due', 'billing total-due --format json'],
    'payg-breakdown': [
      'billing payg-breakdown --granularity month',
      'billing payg-breakdown --granularity day --format json',
    ],
  };
  for (const [name, examples] of Object.entries(newExamples)) {
    const cmd = billing.commands.find((candidate) => candidate.name() === name);
    if (cmd) addExamples(cmd, examples.map(formatCmd));
  }

  const summary = billing.commands.find((c) => c.name() === 'summary');
  if (summary) {
    addExamples(summary, [
      formatCmd('billing summary'),
      formatCmd('billing summary --from 2026-05 --to 2026-05'),
    ]);
  }

  const breakdown = billing.commands.find((c) => c.name() === 'breakdown');
  if (breakdown) {
    addExamples(breakdown, [
      formatCmd('billing breakdown'),
      formatCmd('billing breakdown --group-by model'),
      formatCmd('billing breakdown --group-by api-key --top 20'),
    ]);
  }

  billing.action(() => {
    billing.outputHelp();
    process.stdout.write('\n');
  });
}
