/**
 * Console Capture Sub-module
 *
 * Wraps console.error/warn/debug/log/info and listens for unhandledrejection
 * events. Where there is a `window`, it wraps all five methods whatever the
 * allow-list. Cleanup goes through them in the order listed and restores each
 * original whose console slot still holds this capture's patch, until a slot's
 * restore throws; a patch it leaves in place forwards without recording. An
 * allow-list (passed via options.levels) gates which calls reach the emit
 * sink. Default allow-list preserves pre-0.5 behavior (error + warn +
 * unhandledrejection). Where there is no `window`, as in a server render, it
 * wraps nothing and listens for nothing.
 */

import { putBackMethods, replaceMethod } from '../../core/replace-method';
import type { ConsoleCapturedEvent, AnyCapturedEvent } from '../browser-capture-types';

type Emit = (event: AnyCapturedEvent) => void;

const DEFAULT_LEVELS: ReadonlySet<ConsoleCapturedEvent['level']> = new Set([
  'error',
  'warn',
  'unhandledrejection',
]);

function argsToMessage(args: unknown[]): string {
  return args
    .map((a) => {
      if (a instanceof Error) return a.message;
      if (typeof a === 'string') return a;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(' ');
}

function extractStack(args: unknown[]): string | undefined {
  const err = args.find((a) => a instanceof Error) as Error | undefined;
  return err?.stack;
}

function makeEvent(
  level: ConsoleCapturedEvent['level'],
  message: string,
  stack?: string
): ConsoleCapturedEvent {
  return {
    type: 'console',
    timestamp: Date.now(),
    url: typeof window !== 'undefined' ? window.location.href : '',
    level,
    message,
    stack,
  };
}

export function installConsoleCapture(
  emit: Emit,
  options?: {
    levels?: ReadonlySet<ConsoleCapturedEvent['level']>;
    /** Drop a call whose arguments match (it still reaches the real console). */
    ignore?: (args: unknown[]) => boolean;
  }
): () => void {
  // UIBridgeProvider installs this capture during render and uninstalls it
  // after an effect's cleanup. A server render runs no effects, so a patch made
  // there would never be undone, and each render would wrap the console once
  // more.
  if (typeof window === 'undefined') return () => {};
  // Cleanup removes the listener from the window it was added to, even where
  // the global `window` has been replaced or removed by then, or where
  // restoring the console throws. Dropped, like `sink` below, before anything
  // in the cleanup can throw, so a patch left under another wrapper keeps no
  // reference to the window either. That frees only a window that is not the
  // patch's own realm's global (a stub, or a jsdom window assigned to a Node
  // global): a function keeps its realm's global reachable whatever it
  // references.
  let win: (Window & typeof globalThis) | null = window;

  const levels = options?.levels ?? DEFAULT_LEVELS;
  let ignore = options?.ignore;
  // Dropped on uninstall, so a patch left under another wrapper (see below)
  // keeps no reference to its capture's buffer.
  let sink: Emit | null = emit;
  const record = (
    level: Exclude<ConsoleCapturedEvent['level'], 'unhandledrejection'>,
    args: unknown[]
  ) => {
    if (!sink || !levels.has(level)) return;
    if (ignore) {
      // A throwing predicate must not break the page's console call (the real
      // console still runs below): treat the call as not ignored.
      let ignored: boolean;
      try {
        ignored = ignore(args) === true;
      } catch {
        ignored = false;
      }
      if (ignored) return;
    }
    sink(makeEvent(level, argsToMessage(args), extractStack(args)));
  };

  // Each patch is a pass-through once this capture is uninstalled (`sink`
  // dropped). Uninstall restores a method's original only while the
  // console slot still holds OUR patch: a wrapper someone installed on top of
  // it since (a dev overlay, an error reporter) is left in place, and our
  // patch underneath it keeps forwarding without recording. Where one method
  // cannot be replaced, the ones before it are put back and the install throws.
  const undo: Array<() => void> = [];
  const levelNames = ['error', 'warn', 'debug', 'log', 'info'] as const;
  const patches = levelNames.map((level) => {
    const original = console[level];
    const patch = (...args: unknown[]) => {
      record(level, args);
      original.apply(console, args);
    };
    try {
      undo.push(replaceMethod(console, level, patch));
    } catch (error) {
      sink = null;
      putBackMethods(undo);
      throw error;
    }
    return { level, original, patch };
  });

  const rejectionHandler = (event: PromiseRejectionEvent) => {
    if (!sink || !levels.has('unhandledrejection')) return;
    const reason = event.reason;
    const message =
      reason instanceof Error ? reason.message : String(reason ?? 'Unhandled rejection');
    const stack = reason instanceof Error ? reason.stack : undefined;
    sink(makeEvent('unhandledrejection', message, stack));
  };

  win.addEventListener('unhandledrejection', rejectionHandler);

  return () => {
    // `sink` is dropped before the restore and the removal, so this capture
    // records nothing either of them logs, even through a patch still in place.
    const target = win;
    win = null;
    sink = null;
    ignore = undefined;
    // A restore that throws does not stop the removal. The cleanup throws the
    // restore's error, even where the removal throws too, and the removal's
    // where only the removal throws.
    let failure: { error: unknown } | undefined;
    try {
      for (const { level, original, patch } of patches) {
        if (console[level] === patch) console[level] = original;
      }
    } catch (error) {
      failure = { error };
    }
    // A test environment torn down by then, as vitest tears jsdom's down when
    // the test worker stops (after each test file, under its default
    // isolation), has emptied that window's listeners and may have deleted the
    // method itself. Wherever the method is missing, the removal is skipped and
    // nothing reports it: a listener left behind records nothing, the sink
    // being dropped.
    try {
      target?.removeEventListener?.('unhandledrejection', rejectionHandler);
    } catch (error) {
      if (!failure) failure = { error };
    }
    if (failure) throw failure.error;
  };
}
