import { PassThrough } from 'stream';
import React, { useEffect } from 'react';
import { render, Static, useApp } from 'ink';
import {
  attemptTerminalCleanup,
  captureStdinState,
  isolateTerminalListeners,
} from '../utils/stdin-control.js';
import { createFlowingStdin, createGuardedStdin } from './interactive-stdin.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';

// Alternative screen buffer ANSI sequences. Entering switches the terminal to a
// blank, scrollback-isolated canvas (vim/less behaviour); exiting restores the
// previous content. Writing the literal sequences avoids pulling ansi-escapes
// as a direct dependency — pnpm hoists it transitively only for ink.
const ENTER_ALT_SCREEN = '\x1b[?1049h';
const EXIT_ALT_SCREEN = '\x1b[?1049l';

// Windows full-screen views intentionally use the main screen, matching the
// stable v1.5 behaviour. Clear the finished frame and home the cursor so the
// next shell/REPL prompt starts at the top-left instead of below the TUI.
const CLEAR_SCREEN = '\x1b[2J\x1b[H';

// The scrollback-erase sequence Ink's clearTerminal path emits. On
// Terminal.app/iTerm2 it wipes the MAIN screen's scrollback right through the
// alt-screen, so alt-screen sessions filter it out of the stdout stream.
const ERASE_SCROLLBACK = '\x1b[3J';

// The visible-screen clear that marks an Ink clearTerminal frame. During an
// alt-screen session its presence identifies a stale resize-race frame (see
// the filter in renderInteractive), which gets suppressed wholesale.
const CLEAR_VISIBLE = '\x1b[2J';

// React context exposing whether the current interactive render runs on the
// alternative screen buffer. Full-screen components read this to skip the
// height-padding that would otherwise push Ink into its clearTerminal path —
// that path emits \x1b[3J, which wipes terminal scrollback on Terminal.app /
// iTerm2. On the alt-screen the buffer switch already guarantees a clean exit,
// so the padding is unnecessary there and the scrollback stays intact.
export const AltScreenContext = React.createContext<boolean>(false);

// ── Internal wrapper ──────────────────────────────────────────────────────────

/**
 * Wraps any element and calls `app.exit()` after the first render cycle,
 * signalling Ink that rendering is complete. This lets `waitUntilExit()`
 * resolve precisely when the component has finished writing to stdout.
 */
function AutoExitWrapper({
  children,
  waitUntil,
}: {
  children: React.ReactNode;
  waitUntil?: Promise<unknown>;
}) {
  const app = useApp();
  useEffect(() => {
    let active = true;
    let handle: ReturnType<typeof setImmediate> | undefined;
    const scheduleExit = () => {
      if (!active) return;
      // Schedule exit after the current render is committed to stdout.
      // Using setImmediate ensures the paint has flushed before we signal done.
      handle = setImmediate(() => app.exit());
    };
    if (waitUntil) void waitUntil.then(scheduleExit, scheduleExit);
    else scheduleExit();
    return () => {
      active = false;
      if (handle) clearImmediate(handle);
    };
  }, [app, waitUntil]);
  return <>{children}</>;
}

interface InkErrorBoundaryProps {
  readonly onError: (error: unknown) => void;
  readonly children: React.ReactNode;
}

/**
 * Catches render-time exceptions thrown by any descendant so the host
 * {@link renderInteractive} / {@link renderWithInk} call can surface them as a
 * normal rejected promise. Without it, Ink's built-in `InternalApp` boundary
 * swallows the error, prints a raw React component stack to the terminal, and
 * leaves `waitUntilExit()` pending — which is exactly how the support `rate`
 * picker and `reply` ticket view crashed with an unreadable dump instead of a
 * graceful CLI error.
 */
