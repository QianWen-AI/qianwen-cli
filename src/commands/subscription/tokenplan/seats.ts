import { commercialWidth } from '../../../ui/commercialOutput.js';
import { Option, type Command } from 'commander';
import {
  resolveFormatFromCommand,
  resolveExplicitFormat,
  outputJSON,
} from '../../../output/format.js';
import { integerOption } from '../../../utils/integer-option.js';
import { getEffectiveConfig } from '../../../config/manager.js';
import { ensureAuthenticated } from '../../../auth/credentials.js';
import { withSpinner } from '../../../ui/spinner.js';
import { createServices } from '../../../services/index.js';
import { buildTokenPlanSeatsViewModel } from '../../../view-models/subscription/tokenplan-seats.js';
import {
  renderSubscriptionTokenPlanSeatsInk,
  tokenPlanSeatsLines,
} from '../../../ui/SubscriptionTokenPlanSeats.js';
import { handleError, CliError, HandledError } from '../../../utils/errors.js';
import { registerCommandInterrupt } from '../../../utils/command-interrupt.js';
import { setAllowedValuesHelp } from '../../../utils/commander-helpers.js';
import type {
  ListTokenPlanSeatsParams,
  TokenPlanSeatsViewModel,
} from '../../../types/tokenplan-subscription.js';

const VALID_SEAT_TYPES = ['standard', 'pro', 'max'];

function ensureOptions(cmd: Command): void {
  const has = (flag: string) => cmd.options.some((option) => option.long === flag);
  if (!has('--seat-type')) cmd.option('--seat-type <type>', 'Filter by seat type');
  if (!has('--status')) cmd.option('--status <state>', 'Filter by seat status (default: all)');
  if (!has('--assignment')) cmd.option('--assignment <state>', 'Filter by assignment status');
  if (!has('--member-id')) cmd.option('--member-id <id>', 'Filter by exact assigned member ID');
  if (!has('--spec-type'))
    cmd.addOption(new Option('--spec-type <type>', 'Deprecated: use --seat-type').hideHelp());
  else cmd.options.find((option) => option.long === '--spec-type')?.hideHelp();
  if (!has('--page')) cmd.option('--page <n>', 'Page number, 1-10000 (default: 1)');
  if (!has('--page-size')) cmd.option('--page-size <n>', 'Rows per page, 1-100 (default: 20)');
  if (!has('--format')) cmd.option('--format <fmt>', 'Output format (default: table)');
  setAllowedValuesHelp(cmd, {
    [cmd.name()]: {
      '--seat-type': VALID_SEAT_TYPES,
      '--status': ['active', 'expired', 'refunded', 'all'],
      '--assignment': ['assigned', 'unassigned'],
    },
  });
}

function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: 4 });
}

function seatTypeOption(value: unknown, flag: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !VALID_SEAT_TYPES.includes(value.toLowerCase())) {
    invalid(`${flag} must be one of: ${VALID_SEAT_TYPES.join(', ')}`);
  }
  return value.toLowerCase();
}

export function subscriptionTokenPlanSeatsAction(cmd: Command) {
  ensureOptions(cmd);
  return async function (this: Command): Promise<void> {
    const current = this ?? cmd;
    const config = getEffectiveConfig();
    const format =
      resolveExplicitFormat(current) !== undefined
        ? resolveFormatFromCommand(current, config)
        : 'table';
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    const unregister = registerCommandInterrupt(cancel);
    try {
      const options = current.opts<Record<string, unknown>>();
      const seatType = seatTypeOption(options.seatType, '--seat-type');
      const legacyType = seatTypeOption(options.specType, '--spec-type');
      if (seatType && legacyType && seatType !== legacyType)
        invalid('--seat-type and --spec-type must have the same value.');
      const status = options.status ?? 'all';
      if (status !== 'active' && status !== 'expired' && status !== 'refunded' && status !== 'all')
        invalid('--status must be one of: active, expired, refunded, all');
      const assignment = options.assignment;
      if (assignment !== undefined && assignment !== 'assigned' && assignment !== 'unassigned')
        invalid('--assignment must be one of: assigned, unassigned');
      const memberId = options.memberId;
      if (memberId !== undefined && (typeof memberId !== 'string' || !memberId.trim()))
        invalid('--member-id must be a non-empty ID');
      const page = integerOption(options.page, '--page', 1, 10_000);
      const pageSize = integerOption(options.pageSize, '--page-size', 20, 100);
      const params: ListTokenPlanSeatsParams = {
        page,
        pageSize,
        status,
        signal: controller.signal,
      };
      if (seatType) params.seatType = seatType;
      else if (legacyType) params.specType = legacyType;
      if (assignment) params.assignment = assignment;
      if (typeof memberId === 'string') params.memberId = memberId.trim();
      if (format !== 'json') params.clampToLastPage = true;
      if (legacyType)
        process.stderr.write('Warning: --spec-type is deprecated; use --seat-type.\n');
      ensureAuthenticated();
      const service = createServices().subscriptionTokenPlanService;
      const result = await withSpinner(
        'Loading Token Plan seats',
        () => service.listTokenPlanSeats(params),
        format,
      );
      controller.signal.throwIfAborted();
      const totalPages =
        result.page.total > 0 ? Math.ceil(result.page.total / result.page.size) : 1;
      if (page > totalPages && result.page.total > 0) {
        process.stderr.write(
          format === 'json'
            ? `Warning: Requested page ${page} exceeds total pages (${totalPages}). No results to display.\n`
            : `Warning: Requested page ${page} exceeds total pages (${totalPages}), starting from last page.\n`,
        );
      }
      const vm = buildTokenPlanSeatsViewModel(
        result,
        format === 'json' ? 'json' : format === 'text' ? 'text' : 'tui',
      );
      if (format === 'json')
        outputJSON({
          page: vm.page,
          filter: vm.filter,
          items: vm.items,
          diagnostics: vm.diagnostics,
          ...(result.pagination ? { pagination: result.pagination } : {}),
        });
      else if (format === 'text') renderTextTokenPlanSeats(vm);
      else
        await renderSubscriptionTokenPlanSeatsInk(vm, {
          loadPage: async (page) =>
            buildTokenPlanSeatsViewModel(
              await service.listTokenPlanSeats({ ...params, page }),
              'tui',
            ),
          signal: controller.signal,
          onInterrupt: cancel,
        });
      controller.signal.throwIfAborted();
    } catch (error) {
      if (error instanceof HandledError) throw error;
      if (controller.signal.aborted)
        handleError(
          new CliError({
            code: 'INTERRUPTED',
            message: 'Token Plan seat query cancelled.',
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

function renderTextTokenPlanSeats(vm: TokenPlanSeatsViewModel): void {
  console.log(tokenPlanSeatsLines(vm, commercialWidth()).join('\n'));
}
