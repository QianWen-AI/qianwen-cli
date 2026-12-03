import { formatCmd } from './runtime-mode.js';

/**
 * Shared deprecation reminder for commands superseded by a newer one.
 *
 * The reminder is a single line: which command is deprecated, that a future
 * release may remove it, and which command to use instead. How the replacement
 * is invoked and where it differs is deliberately left out — that belongs to the
 * replacement's own `--help`, and restating it here would go stale as soon as
 * the replacement changes. It also speaks only for this CLI's own commands, so
 * it never instructs downstream consumers (Skills, scripts, agents).
 *
 * Emission stays with the caller: once per successful invocation, on stderr for
 * table/text and as the top-level JSON `note` for `--format json`. Failures keep
 * their original error envelope and exit code and carry no reminder.
 */
export interface CommandDeprecation {
  /** Deprecated command path, without the binary name: `billing summary`. */
  command: string;
  /** Replacement command path, without the binary name: `billing overview`. */
  replacement: string;
}

/** Build the reminder text. `formatCmd` keeps the replacement pasteable. */
export function buildDeprecationNote(deprecation: CommandDeprecation): string {
  const replacement = formatCmd(deprecation.replacement);
  return `${deprecation.command} is deprecated and may be removed in a future release. Use ${replacement}.`;
}
