import React, { useState, useEffect, useRef, useContext } from 'react';
import { Box, Text, useInput, useApp } from 'ink';
import { Table } from './Table.js';
import type { Column } from './Table.js';
import { Section } from './Section.js';
import { AltScreenContext } from './render.js';
import { theme, colors } from './theme.js';
import { useTerminalSize } from './useTerminalSize.js';
import { truncateByDisplayWidth, wrapText } from './textWrap.js';
import { CliError } from '../utils/errors.js';

export interface InteractiveTableProps {
  columns: Column[];
  totalItems: number;
  perPage: number;
  /** Async function to load rows for a given page number. */
  loadPage: (page: number) => Promise<Record<string, string>[]>;
  initialPage?: number;
  /** Pre-loaded rows for the initial page, shown immediately without loading state. */
  initialRows?: Record<string, string>[];
  /** Persistent footer row shown below every page (e.g. totals). */
  footer?: Record<string, string>;
  /** Section decoration */
  title?: string;
  titleDivider?: string;
  subtitle?: string;
  /** Single informational line rendered directly under the title. */
  note?: string;
  /** Per-page labels shown in status bar (e.g. period identifiers). */
  pageLabels?: string[];
  /** Metadata for the committed display page, including cached navigation. */
  pageNote?: (page: number) => string | null | undefined;
  /** Opt-in summary of the committed data page, distinct from viewport lines. */
  paginationSummary?: (page: number) => string | null | undefined;
  formatSummary?: (summary: string, page: number, width: number) => string[];
  footerNotes?: (page: number, width: number) => string[];
  /** Whole-table statistics stay outside the scrollable data viewport. */
  footerTotals?: (page: number, width: number) => string[];
  contentPadding?: number;
  /** Opt-in field layout; undefined keeps the table at the current width. */
  renderPageLines?: (
    rows: Record<string, string>[],
    width: number,
    page?: number,
  ) => string[] | undefined;
  /** Opt-in cancellation and deadline bridge for commands with a query context. */
  signal?: AbortSignal;
  onInterrupt?: () => void;
  onLoadError?: (error: unknown) => void;
  /** Reprint the committed page after the interactive renderer restores the main screen. */
  onStaticFallback?: (page: number) => void;
}

/** Keep one body line and stay below Ink's full-screen clearing threshold. */
export function fixedTableFooterFits(
  terminalRows: number,
  footerRows: number,
  decorationRows: number,
): boolean {
  return decorationRows + 1 + footerRows < terminalRows;
}

/** Keep initial height checks and the interactive note fallback consistent. */
export function shouldScrollTableNotes(
  terminalRows: number,
  noteRows: number,
  footerRows: number,
): boolean {
  return noteRows > 0 && noteRows + footerRows > Math.max(1, terminalRows - 4);
}

