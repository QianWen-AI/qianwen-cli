import { describe, it, expect } from 'vitest';
import { Command, Option } from 'commander';
import { formatAllowedValuesHelp, formatHelpEntry } from '../../src/ui/help.js';
import {
  addCommandErrorSupplement,
  getCommandArgs,
  getCommandErrorSupplement,
  setAllowedValuesHelp,
  usesCompactHelp,
  extractCommandTree,
  setCommandHidden,
} from '../../src/utils/commander-helpers.js';

describe('Allowed values help', () => {
  it('keeps enum values under their own flags without changing choices or hidden flags', () => {
    const root = new Command('billing');
    const leaf = root
      .command('query')
      .option('--type <type>', 'Type filter')
      .option('--format <fmt>', 'Output format');
    const hidden = new Option('--legacy <type>', 'Legacy').hideHelp();
    leaf.addOption(hidden);
    setAllowedValuesHelp(root, {
      'billing query': { '--type': ['month', 'day'], '--legacy': ['old'] },
    });
    setAllowedValuesHelp(root, { 'billing query': { '--type': ['month', 'day'] } });
    expect(leaf.options[0].description).toBe('Type filter\nAllowed values: month, day');
    expect(leaf.options[1].description).toBe(
      'Output format\nAllowed values: table, json, text, auto',
    );
    expect(leaf.options[0].argChoices).toBeUndefined();
    expect(hidden.description).toBe('Legacy');
  });

  it('uses compact short enums but lists long identifiers individually', () => {
    expect(formatAllowedValuesHelp(['purchase', 'renew', 'upgrade'])).toBe(
      'Allowed values: purchase, renew, upgrade',
    );
    const values = ['individual', 'individual_addon', 'team', 'team_addon'];
    expect(formatAllowedValuesHelp(values)).toBe(
      'Allowed values:\n  individual\n  individual_addon\n  team\n  team_addon',
    );
    expect(formatAllowedValuesHelp(['token_plan_individual_standard'])).toBe(
      'Allowed values:\n  token_plan_individual_standard',
    );
    expect(formatAllowedValuesHelp(['service,model'])).toBe('Allowed values: service,model');
    expect(formatAllowedValuesHelp([])).toBe('');
  });

  it('preserves choices validation and already documented lists', () => {
    const command = new Command('query').exitOverride().configureOutput({ writeErr: () => {} });
    const option = new Option('--type <type>', 'Type filter').choices(['month', 'day']);
    command.addOption(option);
    command.option('--legacy <type>', 'Legacy\nAllowed values: old');
    setAllowedValuesHelp(command, { query: { '--legacy': ['replacement'] } });
    expect(option.argChoices).toEqual(['month', 'day']);
    expect(option.description).toBe('Type filter\nAllowed values: month, day');
    expect(command.options[1].description).toBe('Legacy\nAllowed values: old');
    expect(() => command.parse(['node', 'query', '--type', 'invalid'])).toThrow(
      'Allowed choices are month, day',
    );
    command.parse(['node', 'query', '--type', 'day']);
    expect(command.opts().type).toBe('day');
  });

  it('keeps nested option descriptions indented below their names in narrow help', () => {
    expect(
      formatHelpEntry('  --auto-renew', 30, 'Renew automatically', '  ', 57, undefined, true),
    ).toEqual(['    --auto-renew', '      Renew automatically']);
  });

  it('changes only explicitly scoped commands and leaves existing siblings untouched', () => {
    const root = new Command('billing');
    const legacy = root.command('legacy').option('--format <fmt>', 'Existing output format');
    const query = root.command('query').option('--format <fmt>', 'Output format');
    setAllowedValuesHelp(root, { 'billing query': {} });
    expect(usesCompactHelp(root)).toBe(false);
    expect(usesCompactHelp(legacy)).toBe(false);
    expect(usesCompactHelp(query)).toBe(true);
    expect(legacy.options[0].description).toBe('Existing output format');
    expect(query.options[0].description).toContain('Allowed values: table, json, text, auto');
  });
});

