import { Option, type Command } from 'commander';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { withSpinner } from '../../ui/spinner.js';
import {
  buildBillingBreakdownViewModel,
  defaultViewContext,
} from '../../view-models/billing/index.js';
import {
  renderBillingBreakdownInk,
  renderBillingBreakdownByPeriodsInk,
} from '../../ui/BillingBreakdown.js';
import {
  renderTextBillingBreakdown,
  renderTextBillingBreakdownByPeriods,
} from '../../output/text/billing.js';
import { handleError, CliError } from '../../utils/errors.js';
import { normalizeToFullDate, resolveDateRange } from '../../utils/date.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { integerOption } from '../../utils/integer-option.js';
import { createServices } from '../../services/index.js';
import { billingBreakdownNote } from './deprecation.js';
import { addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';
import {
  defaultCurrentMonthCycle,
  defaultMonthRange,
  parseChargeType,
  parseGranularity,
  parseGroupBy,
} from './shared.js';

export function registerBillingBreakdownCommand(parent: Command): void {
  const breakdown = parent
    .command('breakdown')
    .description('Consumption breakdown (deprecated; use billing payg-breakdown)')
    .option('--granularity <g>', 'Aggregation granularity (default: month)', 'month')
    .addOption(
      new Option('--group-by <dim>', 'Group by model or API Key (default: model)')
        .choices(['model', 'api-key'])
        .default('model'),
    )
    .option('--from <date>', 'Start date, inclusive (YYYY-MM-DD / YYYY-MM)')
    .option('--to <date>', 'End date, inclusive (YYYY-MM-DD / YYYY-MM)')
    .option('--period <preset>', 'Date preset or month (YYYY-MM)')
    .addOption(
      new Option('--charge-type <type>', 'Filter by charge type (default: all)')
        .choices(['all', 'subscription', 'payg'])
        .default('all'),
    )
    .option('--top <n>', 'Top N rows (1-20, default: 10)', '10')
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(breakdown, 'Break down consumption by model or API key.');
  addHelpSection(breakdown, 'Note', [billingBreakdownNote()]);
  breakdown.action(billingBreakdownAction(breakdown));
}

export function billingBreakdownAction(cmd: Command) {
  return async function (this: Command, options: Record<string, unknown>) {
    const config = getEffectiveConfig();
    const format = resolveFormatFromCommand(this ?? cmd, config);

    let groupBy: ReturnType<typeof parseGroupBy>;
    let chargeType: ReturnType<typeof parseChargeType>;
    let granularity: ReturnType<typeof parseGranularity>;
    let top: number;
    try {
      top = integerOption(options.top, '--top', 10, 20);
      groupBy = parseGroupBy(options.groupBy);
      chargeType = parseChargeType(options.chargeType);
      granularity = parseGranularity(options.granularity, 'month');
      for (const flag of ['from', 'to'] as const) {
        const value = options[flag];
        if (value === undefined) continue;
        const day =
          typeof value === 'string' && value.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(value);
        const month =
          typeof value === 'string' && value.length === 7 && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
        const fullDate = day ? value : month ? `${value}-01` : '';
        const parsed = Date.parse(`${fullDate}T00:00:00Z`);
        if (
          (!day && !(month && granularity === 'month')) ||
          !Number.isFinite(parsed) ||
          new Date(parsed).toISOString().slice(0, 10) !== fullDate
        )
          throw new CliError({
            code: 'INVALID_ARGUMENT',
            message: `Invalid date format. --${flag} must be a valid ${granularity === 'month' ? 'YYYY-MM or YYYY-MM-DD' : 'YYYY-MM-DD'} date.`,
            exitCode: 4,
          });
      }
    } catch (err) {
      handleError(err, format);
      return;
    }

    let from: string;
    let to: string;
    if (options.from !== undefined || options.to !== undefined || options.period !== undefined) {
      if (
        options.period !== undefined &&
        (typeof options.period !== 'string' || !isValidPeriod(options.period))
      ) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: `Invalid --period "${options.period}": must be one of: today, yesterday, week, this-week, month, this-month, last-month, quarter, year, or YYYY-MM format.`,
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
      try {
        const range = resolveDateRange({
          from: typeof options.from === 'string' ? options.from : undefined,
          to: typeof options.to === 'string' ? options.to : undefined,
          period: typeof options.period === 'string' ? options.period : undefined,
        });
        from = range.from;
        to = range.to;
      } catch (err) {
        handleError(err, format);
        return;
      }
    } else {
      const range = granularity === 'month' ? defaultCurrentMonthCycle() : defaultMonthRange();
      from = range.from;
      to = range.to;
    }

    if (options.period && !options.from && !options.to) {
      const isShortPeriod = isShortNamedPeriod(String(options.period), from, to);

      const cmdInstance = this ?? cmd;
      const granularitySource = cmdInstance.getOptionValueSource('granularity');
      if (isShortPeriod) {
        if (granularitySource === 'cli' && granularity === 'month') {
          handleError(
            new CliError({
              code: 'INVALID_ARGUMENT',
              message:
                'Parameter conflict: --period less than a month is incompatible with --granularity month.',
              exitCode: EXIT_CODES.INVALID_ARGUMENT,
            }),
            format,
          );
          return;
        }
        if (granularitySource !== 'cli') {
          granularity = 'day';
        }
      } else if (granularitySource === 'cli' && granularity === 'day') {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message:
              'Parameter conflict: --period spans 31+ days, incompatible with --granularity day (max 31 days).',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    }

    const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
    const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
    const validDate = (v: string) => monthPattern.test(v) || dayPattern.test(v);
    if (granularity === 'month') {
      if ((options.from && !validDate(from)) || (options.to && !validDate(to))) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: 'Invalid date format. Expected YYYY-MM for month granularity.',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    } else {
      if ((options.from && !dayPattern.test(from)) || (options.to && !dayPattern.test(to))) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: 'Invalid date format. Expected YYYY-MM-DD for day granularity.',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    }

    from = normalizeToFullDate(from, 'start');
    to = normalizeToFullDate(to, 'end');

    const fromDate = new Date(from);
    const toDate = new Date(to);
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
    if (granularity === 'month') {
      const monthDiff =
        (toDate.getFullYear() - fromDate.getFullYear()) * 12 +
        (toDate.getMonth() - fromDate.getMonth());
      if (monthDiff > 12) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: 'Time range cannot exceed 12 months.',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    } else {
      const diffMs = toDate.getTime() - fromDate.getTime();
      const diffDays = diffMs / (1000 * 60 * 60 * 24) + 1;
      if (diffDays > 31) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: 'Time range cannot exceed 31 days for day granularity.',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    }

    try {
      ensureAuthenticated();
      const services = createServices();

      const isMultiPeriod = detectMultiPeriod(from, to, granularity);

      if (isMultiPeriod) {
        const periodsData = await withSpinner(
          'Fetching consumption breakdown',
          () =>
            services.billingService.getConsumeBreakdownByPeriods({
              groupBy,
              from,
              to,
              chargeType,
              top,
              granularity,
            }),
          format,
        );

        if (format === 'json') {
          outputJSON({ ...periodsData, note: billingBreakdownNote() });
          return;
        }

        if (format === 'text') {
          renderTextBillingBreakdownByPeriods(periodsData, defaultViewContext());
        } else {
          await renderBillingBreakdownByPeriodsInk(periodsData, defaultViewContext());
        }
      } else {
        const data = await withSpinner(
          'Fetching consumption breakdown',
          () =>
            services.billingService.getConsumeBreakdown({
              groupBy,
              from,
              to,
              chargeType,
              top,
              granularity,
            }),
          format,
        );

        if (format === 'json') {
          outputJSON({ ...data, note: billingBreakdownNote() });
          return;
        }

        const vm = buildBillingBreakdownViewModel(data, defaultViewContext());
        if (format === 'text') {
          renderTextBillingBreakdown(vm);
        } else {
          await renderBillingBreakdownInk(vm);
        }
      }
      console.error(`Note: ${billingBreakdownNote()}`);
    } catch (error) {
      handleError(error, format);
    }
  };
}

// Named presets shorter than a month; aliases mirror parsePeriod's normalization.
const SHORT_NAMED_PERIODS = new Set(['today', 'yesterday', 'week', 'this-week']);
// Named presets spanning a month or more, regardless of the current date.
const LONG_NAMED_PERIODS = new Set(['month', 'this-month', 'last-month', 'quarter', 'year']);

/**
 * Classify a --period preset as "shorter than a month" by its semantic name
 * rather than the elapsed days of the resolved range, so e.g. `quarter` stays
 * a long period even on the first days of a quarter. Custom YYYY-MM periods
 * fall back to the actual span in days.
 */
function isShortNamedPeriod(period: string, from: string, to: string): boolean {
  if (SHORT_NAMED_PERIODS.has(period)) return true;
  if (LONG_NAMED_PERIODS.has(period)) return false;
  const spanFrom = new Date(normalizeToFullDate(from, 'start'));
  const spanTo = new Date(normalizeToFullDate(to, 'end'));
  const spanDays = (spanTo.getTime() - spanFrom.getTime()) / (1000 * 60 * 60 * 24);
  return spanDays < 31;
}

function detectMultiPeriod(from: string, to: string, granularity: 'day' | 'month'): boolean {
  if (granularity === 'month') {
    // multi-period if dates span more than one calendar month
    const fromMonth = from.substring(0, 7);
    const toMonth = to.substring(0, 7);
    return fromMonth !== toMonth;
  }
  // day granularity: multi-period if dates span more than one day
  const fromDay = from.substring(0, 10);
  const toDay = to.substring(0, 10);
  return fromDay !== toDay;
}

const VALID_PERIOD_PRESETS = new Set([
  'today',
  'yesterday',
  'week',
  'this-week',
  'month',
  'this-month',
  'last-month',
  'quarter',
  'year',
]);

function isValidPeriod(period: string): boolean {
  if (VALID_PERIOD_PRESETS.has(period)) return true;
  return period.length === 7 && /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}
