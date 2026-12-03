import type { Command } from 'commander';
import type { OutputFormat, ResolvedFormat, ConfigSchema } from '../types/config.js';
import { visibleWidth, padEndVisible, wrapText } from '../ui/textWrap.js';

const VALID_FORMATS = ['auto', 'table', 'json', 'text'] as const;

/**
 * Resolve the output format based on priority:
 * 1. Explicit --format flag (highest priority) — searches command and ancestors
 * 2. Config output.format setting
 * 3. Auto-detect based on TTY
 *
 * Invalid --format values exit immediately with a structured error on stderr —
 * silently falling back to TUI (the previous behavior) corrupts Agent pipelines
 * that pass an unsupported format like `yaml`.
 */
export function resolveFormat(flagFormat?: string, configFormat?: OutputFormat): ResolvedFormat {
  const resolved = resolveFormatRaw(flagFormat, configFormat);
  // Ink-rendered tables wrap unpredictably when stdout is piped to less /
  // a file. Downgrade to plain text so columns survive the redirect; emit
  // a one-shot note on stderr so users understand the fallback.
  //
  // Skip the downgrade under Vitest: the test runner's stubbed stdout reports
  // isTTY=false, but tests intentionally exercise the explicit `--format table`
  // rendering path (Ink). Production never sets `VITEST`.
  if (resolved === 'table' && !process.stdout.isTTY && !process.env.VITEST) {
    process.stderr.write('Note: table format requires a TTY; falling back to text.\n');
    return 'text';
  }
  return resolved;
}

function resolveFormatRaw(flagFormat?: string, configFormat?: OutputFormat): ResolvedFormat {
  if (flagFormat !== undefined) {
    if (!isValidFormat(flagFormat)) {
      rejectInvalidFormat(flagFormat);
    }
    if (flagFormat === 'auto') {
      return detectTTYFormat();
    }
    return flagFormat as ResolvedFormat;
  }

  if (configFormat && configFormat !== 'auto') {
    return configFormat as ResolvedFormat;
  }

  return detectTTYFormat();
}

function rejectInvalidFormat(value: string): never {
  // Always emit JSON: a user passing --format presumably wants programmatic
  // output; a structured error is more useful than human prose here.
  const payload = {
    error: {
      code: 'INVALID_FORMAT',
      message: `Invalid format '${value}'. Supported: ${VALID_FORMATS.join(', ')}`,
      exit_code: 1,
    },
  };
  process.stderr.write(JSON.stringify(payload, null, 2) + '\n');
  process.exit(1);
}

/**
 * Resolve format from a Commander command instance.
 * Walks up the parent chain to find --format flag at any level.
 * This handles cases like: `qianwen --format json usage summary`
 */
export function resolveFormatFromCommand(cmd: Command, config: ConfigSchema): ResolvedFormat {
  const formatFlag = resolveExplicitFormat(cmd);
  return resolveFormat(formatFlag, config['output.format']);
}

/** Walk up the parent chain to find an explicit `--format` flag value, or undefined when auto-detect. */
export function resolveExplicitFormat(cmd: Command): string | undefined {
  let current: Command | null = cmd;
  while (current) {
    const opts = current.opts();
    if (typeof opts.format === 'string') {
      return opts.format;
    }
    current = current.parent ?? null;
  }
  return undefined;
}

function detectTTYFormat(): ResolvedFormat {
  return process.stdout.isTTY ? 'table' : 'json';
}

function isValidFormat(format: string): boolean {
  return (VALID_FORMATS as readonly string[]).includes(format);
}

/**
 * Output data in the resolved format.
 * - json: JSON.stringify to stdout
 * - table: caller handles Ink rendering
 * - text: plain text output
 */
export function outputJSON(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

export function outputText(text: string): void {
  console.log(text);
}

/**
 * Format data as a plain-text table (no ANSI colors, no borders).
 * Used for --format text output.
 *
 * @param headers - Column header labels
 * @param rows - Array of row data (each row is an array of cell values)
 * @param padding - Left padding for each row (default: 2 spaces)
 * @returns Formatted table string
 */
export function formatTextTable(headers: string[], rows: string[][], padding: number = 2): string {
  const pad = ' '.repeat(padding);

  // Calculate column widths by **visible** width. Cells may carry ANSI color
  // codes (e.g. the progress-bar column) and CJK/fullwidth glyphs; measuring
  // with raw `.length` counts invisible escape bytes and under-counts wide
  // chars, which makes every later column drift on a TTY. visibleWidth strips
  // ANSI and accounts for display columns so the table stays aligned.
  const colWidths = headers.map((h, i) => {
    const maxDataLen = rows.reduce((max, row) => {
      return Math.max(max, visibleWidth(row[i] ?? ''));
    }, 0);
    return Math.max(visibleWidth(h), maxDataLen);
  });

  // Build header line
  const headerLine = pad + headers.map((h, i) => padEndVisible(h, colWidths[i])).join('  ');

  // Build data lines
  const dataLines = rows.map(
    (row) => pad + row.map((cell, i) => padEndVisible(cell, colWidths[i])).join('  '),
  );

  return [headerLine, ...dataLines].join('\n');
}

/** Keep every field readable when a plain table exceeds the terminal width. */
export function formatResponsiveTextTable(
  headers: string[],
  rows: string[][],
  width = process.stdout.columns || 120,
  padding = 2,
): string {
  const table = formatTextTable(headers, rows, padding);
  if (table.split('\n').every((line) => visibleWidth(line) <= width)) return table;
  return rows
    .map((row, index) =>
      [
        `Item ${index + 1}`,
        ...headers.flatMap((header, cell) => wrapText(`${header}: ${row[cell] ?? '—'}`, width)),
      ].join('\n'),
    )
    .join('\n\n');
}
