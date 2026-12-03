import { Option, type Command } from 'commander';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { withSpinner } from '../../ui/spinner.js';
import {
  buildBillingSummaryViewModel,
  defaultViewContext,
} from '../../view-models/billing/index.js';
import { renderBillingSummaryInk } from '../../ui/BillingSummary.js';
import { renderTextBillingSummary } from '../../output/text/billing.js';
import { handleError, CliError } from '../../utils/errors.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { createServices } from '../../services/index.js';
import { defaultCurrentMonthCycle, parseChargeType } from './shared.js';
import { billingSummaryNote } from './deprecation.js';
import { addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function registerBillingSummaryCommand(parent: Command): void {
  const summary = parent
    .command('summary')
    .description('Settled bill totals (deprecated; use billing overview)')
    .option('--from <cycle>', 'Start month, inclusive (YYYY-MM)')
    .option('--to <cycle>', 'End month, inclusive (YYYY-MM)')
    .addOption(
      new Option('--charge-type <type>', 'Filter by charge type (default: all)')
        .choices(['all', 'subscription', 'payg'])
        .default('all'),
    )
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(summary, 'Settled bill totals for an inclusive YYYY-MM cycle window.');
  addHelpSection(summary, 'Note', [billingSummaryNote()]);
  summary.action(billingSummaryAction(summary));
}

export function billingSummaryAction(cmd: Command) {
  return async function (this: Command, options: Record<string, unknown>) {
    const config = getEffectiveConfig();
    const format = resolveFormatFromCommand(this ?? cmd, config);

    let chargeType: ReturnType<typeof parseChargeType>;
    try {
      chargeType = parseChargeType(options.chargeType);
    } catch (error) {
      handleError(error, format);
      return;
    }
    const defaults = defaultCurrentMonthCycle();

    if (
      options.from !== undefined &&
      (typeof options.from !== 'string' ||
        options.from.length !== 7 ||
        !MONTH_PATTERN.test(options.from))
    ) {
      handleError(
        new CliError({
          code: 'INVALID_ARGUMENT',
          message: `Invalid --from "${options.from}": month must be between 01 and 12 (expected format YYYY-MM).`,
          exitCode: EXIT_CODES.INVALID_ARGUMENT,
        }),
        format,
      );
      return;
    }
    if (
      options.to !== undefined &&
      (typeof options.to !== 'string' || options.to.length !== 7 || !MONTH_PATTERN.test(options.to))
    ) {
      handleError(
        new CliError({
          code: 'INVALID_ARGUMENT',
          message: `Invalid --to "${options.to}": month must be between 01 and 12 (expected format YYYY-MM).`,
          exitCode: EXIT_CODES.INVALID_ARGUMENT,
        }),
        format,
      );
      return;
    }

    const from = typeof options.from === 'string' ? options.from : defaults.from;
    const to = typeof options.to === 'string' ? options.to : defaults.to;
    if (from > to) {
      handleError(
        new CliError({
          code: 'INVALID_ARGUMENT',
          message: '--from must not be later than --to.',
          exitCode: 4,
        }),
        format,
      );
      return;
    }

    try {
      ensureAuthenticated();
      const services = createServices();
      const data = await withSpinner(
        'Fetching bill summary',
        () => services.billingService.getSettleBillSummary({ from, to, chargeType }),
        format,
      );

      if (format === 'json') {
        const jsonPayload = {
          period: data.period,
          chargeType: data.chargeType,
          currency: data.currency,
          cycles: data.cycles.map((c) => ({
            billingCycle: c.billingCycle,
            aftertaxAmount: c.settled ? c.aftertaxAmount : null,
            settled: c.settled,
          })),
          totals: {
            aftertaxAmount: data.totals.aftertaxAmount,
          },
          note: billingSummaryNote(),
        };
        outputJSON(jsonPayload);
        return;
      }

      const vm = buildBillingSummaryViewModel(data, defaultViewContext());
      if (format === 'text') {
        renderTextBillingSummary(vm);
      } else {
        await renderBillingSummaryInk(vm);
      }
      console.error(`Note: ${billingSummaryNote()}`);
    } catch (error) {
      handleError(error, format);
    }
  };
}
