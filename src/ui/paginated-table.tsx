import React from 'react';
import { Box, Text } from 'ink';
import {
  InteractiveTable,
  fixedTableFooterFits,
  shouldScrollTableNotes,
} from './InteractiveTable.js';
import { renderInteractive, renderWithInk } from './render.js';
import { wrappedTableLines } from './wrappedTable.js';
import { wrapText } from './textWrap.js';
import { CliError } from '../utils/errors.js';
import { formatPaginationSummary, isCompleteSinglePage } from '../view-models/pagination.js';
import {
  commercialTableLayout,
  commercialFooterLines,
  commercialNoteLines,
  commercialMetadataLines,
  commercialWidth,
  commercialHeading,
} from './commercialOutput.js';

export interface TablePage {
  rows: string[][];
  pagination?: { page: number; pageSize: number; total: number | null };
  before?: string[];
  after?: string[];
  totals?: string[];
  notes?: string[];
  wideNotes?: string[];
  emptyMessage?: string;
  renderLines?: (width: number) => string[];
  /** Keep footer hints aligned with a custom page body's actual layout. */
  isNarrow?: (width: number) => boolean;
}

export function tablePageLines(
  headers: string[],
  matrix: string[][],
  width: number,
  wrapColumns: number[] = [],
): string[] {
  if (!matrix.length) return [];
  const columns = headers.map((header, index) => ({ key: String(index), header }));
  const rows = matrix.map((row) =>
    Object.fromEntries(row.map((cell, index) => [String(index), cell])),
  );
  return (
    wrappedTableLines(columns, rows, width, new Set(wrapColumns.map(String)), true) ??
    matrix.flatMap((row, index) => [
      `Item ${index + 1}`,
      ...headers.flatMap((header, cell) => wrapText(`${header}: ${row[cell] ?? '—'}`, width)),
      '',
    ])
  );
}

export interface PaginatedTableOptions {
  title: string;
  titleDivider?: string;
  headers: string[];
  total: number;
  pageSize: number;
  page: number;
  initial: TablePage;
  loadPage: (page: number) => Promise<TablePage>;
  wrapColumns?: number[];
  signal?: AbortSignal;
  onInterrupt?: () => void;
  pageLabels?: string[];
  /** Show pagination counts for the loaded page in the footer. */
  summaryFooter?: boolean;
  minWidths?: readonly number[];
  compactFooter?: boolean;
  hasMore?: boolean | null;
}