// getCommandArgs must read positional arguments from commander's PUBLIC
// `registeredArguments` array, never the private `_args` field. In a production
// build, property mangling rewrites underscore-prefixed accessors, so a project
// that reads `cmd._args` resolves to `undefined` and loses every positional
// argument. The public `registeredArguments` name survives mangling.
describe('getCommandArgs', () => {
  it('reads from the public registeredArguments, not the private _args', () => {
    // Simulate the production-mangle failure mode directly: the private `_args`
    // accessor no longer resolves (undefined), while the public array still
    // carries the argument. An implementation that reads `_args` returns [];
    // one that reads `registeredArguments` returns the argument.
    const cmd = {
      registeredArguments: [{ name: () => 'id', required: false }],
      _args: undefined,
    } as unknown as Command;

    const args = getCommandArgs(cmd);

    expect(args).toHaveLength(1);
    expect(args[0].name()).toBe('id');
    expect(args[0].required).toBe(false);
  });

  it('returns the registered argument from a real Command', () => {
    const cmd = new Command().argument('<query>');

    const args = getCommandArgs(cmd);

    expect(args).toHaveLength(1);
    expect(args[0].name()).toBe('query');
    expect(args[0].required).toBe(true);
  });

  it('returns an empty array for a command with no arguments', () => {
    const cmd = new Command();

    expect(getCommandArgs(cmd)).toEqual([]);
  });

  // The help formatter uses positional argument descriptions in its `Arguments:` section.
  it('exposes the description registered for a positional argument', () => {
    const cmd = new Command().argument('[message...]', 'User prompt, piped stdin prepended');

    const args = getCommandArgs(cmd);

    expect(args).toHaveLength(1);
    expect(args[0].name()).toBe('message');
    expect(args[0].required).toBe(false);
    expect(args[0].description).toBe('User prompt, piped stdin prepended');
  });

  it('reports an empty description when an argument was registered without one', () => {
    const cmd = new Command().argument('<query>');

    const args = getCommandArgs(cmd);

    expect(args).toHaveLength(1);
    // No description was supplied; commander stores '' for the Argument.
    expect(args[0].description).toBe('');
  });
});

describe('extractCommandTree', () => {
  it('collects top-level command names, descriptions, and aliases', () => {
    const program = new Command();
    program.command('models').description('Browse models').alias('m');

    const tree = extractCommandTree(program);
    const models = tree.find((n) => n.name === 'models');

    expect(models).toBeDefined();
    expect(models!.description).toBe('Browse models');
    expect(models!.aliases).toContain('m');
  });

  it('collects long options (--flag) for each command', () => {
    const program = new Command();
    program
      .command('usage')
      .option('--format <fmt>', 'output format')
      .option('--days <n>', 'day range');

    const tree = extractCommandTree(program);
    const usage = tree.find((n) => n.name === 'usage')!;

    const longs = usage.options.map((o) => o.long);
    expect(longs).toContain('--format');
    expect(longs).toContain('--days');
  });

  it('collects OptionSpec description and takesArg for value options', () => {
    const program = new Command();
    program.command('usage').option('--days <n>', 'day range');

    const tree = extractCommandTree(program);
    const days = tree.find((n) => n.name === 'usage')!.options.find((o) => o.long === '--days')!;

    expect(days.description).toBe('day range');
    expect(days.takesArg).toBe(true);
    expect(days.choices).toEqual([]);
  });

  it('sets OptionSpec takesArg to false for boolean flags', () => {
    const program = new Command();
    program.command('models').option('--all', 'show all');

    const tree = extractCommandTree(program);
    const all = tree.find((n) => n.name === 'models')!.options.find((o) => o.long === '--all')!;

    expect(all.takesArg).toBe(false);
    expect(all.choices).toEqual([]);
  });

  it('collects OptionSpec enumerated values from .choices()', () => {
    const program = new Command();
    program
      .command('billing')
      .addOption(new Option('--group-by <g>', 'grouping').choices(['model', 'api-key']));

    const tree = extractCommandTree(program);
    const groupBy = tree
      .find((n) => n.name === 'billing')!
      .options.find((o) => o.long === '--group-by')!;

    expect(groupBy.choices).toEqual(['model', 'api-key']);
    expect(groupBy.takesArg).toBe(true);
  });

  it('uses an empty string for an omitted OptionSpec description', () => {
    const program = new Command();
    program.command('doctor').option('--format <fmt>');

    const tree = extractCommandTree(program);
    const format = tree.find((n) => n.name === 'doctor')!.options[0];

    expect(format.description).toBe('');
  });

  it('collects positional arguments with ArgSpec name, required, and variadic fields', () => {
    const program = new Command();
    program.command('search').argument('<query>', 'search query');
    program.command('install').argument('[slug...]', 'skill slugs');

    const tree = extractCommandTree(program);
    const searchArgs = tree.find((n) => n.name === 'search')!.args;
    const installArgs = tree.find((n) => n.name === 'install')!.args;

    expect(searchArgs).toEqual([{ name: 'query', required: true, variadic: false }]);
    expect(installArgs).toEqual([{ name: 'slug', required: false, variadic: true }]);
  });

  it('returns an empty args array for commands without arguments', () => {
    const program = new Command();
    program.command('doctor');

    const tree = extractCommandTree(program);
    expect(tree.find((n) => n.name === 'doctor')!.args).toEqual([]);
  });

  it('recursively collects subcommands in a nested command tree', () => {
    const program = new Command();
    const billing = program.command('billing').description('Billing');
    billing.command('balance').description('Show balance');

    const tree = extractCommandTree(program);
    const billingNode = tree.find((n) => n.name === 'billing')!;

    expect(billingNode.subcommands).toHaveLength(1);
    expect(billingNode.subcommands[0].name).toBe('balance');
  });

  it('omits hidden commands when includeHidden defaults to false', () => {
    const program = new Command();
    const login = program.command('login').description('Login');
    setCommandHidden(login, true);
    program.command('models').description('Models');

    const tree = extractCommandTree(program);

    expect(tree.find((n) => n.name === 'login')).toBeUndefined();
    expect(tree.find((n) => n.name === 'models')).toBeDefined();
  });

  it('includes hidden commands for reserved-name checks when includeHidden is true', () => {
    const program = new Command();
    const login = program.command('login').description('Login');
    setCommandHidden(login, true);

    const tree = extractCommandTree(program, { includeHidden: true });

    expect(tree.find((n) => n.name === 'login')).toBeDefined();
  });

  it('collects aliases so reserved-name checks protect built-in aliases', () => {
    const program = new Command();
    program.command('logout').description('Logout').aliases(['signout', 'exit']);

    const tree = extractCommandTree(program, { includeHidden: true });
    const logout = tree.find((n) => n.name === 'logout')!;

    expect(logout.aliases).toEqual(expect.arrayContaining(['signout', 'exit']));
  });

  it('returns an empty array for an empty program', () => {
    const program = new Command();
    expect(extractCommandTree(program)).toEqual([]);
  });
});

