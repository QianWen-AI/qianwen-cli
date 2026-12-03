import {
  describe,
  it,
  expect,
  vi,
  afterEach,
  beforeEach,
  afterAll,
  type MockInstance,
} from 'vitest';
import React from 'react';
import { Text, useApp } from 'ink';
import { stripVTControlCharacters } from 'node:util';
import { renderWithInk, renderInteractive } from '../../src/ui/render.js';
import { createGuardedStdin } from '../../src/ui/interactive-stdin.js';

// Exercise terminal frames: Ink intentionally prints only the final dynamic frame in CI.
// Set this before Ink's imports because its CI detection is evaluated at module load.
vi.hoisted(() => {
  vi.stubEnv('CI', 'false');
});

afterAll(() => {
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('renderWithInk', () => {
  it('renders an Ink element to stdout and resolves after paint', async () => {
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);

    await renderWithInk(<Text>hello-world-render</Text>);

    // At minimum, the trailing newline should have been written
    expect(writeSpy).toHaveBeenCalled();
    const allChunks = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    // The wrapper writes a trailing '\n' after waitUntilExit
    expect(allChunks).toContain('\n');
  });

  it('resolves even when element renders empty content', async () => {
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);

    await renderWithInk(<Text>{''}</Text>);
    expect(writeSpy).toHaveBeenCalled();
  });

  it('can append raw copyable text directly after a static result without an extra empty line', async () => {
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
    await renderWithInk(<Text>subscription-status</Text>, { trailingNewline: false });
    process.stdout.write('    To purchase a Team Token Plan, run:\n');
    const output = stripVTControlCharacters(
      writeSpy.mock.calls.map((call) => String(call[0])).join(''),
    );
    expect(output).toContain('subscription-status\n    To purchase a Team Token Plan, run:\n');
    expect(output).not.toContain('subscription-status\n\n');
  });

  it('keeps only one trailing separator before subsequent output in the default static mode', async () => {
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
    await renderWithInk(<Text>static-result</Text>);
    process.stdout.write('next-output\n');
    const output = stripVTControlCharacters(
      writeSpy.mock.calls.map((call) => String(call[0])).join(''),
    );
    expect(output).toContain('static-result\n\nnext-output\n');
    expect(output).not.toContain('\n\n\n');
  });

  it.each([23, 24, 80])(
    'prints all %s lines exactly once without clearing the terminal or scrollback',
    async (lineCount) => {
      const descriptors = new Map(
        ['isTTY', 'columns', 'rows'].map((key) => [
          key,
          Object.getOwnPropertyDescriptor(process.stdout, key),
        ]),
      );
      Object.defineProperties(process.stdout, {
        isTTY: { value: true, configurable: true },
        columns: { value: 80, configurable: true },
        rows: { value: 24, configurable: true },
      });
      const writeSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
      const lines = Array.from({ length: lineCount }, (_, index) => `row-${index}`);

      try {
        await renderWithInk(<Text>{lines.join('\n')}</Text>);
        const output = writeSpy.mock.calls.map((call) => String(call[0])).join('');
        expect(output).not.toContain('\x1b[2J');
        expect(output).not.toContain('\x1b[3J');
        expect(output).not.toContain('\x1b[?1049h');
        expect(stripVTControlCharacters(output).split('\n').filter(Boolean)).toEqual(lines);
      } finally {
        for (const [key, descriptor] of descriptors) {
          if (descriptor) Object.defineProperty(process.stdout, key, descriptor);
          else Reflect.deleteProperty(process.stdout, key);
        }
      }
    },
  );

  it('exits static rendering only after waitUntil settles', async () => {
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
    let resolveWait: () => void = () => {};
    const waitUntil = new Promise<void>((resolve) => {
      resolveWait = resolve;
    });
    let finished = false;

    const rendering = renderWithInk(<Text>waiting-render</Text>, { waitUntil }).then(() => {
      finished = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(finished).toBe(false);

    resolveWait();
    await rendering;
    expect(finished).toBe(true);
    expect(writeSpy).toHaveBeenCalled();
  });

  it('keeps promise-driven updates visible until the final frame', async () => {
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
    let resolveWait: () => void = () => {};
    const waitUntil = new Promise<void>((resolve) => {
      resolveWait = resolve;
    });
    function DeferredResult() {
      const [message, setMessage] = React.useState('pending-result');
      React.useEffect(() => {
        void waitUntil.then(() => setMessage('completed-result'));
      }, []);
      return <Text>{message}</Text>;
    }

    const rendering = renderWithInk(<DeferredResult />, { waitUntil });
    // One event-loop tick does not guarantee Ink has painted under concurrent test load.
    await vi.waitFor(() => {
      expect(writeSpy.mock.calls.map((call) => String(call[0])).join('')).toContain(
        'pending-result',
      );
    });
    resolveWait();
    await rendering;

    const output = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(output).toContain('pending-result');
    expect(output).toContain('completed-result');
  });
});

describe('renderInteractive', () => {
  let writeSpy: MockInstance<typeof process.stdout.write>;
  let originalIsTTY: PropertyDescriptor | undefined;
  let originalPlatform: PropertyDescriptor | undefined;
  let originalTermProgram: string | undefined;

  beforeEach(() => {
    writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
    originalIsTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    // Simulate a non-Windows TTY so the existing alt-screen path is exercised.
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    originalTermProgram = process.env.TERM_PROGRAM;
    process.env.TERM_PROGRAM = 'test-runner';
  });

  afterEach(() => {
    if (originalIsTTY) Object.defineProperty(process.stdout, 'isTTY', originalIsTTY);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    else Reflect.deleteProperty(process, 'platform');
    if (originalTermProgram === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = originalTermProgram;
  });

  function AutoExitElement() {
    const app = useApp();
    React.useEffect(() => {
      const h = setImmediate(() => app.exit());
      return () => clearImmediate(h);
    }, [app]);
    return <Text>interactive-content</Text>;
  }

  function ResizeRepaintElement() {
    const app = useApp();
    React.useEffect(() => {
      process.stdout.emit('resize');
      process.stdout.emit('resize');
      process.stdout.write('CONTROL:\x1b[?25l');
      process.stdout.write('STALE:\x1b[2J\x1b[3J\x1b[H:FRAME\n');
      process.stdout.write('FRESH:complete frame\n');
      process.stdout.emit('resize');
      process.stdout.write('SECOND:complete frame\n');
      const timer = setImmediate(() => app.exit());
      return () => clearImmediate(timer);
    }, [app]);
    return <Text>resize-repaint</Text>;
  }

  it.each([
    { enabled: true, altScreen: true, resets: true },
    { enabled: false, altScreen: true, resets: false },
    { enabled: true, altScreen: false, resets: false },
  ])(
    'redraws only with an explicitly enabled alternate screen and removes listeners: $enabled/$altScreen',
    async ({ enabled, altScreen, resets }) => {
      const listeners = process.stdout.listeners('resize');
      const write = process.stdout.write;
      await renderInteractive(<ResizeRepaintElement />, { repaintOnResize: enabled, altScreen });
      const output = writeSpy.mock.calls.map((call) => String(call[0])).join('');
      expect(output.includes('\x1b[H\x1b[0J')).toBe(resets);
      if (resets) {
        expect(output).not.toContain('STALE:');
        expect(output.indexOf('\x1b[H\x1b[0J')).toBeLessThan(output.indexOf('FRESH:'));
        expect(output.indexOf('\x1b[H\x1b[0J')).toBeGreaterThan(output.indexOf('CONTROL:'));
        expect(output.split('\x1b[H\x1b[0J')).toHaveLength(3);
        expect(output).not.toContain('\x1b[3J');
      }
      expect(process.stdout.listeners('resize')).toEqual(listeners);
      expect(process.stdout.write).toBe(write);
    },
  );

  it('restores the resize listener and stdout on a render failure after redraw is enabled', async () => {
    function ResizeFailureElement() {
      const [failed, setFailed] = React.useState(false);
      React.useEffect(() => {
        process.stdout.emit('resize');
        setFailed(true);
      }, []);
      if (failed) throw new Error('resize fixture failure');
      return <Text>before failure</Text>;
    }
    const listeners = process.stdout.listeners('resize');
    const write = process.stdout.write;
    await expect(
      renderInteractive(<ResizeFailureElement />, { repaintOnResize: true }),
    ).rejects.toMatchObject({ exitCode: 1 });
    expect(process.stdout.listeners('resize')).toEqual(listeners);
    expect(process.stdout.write).toBe(write);
  });

  it('does not reset the main screen when enabled outside a TTY', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
    await renderInteractive(<ResizeRepaintElement />, { repaintOnResize: true });
    const output = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(output).not.toContain('\x1b[H\x1b[0J');
  });

  // Element that snapshots the active resize listeners DURING the alt-screen
  // render phase (inside useEffect) into an external sink, then exits.
  // Capturing the snapshot mid-render is essential: asserting only on the
  // post-exit restored state cannot prove the listeners were isolated
  // WHILE Ink owned the screen.
  function ResizeSnapshotElement({
    sink,
  }: {
    sink: { during: Array<(...args: unknown[]) => void> | null };
  }) {
    const app = useApp();
    React.useEffect(() => {
      sink.during = process.stdout.listeners('resize') as Array<(...args: unknown[]) => void>;
      const h = setImmediate(() => app.exit());
      return () => clearImmediate(h);
    }, [app, sink]);
    return <Text>resize-snapshot-content</Text>;
  }

  it('isolates pre-registered stdout resize listeners during the render', async () => {
    const dummyResize = (): void => {};
    process.stdout.on('resize', dummyResize);

    // Sanity: the dummy listener is present before render.
    expect(process.stdout.listeners('resize')).toContain(dummyResize);

    const sink: { during: Array<(...args: unknown[]) => void> | null } = {
      during: null,
    };

    try {
      await renderInteractive(<ResizeSnapshotElement sink={sink} />);

      // The snapshot must have been taken during the render phase.
      expect(sink.during).not.toBeNull();
      // Core assertion: during the alt-screen render the readline-style
      // resize listener was removed (isolated). Without isolation the dummy
      // would still be present mid-render -> this turns red.
      expect(sink.during).not.toContain(dummyResize);
    } finally {
      process.stdout.removeListener('resize', dummyResize);
    }
  });

  it('restores stdout resize listeners after render completes', async () => {
    const dummyResize = (): void => {};
    process.stdout.on('resize', dummyResize);

    try {
      await renderInteractive(<AutoExitElement />);

      // After renderInteractive finishes, the pre-registered resize listener
      // must be restored so the surrounding readline keeps repainting.
      expect(process.stdout.listeners('resize')).toContain(dummyResize);
    } finally {
      process.stdout.removeListener('resize', dummyResize);
    }
  });

  it('one-shot path with no pre-registered resize listener completes cleanly', async () => {
    // No resize listener is pre-registered (mirrors one-shot mode: no readline).
    // renderInteractive must still complete without throwing and keep the
    // alt-screen enter/exit sequence paired.
    await expect(renderInteractive(<AutoExitElement />)).resolves.toBeUndefined();

    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    const enterCount = joined.split('\x1b[?1049h').length - 1;
    const exitCount = joined.split('\x1b[?1049l').length - 1;
    expect(enterCount).toBe(1);
    expect(exitCount).toBe(1);
  });

  it('writes a newline immediately after the alt-screen exit sequence', async () => {
    await renderInteractive(<AutoExitElement />);

    // EXIT_ALT_SCREEN must be immediately followed by '\n' so the shell prompt
    // does not land on the same line as the original command.
    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(joined).toContain('\x1b[?1049l\n');
  });

  // Element that writes a given chunk through process.stdout.write DURING the
  // alt-screen session, mimicking Ink's resize-race clearTerminal frame. The
  // optional sink captures write()'s return value and whether the callback
  // ran, so frame suppression can be asserted to honour the write() contract.
  function WriteProbeElement({
    payload,
    sink,
  }: {
    payload: string;
    sink?: { returned: boolean | null; cbCalled: boolean };
  }) {
    const app = useApp();
    React.useEffect(() => {
      const returned = process.stdout.write(payload, () => {
        if (sink) sink.cbCalled = true;
      });
      if (sink) sink.returned = returned;
      const h = setImmediate(() => app.exit());
      return () => clearImmediate(h);
    }, [app, payload, sink]);
    return <Text>write-probe</Text>;
  }

  it('suppresses an entire clearTerminal frame containing \\x1b[2J while preserving callbacks', async () => {
    const sink = { returned: null as boolean | null, cbCalled: false };
    await renderInteractive(
      <WriteProbeElement payload={'STALE:\x1b[2J\x1b[3J\x1b[H:FRAME'} sink={sink} />,
    );

    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    // Not a single byte of the stale frame reaches stdout — writing it would
    // bypass log-update's accounting and cause the fast-drag artifacts.
    expect(joined).not.toContain('STALE:');
    expect(joined).not.toContain(':FRAME');
    expect(joined).not.toContain('\x1b[2J');
    expect(joined).not.toContain('\x1b[3J');
    // ...while the write() contract is honoured for the suppressed caller.
    expect(sink.returned).toBe(true);
    expect(sink.cbCalled).toBe(true);
  });

  it('strips \\x1b[3J-only chunks during an alt-screen session and writes the remainder', async () => {
    await renderInteractive(<WriteProbeElement payload={'RACE:\x1b[3J\x1b[H:END'} />);

    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    // The scrollback-erase sequence never reaches the terminal...
    expect(joined).not.toContain('\x1b[3J');
    // ...while the rest of the chunk passes through intact (no suppression).
    expect(joined).toContain('RACE:\x1b[H:END');
  });

  it('restores write after the session so 2J and 3J pass through unchanged', async () => {
    const beforeWrite = process.stdout.write;
    await renderInteractive(<AutoExitElement />);

    // Identity restored: the session filter did not leak a wrapper.
    expect(process.stdout.write).toBe(beforeWrite);

    // Behaviour restored: a clearTerminal frame written after the session
    // reaches stdout verbatim — neither stripped nor suppressed.
    writeSpy.mockClear();
    process.stdout.write('AFTER:\x1b[2J\x1b[3J\x1b[H:END');
    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(joined).toContain('AFTER:\x1b[2J\x1b[3J\x1b[H:END');
  });

  it('leaves 2J and 3J unchanged when altScreen is false', async () => {
    await renderInteractive(<WriteProbeElement payload={'RACE:\x1b[2J\x1b[3J\x1b[H:END'} />, {
      altScreen: false,
    });

    // Main-screen sessions (inline editors / ConHost fallback) must keep the
    // stdout stream untouched — clearTerminal repaints are desired there.
    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(joined).toContain('RACE:\x1b[2J\x1b[3J\x1b[H:END');
  });

  it('suppresses 2J frames but keeps 3J when protectStaticContent is true with altScreen false', async () => {
    const sink = { returned: null as boolean | null, cbCalled: false };
    await renderInteractive(
      <WriteProbeElement payload={'STALE:\x1b[2J\x1b[3J\x1b[H:FRAME'} sink={sink} />,
      { altScreen: false, protectStaticContent: true },
    );

    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    // The stale clearTerminal frame is suppressed wholesale because it
    // contains \x1b[2J, protecting main-screen static content.
    expect(joined).not.toContain('STALE:');
    expect(joined).not.toContain(':FRAME');
    expect(joined).not.toContain('\x1b[2J');
    // ...while the write() contract is honoured for the suppressed caller.
    expect(sink.returned).toBe(true);
    expect(sink.cbCalled).toBe(true);
  });

  it('does not strip 3J when protectStaticContent is true with altScreen false', async () => {
    await renderInteractive(<WriteProbeElement payload={'RACE:\x1b[3J\x1b[H:END'} />, {
      altScreen: false,
      protectStaticContent: true,
    });

    // Without the alt-screen, \x1b[3J is NOT stripped from chunks that lack
    // \x1b[2J — the filter only suppresses full clearTerminal frames.
    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(joined).toContain('\x1b[3J');
    expect(joined).toContain('RACE:\x1b[3J\x1b[H:END');
  });

  it('restores write after protectStaticContent session', async () => {
    const beforeWrite = process.stdout.write;
    await renderInteractive(<AutoExitElement />, {
      altScreen: false,
      protectStaticContent: true,
    });

    // Identity restored: the session filter did not leak a wrapper.
    expect(process.stdout.write).toBe(beforeWrite);
  });

  it('appends a requested newline after inline rendering to prevent horizontal joining', async () => {
    await renderInteractive(<AutoExitElement />, {
      altScreen: false,
      trailingNewline: true,
    });

    const joined = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    // The trailing newline is present but may be followed by an SGR reset
    // (\x1b[0m) emitted during Ink teardown, so check for \n before the end.
    // eslint-disable-next-line no-control-regex
    const stripped = joined.replace(/\x1b\[0m$/, '');
    expect(stripped.endsWith('\n')).toBe(true);
  });
});

// Windows regression: all hosts retain the v1.5 main-screen full-redraw strategy.
describe('renderInteractive in Windows environments', () => {
  let writeSpy: MockInstance<typeof process.stdout.write>;
  let originalIsTTY: PropertyDescriptor | undefined;
  let originalPlatform: PropertyDescriptor | undefined;
  let originalWtSession: string | undefined;
  let originalTermProgram: string | undefined;

  beforeEach(() => {
    writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
    originalIsTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });

    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    originalWtSession = process.env.WT_SESSION;
    originalTermProgram = process.env.TERM_PROGRAM;
    delete process.env.WT_SESSION;
    process.env.TERM_PROGRAM = 'qoder';
  });

  afterEach(() => {
    if (originalIsTTY) Object.defineProperty(process.stdout, 'isTTY', originalIsTTY);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    else Reflect.deleteProperty(process, 'platform');
    if (originalWtSession === undefined) delete process.env.WT_SESSION;
    else process.env.WT_SESSION = originalWtSession;
    if (originalTermProgram === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = originalTermProgram;
  });

  function AutoExitElement() {
    const app = useApp();
    React.useEffect(() => {
      const h = setImmediate(() => app.exit());
      return () => clearImmediate(h);
    }, [app]);
    return <Text>conhost-content</Text>;
  }

  function WriteProbeElement({ payload }: { payload: string }) {
    const app = useApp();
    React.useEffect(() => {
      process.stdout.write(payload);
      const h = setImmediate(() => app.exit());
      return () => clearImmediate(h);
    }, [app, payload]);
    return <Text>conhost-write-probe</Text>;
  }

  it('keeps the main screen path on Windows even when enabled and resized', async () => {
    function MainScreenResizeElement() {
      const app = useApp();
      React.useEffect(() => {
        process.stdout.emit('resize');
        process.stdout.write('windows resized frame\n');
        const timer = setImmediate(() => app.exit());
        return () => clearImmediate(timer);
      }, [app]);
      return <Text>Windows resize</Text>;
    }
    await renderInteractive(<MainScreenResizeElement />, { repaintOnResize: true });
    const output = writeSpy.mock.calls.map((call) => String(call[0])).join('');
    expect(output).not.toContain('\x1b[H\x1b[0J');
    expect(output).not.toContain('\x1b[?1049h');
  });

  it('uses the main screen on Qoder for Windows and clears it on exit', async () => {
    await renderInteractive(<AutoExitElement />);

    const joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(joined).not.toContain('\x1b[?1049h');
    expect(joined).not.toContain('\x1b[?1049l');
    expect(joined).toContain('\x1b[2J\x1b[H');
  });

  it('keeps raw mode enabled until the active readable callback has returned', async () => {
    const state = { raw: true };
    const setRawMode = vi.fn((enabled: boolean) => {
      state.raw = enabled;
    });
    const source = {
      get isRaw() {
        return state.raw;
      },
      setRawMode,
    } as unknown as NodeJS.ReadStream;
    const session = createGuardedStdin(source);

    session.stdin.setRawMode(false);
    expect(setRawMode).not.toHaveBeenCalled();
    expect(state.raw).toBe(true);

    session.stdin.setRawMode(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(setRawMode).toHaveBeenCalledTimes(1);
    expect(setRawMode).toHaveBeenLastCalledWith(true);

    session.stdin.setRawMode(false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(setRawMode).toHaveBeenLastCalledWith(false);
    expect(state.raw).toBe(false);
    session.restore();
  });

  it('does not intercept Ink 2J/3J full-redraw frames on the Windows main screen', async () => {
    await renderInteractive(<WriteProbeElement payload={'RACE:\x1b[3J\x1b[H:END'} />);

    let joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(joined).toContain('RACE:\x1b[3J\x1b[H:END');

    writeSpy.mockClear();

    await renderInteractive(<WriteProbeElement payload={'STALE:\x1b[2J\x1b[H:FRAME'} />);

    joined = writeSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(joined).toContain('STALE:\x1b[2J\x1b[H:FRAME');
    expect(joined).toContain('\x1b[2J\x1b[H');
  });
});