/** Share keyboard navigation, viewport scrolling, page caching and terminal cleanup. */
export async function renderPaginatedTable(options: PaginatedTableOptions): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || options.total === 0) return false;
  if (
    isCompleteSinglePage({
      page: options.page,
      pageSize: options.pageSize,
      totalCount: options.total,
      itemCount: options.initial.rows.length,
      hasMore: options.hasMore,
    })
  )
    return false;
  const pages = new Map([[options.page, options.initial]]);
  const columns = options.headers.map((header, index) => ({ key: String(index), header }));
  const rowsFor = (page: number, data: TablePage) =>
    (data.rows.length ? data.rows : [[]]).map((row) => ({
      ...Object.fromEntries(row.map((cell, index) => [String(index), cell])),
      displayPage: String(page),
    }));
  const contentPadding = options.minWidths ? 0 : 2;
  const summaryFor = (page: number) => {
    const data = pages.get(page);
    return options.summaryFooter && data
      ? formatPaginationSummary({
          page,
          pageSize: options.pageSize,
          totalCount: options.total,
          itemCount: data.rows.length,
        })
      : undefined;
  };
  const isNarrowFor = (page: number, width: number) =>
    pages.get(page)?.isNarrow?.(width) ??
    (options.minWidths
      ? commercialTableLayout(options.headers, pages.get(page)?.rows ?? [], width, {
          minWidths: options.minWidths,
        }).narrow
      : false);
  const formatSummary = (summary: string, page: number, width: number) => {
    if (!options.minWidths) return wrapText(summary, width);
    const narrow = isNarrowFor(page, width);
    return commercialFooterLines(
      options.compactFooter && !narrow
        ? `Page ${page}/${Math.max(1, Math.ceil(options.total / options.pageSize))} (${options.total} items)`
        : summary,
      width,
      narrow,
    );
  };
  const totalsFor = (page: number, width: number) =>
    (pages.get(page)?.totals ?? []).flatMap((line) => wrapText(line, width));
  const notesFor = (page: number, width: number, heightFallback = false) => {
    const data = pages.get(page);
    const narrow = isNarrowFor(page, width);
    const notes = [
      ...(narrow
        ? ['Widen the terminal and rerun the command to view this section as a table.']
        : []),
      ...(!narrow ? (data?.wideNotes ?? []) : []),
      ...(data?.notes ?? []),
      ...(heightFallback
        ? [
            'The terminal is too short for interactive paging. The current page is shown in full. Increase the terminal height and rerun the command.',
          ]
        : []),
    ];
    return notes.length ? ['', ...commercialNoteLines(notes, width)] : [];
  };
  const pageLinesFor = (page: number, width: number) => {
    const data = pages.get(page)!;
    const body =
      data.renderLines?.(width) ??
      (data.rows.length
        ? options.minWidths
          ? commercialTableLayout(options.headers, data.rows, width, {
              minWidths: options.minWidths,
              itemOffset: (page - 1) * options.pageSize,
              styled: true,
            }).lines
          : tablePageLines(options.headers, data.rows, width, options.wrapColumns)
        : wrapText(data.emptyMessage ?? 'No data.', width));
    return [
      ...(data.before ?? []).flatMap((line) =>
        options.minWidths
          ? commercialMetadataLines(line.split('    '), width)
          : wrapText(line, width),
      ),
      ...body,
      ...(data.after ?? []).flatMap((line) => wrapText(line, width)),
    ];
  };
  const renderStaticPage = async (page: number) => {
    options.signal?.throwIfAborted();
    const width = Math.max(1, commercialWidth(process.stdout.columns || 80) - contentPadding);
    const summary =
      summaryFor(page) ??
      `${options.pageLabels?.[page - 1] ?? ''} Page ${page}/${Math.ceil(options.total / options.pageSize)} (${options.total} items)`;
    const lines = [
      ...commercialHeading(options.title, width, options.titleDivider ?? '-', true),
      ...pageLinesFor(page, width),
      ...formatSummary(summary, page, width),
      ...totalsFor(page, width),
      ...notesFor(page, width, true),
    ];
    await renderWithInk(
      <Box flexDirection="column" paddingLeft={contentPadding} width={width + contentPadding}>
        {lines.map((line, index) => (
          <Text key={index} wrap="truncate-end">
            {line || ' '}
          </Text>
        ))}
      </Box>,
    );
  };
  const initialWidth = Math.max(1, commercialWidth(process.stdout.columns || 80) - contentPadding);
  const initialTotals = totalsFor(options.page, initialWidth);
  if (initialTotals.length || options.summaryFooter) {
    const terminalRows = process.stdout.rows ?? 24;
    const summary = summaryFor(options.page);
    const summaryLines = summary ? formatSummary(summary, options.page, initialWidth) : [];
    const notes = notesFor(options.page, initialWidth);
    const totalPages = Math.ceil(options.total / options.pageSize);
    const navigationRowsFor = (scroll: boolean) =>
      wrapText(
        [
          options.page > 1 ? '← prev' : '',
          options.page < totalPages ? 'next →' : '',
          scroll ? '↑/↓ scroll' : '',
          'q/↵ quit',
        ]
          .filter(Boolean)
          .join('  '),
        initialWidth,
      ).length;
    const navigationRows = navigationRowsFor(true);
    const scrollNotes = shouldScrollTableNotes(
      terminalRows,
      notes.length,
      summaryLines.length + initialTotals.length + navigationRows,
    );
    const count =
      pageLinesFor(options.page, initialWidth).length + (scrollNotes ? notes.length : 0);
    const decorationRows = 1 + (totalPages > 1 ? 1 : 0);
    const fixedRows = initialTotals.length + (scrollNotes ? 0 : notes.length);
    const fitsWithoutScroll =
      decorationRows + count + fixedRows + summaryLines.length + navigationRowsFor(false) <
      terminalRows;
    const footerRows = summary
      ? summaryLines.length +
        (fitsWithoutScroll
          ? navigationRowsFor(false)
          : wrapText(`lines ${count}-${count}/${count}`, initialWidth).length + navigationRows)
      : 1;
    // Reserve a loading line before entering pagination, even with preloaded rows.
    if (
      !fixedTableFooterFits(
        terminalRows,
        footerRows + initialTotals.length + (scrollNotes ? 0 : notes.length),
        1 + (totalPages > 1 ? 1 : 0),
      )
    ) {
      await renderStaticPage(options.page);
      return true;
    }
  }
  let failure: unknown;
  let failed = false;
  let interrupted = false;
  let staticPage: number | undefined;
  await renderInteractive(
    <InteractiveTable
      columns={columns}
      title={options.title}
      titleDivider={options.titleDivider}
      totalItems={options.total}
      perPage={options.pageSize}
      initialPage={options.page}
      initialRows={rowsFor(options.page, options.initial)}
      pageLabels={options.pageLabels}
      contentPadding={contentPadding}
      formatSummary={formatSummary}
      footerTotals={totalsFor}
      footerNotes={notesFor}
      paginationSummary={summaryFor}
      loadPage={async (page) => {
        const data = await options.loadPage(page);
        if (
          data.pagination &&
          (data.pagination.page !== page ||
            data.pagination.pageSize !== options.pageSize ||
            data.pagination.total !== options.total)
        )
          throw new CliError({
            code: 'PAGINATION_CHANGED',
            message: 'Results changed while browsing. Rerun the query to refresh the pages.',
            exitCode: 1,
          });
        pages.set(page, data);
        return rowsFor(page, data);
      }}
      renderPageLines={(rows, width) => {
        // Metadata belongs to the committed rows, including navigation back to cached pages.
        return pageLinesFor(Number(rows[0]?.displayPage) || options.page, width);
      }}
      signal={options.signal}
      onInterrupt={() => {
        interrupted = true;
        options.onInterrupt?.();
      }}
      onLoadError={(error) => {
        failure = error;
        failed = true;
      }}
      onStaticFallback={(page) => {
        staticPage = page;
      }}
    />,
    { repaintOnResize: Boolean(options.minWidths) },
  );
  if (failed) throw failure;
  if (interrupted)
    throw new CliError({
      code: 'INTERRUPTED',
      message: 'Table browsing cancelled.',
      exitCode: 130,
    });
  options.signal?.throwIfAborted();
  if (staticPage !== undefined) await renderStaticPage(staticPage);
  return true;
}

