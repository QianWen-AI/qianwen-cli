import { describe, it, expect } from 'vitest';
import { buildDeprecationNote } from '../../src/utils/command-deprecation.js';
import { setReplMode } from '../../src/utils/runtime-mode.js';
import { site } from '../../src/site.js';

// runtime-mode keeps a module-scoped flag with no public reset, so the one-shot
// assertions must run before the REPL block flips it.

describe('buildDeprecationNote (one-shot mode)', () => {
  it('states the deprecated command, the removal risk and the prefixed replacement', () => {
    const note = buildDeprecationNote({
      command: 'billing summary',
      replacement: 'billing overview',
    });
    expect(note).toBe(
      `billing summary is deprecated and may be removed in a future release. Use ${site.cliName} billing overview.`,
    );
  });

  it('is domain-neutral, so any command family can reuse it', () => {
    const note = buildDeprecationNote({ command: 'support list', replacement: 'support tickets' });
    expect(note).toBe(
      `support list is deprecated and may be removed in a future release. Use ${site.cliName} support tickets.`,
    );
  });

  it('stays one line, leaving usage and differences to the replacement help', () => {
    const note = buildDeprecationNote({
      command: 'billing breakdown',
      replacement: 'billing payg-breakdown',
    });
    expect(note.split('\n')).toHaveLength(1);
    expect(note).not.toContain('--granularity');
  });

  it('speaks only for this CLI, never instructing downstream Skill or script owners', () => {
    const note = buildDeprecationNote({ command: 'a b', replacement: 'a c' });
    expect(note).not.toMatch(/skill/i);
    expect(note).not.toMatch(/agent/i);
  });
});

describe('buildDeprecationNote (after setReplMode)', () => {
  it('drops the binary prefix because the user is already inside the CLI', () => {
    setReplMode();
    const note = buildDeprecationNote({
      command: 'billing summary',
      replacement: 'billing overview',
    });
    expect(note).toBe(
      'billing summary is deprecated and may be removed in a future release. Use billing overview.',
    );
    expect(note).not.toContain(site.cliName);
  });
});