export function InteractiveTable({
  columns,
  totalItems,
  perPage,
  loadPage,
  initialPage,
  initialRows,
  footer,
  title,
  titleDivider,
  subtitle,
  note,
  pageLabels,
  pageNote,
  paginationSummary,
  formatSummary,
  footerNotes,
  footerTotals,
  contentPadding = 2,
  renderPageLines,
  signal,
  onInterrupt,
  onLoadError,
  onStaticFallback,
}: InteractiveTableProps) {
  const { exit } = useApp();
  const { columns: termCols, rows: termRows } = useTerminalSize();
  const inAltScreen = useContext(AltScreenContext);
  const useWindowsMainScreen = process.platform === 'win32' && !inAltScreen;
  const frameWidth = termCols;
  const innerWidth = Math.max(1, frameWidth - contentPadding);
  const startPage = initialPage ?? 1;
  const [page, setPage] = useState(startPage);
  const hasInitialRows = initialRows != null && initialRows.length > 0;
  // Commit the displayed page and its rows together; the requested page may
  // change while the previous page remains visible during an async fetch.
  const [displayed, setDisplayed] = useState({
    page: startPage,
    rows: hasInitialRows ? initialRows : [],
  });
  const { rows } = displayed;
  const bodyLines = renderPageLines?.(rows, innerWidth, displayed.page);
  const [loading, setLoading] = useState(!hasInitialRows);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Row-level scroll position within the current page's viewport.
  const [scrollOffset, setScrollOffset] = useState(0);

  // Decoration rows reserved around the table viewport: title, table header,
  // separator, footer status bar, scroll hint, and surrounding margin.
  const pending = loading || (!error && page !== displayed.page);
  const displayNote = pageNote ? pageNote(displayed.page) : note;
  const totalPages = Math.ceil(totalItems / perPage);
  const summary = paginationSummary?.(displayed.page);
  const requestedSummaryLines = summary
    ? (formatSummary?.(summary, displayed.page, innerWidth) ?? wrapText(summary, innerWidth))
    : [];
  const requestedNotes = footerNotes?.(displayed.page, innerWidth) ?? [];
  const totals = footerTotals?.(displayed.page, innerWidth) ?? [];
  const navigation = (scroll: boolean) =>
    [
      displayed.page > 1 ? '← prev' : '',
      displayed.page < totalPages ? 'next →' : '',
      scroll ? '↑/↓ scroll' : '',
      'q/↵ quit',
    ]
      .filter(Boolean)
      .join('  ');
  // A short terminal cannot pin every note. Totals and their page summary
  // stay fixed; only notes use the existing scrollable fallback in that case.
  const scrollFooter =
    bodyLines !== undefined &&
    shouldScrollTableNotes(
      termRows,
      requestedNotes.length,
      requestedSummaryLines.length + totals.length + wrapText(navigation(true), innerWidth).length,
    );
  const pageLines = scrollFooter ? [...bodyLines, ...requestedNotes] : bodyLines;
  const contentCount = pageLines?.length ?? rows.length;
  const summaryLines = requestedSummaryLines;
  const notes = scrollFooter ? [] : requestedNotes;
  const decorationRows =
    (title ? 1 : 0) +
    (displayNote ? 1 : 0) +
    (summary && totalPages > 1 ? 1 : pending && rows.length > 0 && !error ? 1 : 0);
  const baseReserved =
    (summary ? decorationRows + 2 : (displayNote ? 9 : 8) + (pending && rows.length > 0 ? 1 : 0)) +
    notes.length +
    totals.length;
  const simpleFooterRows = summaryLines.length + wrapText(navigation(false), innerWidth).length;
  const fitsWithoutScroll =
    contentCount <= Math.max(1, termRows - baseReserved - (simpleFooterRows - 1));
  // Reserve every physical footer line before choosing the content viewport.
  // The largest scroll indices keep this stable while scrolling within a page.
  const footerRows = summary
    ? fitsWithoutScroll
      ? simpleFooterRows
      : summaryLines.length +
        wrapText(navigation(true), innerWidth).length +
        wrapText(
          `${pageLines ? 'lines' : 'rows'} ${contentCount}-${contentCount}/${contentCount}`,
          innerWidth,
        ).length
    : 1;
  const RESERVED = baseReserved + footerRows - 1;
  const visibleRows = Math.max(1, termRows - RESERVED);
  const maxOffset = Math.max(0, contentCount - visibleRows);
  // Use Map to cache already-loaded page data
  const pageCacheRef = useRef(new Map<number, Record<string, string>[]>());
  // Write initialRows to cache on first render
  const initializedRef = useRef(false);
  const staticFallbackRef = useRef(false);
  if (!initializedRef.current && hasInitialRows) {
    pageCacheRef.current.set(startPage, initialRows);
    initializedRef.current = true;
  }

  useEffect(() => {
    setScrollOffset((offset) => Math.min(offset, maxOffset));
  }, [maxOffset]);

  useEffect(() => {
    if (!signal) return;
    const stop = () => exit();
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    return () => signal.removeEventListener('abort', stop);
  }, [signal, exit]);

  // Clamp initial page to valid range
  useEffect(() => {
    if (page > totalPages && totalPages > 0) {
      setPage(totalPages);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally clamp only when totalPages changes; including 'page' would cause infinite loop
  }, [totalPages]);

  useEffect(() => {
    let cancelled = false;
    const cache = pageCacheRef.current;

    if (cache.has(page)) {
      setDisplayed({ page, rows: cache.get(page)! });
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    loadPage(page)
      .then((newRows) => {
        if (!cancelled && !staticFallbackRef.current) {
          cache.set(page, newRows);
          setDisplayed({ page, rows: newRows });
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && !staticFallbackRef.current) {
          // If the error is a CliError, show only the user-friendly message
          // (no internal URLs / response bodies leaking into the UI)
          const message =
            err instanceof CliError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err);
          setError(`${message} (page ${page})`);
          setLoading(false);
          if (onLoadError) {
            onLoadError(err);
            exit();
          }
        }
      });

    return () => {
      cancelled = true;
    };
  }, [page, loadAttempt, loadPage, onLoadError, exit]);

  useInput((input, key) => {
    if (staticFallbackRef.current) return;
    // Ctrl+C: explicit exit. With exitOnCtrlC: false at the renderer level,
    // each interactive component must opt in or the signal is silently swallowed.
    if (input === 'c' && key.ctrl) {
      onInterrupt?.();
      exit();
      return;
    }

    // Exit: q, Escape, or Enter
    if (input === 'q' || key.escape || key.return) {
      exit();
      return;
    }

    if (pending) return; // Ignore navigation while loading

    // Navigate: → or 'n' for next page (reset viewport to top of new page)
    if ((input === 'n' || key.rightArrow) && displayed.page < totalPages) {
      // A failed request does not advance the committed display page. Retry it from that page.
      if (page === displayed.page + 1) setLoadAttempt((attempt) => attempt + 1);
      setPage(displayed.page + 1);
      setError(null);
      setScrollOffset(0);
      return;
    }

    // Navigate: ← or 'p' for previous page (reset viewport to top of new page)
    if ((input === 'p' || key.leftArrow) && (displayed.page > 1 || page !== displayed.page)) {
      const previousPage = Math.max(1, displayed.page - 1);
      if (page === previousPage) setLoadAttempt((attempt) => attempt + 1);
      setPage(previousPage);
      setError(null);
      setScrollOffset(0);
      return;
    }

    // Scroll viewport up: ↑ or 'k'
    if (input === 'k' || key.upArrow) {
      setScrollOffset((o) => Math.max(0, Math.min(o, maxOffset) - 1));
      return;
    }

    // Scroll viewport down: ↓ or 'j'
    if (input === 'j' || key.downArrow) {
      setScrollOffset((o) => Math.min(maxOffset, o + 1));
      return;
    }

    // All other keys are intentionally ignored / consumed.
    // No-op: prevents unrecognized keystrokes from leaking to stdin.
  });

  // Viewport: render only the slice of the current page that fits the terminal.
  const canScroll = contentCount > visibleRows;
  const safeOffset = Math.min(scrollOffset, maxOffset);
  const visibleData = rows.slice(safeOffset, safeOffset + visibleRows);
  const visibleLines = pageLines?.slice(safeOffset, safeOffset + visibleRows);

  // Status bar (used as Section footer)
  const scrollHint = canScroll ? '↑/↓ scroll' : '';
  const navHints = [
    displayed.page > 1 ? '← prev' : '',
    displayed.page < totalPages ? 'next →' : '',
    scrollHint,
    'q/↵ quit',
  ]
    .filter(Boolean)
    .join('  ');

  const sectionTitle = title ?? 'Models';
  const windowInfo = canScroll
    ? `  ${pageLines ? 'lines' : 'rows'} ${safeOffset + 1}-${safeOffset + (visibleLines?.length ?? visibleData.length)}/${contentCount}`
    : '';
  const pageLabel = pageLabels?.[displayed.page - 1] ?? '';
  const pageInfo = pageLabel
    ? `${pageLabel}  Page ${displayed.page}/${totalPages}`
    : `Page ${displayed.page}/${totalPages} (${totalItems} items)`;
  const currentFooter = `${pageInfo}${windowInfo}  ${navHints}`;
  // Hard-truncate to the terminal width: a physically wrapped status line
  // desyncs Ink's logical-line-count frame erasure just like a wrapped row.
  const sectionFooter = truncateByDisplayWidth(currentFooter, innerWidth);
  const completeFooter = summary
    ? [
        ...summaryLines,
        ...(canScroll ? wrapText(windowInfo.trim(), innerWidth) : []),
        ...wrapText(navigation(canScroll), innerWidth),
      ]
    : [sectionFooter];

  const statisticsOverflow =
    (totals.length > 0 || Boolean(summary)) &&
    !fixedTableFooterFits(
      termRows,
      completeFooter.length + totals.length + notes.length,
      decorationRows,
    );
  useEffect(() => {
    if (!statisticsOverflow || signal?.aborted || staticFallbackRef.current) return;
    staticFallbackRef.current = true;
    onStaticFallback?.(displayed.page);
    exit();
  }, [statisticsOverflow, displayed.page, onStaticFallback, signal, exit]);

  // An overflowing frame would hide every data line in a short alternate screen.
  if (statisticsOverflow) return null;

  // Windows main-screen views intentionally fill the terminal so Ink uses its
  // full repaint path during resize, matching the stable v1.5 behaviour. Other
  // main-screen callers keep their natural height; alt-screen views stay one
  // row below Ink's clearTerminal threshold to protect main-screen scrollback.
  const safeMinHeight = inAltScreen
    ? Math.max(1, termRows - 1)
    : useWindowsMainScreen
      ? termRows
      : undefined;

  return (
    <Box flexDirection="column" width={frameWidth} minHeight={safeMinHeight}>
      {/* Title - dynamic render to avoid Static residue on resize */}
      {title && (
        <Section
          title={sectionTitle}
          subtitle={subtitle}
          footer=""
          maxWidth={frameWidth}
          paddingLeft={contentPadding}
          titleDivider={titleDivider}
        >
          <Box />
        </Section>
      )}

      {displayNote && (
        <Box paddingLeft={contentPadding}>
          <Text color={colors.warning} wrap="truncate-end">
            {displayNote}
          </Text>
        </Box>
      )}

      {/* Table content */}
      {pending && rows.length > 0 && !error && (
        <Box paddingLeft={contentPadding}>
          <Text wrap="truncate-end">{theme.info(`Loading page ${page}...`)}</Text>
        </Box>
      )}
      {loading && rows.length === 0 ? (
        <Box paddingLeft={contentPadding}>
          <Text wrap="truncate-end">{theme.info(`Loading page ${page}...`)}</Text>
        </Box>
      ) : error ? (
        <Box paddingLeft={contentPadding}>
          <Text wrap="truncate-end">{theme.error(`${theme.symbols.fail} Error: ${error}`)}</Text>
        </Box>
      ) : (
        <Box paddingLeft={contentPadding} flexDirection="column">
          {visibleLines ? (
            visibleLines.map((line, index) => (
              <Text key={index} wrap="truncate-end">
                {line || ' '}
              </Text>
            ))
          ) : (
            <Table
              columns={columns}
              data={visibleData}
              footer={footer}
              paddingLeft={0}
              truncate
              maxTotalWidth={innerWidth}
            />
          )}
        </Box>
      )}

      {/* Footer with page info */}
      <Box paddingLeft={contentPadding} flexDirection="column">
        {completeFooter.map((line, index) => (
          <Text key={index} wrap="truncate-end">
            {theme.muted(line || ' ')}
          </Text>
        ))}
        {totals.map((line, index) => (
          <Text key={`total-${index}`} wrap="truncate-end">
            {line || ' '}
          </Text>
        ))}
        {notes.map((line, index) => (
          <Text key={`note-${index}`} wrap="truncate-end">
            {theme.muted(line || ' ')}
          </Text>
        ))}
      </Box>
    </Box>
  );
}