export interface TableSection {
  title: string;
  headers: string[];
  rows: string[][];
  before?: string[];
  after?: string[];
  emptyMessage?: string;
}

/** Each section keeps its own headers and context while browsing collected results. */
export function renderTableSections(
  title: string,
  sections: TableSection[],
  before: string[] = [],
  after: string[] = [],
): Promise<boolean> {
  if (!sections.some((section) => section.rows.length)) return Promise.resolve(false);
  const pageSize = 20;
  const pages = sections.flatMap((section) =>
    Array.from({ length: Math.max(1, Math.ceil(section.rows.length / pageSize)) }, (_, index) => {
      const rows = section.rows.slice(index * pageSize, (index + 1) * pageSize);
      return {
        rows,
        before: [...before, ...(section.before ?? []), section.title],
        after: [...(section.after ?? []), ...after],
        renderLines: (width: number) =>
          rows.length
            ? tablePageLines(section.headers, rows, width)
            : wrapText(section.emptyMessage ?? 'No data.', width),
      };
    }),
  );
  return renderPaginatedTable({
    title,
    headers: sections[0].headers,
    total: pages.length * pageSize,
    pageSize,
    page: 1,
    initial: pages[0],
    loadPage: async (page) => pages[page - 1],
    pageLabels: pages.map((page) => page.before.at(-1) ?? ''),
  });
}

/** Paginate a fully collected display table without repeating its API queries. */
export function renderCollectedTable(
  title: string,
  headers: string[],
  rows: string[][],
  before: string[] = [],
  after: string[] = [],
  navigation?: Pick<PaginatedTableOptions, 'signal' | 'onInterrupt'>,
  layout?: Pick<PaginatedTableOptions, 'minWidths' | 'compactFooter'> & {
    notes?: string[];
    totals?: string[];
  },
): Promise<boolean> {
  const pageSize = 20;
  const page = (number: number): TablePage => ({
    rows: rows.slice((number - 1) * pageSize, number * pageSize),
    before,
    after,
    totals: layout?.totals,
    notes: layout?.notes,
  });
  return renderPaginatedTable({
    title,
    headers,
    total: rows.length,
    pageSize,
    page: 1,
    initial: page(1),
    loadPage: async (number) => page(number),
    ...navigation,
    minWidths: layout?.minWidths,
    compactFooter: layout?.compactFooter,
    summaryFooter: Boolean(layout?.minWidths),
  });
}
