/**
 * HMR Capture Sub-module
 *
 * Intercepts HMR connections to Next.js dev server endpoints and emits
 * compilation errors/warnings into the unified event pipeline.
 *
 * Next.js 15+ uses WebSocket for HMR (at ws://host/_next/webpack-hmr).
 * Older versions (≤14) used EventSource (at /_next/webpack-hmr).
 * Turbopack variants use /__turbopack_hmr or /_next/turbopack-hmr.
 *
 * Strategy: Wrap the WebSocket and EventSource constructors so any HMR
 * connection created by the bundler is automatically intercepted.
 */

import type { AnyCapturedEvent, HmrCapturedEvent } from '../browser-capture-types';

type Emit = (event: AnyCapturedEvent) => void;

// Path patterns that identify HMR connections (used for both WS and SSE)
const HMR_PATH_PATTERNS = ['/_next/webpack-hmr', '/__turbopack_hmr', '/_next/turbopack-hmr'];

function isHmrUrl(url: string): boolean {
  return HMR_PATH_PATTERNS.some((p) => url.includes(p));
}

function makeEvent(
  level: HmrCapturedEvent['level'],
  message: string,
  moduleName?: string,
  loc?: string
): HmrCapturedEvent {
  return {
    type: 'hmr',
    level,
    message,
    moduleName,
    loc,
    timestamp: Date.now(),
    url: typeof window !== 'undefined' ? window.location.href : '',
  };
}

/**
 * Parse an HMR message (JSON string) and emit any errors/warnings.
 * Handles both Next.js webpack format and turbopack format.
 */
function processHmrMessage(data: string, emit: Emit): void {
  try {
    const msg = JSON.parse(data);

    // Next.js webpack format (action: "sync" or "built"):
    // { action: "sync"|"built", errors: CompilationError[], warnings: CompilationError[] }
    // CompilationError: { message, moduleName, details, moduleTrace, stack }
    if (Array.isArray(msg.errors)) {
      for (const err of msg.errors) {
        emit(
          makeEvent(
            'error',
            typeof err === 'string' ? err : (err.message ?? String(err)),
            err.moduleName ?? err.moduleIdentifier,
            err.loc ? String(err.loc) : undefined
          )
        );
      }
    }
    if (Array.isArray(msg.warnings)) {
      for (const warn of msg.warnings) {
        emit(
          makeEvent(
            'warning',
            typeof warn === 'string' ? warn : (warn.message ?? String(warn)),
            warn.moduleName ?? warn.moduleIdentifier,
            warn.loc ? String(warn.loc) : undefined
          )
        );
      }
    }

    // Next.js serverError format: { action: "serverError", errorJSON: "..." }
    if (msg.action === 'serverError' && msg.errorJSON) {
      try {
        const err = JSON.parse(msg.errorJSON);
        emit(makeEvent('error', err.message ?? String(err)));
      } catch {
        emit(makeEvent('error', msg.errorJSON));
      }
    }

    // Turbopack format: { type: "turbopack-message", data: { diagnostics: [...] } }
    if (
      (msg.action === 'turbopack-message' || msg.type === 'turbopack-message') &&
      msg.data?.diagnostics
    ) {
      for (const diag of msg.data.diagnostics) {
        emit(
          makeEvent(
            diag.category === 'warning' ? 'warning' : 'error',
            diag.message ?? String(diag),
            diag.filePath,
            diag.line != null ? `${diag.line}:${diag.column ?? 0}` : undefined
          )
        );
      }
    }
  } catch {
    // Not JSON or unexpected format — ignore
  }
}

// ---------------------------------------------------------------------------
// Constructor interception (WebSocket for Next.js 15+, EventSource for ≤14)
// ---------------------------------------------------------------------------

/** What an HMR transport the page creates needs to have for this capture. */
interface Listenable {
  addEventListener(type: 'message', fn: (event: MessageEvent) => void): void;
  addEventListener(type: 'close' | 'error', fn: () => void): void;
  removeEventListener(type: 'message', fn: (event: MessageEvent) => void): void;
  removeEventListener(type: 'close' | 'error', fn: () => void): void;
  /** The transport's state, compared against the constructor's own `CLOSED`. */
  readonly readyState?: number;
}

/**
 * The HMR transports a capture was listening to when it stopped. The page keeps
 * them, so the wrapped constructors never see them again: a caller that installs
 * the capture again passes the same map, and it listens to them again.
 */
export type HmrTransports = Map<'WebSocket' | 'EventSource', Listenable[]>;

/** One HMR transport this capture listens to, with the listener that prunes it. */
interface TrackedSource {
  source: Listenable;
  handler: (event: MessageEvent) => void;
  /** `close` for a WebSocket, `error` for an EventSource. */
  pruneEvent: 'close' | 'error';
  prune: () => void;
}

/**
 * Wrap `window[name]` so an HMR connection the bundler creates is listened to.
 *
 * Uninstall DETACHES: it removes this capture's listeners and stops tracking,
 * and never closes a socket — the dev server's HMR connection is the page's,
 * and closing it would end hot reload (the provider retires an injected
 * capture while the page runs). The original constructor is restored only
 * while `window[name]` still holds this patch; a wrapper installed on top of
 * it since is left in place, and the patch under it becomes an inert
 * pass-through that tracks nothing and holds no reference to `emit`.
 *
 * A transport that ends is PRUNED so `tracked` stays bounded by the live HMR
 * transports rather than growing on every dev-server reconnect: a WebSocket on
 * its `close` event; an EventSource on `error` only when its `readyState` is
 * the wrapped constructor's own `CLOSED` (an EventSource reconnects by itself
 * after a transient error, so pruning then would detach a still-live one).
 * An EventSource the app closes itself fires no event, so closed entries are
 * also swept whenever a new HMR transport is created and re-checked in a task
 * after an `error` dispatch (once every listener, the app's included, ran).
 * A constructor with no numeric `CLOSED` is never pruned by state. Pruning
 * removes this capture's listeners; it never closes anything.
 */