// applyExitOverride (src/cli.ts) enriches CommanderError messages with the
// supplement registered for the exact (code, message) pair, so option-hint
// guidance survives the structured error path. The pairing must be exact:
// a same-code error with different wording must not pick up a foreign hint.
describe('command error supplements', () => {
  it('returns the supplement when both code and message match', () => {
    const cmd = new Command();
    addCommandErrorSupplement(cmd, {
      code: 'commander.optionMissingArgument',
      message: "error: option '--channel <channel>' argument missing",
      supplement: 'Available values: alipay',
    });

    const supplement = getCommandErrorSupplement(cmd, {
      code: 'commander.optionMissingArgument',
      message: "error: option '--channel <channel>' argument missing",
    });

    expect(supplement).toBe('Available values: alipay');
  });

  it('resolves each of multiple supplements registered on one command', () => {
    const cmd = new Command();
    addCommandErrorSupplement(cmd, {
      code: 'commander.optionMissingArgument',
      message: "error: option '--channel <channel>' argument missing",
      supplement: 'Available values: alipay',
    });
    addCommandErrorSupplement(cmd, {
      code: 'commander.optionMissingArgument',
      message: "error: option '--amount <amount>' argument missing",
      supplement: 'Enter a positive CNY amount with at most two decimal places.',
    });

    expect(
      getCommandErrorSupplement(cmd, {
        code: 'commander.optionMissingArgument',
        message: "error: option '--amount <amount>' argument missing",
      }),
    ).toBe('Enter a positive CNY amount with at most two decimal places.');
    expect(
      getCommandErrorSupplement(cmd, {
        code: 'commander.optionMissingArgument',
        message: "error: option '--channel <channel>' argument missing",
      }),
    ).toBe('Available values: alipay');
  });

  it('requires an exact message match, not just the error code', () => {
    const cmd = new Command();
    addCommandErrorSupplement(cmd, {
      code: 'commander.optionMissingArgument',
      message: "error: option '--channel <channel>' argument missing",
      supplement: 'Available values: alipay',
    });

    const supplement = getCommandErrorSupplement(cmd, {
      code: 'commander.optionMissingArgument',
      message: "error: option '--format <fmt>' argument missing",
    });

    expect(supplement).toBeUndefined();
  });

  it('returns undefined for a command without registered supplements', () => {
    const cmd = new Command();

    expect(
      getCommandErrorSupplement(cmd, {
        code: 'commander.optionMissingArgument',
        message: "error: option '--channel <channel>' argument missing",
      }),
    ).toBeUndefined();
  });

  it('keeps supplements isolated per command instance', () => {
    const registered = new Command();
    const other = new Command();
    addCommandErrorSupplement(registered, {
      code: 'commander.missingArgument',
      message: 'error: missing required argument',
      supplement: 'Provide the ticket id.',
    });

    expect(
      getCommandErrorSupplement(other, {
        code: 'commander.missingArgument',
        message: 'error: missing required argument',
      }),
    ).toBeUndefined();
  });
});
