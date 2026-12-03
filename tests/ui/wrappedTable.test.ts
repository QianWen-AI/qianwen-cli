import { describe, expect, it } from 'vitest';
import chalk from 'chalk';
import { theme } from '../../src/ui/theme.js';
import { wrappedTableLines } from '../../src/ui/wrappedTable.js';
import { stripAnsi, visibleWidth } from '../../src/ui/textWrap.js';

describe('wrapped table preserves protected columns and complete names', () => {
  const columns = [
    { key: 'id', header: 'ID' },
    { key: 'name', header: 'Name' },
    { key: 'amount', header: 'Amount', align: 'right' as const },
  ];
  const row = {
    id: 'full-instance-identifier',
    name: '\u001b[32m完整名称'.repeat(12) + '\u001b[0m',
    amount: '9007199254740993.123456789012',
  };

  it.each([1, 3] as const)(
    'preserves Table header and divider styles at colour level %s',
    (level) => {
      const previous = chalk.level;
      chalk.level = level;
      try {
        const data = [
          { id: 'full-id', name: '完整名称'.repeat(12), amount: '9007199254740993.123456789012' },
        ];
        const plain = wrappedTableLines(columns, data, 65, new Set(['name']))!;
        const styled = wrappedTableLines(columns, data, 65, new Set(['name']), true)!;
        expect(stripAnsi(styled[0])).toBe(plain[0] + ' ');
        expect(styled[0]).toContain(chalk.bgHex(theme.tableHeader.bg)('marker').split('marker')[0]);
        expect(styled[0]).toContain(chalk.hex(theme.tableHeader.fg)('marker').split('marker')[0]);
        expect(styled[0]).toContain('\u001b[1m');
        expect(styled[1]).toBe(theme.border(plain[1]));
        expect(styled[2]).toContain(theme.border(' │ '));
        expect(styled.slice(1).map(stripAnsi)).toEqual(plain.slice(1));
        expect(styled.every((line) => visibleWidth(line) <= 65)).toBe(true);
      } finally {
        chalk.level = previous;
      }
    },
  );

  it('keeps plain text free of ANSI when table styling is disabled', () => {
    const previous = chalk.level;
    chalk.level = 3;
    try {
      const lines = wrappedTableLines(
        columns,
        [{ id: 'id', name: 'Name', amount: '0' }],
        80,
        new Set(),
      )!;
      expect(lines.join('\n')).not.toContain('\u001b[');
    } finally {
      chalk.level = previous;
    }
  });

  it('wraps CJK and ANSI names, aligns amounts, and retains complete identifiers', () => {
    const lines = wrappedTableLines(columns, [row], 65, new Set(['name']))!;
    expect(lines.every((line) => visibleWidth(line) < 65)).toBe(true);
    expect(lines[0]).toMatch(/ID\s+│ Name\s+│\s+Amount/);
    expect(lines[2]).toContain(row.id);
    expect(lines[2]).toContain(row.amount);
    expect(
      lines
        .slice(2)
        .map((line) => line.split(' │ ')[1].trim())
        .join(''),
    ).toBe(stripAnsi(row.name));
    expect(
      lines.slice(3).every((line) => !line.includes(row.id) && !line.includes(row.amount)),
    ).toBe(true);
  });

  it('returns fallback when protected columns or complete headers cannot fit', () => {
    expect(wrappedTableLines(columns, [row], 60, new Set(['name']))).toBeNull();
    expect(wrappedTableLines(columns, [row], 65, new Set())).toBeNull();
  });

  it('keeps blank cells and uses natural widths when the full table fits', () => {
    const lines = wrappedTableLines(
      columns,
      [{ id: 'x', name: '', amount: '0.00' }],
      80,
      new Set(['name']),
    )!;
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('x  │      │   0.00');
  });
});
