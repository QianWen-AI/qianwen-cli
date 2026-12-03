/**
 * Integration tests for the custom help formatter and error-supplement
 * wiring applied by createProgram (src/cli.ts).
 *
 * The formatter must keep every physical line inside the terminal's right
 * edge: help width resolves to min(80, columns - 1), and descriptions wrap
 * into the description column. The assertions measure visible width, so they
 * stay valid whether or not styling escapes are present.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgram } from '../../src/cli.js';
import { parseTokenPlanSelection } from '../../src/commands/subscription/tokenplan/purchase.js';
import { stripAnsi, visibleWidth } from '../../src/ui/textWrap.js';
import { buildTokenPlanListViewModel } from '../../src/view-models/subscription/tokenplan-list.js';
import { runCommand } from './helpers.js';
import { usesCompactHelp } from '../../src/utils/commander-helpers.js';

const configPaths = vi.hoisted(() => ({ root: '' }));

vi.mock('../../src/config/paths.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/config/paths.js')>()),
  getConfigDir: () => configPaths.root,
  getGlobalConfigPath: () => join(configPaths.root, 'config.json'),
  getLocalConfigPath: () => join(configPaths.root, '.qianwen.json'),
  getMigrationStatePath: () => join(configPaths.root, '.migrated-projects'),
  getPluginsDir: () => join(configPaths.root, 'plugins'),
  getPluginsManifestPath: () => join(configPaths.root, 'plugins.json'),
  getCredentialsPath: () => join(configPaths.root, 'credentials.json'),
  getCacheDir: () => join(configPaths.root, 'cache'),
  getCacheFilePath: (fileName: string) => join(configPaths.root, 'cache', fileName),
  getDeviceFlowPendingPath: () => join(configPaths.root, 'device-flow-pending.json'),
}));

const MAX_HELP_WIDTH = 80;
const HELP_RIGHT_MARGIN = 1;

let columnsDescriptor: PropertyDescriptor | undefined;
let isTTYDescriptor: PropertyDescriptor | undefined;
let noColor: string | undefined;
let forceColor: string | undefined;

function setTerminalColumns(columns: number): void {
  Object.defineProperty(process.stdout, 'columns', {
    value: columns,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  configPaths.root = mkdtempSync(join(tmpdir(), 'qianwen-help-format-'));
  columnsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
  isTTYDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  noColor = process.env.NO_COLOR;
  forceColor = process.env.FORCE_COLOR;
});

afterEach(() => {
  rmSync(configPaths.root, { recursive: true, force: true });
  if (columnsDescriptor) {
    Object.defineProperty(process.stdout, 'columns', columnsDescriptor);
  } else {
    Reflect.deleteProperty(process.stdout, 'columns');
  }
  if (isTTYDescriptor) {
    Object.defineProperty(process.stdout, 'isTTY', isTTYDescriptor);
  } else {
    Reflect.deleteProperty(process.stdout, 'isTTY');
  }
  if (noColor === undefined) delete process.env.NO_COLOR;
  else process.env.NO_COLOR = noColor;
  if (forceColor === undefined) delete process.env.FORCE_COLOR;
  else process.env.FORCE_COLOR = forceColor;
});

function helpLines(stdout: string): string[] {
  return stdout.split('\n');
}

describe('billing and subscription help covers query options and defaults', () => {
  it.each([
    {
      path: ['billing'],
      required: ['billed amounts', 'PAYG details', 'outstanding balances', 'spending limits'],
    },
    {
      path: ['billing', 'overview'],
      required: [
        'PAYG, subscription and total billed amounts',
        'April 2025',
        'current month',
        'grouped by month and currency',
        'YYYY-MM',
      ],
    },
    {
      path: ['billing', 'total-due'],
      required: ['current account', 'grouped by currency'],
      excluded: ['As-of', 'snapshot time', 'Issued but unpaid bills only', 'still being generated'],
    },
    {
      path: ['billing', 'payg-breakdown'],
      required: [
        'YYYY-MM-DD',
        'YYYY-MM',
        'Service name or commodity code',
        'e.g. "Model Inference"',
        'names ignore case',
        'Base model name',
        'e.g. qwen3.8-max',
        'last 12 months',
        'last 30 days or the current month, including today',
        'Default range: this month',
        'Daily details include the first day of this month through today',
        'Default end: this month / today',
        'Asia/Shanghai',
        'Day: fetch only the requested page.',
        'Month: group bills by service and model before paginating.',
        'default: 20',
      ],
      excluded: [
        'totals include all matches',
        'Supported service names:',
        'filter records before monthly aggregation',
        '6 days ago',
        'six days ago',
      ],
    },
    {
      path: ['billing', 'limit'],
      required: [
        'PAYG spending limit',
        'alert threshold',
        'excludes any charges generated from subscriptions',
      ],
    },
    {
      path: ['billing', 'balance', 'summary'],
      required: [
        'cash, credit, refund ledger',
        'current/prior uncleared amounts',
        'current/prior uncleared amounts',
      ],
    },
    {
      path: ['billing', 'summary'],
      required: ['deprecated', 'use `billing overview` instead'],
    },
    {
      path: ['billing', 'breakdown'],
      required: ['deprecated', 'use `billing payg-breakdown` instead'],
    },
    {
      path: ['subscription', 'orders'],
      required: [
        "expand an order's details",
        'order creation time, not payment time',
        'last 12 months',
        'Asia/Shanghai',
        'last 30 days, including today',
        'no default date restriction',
        'Allowed values:',
        'requires --order-id',
        'default: 20',
      ],
    },
    {
      path: ['subscription', 'tokenplan', 'seats'],
      required: [
        'Team Token Plan seats, assignments and remaining Credits',
        'current and historical seats',
        '--assignment',
        '--member-id',
        'default: 20',
        'default: table',
        'does not assign or revoke seats',
      ],
      excluded: ['--subscription-id', '--spec-type'],
    },
    {
      path: ['subscription', 'tokenplan', 'addons', 'list'],
      required: [
        '--edition',
        'Individual accepts active or all; both show active add-ons',
        'Allowed values: active, expired, refunded, all',
        'default: 10',
        'parent subscription',
        'Parent and add-ons have independent statuses and end times',
      ],
      excluded: ['used_up', 'cancelled'],
    },
  ])(
    'shows accurate scope, defaults and constraints for $path',
    async ({ path, required, excluded }) => {
      const result = await runCommand([...path, '--help']);
      const help = stripAnsi(result.stdout).replace(/\s+/g, ' ');
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      for (const text of required) expect(help).toContain(text);
      for (const text of excluded ?? []) expect(help).not.toContain(text);
      expect(help).not.toMatch(/[\p{Script=Han}]/u);
      if (path.join(' ') === 'subscription orders') {
        expect(help).not.toContain('Examples:');
        expect(help).toContain('--order-id <id>');
      }
    },
  );

  it.each([60, 120])(
    'keeps a brief PAYG introduction and parameter guidance with its flags at %i columns',
    async (columns) => {
      setTerminalColumns(columns);
      const result = await runCommand(['billing', 'payg-breakdown', '--help']);
      const help = stripAnsi(result.stdout);
      const intro = help
        .split('Flags:')[0]!
        .split('\n\n')
        .filter((part) => part.trim());
      expect(intro).toHaveLength(2);
      const description = intro[1]!.replace(/\s+/g, ' ').trim();
      expect(description).toBe('Show monthly PAYG bills or daily charge items.');
      expect(help).not.toContain('Totals cover the consumption details');
      expect(help).not.toContain('Settlement timing and precision');

      const flags = help.split('Flags:')[1]!.split('Examples:')[0]!;
      const entries = flags.split(/\n(?= {4}--)/);
      const flagDescription = (name: string) =>
        entries.find((entry) => entry.trimStart().split(/\s/)[0] === name)!.replace(/\s+/g, ' ');
      expect(flagDescription('--granularity')).toContain(
        'Aggregation granularity (required for bills)',
      );
      expect(flagDescription('--granularity')).toContain('Allowed values: month, day');
      expect(flagDescription('--from')).toContain('Start date, inclusive (YYYY-MM / YYYY-MM-DD)');
      expect(flagDescription('--to')).toContain('End date, inclusive (YYYY-MM / YYYY-MM-DD)');
      const dateRules = help.split('Date range:')[1]!.replace(/\s+/g, ' ');
      expect(dateRules).toContain(
        'Day: YYYY-MM-DD, last 30 days or the current month, including today',
      );
      expect(dateRules).toContain('Default range: this month');
      expect(dateRules).toContain(
        'Daily details include the first day of this month through today',
      );
      expect(dateRules).toContain('Default end: this month / today');
      expect(flagDescription('--service')).toContain('e.g. "Model Inference"');
      expect(flagDescription('--service')).not.toContain('qwen-plus');
      expect(flagDescription('--model')).toContain('e.g. qwen3.8-max');
      expect(flagDescription('--model')).not.toContain('Model Inference');
      expect(flagDescription('--fee-type')).toContain('checked against available values');
      expect(flagDescription('--fee-type')).toContain('day only');
      expect(flagDescription('--fee-type')).not.toContain('Allowed values:');
      expect(flagDescription('--list-filter-values')).toContain('use alone with --format');
      expect(help.split('Filter values:')[1]!.replace(/\s+/g, ' ')).toContain(
        'without granularity, dates, filters or pagination flags',
      );
      expect(help.split('Examples:')[1]!.match(/billing payg-breakdown/g)).toHaveLength(2);
      for (const line of helpLines(help))
        expect(visibleWidth(line)).toBeLessThanOrEqual(
          Math.min(MAX_HELP_WIDTH, columns - HELP_RIGHT_MARGIN),
        );
    },
  );
});

describe('billing and subscription help layout and format options', () => {
  it.each([
    ['billing', 'overview'],
    ['billing', 'total-due'],
    ['billing', 'payg-breakdown'],
    ['billing', 'limit'],
    ['billing', 'balance', 'summary'],
    ['billing', 'summary'],
    ['billing', 'breakdown'],
    ['subscription', 'orders'],
    ['subscription', 'tokenplan', 'seats'],
    ['subscription', 'tokenplan', 'addons', 'list'],
  ])(
    '%j uses consistent format options and narrow help layout while preserving the actual default',
    async (...path) => {
      const program = createProgram();
      let command = program;
      for (const name of path) command = command.commands.find((item) => item.name() === name)!;
      expect(usesCompactHelp(command)).toBe(true);
      const format = command.options.find((option) => option.long === '--format')!;
      expect(format.description).toContain('Allowed values: table, json, text, auto');
      expect(format.description).toContain(
        path.join(' ') === 'subscription tokenplan seats' ? 'default: table' : 'default: auto',
      );
      for (const width of [40, 60, 120]) {
        setTerminalColumns(width);
        const result = await runCommand([...path, '--help']);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe('');
        for (const line of helpLines(stripAnsi(result.stdout)))
          expect(visibleWidth(line)).toBeLessThanOrEqual(
            Math.min(MAX_HELP_WIDTH, width - HELP_RIGHT_MARGIN),
          );
      }
    },
  );
  it('new filter discovery and refund are documented without redefining old period semantics', async () => {
    const payg = stripAnsi(
      (await runCommand(['billing', 'payg-breakdown', '--help'])).stdout,
    ).replace(/\s+/g, ' ');
    expect(payg).toContain('--list-filter-values <dimension>');
    for (const dimension of ['service', 'model', 'api-key', 'production-step', 'fee-type'])
      expect(payg).toContain(dimension);
    for (const retired of ['--list-fee-types', '--detail', '--group-by'])
      expect(payg).not.toContain(retired);
    const orders = stripAnsi(
      (await runCommand(['subscription', 'orders', '--help'])).stdout,
    ).replace(/\s+/g, ' ');
    expect(orders).toContain('purchase, renew, upgrade, refund');
    expect(orders).not.toContain('--subscription-name');
    expect(orders).not.toContain('Examples:');
    expect(orders).toContain('--type refund cannot be combined with --payment-status paid');
    const old = stripAnsi((await runCommand(['billing', 'breakdown', '--help'])).stdout).replace(
      /\s+/g,
      ' ',
    );
    expect(old).toContain('Date preset or month (YYYY-MM)');
    expect(old).toContain('this-week');
    expect(old).toContain('this-month');
    expect(old).toContain('Top N rows');
  });
});

describe('deprecated commands are listed after their replacements', () => {
  it('orders billing subcommands so the deprecated pair comes last', async () => {
    const result = await runCommand(['billing', '--help']);
    expect(result.exitCode).toBe(0);
    const help = stripAnsi(result.stdout);
    const section = help.split('Subcommands:')[1]!.split('Flags:')[0]!;
    const lines = helpLines(section);
    const lineOf = (name: string) =>
      lines.findIndex((line) => new RegExp(`^\\s+${name}\\s`).test(line));
    const positions = [
      'overview',
      'total-due',
      'payg-breakdown',
      'limit',
      'balance',
      'breakdown',
      'summary',
    ].map(lineOf);
    for (const position of positions) expect(position).toBeGreaterThan(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});

describe('help width stays inside the terminal', () => {
  it.each([60, 120])(
    'keeps date flags concise and shared date rules complete at %i columns',
    async (columns) => {
      setTerminalColumns(columns);
      const result = await runCommand(['subscription', 'orders', '--help']);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      const help = stripAnsi(result.stdout);
      const dateRules = help.split('Date range:')[1]!.replace(/\s+/g, ' ');
      expect(dateRules).toContain('order creation time, not payment time (Asia/Shanghai)');
      expect(dateRules).toContain(
        'Default: last 30 days, including today, unless a date or --order-id is supplied',
      );
      expect(dateRules).toContain('last 12 months only; no future dates; --from <= --to');

      const flags = help.split('Flags:')[1]!.split('Examples:')[0]!;
      const entries = flags.split(/\n(?= {4}--)/);
      for (const [flag, description] of [
        ['--from', 'Start date, inclusive (YYYY-MM-DD)'],
        ['--to', 'End date, inclusive (YYYY-MM-DD)'],
      ]) {
        const entry = entries.find((candidate) => candidate.trimStart().startsWith(`${flag} `))!;
        expect(entry.replace(/\s+/g, ' ').trim()).toBe(`${flag} <date> ${description}`);
        expect(entry.trimEnd().split('\n').length).toBeLessThanOrEqual(columns === 120 ? 1 : 2);
      }
      for (const line of helpLines(help)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(
          Math.min(MAX_HELP_WIDTH, columns - HELP_RIGHT_MARGIN),
        );
      }
      for (const [command, token, start, end] of [
        [
          'overview',
          'YYYY-MM',
          'First billing month, inclusive (default: current month)',
          'Last billing month, inclusive (default: current month)',
        ],
        [
          'payg-breakdown',
          'date',
          'Start date, inclusive (YYYY-MM / YYYY-MM-DD)',
          'End date, inclusive (YYYY-MM / YYYY-MM-DD)',
        ],
      ]) {
        const result = await runCommand(['billing', command, '--help']);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe('');
        const text = stripAnsi(result.stdout);
        const entries = text
          .split('Flags:')[1]!
          .split('Examples:')[0]!
          .split(/\n(?= {4}--)/);
        for (const [flag, description] of [
          ['--from', start],
          ['--to', end],
        ]) {
          const entry = entries.find((candidate) => candidate.trimStart().startsWith(`${flag} `))!;
          expect(entry.replace(/\s+/g, ' ').trim()).toBe(`${flag} <${token}> ${description}`);
          expect(entry.trimEnd().split('\n').length).toBeLessThanOrEqual(2);
        }
        const rules = text
          .split(command === 'overview' ? 'Notes:' : 'Date range:')[1]!
          .replace(/\s+/g, ' ');
        if (command === 'overview') {
          expect(text.match(/^ {4}- /gm)).toHaveLength(3);
          expect(rules).toContain('April 2025');
          expect(rules).toContain('start month must not be later than the end month');
          expect(rules).toContain('Zero is 0.00; unavailable is null');
        } else {
          expect(rules).toContain('Asia/Shanghai');
          expect(rules).toContain('last 12 months');
          expect(rules).toContain('Default range: this month');
          expect(rules).toContain(
            'Daily details include the first day of this month through today',
          );
          expect(rules).toContain('Default end: this month / today');
        }
      }
    },
  );

  it.each([40, 60, 120])(
    'keeps shared enum help complete and within %i columns',
    async (columns) => {
      setTerminalColumns(columns);
      const cases = [
        ['billing', 'overview'],
        ['billing', 'payg-breakdown'],
        ['subscription', 'orders'],
        ['subscription', 'tokenplan', 'seats'],
        ['subscription', 'tokenplan', 'addons', 'list'],
        ['billing', 'total-due'],
      ];
      for (const path of cases) {
        const result = await runCommand([...path, '--help']);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe('');
        const help = stripAnsi(result.stdout);
        for (const line of helpLines(help)) {
          expect(visibleWidth(line), `${path.join(' ')}: ${line}`).toBeLessThanOrEqual(
            Math.min(MAX_HELP_WIDTH, columns - HELP_RIGHT_MARGIN),
          );
        }
        if (path.join(' ') === 'subscription orders')
          expect(help).not.toContain('individual_addon');
      }
    },
  );

  it('keeps short order enums compact and removes duplicate values from descriptions', async () => {
    setTerminalColumns(120);
    const result = await runCommand(['subscription', 'orders', '--help']);
    const flags = stripAnsi(result.stdout).split('Flags:')[1]!.split('Date range:')[0]!;
    expect(flags).toContain('Allowed values: purchase, renew, upgrade');
    expect(flags).toContain('Allowed values: paid, unpaid, canceled');
    expect(flags).toContain('Allowed values: table, json, text, auto');
    expect(flags.match(/purchase/g)).toHaveLength(1);
    expect(flags.replace(/\s+/g, ' ')).toContain('paid excludes refunds');
  });

  it('wraps root help to a narrow terminal without crossing its right edge', async () => {
    setTerminalColumns(40);
    const r = await runCommand(['--help']);

    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('Usage:');
    expect(r.stdout).toContain('Commands:');
    for (const line of helpLines(r.stdout)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(40 - HELP_RIGHT_MARGIN);
    }
  });

  it('caps root help at the max width on a wide terminal', async () => {
    setTerminalColumns(200);
    const r = await runCommand(['--help']);

    expect(r.exitCode).toBe(0);
    for (const line of helpLines(r.stdout)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(MAX_HELP_WIDTH);
    }
  });

  it('wraps a long command description inside a narrow terminal', async () => {
    setTerminalColumns(60);
    const r = await runCommand(['usage', 'breakdown', '--help']);

    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('PAYG only');
    for (const line of helpLines(r.stdout)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(60 - HELP_RIGHT_MARGIN);
    }
  });

  it('keeps grouped root sections in the layout', async () => {
    setTerminalColumns(120);
    const r = await runCommand(['--help']);

    expect(r.stdout).toContain('Core:');
    expect(r.stdout).toContain('Usage & billing:');
    expect(r.stdout).toContain('Operations:');
  });
});

describe('help for command-specific flags', () => {
  it.each([
    {
      path: ['audio', 'transcribe'],
      required: [
        'Native request body passthrough (tier 3)',
        'parameters.format is auto-inferred from the audio URL for Qwen models',
      ],
    },
    {
      path: ['music', 'generate'],
      required: ['Wait for the whole response in one blocking request instead of streaming (SSE)'],
    },
    {
      path: ['support', 'create'],
      required: ['Issue description for non-interactive ticket creation (max 2000 chars)'],
    },
    {
      path: ['support', 'rate'],
      required: ['Satisfaction rating: 0=不满意, 1=一般, 2=满意. Omit to enter interactive mode.'],
    },
    {
      path: ['billing', 'balance', 'recharge'],
      required: [
        'Payment channel for terminal recharge (supported: alipay; requires --amount)',
        'Recharge amount in CNY, with at most two decimal places (requires --channel)',
      ],
    },
    {
      path: ['billing', 'balance', 'recharge', 'result'],
      required: [
        'Poll until terminal status; optionally set a positive timeout in seconds (default: 7200)',
      ],
    },
    {
      path: ['subscription', 'tokenplan', 'list'],
      required: [
        'Edition to display: all, individual, team (default: all)',
        'Individual: monthly, quarterly, yearly. Team: monthly, yearly (default: monthly)',
      ],
    },
    {
      path: ['subscription', 'tokenplan', 'status'],
      required: ['Edition to display: all, individual, team (default: all)'],
    },
    {
      path: ['subscription', 'tokenplan', 'purchase'],
      required: ['Output format: table, json, text', '(default: auto)'],
    },
    {
      path: ['billing', 'breakdown'],
      required: [
        'Aggregation granularity (default: month)',
        'Group by model or API Key (default: model)',
        'Date preset or month (YYYY-MM)',
      ],
    },
    {
      path: ['billing', 'summary'],
      required: ['Filter by charge type (default: all)'],
    },
    { path: ['subscription', 'status'], required: ['Filter by plan: token'] },
    {
      path: ['billing', 'balance', 'summary'],
      required: [
        'Output format (default: auto)',
        'Allowed values: table, json, text, auto',
        'Insufficient balance may affect your service. You can run qianwen billing balance recharge to top up.',
      ],
    },
    {
      path: ['billing', 'balance', 'recharge-history'],
      required: ['Output format: table, json, text (default: auto)'],
    },
    {
      path: ['billing', 'limit'],
      required: ['Output format (default: auto)', 'Allowed values: table, json, text, auto'],
    },
  ])('preserves original guidance and layout for $path', async ({ path, required }) => {
    setTerminalColumns(120);
    const result = await runCommand([...path, '--help']);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    const help = stripAnsi(result.stdout).replace(/\s+/g, ' ');
    for (const text of required) expect(help).toContain(text);
    let command = createProgram();
    for (const name of path) command = command.commands.find((child) => child.name() === name)!;
    expect(command).toBeDefined();
    const updated = [
      'billing breakdown',
      'billing summary',
      'billing balance summary',
      'billing limit',
    ].includes(path.join(' '));
    expect(usesCompactHelp(command)).toBe(updated);
    if (!updated && !path.includes('purchase')) expect(help).not.toContain('Allowed values:');
  });
});

describe('Token Plan purchase help', () => {
  it('shows Token Plan list and status flags, examples and edition scope in help', async () => {
    const list = await runCommand(['subscription', 'tokenplan', 'list', '--help']);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain('--include-models');
    expect(list.stdout).not.toContain('--include-harness');
    expect(list.stdout).not.toContain('Harness');
    expect(list.stdout).toContain('Examples:');
    const status = await runCommand(['subscription', 'tokenplan', 'status', '--help']);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain('--edition');
    expect(status.stdout.replace(/\s+/g, ' ')).toContain('seatSummaries grouped by seatType');
    expect(status.stdout).not.toContain('--subscription-id');
    expect(status.stdout.replace(/\s+/g, ' ')).toContain(
      'subscription tokenplan status --edition team --format json',
    );
    for (const args of [['subscription'], ['subscription', 'tokenplan']]) {
      const parent = await runCommand(args);
      expect(parent.exitCode).toBe(0);
      expect(parent.stdout).toContain('Usage:');
    }
    expect(list.stderr + status.stderr).toBe('');
  });
  it('rejects the removed list Harness flag before making business requests', async () => {
    const program = createProgram();
    program.exitOverride();
    program.configureOutput({ writeErr: () => {} });
    await expect(
      program.parseAsync([
        'node',
        'qianwen',
        'subscription',
        'tokenplan',
        'list',
        '--include-harness',
      ]),
    ).rejects.toMatchObject({
      code: 'commander.unknownOption',
      exitCode: 1,
      message: "error: unknown option '--include-harness'",
    });
  });
  it('shows purchase options and examples in the expected section order', async () => {
    const result = await runCommand(['subscription', 'tokenplan', 'purchase', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    const helpContent = `Usage:
  qianwen subscription tokenplan purchase <token-plan-type> --channel <channel> --billing-cycle <cycle> (--auto-renew | --no-auto-renew) [options]

Purchase an Individual or Team Token Plan.

Arguments:
  <token-plan-type>                 Token Plan TYPE returned by
                                    'qianwen subscription tokenplan list'
                                    Allowed values:
                                      token_plan_individual_lite
                                      token_plan_individual_essential
                                      token_plan_individual_standard
                                      token_plan_individual_pro
                                      token_plan_team

Required options:
  --billing-cycle <cycle>           Billing cycle for the subscription
                                    Individual: monthly, quarterly, yearly
                                    Team: monthly, yearly

  --channel <channel>               Payment channel
                                    Supported: alipay

  Renewal option (choose one):
    --auto-renew                    Renew automatically at the end of the
                                    selected billing cycle
    --no-auto-renew                 Do not renew automatically

Team seat options:
  --standard-seat-count <count>     Number of Standard Seats
  --pro-seat-count <count>          Number of Pro Seats
  --max-seat-count <count>          Number of Max Seats

Output options:
  --format <fmt>                    Output format: table, json, text
                                    (default: auto)

Agent and Skill options:
  For controlled Agent and Skill automation only.

  --preview                         Preview purchasable configuration as JSON
                                    without creating an order.
  --confirm                         Skip interactive review and confirm; requires
                                    an explicit coupon choice, balance deduction,
                                    and preview amount.
  --preview-amount <amount>         Expected amount returned by --preview;
                                    required with --confirm and rejects quote changes.
  --coupon <coupon-id>              Select a specific coupon by ID.
  --no-coupon                       Do not apply any coupon.
  --balance-deduction <amount>      Account balance deduction in CNY.
                                    Required with --confirm; use 0 for no deduction.

  --preview and --confirm cannot be combined.
  --coupon and --no-coupon cannot be combined.
  --confirm requires --coupon or --no-coupon, --balance-deduction,
  and --preview-amount.

For token_plan_team:
  At least one seat count must be 1 or greater.
  Omitted seat types are treated as 0.
  Counts must be non-negative whole numbers.
  The total number of seats cannot exceed 150.

  Team seat options cannot be used with Individual Token Plans.

Interactive steps:
  After the Token Plan configuration is validated, the backend selects
  a default applicable coupon and returns the initial quote.

  If the remaining amount due is greater than 0, the maximum eligible
  account balance is applied by default. The user may change the balance
  deduction before payment.

  If the coupon covers the full plan amount, the balance deduction is
  set to 0 and cannot be changed.

  Available coupons are displayed only when the user chooses to change
  or remove the selected coupon.

Examples:
  qianwen subscription tokenplan purchase <individual-token-plan-type> --channel alipay --billing-cycle <cycle> --no-auto-renew

  qianwen subscription tokenplan purchase token_plan_team --channel alipay --billing-cycle <cycle> --standard-seat-count <n> --no-auto-renew`;
    const expected = helpContent
      .split('\n')
      .map((line) => (line === '' ? line : `  ${line}`))
      .join('\n');
    expect(result.stdout.endsWith('\n')).toBe(true);
    expect(result.stdout.trimEnd()).toBe(expected);

    Object.defineProperty(process.stdout, 'isTTY', {
      value: true,
      configurable: true,
    });
    delete process.env.NO_COLOR;
    process.env.FORCE_COLOR = '1';
    const ttyResult = await runCommand(['subscription', 'tokenplan', 'purchase', '--help']);
    expect(ttyResult.stdout).toContain('\u001B[');
    expect(stripAnsi(ttyResult.stdout)).toBe(result.stdout);
  });

  it.each([40, 60, 120])(
    'keeps placeholder examples on one line at %s columns and accepts substituted arguments',
    async (columns) => {
      setTerminalColumns(columns);
      const help = await runCommand(['subscription', 'tokenplan', 'purchase', '--help']);
      const prefix = 'qianwen subscription tokenplan purchase ';
      const examples = stripAnsi(help.stdout)
        .split('Examples:')[1]!
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith(prefix));
      expect(examples).toEqual([
        `${prefix}<individual-token-plan-type> --channel alipay --billing-cycle <cycle> --no-auto-renew`,
        `${prefix}token_plan_team --channel alipay --billing-cycle <cycle> --standard-seat-count <n> --no-auto-renew`,
      ]);

      for (const edition of ['all', 'individual', 'team'] as const) {
        const viewModel = buildTokenPlanListViewModel({
          authenticated: true,
          edition,
          billingCycle: 'monthly',
          completeness: 'complete',
          sections: [],
        });
        const listedExamples = viewModel.note
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.startsWith(prefix));
        expect(listedExamples).toEqual(
          edition === 'all' ? examples : [examples[edition === 'individual' ? 0 : 1]],
        );
      }

      for (const [index, example] of examples.entries()) {
        const program = createProgram();
        const purchase = program.commands
          .find((command) => command.name() === 'subscription')!
          .commands.find((command) => command.name() === 'tokenplan')!
          .commands.find((command) => command.name() === 'purchase')!;
        let selection: ReturnType<typeof parseTokenPlanSelection> | undefined;
        purchase.action((type: string) => {
          selection = parseTokenPlanSelection(type, purchase.opts());
        });
        const filledExample = example
          .replace('<individual-token-plan-type>', 'token_plan_individual_standard')
          .replace('<cycle>', index === 0 ? 'quarterly' : 'yearly')
          .replace('<n>', '2');
        await program.parseAsync(['node', ...filledExample.split(' ')]);
        expect(selection).toMatchObject(
          index === 0
            ? { edition: 'individual', billingCycle: 'quarterly', autoRenew: false }
            : {
                edition: 'team',
                billingCycle: 'yearly',
                autoRenew: false,
                seats: [{ specCode: 'standard', quantity: 2 }],
              },
        );
      }
    },
  );
});

describe('Token Plan status help', () => {
  it.each([40, 60, 120])(
    'omits the JSON output heading and aligns all status notes at %s columns',
    async (columns) => {
      setTerminalColumns(columns);
      const result = await runCommand(['subscription', 'tokenplan', 'status', '--help']);
      const help = stripAnsi(result.stdout).replace(/\s+/g, ' ');
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(help).toContain(
        'Show Token Plan subscriptions, validity, auto-renewal and remaining quotas.',
      );
      expect(help).not.toContain('JSON output:');
      expect(help).toContain('Individual results include tiers and harnessAllowances.');
      expect(help).toContain('Team results include seatSummaries grouped by seatType.');
      expect(help).toContain('endAt is subscription validity; resetAt is the Credit reset time.');
      expect(help).not.toContain('Collections may be empty or omitted');
      expect(help).not.toContain('unavailable values are null');
      expect(help).toContain('--format <fmt>');
      expect(help).toContain('Output format: table, json, text');
      expect(help).toContain('qianwen subscription tokenplan status --edition team --format json');
      expect(help).not.toContain('Show your Token Plan subscriptions, quota windows');
      expect(help).not.toContain('Team Credits are totals for all seats of the same type');
      const lines = helpLines(stripAnsi(result.stdout));
      const noteStart = lines.findIndex((line) =>
        line.trimStart().startsWith('Individual results'),
      );
      const notes = lines.slice(noteStart).filter((line) => line.trim());
      expect(noteStart).toBeGreaterThan(0);
      expect(notes.length).toBeGreaterThanOrEqual(5);
      for (const line of notes) {
        expect(line).toMatch(/^ {4}\S/);
      }
      for (const line of lines) {
        // Copyable command examples intentionally remain on one line.
        if (line.trimStart().startsWith('qianwen ')) continue;
        expect(visibleWidth(line)).toBeLessThanOrEqual(
          Math.min(MAX_HELP_WIDTH, columns - HELP_RIGHT_MARGIN),
        );
      }
    },
  );
});

describe('Token Plan list help', () => {
  it('documents the effective edition and billing-cycle defaults', async () => {
    const result = await runCommand(['subscription', 'tokenplan', 'list', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    const help = stripAnsi(result.stdout).replace(/\s+/g, ' ');
    expect(help).toContain('Edition to display: all, individual, team (default: all)');
    expect(help).toContain('Team: monthly, yearly (default: monthly)');
    expect(help).toContain('You can view Token Plan prices without logging in.');
    expect(help).toContain(
      'To view your subscription status and account-specific availability, run:',
    );
    expect(help).toContain('qianwen auth login');
    expect(help).toContain(
      'Your purchase status shown here is for reference only. Your eligibility will be verified again before purchase.',
    );
    expect(help).not.toContain('Log in to also view');
    expect(help).not.toContain('Availability shown here is for reference.');
  });
});

describe('command error supplements', () => {
  it('lists all purchase types in parent help and missing-argument errors', async () => {
    const allowedTypes = [
      'token_plan_individual_lite',
      'token_plan_individual_essential',
      'token_plan_individual_standard',
      'token_plan_individual_pro',
      'token_plan_team',
    ];
    const help = await runCommand(['subscription', 'tokenplan', '--help']);
    expect(help.stdout).toContain('purchase <token-plan-type>');
    expect(help.stdout).toContain('Allowed values:');
    for (const type of allowedTypes) expect(help.stdout).toContain(type);

    await expect(
      createProgram().parseAsync(['node', 'qianwen', 'subscription', 'tokenplan', 'purchase']),
    ).rejects.toMatchObject({
      code: 'commander.missingArgument',
      exitCode: 1,
      message:
        "error: missing required argument 'token-plan-type'\nAllowed values for 'token-plan-type':\n" +
        allowedTypes.map((type) => `  ${type}`).join('\n'),
    });
  });

  it('appends the registered hint when --channel loses its argument', async () => {
    const program = createProgram();
    let caught: unknown;
    try {
      await program.parseAsync(['node', 'qianwen', 'billing', 'balance', 'recharge', '--channel']);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect((caught as { code?: string }).code).toBe('commander.optionMissingArgument');
    expect((caught as Error).message).toContain('Available values: alipay');
  });

  it('appends the amount hint for the --amount option', async () => {
    const program = createProgram();
    let caught: unknown;
    try {
      await program.parseAsync([
        'node',
        'qianwen',
        'billing',
        'balance',
        'recharge',
        '--channel',
        'alipay',
        '--amount',
      ]);
    } catch (error) {
      caught = error;
    }

    expect((caught as { code?: string }).code).toBe('commander.optionMissingArgument');
    expect((caught as Error).message).toContain(
      'Enter a positive CNY amount with at most two decimal places.',
    );
  });

  it('does not attach a supplement to unrelated parse errors', async () => {
    const program = createProgram();
    let caught: unknown;
    try {
      await program.parseAsync([
        'node',
        'qianwen',
        'billing',
        'balance',
        'recharge',
        '--bogus-flag',
      ]);
    } catch (error) {
      caught = error;
    }

    expect((caught as { code?: string }).code).toBe('commander.unknownOption');
    expect((caught as Error).message).not.toContain('Available values: alipay');
  });
});
