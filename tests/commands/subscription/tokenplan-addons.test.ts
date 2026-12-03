import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerSubscriptionTokenPlanCommands } from '../../../src/commands/subscription/tokenplan/index.js';
import { ensureAuthenticated } from '../../../src/auth/credentials.js';
import { getEffectiveConfig } from '../../../src/config/manager.js';
import { createServices } from '../../../src/services/index.js';
import { renderInteractive, renderWithInk } from '../../../src/ui/render.js';
import { CliError } from '../../../src/utils/errors.js';
import { tabCompleter, getGhostSuffix } from '../../../src/repl/completer.js';
import type { TokenPlanAddonsResult } from '../../../src/types/tokenplan-addons.js';
import type { InteractiveTableProps } from '../../../src/ui/InteractiveTable.js';

vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: vi.fn() }));
vi.mock('../../../src/config/manager.js', () => ({
  getEffectiveConfig: vi.fn(() => ({ 'output.format': 'auto' })),
}));
vi.mock('../../../src/services/index.js', () => ({ createServices: vi.fn() }));
vi.mock('../../../src/ui/render.js', () => ({
  renderInteractive: vi.fn(async () => {}),
  renderWithInk: vi.fn(),
}));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, run: () => Promise<unknown>) => run(),
  clearSpinnerLine: vi.fn(),
}));

const empty: TokenPlanAddonsResult = {
  parent: null,
  items: null,
  pagination: { page: 1, pageSize: 10, totalCount: 0, hasMore: false },
  completeness: 'complete',
  diagnostics: [],
  exitCode: 0,
};
const loadPage = vi.fn(async () => empty);
const close = vi.fn();
const createQuery = vi.fn(() => ({ loadPage, close }));
let stdout: string[];
let stderr: string[];
function cli() {
  const root = new Command()
    .name('qianwen')
    .option('--format <fmt>')
    .exitOverride()
    .configureOutput({ writeOut: (s) => stdout.push(s), writeErr: (s) => stderr.push(s) });
  registerSubscriptionTokenPlanCommands(root.command('subscription'));
  return root;
}
const run = (args: string[]) =>
  cli().parseAsync(['subscription', 'tokenplan', 'addons', ...args], { from: 'user' });