export class InkErrorBoundary extends React.Component<InkErrorBoundaryProps, { failed: boolean }> {
  constructor(props: InkErrorBoundaryProps) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  override render(): React.ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/** Wrap a captured Ink render error as a graceful, formattable CliError. */
function toInkRenderError(error: unknown): CliError {
  const message = error instanceof Error ? error.message : String(error);
  return new CliError({
    code: 'RENDER_ERROR',
    message: `Failed to render interactive view: ${message}`,
    exitCode: EXIT_CODES.GENERAL_ERROR,
  });
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Render a static Ink element and wait until it has fully painted to stdout.
 *
 * Passes a dummy PassThrough stream as stdin so Ink never touches the real
 * process.stdin — eliminating all raw-mode / pause / resume races with the
 * REPL's readline interface.
 *
 * Uses `waitUntilExit()` (Ink's official API) so the returned Promise resolves
 * only after the component has rendered and Ink has flushed its output. This
 * guarantees that in REPL mode the shell prompt (`qianwen ▸`) appears on a
 * fresh line — never mid-output.
 *
 * Usage in commands:
 * ```
 * if (format === 'table') {
 *   await renderWithInk(<MyComponent data={vm} />);
 *   return;
 * }
 * ```
 */
export async function renderWithInk(
  element: React.ReactElement,
  options?: { waitUntil?: Promise<unknown>; trailingNewline?: boolean },
): Promise<void> {
  // Use a dummy stdin so Ink never calls setRawMode / pause / resume on the
  // real process.stdin, which would interfere with the REPL's readline state.
  const dummyStdin = new PassThrough();

  let capturedError: unknown = null;
  // Holder lets the boundary callback (created in the render() call below) reach
  // the instance's unmount, which only exists once render() returns.
  const ctl: { unmount?: () => void } = {};
  const stdout = !options?.waitUntil
    ? new Proxy(process.stdout, {
        get(stream, property) {
          if (property === 'write') {
            return (...args: Parameters<typeof stream.write>) => {
              // Static already ends its content with a newline; Ink's empty
              // dynamic frame must not add a blank row before raw output.
              if (args[0] === '\n') {
                const callback = args[args.length - 1];
                if (typeof callback === 'function') callback();
                return true;
              }
              return stream.write(...args);
            };
          }
          const value = Reflect.get(stream, property, stream);
          return typeof value === 'function' ? value.bind(stream) : value;
        },
      })
    : process.stdout;
  const instance = render(
    <InkErrorBoundary
      onError={(e) => {
        capturedError = e;
        ctl.unmount?.();
      }}
    >
      <AutoExitWrapper waitUntil={options?.waitUntil}>
        {options?.waitUntil ? (
          element
        ) : (
          // Static output bypasses Ink's height-triggered clearTerminal path,
          // preserving scrollback and printing even oversized tables only once.
          <Static items={[element]}>
            {(item) => <React.Fragment key="content">{item}</React.Fragment>}
          </Static>
        )}
      </AutoExitWrapper>
    </InkErrorBoundary>,
    {
      stdout,
      stdin: dummyStdin as any,
      exitOnCtrlC: false,
      patchConsole: false,
    },
  );
  ctl.unmount = instance.unmount;

  // Resolves only after AutoExitWrapper calls app.exit() (or the boundary
  // catches a render error and unmounts).
  const exitPromise = instance.waitUntilExit();
  if (capturedError) instance.unmount();
  try {
    await exitPromise;
  } finally {
    // Release Ink's global instance tracking on success and failure so a
    // synchronous first-render exception cannot strand the Ink instance.
    attemptTerminalCleanup(() => instance.unmount());
    attemptTerminalCleanup(() => instance.cleanup());
  }

  // Surface any render-time crash as a graceful CLI error instead of letting
  // Ink's boundary dump a raw component stack to the terminal.
  if (capturedError) throw toInkRenderError(capturedError);

  // Write a trailing newline so the shell prompt appears on its own line.
  if (options?.trailingNewline !== false) process.stdout.write('\n');

  // Wait one event-loop tick so Ink's internal async handles fully close.
  // Prevents libuv assertion failures on Windows when process.exit() follows.
  await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Options for {@link renderInteractive}.
 */
export interface RenderInteractiveOptions {
  /** Keep the physical TTY flowing for resize-sensitive waits. Default: direct Ink input. */
  inputMode?: 'default' | 'flowing';
  /**
   * Whether to switch to the alternative screen buffer for the duration of
   * the render. Defaults to `true`. Set to `false` for inline editors that
   * should stay anchored within the existing terminal scrollback (e.g. the
   * multi-line text editor used by support flows).
   */
  altScreen?: boolean;
  /** Append a line break after an inline render. Defaults to false. */
  trailingNewline?: boolean;
  /**
   * Protect static content already on the main screen from Ink's
   * clearTerminal frames. When `true` and the render does NOT use the
   * alt-screen buffer, the same `\x1b[2J` frame filter that protects
   * alt-screen sessions is installed so resize-race clears cannot wipe
   * console.log output (e.g. a QR code) above the Ink frame.
   *
   * Has no effect when the alt-screen is active (the filter is always
   * installed there).
   */
  protectStaticContent?: boolean;
  /** Re-anchor responsive tables after the terminal reflows the previous frame. */
  repaintOnResize?: boolean;
}

/**
 * Render an interactive Ink element that requires real keyboard input
 * (e.g. InteractiveTable with useInput).
 *
 * Unlike renderWithInk() which uses a dummy stdin for static content,
 * this function uses the real process.stdin so useInput works correctly.
 * After Ink exits, it drains any residual bytes from stdin to prevent
 * them from leaking into subsequent readline / REPL input.
 */
export async function renderInteractive(
  element: React.ReactElement,
  options: RenderInteractiveOptions = {},
): Promise<void> {
  const {
    altScreen = true,
    trailingNewline = false,
    protectStaticContent = false,
    inputMode = 'default',
    repaintOnResize = false,
  } = options;
  const restoreState = captureStdinState();
  let restoreInputListeners: (() => void) | undefined;
  let restoreResizeListeners: (() => void) | undefined;
  let inputSession: ReturnType<typeof createFlowingStdin> | undefined;
  let instance: ReturnType<typeof render> | undefined;

  // Switch to the alternative screen buffer so Ink renders on a clean canvas
  // anchored to the top of the viewport. Resize redraws happen in this buffer
  // without leaking residue from the main screen, and the user's original
  // terminal contents are restored automatically on exit. Inline editors
  // opt out by passing `altScreen: false` so the surrounding output stays
  // visible above the editor.
  // Windows full-screen views stay on the main screen on every host. This is
  // the stable v1.5 behaviour: Ink can use full-screen repaints without relying
  // on host-specific alternate-screen teardown. Callers that explicitly opt
  // out (for example recharge polling) remain inline and are not cleared on
  // exit.
  const wantsAltScreen = altScreen && Boolean(process.stdout.isTTY);
  const useAltScreen = wantsAltScreen && process.platform !== 'win32';
  const useMainScreenFallback = wantsAltScreen && !useAltScreen;

  // Ink's resize handler races ahead of React state: on a height shrink it
  // re-renders the stale (taller) frame first, hits its clearTerminal path and
  // writes \x1b[2J\x1b[3J\x1b[H + frame straight to stdout, bypassing
  // log-update — its previousOutput/previousLineCount go stale, causing
  // dedup-skips and under-erasure (the fast-drag artifacts) — while the
  // \x1b[3J erases the main screen's scrollback (see ERASE_SCROLLBACK above).
  // With the alt-screen height guard (frames ≤ rows-1) a fresh render never
  // reaches clearTerminal, so any \x1b[2J seen here IS such a stale frame and
  // is suppressed wholesale: the previous correct frame stays on screen for
  // ≤1 render cycle until the React-driven diff render replaces it — no
  // flicker, no residue. Ink writes strings; Buffer chunks (which could in
  // theory split the escape sequence across writes) pass through untouched.
  // Install the stdout write filter when:
  // 1. Alt-screen is active (always — strip \x1b[3J AND suppress \x1b[2J frames), OR
  // 2. The caller declared static content on the main screen that must survive
  //    Ink's resize-race clearTerminal path (suppress \x1b[2J frames only).
  // Windows full-screen fallback deliberately stays unfiltered: its termRows
  // height makes Ink's 2J/3J full repaint the resize-stable rendering path.
  const installFilter = useAltScreen || (protectStaticContent && !useAltScreen);
  let restoreWrite: (() => void) | null = null;
  let restoreCanvasResize: (() => void) | undefined;
  let canvasRepaintPending = false;
  let enteredScreen = false;
  let capturedError: unknown = null;
  try {
    restoreInputListeners = isolateTerminalListeners(process.stdin, ['data', 'keypress']);
    restoreResizeListeners = isolateTerminalListeners(process.stdout, ['resize']);
    if (useAltScreen) {
      enteredScreen = true;
      process.stdout.write(ENTER_ALT_SCREEN);
      if (repaintOnResize) {
        const onResize = () => {
          canvasRepaintPending = true;
        };
        process.stdout.on('resize', onResize);
        restoreCanvasResize = () => process.stdout.off('resize', onResize);
      }
    }
    if (installFilter) {
      const originalWrite = process.stdout.write;
      const boundWrite = originalWrite.bind(process.stdout);
      const strippingWrite = (
        chunk: Uint8Array | string,
        encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
        cb?: (err?: Error | null) => void,
      ): boolean => {
        // Alt-screen sessions strip scrollback erasure; explicit static-content
        // protection only suppresses full clear frames.
        const data =
          useAltScreen && typeof chunk === 'string'
            ? chunk.replaceAll(ERASE_SCROLLBACK, '')
            : chunk;
        // Drop the whole stale clearTerminal frame (see block comment above).
        // Known edge: Ink's lastOutput gate still records the suppressed frame,
        // so a later fresh render producing a byte-identical string would be
        // skipped at the Ink layer — needs the size to oscillate back with
        // identical content, negligible in practice.
        if (typeof data === 'string' && data.includes(CLEAR_VISIBLE)) {
          if (typeof encodingOrCb === 'function') encodingOrCb(null);
          else if (typeof cb === 'function') cb(null);
          return true;
        }
        // Reflow changes the old frame's physical rows. Ink still erases its
        // previous logical height, so anchor the next fresh frame at the top
        // and erase only the alternate canvas, preserving main scrollback.
        if (canvasRepaintPending && typeof data === 'string' && data.includes('\n')) {
          boundWrite('\x1b[H\x1b[0J');
          canvasRepaintPending = false;
        }
        return typeof encodingOrCb === 'function'
          ? boundWrite(data, encodingOrCb)
          : boundWrite(data, encodingOrCb, cb);
      };
      process.stdout.write = strippingWrite as typeof process.stdout.write;
      restoreWrite = () => {
        process.stdout.write = originalWrite;
      };
    }

    inputSession =
      inputMode === 'flowing'
        ? createFlowingStdin(process.stdin, process.stdout)
        : createGuardedStdin(process.stdin);
    const ctl: { unmount?: () => void } = {};
    instance = render(
      <InkErrorBoundary
        onError={(e) => {
          capturedError = e;
          ctl.unmount?.();
        }}
      >
        <AltScreenContext.Provider value={useAltScreen}>{element}</AltScreenContext.Provider>
      </InkErrorBoundary>,
      {
        stdout: process.stdout,
        stdin: inputSession.stdin,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );
    ctl.unmount = instance.unmount;
    const exitPromise = instance.waitUntilExit();
    if (capturedError) instance.unmount();

    await exitPromise;
  } finally {
    attemptTerminalCleanup(() => instance?.unmount());
    attemptTerminalCleanup(() => instance?.cleanup());
    if (instance) {
      // Passive effect cleanup must finish before the physical stdin snapshot
      // is restored, including when waitUntilExit rejected after a render error.
      await new Promise<void>((resolve) => setImmediate(resolve));
      await drainStdin();
    }
    inputSession?.restore();
    // Uninstall the \x1b[3J filter before any teardown writes so it can never
    // leak past the session (exceptions included).
    attemptTerminalCleanup(() => restoreWrite?.());
    attemptTerminalCleanup(() => restoreCanvasResize?.());
    if (enteredScreen) {
      attemptTerminalCleanup(() => process.stdout.write(EXIT_ALT_SCREEN));
      // Land the shell prompt on a fresh line after the alt-screen restores the
      // main screen (mirrors renderWithInk's trailing newline).
      attemptTerminalCleanup(() => process.stdout.write('\n'));
    } else if (useMainScreenFallback) {
      attemptTerminalCleanup(() => process.stdout.write(CLEAR_SCREEN));
    } else if (trailingNewline) {
      // Inline Ink leaves the cursor at the end of its last painted row. Move
      // subsequent output below that frame instead of appending it horizontally.
      attemptTerminalCleanup(() => process.stdout.write('\n'));
    }
    // Emit a full SGR reset so the parent shell inherits a clean attribute
    // state regardless of which rendering path Ink took.
    attemptTerminalCleanup(() => process.stdout.write('\x1b[0m'));
    restoreInputListeners?.();
    restoreResizeListeners?.();
    restoreState();
  }

  // Re-throw any captured render error AFTER stdin/terminal state is restored,
  // so the caller's try/catch (and the unified error handler) sees a graceful
  // CliError rather than Ink's raw component-stack dump.
  if (capturedError) throw toInkRenderError(capturedError);
}

// ── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Read and discard any bytes buffered in stdin that were not consumed
 * by Ink's useInput during the interactive session.
 */
function drainStdin(): Promise<void> {
  return new Promise<void>((resolve) => {
    // If stdin is not readable or not a TTY, nothing to drain
    if (!process.stdin.readable || !process.stdin.isTTY) {
      resolve();
      return;
    }

    // Read and discard any buffered data
    const flush = () => {
      attemptTerminalCleanup(() => {
        while (process.stdin.read() !== null) {
          // discard
        }
      });
    };

    flush();

    // Give a short delay for any in-flight bytes to arrive, then flush again
    setTimeout(() => {
      flush();
      resolve();
    }, 16);
  });
}

/**
 * Alias for one-shot mode (non-REPL); identical to `renderWithInk`.
 * @deprecated Use renderWithInk directly.
 */
export const renderWithInkSync = renderWithInk;
