/**
 * Focused tests for `completion install --shell fish` filesystem safety:
 *   - the parent config dir (~/.config/fish) is created before the rc append
 *     so a fresh setup does not fail with ENOENT
 *   - a write failure is reported gracefully (exit 1, no stack trace)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCommand } from '../helpers/run-command.js';

// ── Module mocks ────────────────────────────────────────────────────────

vi.mock('fs', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ''),
    appendFileSync: vi.fn(),
    mkdirSync: vi.fn(),
  };
});

vi.mock('os', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    homedir: vi.fn(() => '/mock-home'),
  };
});

const { existsSync, readFileSync, appendFileSync, mkdirSync } = await import('fs');
const { registerCompletionCommand } = await import('../../src/commands/completion.js');

// ── Helpers ─────────────────────────────────────────────────────────────

function setupCompletion(program: import('commander').Command) {
  registerCompletionCommand(program);
}

async function generateScript(shell: string): Promise<string> {
  const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const r = await runCommand(setupCompletion, ['completion', 'generate', '--shell', shell]);
    expect(r.exitCode).toBeUndefined();
    return stdoutWriteSpy.mock.calls.map((c) => String(c[0])).join('');
  } finally {
    stdoutWriteSpy.mockRestore();
  }
}

describe('refund order completion', () => {
  it.each(['bash', 'zsh', 'fish'])(
    '%s exposes seat lifecycle status separately from Usage',
    async (shell) => {
      const script = await generateScript(shell);
      expect(script).toContain('active expired refunded all');
      expect(script).toContain(shell === 'fish' ? '-l status' : '--status');
      expect(script).toContain('0 2xx 4xx 5xx');
    },
  );
  it.each(['bash', 'zsh', 'fish'])('%s includes the refund order type', async (shell) => {
    expect(await generateScript(shell)).toContain('purchase renew upgrade refund');
  });
});

describe('PAYG filter value discovery completion', () => {
  it.each(['bash', 'zsh', 'fish'])(
    '%s includes discovery and all five dimensions',
    async (shell) => {
      const script = await generateScript(shell);
      expect(script).toContain(shell === 'fish' ? '-l list-filter-values' : '--list-filter-values');
      expect(script).toContain('service model api-key production-step fee-type');
    },
  );
});

describe('PAYG fee type discovery completion', () => {
  it.each(['bash', 'zsh', 'fish'])(
    '%s completion offers the shared fee discovery flag',
    async (shell) => {
      const script = await generateScript(shell);
      expect(script).toContain(shell === 'fish' ? '-l list-filter-values' : '--list-filter-values');
      expect(script).not.toMatch(/(?:--|[-]l )list-fee-types\b/);
    },
  );
});

let originalShell: string | undefined;

beforeEach(() => {
  originalShell = process.env.SHELL;
  vi.mocked(existsSync).mockReturnValue(false);
  vi.mocked(readFileSync).mockReturnValue('');
  vi.mocked(appendFileSync).mockReset();
  vi.mocked(mkdirSync).mockClear();
});

afterEach(() => {
  if (originalShell !== undefined) {
    process.env.SHELL = originalShell;
  } else {
    delete process.env.SHELL;
  }
});

// ── Tests ───────────────────────────────────────────────────────────────

describe('completion install — fish rc filesystem safety', () => {
  it('creates the fish config directory before writing so a fresh setup does not ENOENT', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'fish']);

    expect(r.exitCode).toBeUndefined();
    // The production path is join(homedir(), '.config', 'fish'), whose
    // separator is platform-dependent; build the expectation the same way.
    expect(mkdirSync).toHaveBeenCalledWith(join('/mock-home', '.config', 'fish'), {
      recursive: true,
    });
    const mkdirOrder = vi.mocked(mkdirSync).mock.invocationCallOrder[0];
    const appendOrder = vi.mocked(appendFileSync).mock.invocationCallOrder[0];
    expect(mkdirOrder).toBeLessThan(appendOrder);
  });

  it('reports a graceful error (no stack trace) when the rc write fails', async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(appendFileSync).mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied');
    });

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'fish']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/failed to write completion config/i);
    expect(r.stderr).not.toMatch(/\n\s+at\s/);
  });

  it('appends a completion block that ends with a newline so a later append starts on its own line', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    await runCommand(setupCompletion, ['completion', 'install', '--shell', 'zsh']);

    const written = vi.mocked(appendFileSync).mock.calls[0]?.[1] as string;
    expect(written).toMatch(/\n$/);
  });
});

const installedShells = [
  'bash',
  ...['zsh'].filter((shell) => spawnSync(shell, ['--version']).status === 0),
];

describe('completion generate — leading global options', () => {
  const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";
  it.each(installedShells)(
    '%s dispatches relative to the command and preserves caller word state',
    async (shell) => {
      const script = await generateScript(shell);
      const prefixes = [
        [],
        ['--format', 'json'],
        ['--format=json'],
        ['--quiet', '--format', 'text', '-q'],
      ];
      if (shell === 'bash') prefixes.push(['--format', '=', 'json']);
      for (const prefix of prefixes) {
        for (const scenario of [
          {
            path: ['billing', 'overview', '--charge-type'],
            expected: ['all', 'payg', 'subscription'],
          },
          {
            path: ['billing', 'summary', '--charge-type'],
            expected: ['all', 'payg', 'subscription'],
          },
          {
            path: ['billing', 'breakdown', '--charge-type'],
            expected: ['all', 'payg', 'subscription'],
          },
          {
            path: ['subscription', 'tokenplan', 'addons', 'list', '--edition'],
            expected: ['individual', 'team'],
          },
          { path: ['billing', 'breakdown', '--group-by'], expected: ['model', 'api-key'] },
          { path: ['--format'], expected: ['table', 'json', 'text'] },
        ]) {
          for (const completionPrefix of shell === 'bash'
            ? ['', scenario.expected[0].slice(0, 1)]
            : ['']) {
            const words = ['qianwen', ...prefix, ...scenario.path, completionPrefix];
            const wordList = words.map(quote).join(' ');
            const input =
              shell === 'bash'
                ? `${script}\nCOMP_WORDS=(${wordList})\nCOMP_CWORD=${words.length - 1}\n_qianwen_words_before=$(declare -p COMP_WORDS)\n_qianwen_cword_before=$COMP_CWORD\n_qianwen\nif [[ "$(declare -p COMP_WORDS)" != "$_qianwen_words_before" || "$COMP_CWORD" != "$_qianwen_cword_before" ]]; then printf '%s\\n' 'caller-state-changed' >&2; exit 9; fi\nprintf '%s\\n' "\${COMPREPLY[@]}"\nprintf 'state:%s:%s\\n' "$COMP_CWORD" "\${#COMP_WORDS[@]}"\n`
                : `compdef() { :; }\ncompadd() { printf '%s\\n' "$@"; }\n${script}\nwords=(${wordList})\nCURRENT=${words.length}\n_qianwen\nprintf 'state:%s:%s\\n' "$CURRENT" "\${#words[@]}"\n`;
            const result = spawnSync(shell, shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'], {
              input,
              encoding: 'utf8',
            });
            expect(result.error).toBeUndefined();
            expect(result.stderr, input).toBe('');
            expect(result.status).toBe(0);
            expect(result.stdout.trim().split('\n')).toEqual([
              ...scenario.expected.filter((value) => value.startsWith(completionPrefix)),
              `state:${shell === 'bash' ? words.length - 1 : words.length}:${words.length}`,
            ]);
          }
        }
      }
    },
  );
});

describe('completion generate — add-on edition token forms', () => {
  const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";

  it.each(installedShells)('%s resolves edition and status with leading globals', async (shell) => {
    const script = await generateScript(shell);
    const prefixes = [[], ['--format', 'json', '-q'], ['-q', '--format=text']];
    if (shell === 'bash') prefixes.push(['--format', '=', 'json', '--quiet']);
    const scenarios = [
      { edition: ['--edition', 'team'], expected: ['active', 'expired', 'refunded', 'all'] },
      { edition: ['--edition=team'], expected: ['active', 'expired', 'refunded', 'all'] },
      { edition: ['--edition=individual'], expected: ['active', 'all'] },
      {
        edition: ['--edition=team', '--edition', 'individual'],
        expected: ['active', 'all'],
      },
    ];
    if (shell === 'bash')
      scenarios.push({
        edition: ['--edition', '=', 'team'],
        expected: ['active', 'expired', 'refunded', 'all'],
      });
    for (const prefix of prefixes) {
      for (const scenario of scenarios) {
        for (const status of shell === 'bash'
          ? [['--status', ''], ['--status', '=', 're'], ['--status=re']]
          : [['--status', ''], ['--status=']]) {
          const words = [
            'qianwen',
            ...prefix,
            'subscription',
            'tokenplan',
            'addons',
            'list',
            ...scenario.edition,
            ...status,
          ];
          const wordList = words.map(quote).join(' ');
          const input =
            shell === 'bash'
              ? `${script}\nCOMP_WORDS=(${wordList})\nCOMP_CWORD=${words.length - 1}\nbefore_words=$(declare -p COMP_WORDS)\nbefore_cursor=$COMP_CWORD\n_qianwen\nif [[ "$(declare -p COMP_WORDS)" != "$before_words" || "$COMP_CWORD" != "$before_cursor" ]]; then exit 9; fi\nfor value in "\${COMPREPLY[@]}"; do printf '%s\\n' "$value"; done\n`
              : `compdef() { :; }\ncompadd() { printf '%s\\n' "$@"; }\ncompset() { [[ "$1 $2" == '-P *=' ]]; }\n${script}\nwords=(${wordList})\nCURRENT=${words.length}\nbefore_words=$(typeset -p words)\nbefore_cursor=$CURRENT\n_qianwen\nif [[ "$(typeset -p words)" != "$before_words" || "$CURRENT" != "$before_cursor" ]]; then exit 9; fi\n`;
          const result = spawnSync(shell, shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'], {
            input,
            encoding: 'utf8',
          });
          expect(result.error).toBeUndefined();
          expect(result.status, `${shell}: ${wordList}`).toBe(0);
          expect(result.stderr).toBe('');
          const typed = status.at(-1)!.replace(/^--status=/, '');
          expect(result.stdout.trim().split('\n').filter(Boolean), wordList).toEqual(
            scenario.expected
              .filter((value) => value.startsWith(typed))
              .map((value) =>
                shell === 'bash' && status.length === 1 ? `--status=${value}` : value,
              ),
          );
        }
      }
    }
  });

  it('fish statically normalizes edition equals syntax and globals on the add-on path only', async () => {
    const script = await generateScript('fish');
    expect(script).toContain("case '--edition=*'");
    expect(script).toContain('string sub -s 11 -- $token');
    expect(script).toContain('set -l expectEdition 0');
    expect(script).toContain('case --format');
    expect(script).toContain("case '--format=*' --quiet -q");
    expect(script).toContain("printf '%s\\n' active expired refunded all");
    expect(script).toContain("printf '%s\\n' active all");
    expect(script).toContain('_addon_seen_path subscription tokenplan addons list');
  });
});

describe('completion generate — hidden command dispatch', () => {
  const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";

  it.each(installedShells)(
    '%s stops dispatch after the hidden path without changing caller state',
    async (shell) => {
      const script = await generateScript(shell);
      const prefixes = [
        [],
        ['--format', 'json'],
        ['--format=json'],
        ['--quiet', '--format', 'text', '-q'],
      ];
      if (shell === 'bash') prefixes.push(['--format', '=', 'json']);
      for (const prefix of prefixes) {
        for (const suffix of [
          [''],
          ['--'],
          ['--wait'],
          ['pa'],
          ['00017', '--'],
          ['--format', ''],
          ['--wait', ''],
        ]) {
          const words = [
            'qianwen',
            ...prefix,
            'subscription',
            'tokenplan',
            'payment-result',
            ...suffix,
          ];
          for (const cursor of [words.length - 1, words.length - suffix.length]) {
            const wordList = words.map(quote).join(' ');
            const input =
              shell === 'bash'
                ? `${script}\nCOMP_WORDS=(${wordList})\nCOMP_CWORD=${cursor}\nCOMPREPLY=(stale)\nbefore_words=$(declare -p COMP_WORDS)\nbefore_cursor=$COMP_CWORD\n_qianwen\nif [[ "$(declare -p COMP_WORDS)" != "$before_words" || "$COMP_CWORD" != "$before_cursor" ]]; then exit 9; fi\nfor value in "\${COMPREPLY[@]}"; do printf '%s\\n' "$value"; done\n`
                : `compdef() { :; }\ncompadd() { printf '%s\\n' "$@"; }\n_describe() { printf '%s\\n' parent-menu; }\n_arguments() { printf '%s\\n' command-options; }\n${script}\nwords=(${wordList})\nCURRENT=${cursor + 1}\nbefore_words=$(typeset -p words)\nbefore_cursor=$CURRENT\n_qianwen\nif [[ "$(typeset -p words)" != "$before_words" || "$CURRENT" != "$before_cursor" ]]; then exit 9; fi\n`;
            const result = spawnSync(shell, shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'], {
              input,
              encoding: 'utf8',
            });
            expect(result.error).toBeUndefined();
            expect(result.stderr, input).toBe('');
            expect(result.status, input).toBe(0);
            expect(result.stdout, input).toBe('');
          }
        }
      }
    },
  );

  it('bash keeps the public Token Plan menu and partial command completion', async () => {
    const script = await generateScript('bash');
    for (const current of ['', 'p', 'payment-result']) {
      const result = spawnSync('bash', ['--noprofile', '--norc'], {
        input: `${script}\nCOMP_WORDS=(qianwen subscription tokenplan ${quote(current)})\nCOMP_CWORD=3\n_qianwen\nfor value in "\${COMPREPLY[@]}"; do printf '%s\\n' "$value"; done\n`,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      const expected = ['list', 'purchase', 'status', 'seats', 'addons', '-h', '--help'].filter(
        (value) => value.startsWith(current),
      );
      expect(result.stdout.trim().split('\n').filter(Boolean)).toEqual(expected);
    }
  });

  it('fish suppresses parent candidates after the hidden path without registering it', async () => {
    const script = await generateScript('fish');
    const parents = script
      .split('\n')
      .filter((line) =>
        line.startsWith("complete -c qianwen -n '__qianwen_seen_path subscription tokenplan;"),
      );
    expect(parents).toHaveLength(6);
    for (const line of parents)
      expect(line).toContain('and not __qianwen_seen_path subscription tokenplan payment-result');
    expect(script).not.toMatch(/-a\s+payment-result/);
    for (const line of script.split('\n').filter((line) => line.includes('payment-result'))) {
      expect(line).not.toMatch(/-l (?:wait|timeout)\b/);
    }
  });
});

describe('completion generate — recharge command definitions', () => {
  it.each(['bash', 'zsh', 'fish'])(
    '%s script includes public recharge commands and options',
    async (shell) => {
      const script = await generateScript(shell);
      const compact = script.replace(/\s+/gu, ' ');

      expect(script).toContain('recharge-history');
      if (shell === 'zsh') {
        expect(compact).toContain(
          "recharge) _arguments '--channel[Payment channel]:channel:(alipay)' '--amount[CNY amount]:amount:()'",
        );
        expect(compact).toContain(
          "recharge-history) _arguments '--range[Shanghai day range]:range:(1d 3d 7d 30d)' '--start-time[Start time]:time:()' '--end-time[End time]:time:()'",
        );
      } else if (shell === 'bash') {
        expect(compact).toContain(
          'recharge) COMPREPLY=( $(compgen -W "--channel --amount --format -h --help"',
        );
        expect(compact).toContain(
          'recharge-history) COMPREPLY=( $(compgen -W "--range --start-time --end-time --page --page-size --format -h --help"',
        );
        expect(compact).toContain('--range) COMPREPLY=( $(compgen -W "1d 3d 7d 30d"');
      } else {
        expect(compact).toContain(
          "_seen_path billing balance recharge' -l channel -d 'Payment channel' -a 'alipay'",
        );
        expect(compact).toContain(
          "_seen_path billing balance recharge-history' -l range -d 'Shanghai day range' -a '1d 3d 7d 30d'",
        );
        expect(compact).toContain(
          "_seen_path billing balance recharge-history' -l start-time -d 'Start time'",
        );
      }
      expect(script).not.toContain('--method');
      expect(script).not.toMatch(/recharge[^\n]*\bresult\b/);
    },
  );
});

describe('completion generate — hidden Token Plan agent options', () => {
  const agentOptions = [
    '--preview',
    '--confirm',
    '--coupon',
    '--no-coupon',
    '--preview-amount',
    '--balance-deduction',
  ];

  it.each(['bash', 'zsh', 'fish'])(
    '%s offers team seat options and omits Agent-only options',
    async (shell) => {
      const script = await generateScript(shell);
      for (const tier of ['standard', 'pro', 'max']) {
        expect(script).toContain(`${tier}-seat-count`);
      }
      if (shell !== 'bash') {
        expect(script).toContain('Number of Pro Seats');
        expect(script).toContain('Number of Max Seats');
      }
      for (const option of agentOptions) expect(script).not.toContain(option);
    },
  );
});

describe('completion generate — Token Plan seat type values', () => {
  it.each(['bash', 'zsh', 'fish'])('%s offers all three seat specs', async (shell) => {
    const script = await generateScript(shell);
    if (shell === 'bash') {
      expect(script).toMatch(/--seat-type\)\s+COMPREPLY=\( \$\(compgen -W "standard pro max"/);
    } else if (shell === 'zsh') {
      expect(script).toContain('--seat-type)   compadd standard pro max;');
      expect(script).toContain('--seat-type[Seat type]:type:(standard pro max)');
    } else {
      expect(script).toContain("-l seat-type -d 'Seat type' -a 'standard pro max'");
    }
  });
});

describe('completion generate — billing and subscription command paths', () => {
  it.each(['bash', 'zsh', 'fish'])(
    '%s includes new commands and public query options',
    async (shell) => {
      const script = await generateScript(shell);
      for (const command of ['overview', 'total-due', 'payg-breakdown', 'addons']) {
        expect(script).toContain(command);
      }
      expect(script).not.toMatch(/compgen -W "[^"]*payment-result/);
      expect(script).not.toContain('payment-result:');
      expect(script).not.toMatch(/-a\s+payment-result/);
      expect(script).not.toMatch(/payment-result\)\s+(?:COMPREPLY|_arguments)/);
      for (const flag of [
        'detail',
        'service',
        'api-key-id',
        'workspace-id',
        'fee-type',
        'order-id',
        'payment-status',
        'include-models',
        'assignment',
        'member-id',
        'addon-id',
        'production-step',
      ]) {
        expect(script).toContain(shell === 'fish' ? `-l ${flag}` : `--${flag}`);
      }
      expect(script).not.toContain('spec-type');
      expect(script).toContain('paid unpaid canceled');
      expect(script).toContain('assigned unassigned');
      if (shell === 'fish') {
        expect(script).toContain(
          "_seen_path billing overview' -l charge-type -d 'Charge type' -r -a 'all payg subscription'",
        );
        expect(script).not.toContain("_seen_path billing payg-breakdown' -l group-by");
        expect(script).toContain("_seen_path billing breakdown' -l group-by");
        expect(script).toContain(
          "_seen_path subscription tokenplan addons list' -l edition -d 'Required edition' -r -a 'individual team'",
        );
        expect(script).toContain('_addon_statuses');
        expect(script).toContain('active expired refunded all');
        // A completed nested path must stop offering parent subcommands.
        expect(script).toContain('and not __qianwen_seen_path subscription tokenplan addons;');
      } else {
        if (shell === 'bash') {
          expect(script).toContain(
            'compgen -W "overview total-due payg-breakdown limit breakdown summary balance"',
          );
          expect(script).toContain('compgen -W "list purchase status seats addons"');
        }
        const compact = script.replace(/\s+/gu, ' ');
        if (shell === 'bash') {
          expect(compact).toContain(
            'overview) COMPREPLY=( $(compgen -W "--from --to --charge-type --format -h --help"',
          );
        } else {
          expect(compact).toContain(
            "overview) _arguments '--from[Start cycle]:from:()' '--to[End cycle]:to:()' '--charge-type[Charge type]:charge-type:(all payg subscription)'",
          );
        }
        expect(script).toContain('all payg subscription');
        expect(script).toContain('payg-breakdown)');
        expect(script).not.toContain('service,model');
        expect(script).toContain('subscription tokenplan addons list');
        expect(script).toContain('active expired refunded all');
        expect(script).toContain('active all');
      }
    },
  );
});

describe('completion generate — deprecated billing commands', () => {
  it('zsh names the replacement and lists the deprecated pair last', async () => {
    const script = await generateScript('zsh');
    expect(script).toContain(
      "subs=('overview:Billing overview' 'total-due:Outstanding balance' 'payg-breakdown:PAYG breakdown' 'limit:Show billing limit' 'balance:Account balance and recharge' 'breakdown:Cost breakdown (deprecated; use payg-breakdown)' 'summary:Billing summary (deprecated; use overview)')",
    );
  });

  it('fish names the replacement in the subcommand description', async () => {
    const script = await generateScript('fish');
    expect(script).toContain("-a breakdown -d 'Cost breakdown (deprecated; use payg-breakdown)'");
    expect(script).toContain("-a summary   -d 'Billing summary (deprecated; use overview)'");
  });
});

describe('charge type completion', () => {
  it.each(['bash', 'zsh', 'fish'])(
    '%s offers only values accepted by --charge-type',
    async (shell) => {
      const script = await generateScript(shell);
      expect(script).not.toMatch(/postpaid|prepaid/);
      if (shell === 'fish') {
        for (const sub of ['breakdown', 'summary'])
          expect(script).toMatch(
            new RegExp(
              `_seen_path billing ${sub}'\\s+-l charge-type -d 'Charge type' -a 'all payg subscription'`,
            ),
          );
      }
    },
  );
});

describe('subscription category completions', () => {
  it.each(['bash', 'zsh', 'fish'])('%s omits the retired category flag', async (shell) => {
    const script = await generateScript(shell);
    expect(script).not.toMatch(/(?:--|[-]l )subscription-name\b/);
  });
});