beforeEach(() => {
  vi.clearAllMocks();
  stdout = [];
  stderr = [];
  vi.spyOn(console, 'log').mockImplementation((value) => {
    stdout.push(String(value));
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((value) => {
    stderr.push(String(value));
    return true;
  });
  vi.mocked(createServices).mockReturnValue({
    tokenPlanAddonsService: { createQuery },
  } as unknown as ReturnType<typeof createServices>);
  loadPage.mockImplementation(async () => structuredClone(empty));
});

describe('tokenplan addons command', () => {
  it.each([false, true])(
    'loads interactive pages and preserves failures and query cleanup (failure=%s)',
    async (failed) => {
      const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
      const item = {
        addonId: 'sfm_tokenplanteamsaddon_dp_cn-first',
        status: 'active' as const,
        startAt: null,
        endAt: null,
        totalCredits: '10',
        remainingCredits: '0',
        remainingPct: 0,
      };
      const first = {
        ...empty,
        items: [item],
        pagination: { page: 1, pageSize: 1, totalCount: 2, hasMore: true },
      };
      const second: TokenPlanAddonsResult = {
        ...first,
        items: [{ ...item, addonId: 'sfm_tokenplanteamsaddon_dp_cn-second' }],
        pagination: { ...first.pagination, page: 2, hasMore: false },
        exitCode: failed ? 3 : 0,
      };
      loadPage.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      vi.mocked(renderInteractive).mockImplementationOnce(async (element) => {
        const props = element.props as InteractiveTableProps;
        try {
          const rows = await props.loadPage(2);
          expect(props.paginationSummary?.(2)).toBe(
            'Page 2/2 | Page size 1 | Showing 1 of 2 | Has more: no',
          );
          const narrow = props.footerNotes?.(2, 40)?.join(' ').replace(/\s+/g, ' ');
          expect(narrow).toContain(
            'Widen the terminal and rerun the command to view this section as a table.',
          );
          expect(narrow).toContain('rerun the command');
          expect(props.renderPageLines?.(rows, 200)?.join('\n')).toContain('second');
          expect(props.renderPageLines?.(rows, 40)?.join('').replace(/\s/g, '')).toContain(
            item.addonId.replace('first', 'second'),
          );
        } catch (error) {
          props.onLoadError?.(error);
        }
      });
      try {
        const running = run(['list', '--edition', 'team', '--page-size', '1', '--format', 'table']);
        if (failed) await expect(running).rejects.toMatchObject({ exitCode: 3 });
        else await running;
        expect(loadPage.mock.calls).toEqual([[1], [2]]);
        expect(close).toHaveBeenCalledOnce();
      } finally {
        if (stdin) Object.defineProperty(process.stdin, 'isTTY', stdin);
        else Reflect.deleteProperty(process.stdin, 'isTTY');
        if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY);
        else Reflect.deleteProperty(process.stdout, 'isTTY');
      }
    },
  );
  it.each([[], ['--help'], ['list', '--help']].map((args) => ({ args })))(
    'help: no edition, auth or query (%#)',
    async ({ args }) => {
      await run(args).catch((error: unknown) => {
        expect(error).toMatchObject({ code: 'commander.helpDisplayed' });
      });
      expect(stdout.join('')).toContain('Usage:');
      if (args[0] === 'list')
        expect(stdout.join('').replace(/\s+/g, ' ')).toContain('full ID or displayed short ID');
      expect(ensureAuthenticated).not.toHaveBeenCalled();
      expect(createServices).not.toHaveBeenCalled();
    },
  );
  it.each(
    [
      [],
      ['--edition', 'all'],
      ['--edition', 'individual', '--status', 'expired'],
      ['--edition', 'team', '--status', 'used_up'],
      ['--edition', 'team', '--page', '0'],
      ['--edition', 'team', '--page', '10001'],
      ['--edition', 'team', '--page-size', '0'],
      ['--edition', 'team', '--page-size', '101'],
      ...['--page', '--page-size'].flatMap((flag) =>
        ['', ' ', '1.2', '1x', '1\n', '1e2', '0x10', '9007199254740993'].map((value) => [
          '--edition',
          'team',
          flag,
          value,
        ]),
      ),
    ].map((args) => ({ args })),
  )('validation before auth and query (%#)', async ({ args }) => {
    const failure = await run(['list', ...args, '--format', 'json']).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).not.toBeNull();
    expect(failure).toBeInstanceOf(Error);
    if (args.includes('--page') || args.includes('--page-size')) {
      expect(failure).toMatchObject({ exitCode: 4 });
      expect(JSON.parse(stderr.join('')).error).toMatchObject({
        code: 'INVALID_ARGUMENT',
        exit_code: 4,
      });
    }
    expect(ensureAuthenticated).not.toHaveBeenCalled();
    expect(createServices).not.toHaveBeenCalled();
  });
  it.each([
    { edition: 'individual', page: '01', pageSize: '010', expectedPage: 1, expectedSize: 10 },
    { edition: 'team', page: '10000', pageSize: '100', expectedPage: 10000, expectedSize: 100 },
  ])(
    'accepts complete decimal pagination with leading zeros and upper bounds: $page/$pageSize',
    async ({ edition, page, pageSize, expectedPage, expectedSize }) => {
      await run([
        'list',
        '--edition',
        edition,
        '--page',
        page,
        '--page-size',
        pageSize,
        '--format',
        'json',
      ]);
      expect(ensureAuthenticated).toHaveBeenCalledOnce();
      expect(createQuery).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ edition, page: expectedPage, pageSize: expectedSize }),
      );
      expect(loadPage).toHaveBeenCalledExactlyOnceWith(expectedPage);
      expect(close).toHaveBeenCalledOnce();
    },
  );
  it('JSON: single business object, defaults and cleanup', async () => {
    const listeners = process.listenerCount('SIGINT');
    await run(['list', '--edition', 'individual', '--format', 'json']);
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0]!)).toEqual({
      parent: null,
      items: null,
      pagination: empty.pagination,
      completeness: 'complete',
      diagnostics: [],
    });
    expect(createQuery).toHaveBeenCalledWith(
      expect.objectContaining({ edition: 'individual', status: 'all', page: 1, pageSize: 10 }),
    );
    expect(close).toHaveBeenCalledOnce();
    expect(process.listenerCount('SIGINT')).toBe(listeners);
  });
  // Omitting the status flag changes only the team add-on default.
  it.each([
    { flags: [], status: 'active' },
    { flags: ['--status', 'active'], status: 'active' },
    { flags: ['--status', 'all'], status: 'all' },
    { flags: ['--status', 'expired'], status: 'expired' },
    { flags: ['--status', 'refunded'], status: 'refunded' },
  ])(
    'team forwards status=$status and preserves explicit history filters',
    async ({ flags, status }) => {
      await run(['list', '--edition', 'team', ...flags, '--format', 'json']);
      expect(createQuery).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ edition: 'team', status, page: 1, pageSize: 10 }),
      );
      expect(close).toHaveBeenCalledOnce();
    },
  );
  it('passes a short ID to the service without changing returned canonical IDs', async () => {
    const addonId = 'sfm_tokenplansoloaddon_public_cn-demo-1';
    loadPage.mockResolvedValueOnce({
      ...empty,
      items: [
        {
          addonId,
          status: 'active',
          startAt: null,
          endAt: null,
          totalCredits: '10',
          remainingCredits: '1',
          remainingPct: 10,
        },
      ],
      pagination: { page: 1, pageSize: 10, totalCount: 1, hasMore: false },
    });
    await run(['list', '--edition', 'individual', '--addon-id', 'demo-1', '--format', 'json']);
    expect(createQuery).toHaveBeenCalledWith(
      expect.objectContaining({ addonId: 'demo-1', edition: 'individual' }),
    );
    expect(JSON.parse(stdout[0]!).items[0].addonId).toBe(addonId);
  });
  it('explicit ancestor format overrides config', async () => {
    vi.mocked(getEffectiveConfig).mockReturnValueOnce({ 'output.format': 'text' } as ReturnType<
      typeof getEffectiveConfig
    >);
    await cli().parseAsync(
      ['--format', 'json', 'subscription', 'tokenplan', 'addons', 'list', '--edition', 'team'],
      { from: 'user' },
    );
    expect(JSON.parse(stdout[0]!)).toHaveProperty('pagination');
  });
  it('text: no ANSI or interactive pager', async () => {
    await run(['list', '--edition', 'team', '--format', 'text']);
    expect(stdout.join('')).toContain('No matching add-ons.');
    expect(stdout.join('')).not.toContain('\x1b');
    expect(renderInteractive).not.toHaveBeenCalled();
  });
  it('table: prints only the requested page and returns without an interactive pager', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    try {
      await run([
        'list',
        '--edition',
        'team',
        '--page',
        '2',
        '--page-size',
        '3',
        '--format',
        'table',
      ]);
      expect(renderWithInk).toHaveBeenCalledOnce();
      expect(renderInteractive).not.toHaveBeenCalled();
      expect(loadPage).toHaveBeenCalledExactlyOnceWith(2);
      expect(createQuery).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 3 }));
      expect(close).toHaveBeenCalledOnce();
    } finally {
      if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });
  it('table failures print once and return the original exit code without waiting for input', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    loadPage.mockResolvedValueOnce({ ...empty, exitCode: 3, completeness: 'partial' });
    try {
      await expect(run(['list', '--edition', 'team', '--format', 'table'])).rejects.toMatchObject({
        exitCode: 3,
      });
      expect(renderWithInk).toHaveBeenCalledOnce();
      expect(renderInteractive).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
    } finally {
      if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });
  it.each(['auto', 'table'])(
    '%s format: redirected stdin preserves static table output when stdout is a TTY',
    async (format) => {
      const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      try {
        await run([
          'list',
          '--edition',
          'team',
          ...(format === 'table' ? ['--format', 'table'] : []),
        ]);
        expect(renderWithInk).toHaveBeenCalledOnce();
        expect(renderInteractive).not.toHaveBeenCalled();
        expect(stdout).toEqual([]);
        expect(loadPage).toHaveBeenCalledExactlyOnceWith(1);
        expect(close).toHaveBeenCalledOnce();
      } finally {
        if (stdinDescriptor) Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor);
        else Reflect.deleteProperty(process.stdin, 'isTTY');
        if (stdoutDescriptor) Object.defineProperty(process.stdout, 'isTTY', stdoutDescriptor);
        else Reflect.deleteProperty(process.stdout, 'isTTY');
      }
    },
  );
  it('partial failure: JSON stdout followed by stderr and nonzero exit', async () => {
    loadPage.mockResolvedValueOnce({
      ...empty,
      completeness: 'partial',
      exitCode: 3,
      pagination: { ...empty.pagination, totalCount: null, hasMore: null },
      diagnostics: [
        {
          scope: 'items',
          api: 'addon/list',
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'Unavailable',
        },
      ],
    });
    await expect(
      run(['list', '--edition', 'individual', '--format', 'json']),
    ).rejects.toMatchObject({ exitCode: 3 });
    expect(JSON.parse(stdout[0]!)).toMatchObject({ items: null, pagination: { totalCount: null } });
    expect(stderr.join('')).toContain('NETWORK_ERROR');
    expect(close).toHaveBeenCalledOnce();
  });
  it('auth failure: no query', async () => {
    vi.mocked(ensureAuthenticated).mockImplementationOnce(() => {
      throw new CliError({ code: 'AUTH_REQUIRED', message: 'Not authenticated.', exitCode: 2 });
    });
    await expect(
      run(['list', '--edition', 'individual', '--format', 'json']),
    ).rejects.toMatchObject({ exitCode: 2 });
    expect(createServices).not.toHaveBeenCalled();
  });
  it('SIGINT: exit 130 and listener cleanup', async () => {
    loadPage.mockImplementationOnce(async () => {
      process.emit('SIGINT');
      throw new Error('aborted');
    });
    const listeners = process.listenerCount('SIGINT');
    await expect(
      run(['list', '--edition', 'individual', '--format', 'json']),
    ).rejects.toMatchObject({ exitCode: 130 });
    expect(process.listenerCount('SIGINT')).toBe(listeners);
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('Token Plan add-on REPL completion', () => {
  it('four-level tree, flags and ghost text', () => {
    expect(tabCompleter('subscription tokenplan addons ')[0]).toContain('list');
    expect(tabCompleter('subscription tokenplan addons list --')[0]).toContain('--edition');
    expect(getGhostSuffix('subscription tokenplan addons li')).toBe('st');
    expect(getGhostSuffix('subscription tokenplan addons list --edition ind')).toBe('ividual');
  });
  it('edition and status values are isolated from other commands', () => {
    expect(tabCompleter('subscription tokenplan addons list --edition ')[0]).toEqual([
      'individual',
      'team',
    ]);
    expect(
      tabCompleter('subscription tokenplan addons list --edition individual --status ')[0],
    ).toEqual(['active', 'all']);
    expect(tabCompleter('subscription tokenplan addons list --edition team --status ')[0]).toEqual([
      'active',
      'expired',
      'refunded',
      'all',
    ]);
    expect(
      tabCompleter(
        'subscription tokenplan addons list --edition=team --edition individual --status ',
      )[0],
    ).toEqual(['active', 'all']);
    expect(
      tabCompleter(
        'subscription tokenplan addons list --edition individual --edition=team --status ',
      )[0],
    ).toEqual(['active', 'expired', 'refunded', 'all']);
    expect(tabCompleter('subscription tokenplan status --edition ')[0]).toContain('all');
    expect(tabCompleter('usage logs --status ')[0]).toEqual(['0', '2xx', '4xx', '5xx']);
  });
});
