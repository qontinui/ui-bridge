/**
 * Console Capture Sub-module
 *
 * Wraps console.error/warn/debug/log/info and listens for unhandledrejection
 * events. Wrapping is unconditional so cleanup can always restore originals;
 * an allow-list (passed via options.levels) gates which calls reach the emit
 * sink. Default allow-list preserves pre-0.5 behavior (error + warn +
 * unhandledrejection).
 */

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
  // patch underneath it keeps forwarding without recording.
  const levelNames = ['error', 'warn', 'debug', 'log', 'info'] as const;
  const patches = levelNames.map((level) => {
    const original = console[level];
    const patch = (...args: unknown[]) => {
      record(level, args);
      original.apply(console, args);
    };
    console[level] = patch;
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

  if (typeof window !== 'undefined') {
    window.addEventListener('unhandledrejection', rejectionHandler);
  }

  return () => {
    sink = null;
    ignore = undefined;
    for (const { level, original, patch } of patches) {
      if (console[level] === patch) console[level] = original;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('unhandledrejection', rejectionHandler);
    }
  };
}