function installConstructorCapture(
  name: 'WebSocket' | 'EventSource',
  emit: Emit,
  cleanups: (() => void)[],
  transports: HmrTransports
): void {
  const win = window as unknown as Record<string, unknown>;
  const Original = win[name] as (new (...args: unknown[]) => Listenable) | undefined;
  if (!Original) return;

  let sink: Emit | null = emit;
  const tracked: TrackedSource[] = [];
  // The wrapped constructor's own CLOSED value, read once — never a literal
  // (a WebSocket's CLOSED is 3, an EventSource's 2).
  const closedConstant = (Original as unknown as { CLOSED?: unknown }).CLOSED;
  // Without a numeric CLOSED there is no state to compare: such a transport
  // is never pruned by state (no error-prune, no sweep), only on `close`.
  const closedState = typeof closedConstant === 'number' ? closedConstant : null;
  const pruneEvent: 'close' | 'error' = name === 'WebSocket' ? 'close' : 'error';

  const detach = (entry: TrackedSource): void => {
    entry.source.removeEventListener('message', entry.handler);
    entry.source.removeEventListener(entry.pruneEvent, entry.prune);
  };
  const isClosed = (entry: TrackedSource): boolean =>
    closedState !== null && entry.source.readyState === closedState;
  const untrack = (entry: TrackedSource): void => {
    const index = tracked.indexOf(entry);
    if (index === -1) return;
    tracked.splice(index, 1);
    detach(entry);
  };
  // An EventSource the app closed itself (`source.close()`) fires no event,
  // and the usual reconnect — the app's `onerror` closes the source and makes
  // a new one — runs AFTER this capture's earlier-registered `error`
  // listener, which still saw CONNECTING. So closed entries are also swept
  // whenever a new HMR transport is created, and re-checked once the `error`
  // dispatch has finished.
  const pendingRechecks = new Set<ReturnType<typeof setTimeout>>();
  const sweepClosed = (): void => {
    for (const entry of [...tracked]) if (isClosed(entry)) untrack(entry);
  };
  const listenTo = (source: Listenable): void => {
    const handler = (event: MessageEvent) => {
      if (sink && typeof event.data === 'string') processHmrMessage(event.data, sink);
    };
    const entry: TrackedSource = {
      source,
      handler,
      pruneEvent,
      prune: () => {
        if (pruneEvent === 'close') return untrack(entry);
        // An EventSource `error` with any state but CLOSED is a reconnect —
        // unless a later listener on the same dispatch closes it. Re-check in
        // a TASK, not a microtask: a browser drains microtasks after EACH
        // listener of a dispatched event, so a microtask would run before
        // the app's later `onerror` had closed the source.
        if (isClosed(entry)) return untrack(entry);
        const timer = setTimeout(() => {
          pendingRechecks.delete(timer);
          if (isClosed(entry)) untrack(entry);
        }, 0);
        pendingRechecks.add(timer);
      },
    };
    source.addEventListener('message', handler);
    if (pruneEvent === 'close') source.addEventListener('close', entry.prune);
    else if (closedState !== null) source.addEventListener('error', entry.prune);
    tracked.push(entry);
  };

  // A constructor in every respect the native one is: callable only with
  // `new` (a TypeError otherwise), every argument forwarded, and `new.target`
  // honoured so a subclass of the patched constructor keeps its prototype.
  const Patched = function (this: unknown, ...args: unknown[]) {
    if (!new.target) {
      throw new TypeError(`Failed to construct '${name}': Please use the 'new' operator.`);
    }
    const source = Reflect.construct(
      Original,
      args,
      (new.target as unknown) === Patched ? Original : new.target
    ) as Listenable;
    const url = args[0];
    if (sink && isHmrUrl(typeof url === 'string' ? url : String(url))) {
      sweepClosed();
      listenTo(source);
    }
    return source;
  } as unknown as Record<string, unknown> & { prototype: unknown };

  Patched.prototype = (Original as unknown as { prototype: unknown }).prototype;
  for (const constant of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) {
    const value = (Original as unknown as Record<string, unknown>)[constant];
    if (value !== undefined) Object.defineProperty(Patched, constant, { value });
  }

  win[name] = Patched;

  for (const source of transports.get(name) ?? []) listenTo(source);
  sweepClosed();

  cleanups.push(() => {
    sink = null;
    for (const timer of pendingRechecks) clearTimeout(timer);
    pendingRechecks.clear();
    transports.set(
      name,
      tracked.map(({ source }) => source)
    );
    for (const entry of tracked) detach(entry);
    tracked.length = 0;
    if (win[name] === Patched) win[name] = Original;
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function installHmrCapture(emit: Emit, transports: HmrTransports = new Map()): () => void {
  if (typeof window === 'undefined') return () => {};

  const cleanups: (() => void)[] = [];
  const stop = () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };

  // Install both transports — the one matching the bundler will intercept. Where
  // the page has locked the second, the first is put back and the install throws.
  try {
    installConstructorCapture('WebSocket', emit, cleanups, transports); // Next.js 15+
    installConstructorCapture('EventSource', emit, cleanups, transports); // Next.js ≤14 / other bundlers
  } catch (error) {
    stop();
    throw error;
  }
  return stop;
}
