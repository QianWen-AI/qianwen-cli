import type { Column } from './Table.js';
import chalk from 'chalk';
import { theme } from './theme.js';
import { visibleWidth, wrapText } from './textWrap.js';

/** Wrap selected text columns while preserving full identifiers, amounts and cell contents. */
export function wrappedTableLines(
  columns: Pick<Column, 'key' | 'header' | 'align' | 'minWidth'>[],
  rows: Record<string, string>[],
  width: number,
  wrapKeys: ReadonlySet<string>,
  styled = false,
): string[] | null {
  const minimums = columns.map((column) =>
    Math.max(visibleWidth(column.header), column.minWidth ?? 0),
  );
  const widths = columns.map((column, index) =>
    rows.reduce((max, row) => Math.max(max, visibleWidth(row[column.key] ?? '')), minimums[index]),
  );
  let excess = widths.reduce((sum, value) => sum + value, 0) + (columns.length - 1) * 3 + 1 - width;
  while (excess > 0) {
    let target = -1;
    columns.forEach((column, index) => {
      if (
        wrapKeys.has(column.key) &&
        widths[index] > minimums[index] &&
        (target === -1 || widths[index] > widths[target])
      )
        target = index;
    });
    if (target === -1) return null;
    widths[target] -= 1;
    excess -= 1;
  }
  const line = (cells: string[], divider = ' │ ') =>
    cells
      .map((cell, index) => {
        const padding = ' '.repeat(Math.max(0, widths[index] - visibleWidth(cell)));
        return columns[index].align === 'right' ? padding + cell : cell + padding;
      })
      .join(divider);
  const header = line(columns.map((column) => column.header));
  const separator = widths.map((value) => '─'.repeat(value)).join('─┼─');
  const lines = [
    // Scrollable lines retain Table's header background and divider colours.
    styled
      ? chalk
          .bgHex(theme.tableHeader.bg)
          .hex(theme.tableHeader.fg)
          .bold(header + ' ')
      : header,
    styled ? theme.border(separator) : separator,
  ];
  for (const row of rows) {
    const cells = columns.map((column, index) => {
      const value = row[column.key] ?? '';
      if (
        !wrapKeys.has(column.key) ||
        (visibleWidth(value) <= widths[index] && !value.includes('\n'))
      )
        return [value];
      return wrapText(value, widths[index]);
    });
    for (let index = 0; index < Math.max(1, ...cells.map((cell) => cell.length)); index++)
      lines.push(
        line(
          cells.map((cell) => cell[index] ?? ''),
          styled ? theme.border(' │ ') : ' │ ',
        ),
      );
  }
  return lines;
}
