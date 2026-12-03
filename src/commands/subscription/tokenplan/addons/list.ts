import type { Command } from 'commander';
import { ensureAuthenticated } from '../../../../auth/credentials.js';
import { getEffectiveConfig } from '../../../../config/manager.js';
import { outputJSON, resolveFormatFromCommand } from '../../../../output/format.js';
import { renderTextTokenPlanAddons } from '../../../../output/text/tokenplan-addons.js';
import { createServices } from '../../../../services/index.js';
import { validateTokenPlanAddonsOptions } from '../../../../services/tokenplan-addons-service.js';
import type { TokenPlanAddonsOptions } from '../../../../types/tokenplan-addons.js';
import { renderTokenPlanAddons } from '../../../../ui/TokenPlanAddons.js';
import { withSpinner } from '../../../../ui/spinner.js';
import { registerCommandInterrupt } from '../../../../utils/command-interrupt.js';
import { CliError, HandledError, handleError } from '../../../../utils/errors.js';
import { integerOption } from '../../../../utils/integer-option.js';
import { buildTokenPlanAddonsViewModel } from '../../../../view-models/subscription/tokenplan-addons.js';

export function subscriptionTokenPlanAddonsListAction(cmd: Command) {
  return async function (this: Command): Promise<void> {
    const current = this ?? cmd;
    const format = resolveFormatFromCommand(current, getEffectiveConfig());
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    const unregister = registerCommandInterrupt(cancel);
    let close: (() => void) | undefined;
    try {
      const raw = current.opts<{
        edition?: string;
        status?: string;
        page?: string;
        pageSize?: string;
        addonId?: string;
      }>();
      const options = validateTokenPlanAddonsOptions({
        edition: raw.edition,
        status: raw.status,
        addonId: raw.addonId,
        page: integerOption(raw.page, '--page', 1, 10000),
        pageSize: integerOption(raw.pageSize, '--page-size', 10, 100),
        signal: controller.signal,
      } as TokenPlanAddonsOptions);
      ensureAuthenticated();
      const query = createServices().tokenPlanAddonsService.createQuery(options);
      close = query.close;
      const result = await withSpinner(
        'Fetching Token Plan add-ons...',
        () => query.loadPage(options.page),
        format === 'table' ? 'table' : 'json',
      );
      controller.signal.throwIfAborted();
      const vm = buildTokenPlanAddonsViewModel(result, options.edition);
      if (format === 'json') outputJSON(vm.data);
      else if (format === 'text') renderTextTokenPlanAddons(vm);
      else
        await renderTokenPlanAddons(
          vm,
          result.exitCode
            ? undefined
            : {
                loadPage: async (page) => {
                  const next = await query.loadPage(page);
                  if (next.exitCode)
                    throw new CliError({
                      code:
                        next.exitCode === 2
                          ? 'AUTH_REQUIRED'
                          : next.exitCode === 3
                            ? 'NETWORK_ERROR'
                            : 'ADDON_QUERY_UNAVAILABLE',
                      message:
                        'Token Plan add-on query is incomplete. See diagnostics for details.',
                      exitCode: next.exitCode,
                    });
                  return buildTokenPlanAddonsViewModel(next, options.edition);
                },
                signal: controller.signal,
                onInterrupt: cancel,
              },
        );
      controller.signal.throwIfAborted();
      if (result.exitCode) {
        const code =
          result.exitCode === 2
            ? 'AUTH_REQUIRED'
            : result.exitCode === 3
              ? 'NETWORK_ERROR'
              : result.exitCode === 4
                ? 'PROTOCOL_ERROR'
                : 'ADDON_QUERY_UNAVAILABLE';
        throw new CliError({
          code,
          message: 'Token Plan add-on query is incomplete. See diagnostics for details.',
          exitCode: result.exitCode,
        });
      }
    } catch (error) {
      if (error instanceof HandledError) throw error;
      if (controller.signal.aborted)
        handleError(
          new CliError({
            code: 'INTERRUPTED',
            message: 'Token Plan add-on query cancelled.',
            exitCode: 130,
          }),
          format,
        );
      handleError(error, format);
    } finally {
      controller.abort();
      close?.();
      process.off('SIGINT', cancel);
      unregister();
    }
  };
}
