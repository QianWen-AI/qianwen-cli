import { stripAnsi, visibleWidth, wrapText } from './textWrap.js';
import { wrappedTableLines } from './wrappedTable.js';
import { theme } from './theme.js';
import { isConHost } from './terminalCompat.js';

export const COMMERCIAL_MIN_WIDTHS = {
  overview: [7, 8, 12, 8, 8],
  totalDue: [14, 8],
  paygMonth: [7, 20, 16, 14, 8],
  paygDay: [10, 9, 10, 10, 10, 6, 14, 19, 10, 8, 6, 14],
  filterValues: [16, 22],
  limit: [7, 8, 15, 8],
  orders: [16, 18, 16, 8, 7, 19, 19, 8, 14],
  seats: [22, 9, 11, 10, 8, 10, 13, 17, 19, 19],
  addons: [12, 8, 19, 19, 13, 17, 13],
} as const;

export interface CommercialTableOptions {
  minWidths?: readonly number[];
  itemOffset?: number;
  styled?: boolean;
}

/** The caller supplies available columns after any terminal padding. */
export function commercialTableLayout(
  headers: string[],
  rows: string[][],
  width: number,
  options: CommercialTableOptions = {},
): { lines: string[]; narrow: boolean } {
  if (!rows.length) return { lines: [], narrow: false };
  const columns = headers.map((header, index) => ({
    key: String(index),
    header: stripAnsi(header),
    minWidth: options.minWidths?.[index],
  }));
  const values = rows.map((row) =>
    Object.fromEntries(
      columns.map((column, index) => [
        column.key,
        options.styled ? (row[index] ?? '—') : stripAnsi(row[index] ?? '—'),
      ]),
    ),
  );
  const lines = wrappedTableLines(
    columns,
    values,
    width,
    new Set(columns.map((column) => column.key)),
    options.styled,
  );
  if (lines) return { lines, narrow: false };
  return {
    narrow: true,
    lines: rows.flatMap((row, index) => [
      ...(index ? [''] : []),
      ...wrapText(`Item ${(options.itemOffset ?? 0) + index + 1}`, width),
      ...columns.flatMap((column, cell) =>
        wrapText(`${column.header}: ${stripAnsi(row[cell] ?? '—')}`, width),
      ),
    ]),
  };
}

export interface CommercialOutputSpec {
  title?: string;
  titleDivider?: string;
  bodyTitle?: string;
  metadata?: string[];
  before?: string[];
  headers: string[];
  rows: string[][];
  minWidths: readonly number[];
  itemOffset?: number;
  wideRows?: string[][];
  emptyMessage?: string;
  after?: string[];
  footer?: string | null;
  wideFooter?: string;
  totals?: string[];
  fields?: { label: string; value: string }[];
  notes?: string[];
  wideNotes?: string[];
  includeNarrowHint?: boolean;
}

export function commercialWidth(columns = process.stdout.columns || 120): number {
  return Math.max(1, columns - (isConHost() ? 1 : 0));
}

export function commercialFooterLines(footer: string, width: number, narrow: boolean): string[] {
  return (
    narrow ? footer.replace(/Showing (\d+) of (\d+)/, 'Showing $1/$2').split(' | ') : [footer]
  ).flatMap((line) => wrapText(line, width));
}

export function commercialNoteLines(notes: string[], width: number): string[] {
  if (!notes.length) return [];
  const values = notes.map((note) => note.replace(/^Note: /, ''));
  return (
    values.length === 1
      ? [`Note: ${values[0]}`]
      : ['Notes:', ...values.map((note, index) => `${index + 1}. ${note}`)]
  ).flatMap((line) => wrapText(line, width));
}

export function commercialMetadataLines(values: string[], width: number): string[] {
  const line = values.join('    ');
  return (visibleWidth(line) <= width ? [line] : values).flatMap((value) => wrapText(value, width));
}

export function commercialHeading(
  title: string,
  width: number,
  divider = '─',
  styled = false,
): string[] {
  return wrapText(title, width).map(
    (line) =>
      (styled ? theme.brand.bold(line) : line) +
      (styled ? theme.border : (value: string) => value)(
        divider.repeat(Math.max(0, width - visibleWidth(line))),
      ),
  );
}

/** Shared content ordering for static Ink and ANSI-free text. */
export function commercialOutputLines(
  spec: CommercialOutputSpec,
  width: number,
  styled = false,
): string[] {
  const layout = commercialTableLayout(spec.headers, spec.wideRows ?? spec.rows, width, {
    minWidths: spec.minWidths,
    itemOffset: spec.itemOffset,
    styled,
  });
  const narrow =
    layout.narrow ||
    (!spec.rows.length &&
      spec.headers.length > 0 &&
      commercialTableLayout(spec.headers, [[]], width, { minWidths: spec.minWidths }).narrow);
  const body =
    layout.narrow && spec.wideRows
      ? commercialTableLayout(spec.headers, spec.rows, width, {
          minWidths: spec.minWidths,
          itemOffset: spec.itemOffset,
          styled,
        }).lines
      : layout.lines;
  const title = spec.title ? commercialHeading(spec.title, width, spec.titleDivider, styled) : [];
  const notes = [
    ...(spec.rows.length > 0 && narrow && spec.includeNarrowHint !== false
      ? ['Widen the terminal and rerun the command to view this section as a table.']
      : []),
    ...(!layout.narrow ? (spec.wideNotes ?? []) : []),
    ...(spec.notes ?? []),
  ];
  return [
    ...title,
    ...(spec.metadata?.length ? commercialMetadataLines(spec.metadata, width) : []),
    ...(spec.before ?? []).flatMap((line) => wrapText(line, width)),
    ...(spec.bodyTitle ? commercialHeading(spec.bodyTitle, width, '-', styled) : []),
    ...(spec.fields
      ? spec.fields.flatMap((field) => wrapText(`${field.label.padEnd(26)}${field.value}`, width))
      : spec.rows.length
        ? body
        : wrapText(spec.emptyMessage ?? 'No data.', width)),
    ...(spec.after ?? []).flatMap((line) => wrapText(line, width)),
    ...(spec.footer
      ? commercialFooterLines(
          !narrow && spec.wideFooter ? spec.wideFooter : spec.footer,
          width,
          narrow,
        )
      : []),
    ...(spec.totals ?? []).flatMap((line) => wrapText(line, width)),
    ...(notes.length ? [''] : []),
    ...commercialNoteLines(notes, width),
  ];
}
