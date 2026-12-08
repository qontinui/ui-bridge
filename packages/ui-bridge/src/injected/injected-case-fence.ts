/**
 * Test fixture: keeps one injected-runtime test case from acting on the next.
 *
 * The cold-boot injected tests (the `injected-cold-boot` project in
 * vitest.config.ts) each boot a fresh runtime with `vi.resetModules()` +
 * `import(<bootstrap>)` and then drive its `execute(...)`. When a case times
 * out, vitest moves on but the case's body keeps running: its still-pending
 * `execute('controlBatch', …)` then clicks the NEXT case's freshly-built DOM,
 * and that case fails on a count it never caused (finding ac099467, as read
 * by plan 2026-12-07-ui-bridge-injected-arming-tests-time-out-under-ci-load:
 * `control-batch.arming.test.ts` saw `clicks === 1` where it asserted 0).
 *
 * Two parts, one per file:
 *
 * - `const { api, fenceHandlers } = await bootInjected(() => import('./bootstrap'))`
 *   in place of the bare import. The boot itself is in flight until it
 *   finishes, so a case does not end with its import still loading. It wraps
 *   the runtime's `execute` in place: every call is tracked until it settles,
 *   and a call made after its case ended is refused without touching the page.
 *   `fenceHandlers(createHandlers(…))` does the same for the in-process
 *   handlers. A boot that finishes after its case ended rejects, so the
 *   timed-out body stops at its `await`.
 * - `await settleInjectedCase()` FIRST in the file's `afterEach`, before the
 *   runtime or the DOM is torn down. It ends the case, then waits — at most
 *   SETTLE_BOUND_MS, below the 30 s hook timeout, so the teardown after it
 *   always runs — for the case's boots and calls to settle.
 *
 * Each late path a timed-out body can take is closed, with the test that
 * proves it (plan 2026-12-07-ui-bridge-injected-case-fence-residual-late-body-paths):
 *
 * - A call still running at the settle bound cannot be cancelled
 *   (executeCommand has no cancellation path, and an abort would stop only the
 *   wait, not DOM work already dispatched). It is carried into a leaked set,
 *   and every later boot is refused, naming the case and action, until it
 *   settles, so the next case fails on the cause rather than on a count it
 *   never caused. Test: "a call still running past the bound refuses the next
 *   boot" (injected-case-fence.test.ts).
 * - A late import that lands on an empty window after its case ended is
 *   disposed by its own boot (`api.dispose()`: observer, the settle tracker's quiet and cap timers,
 *   capture and its `consoleCapture` alias, relay client, global registry) and
 *   taken off window before that boot rejects, so the next case starts clean.
 *   Tests: "a late import's observer, capture, relay and registry are gone
 *   before the next case boots" (injected-case-fence.bootstrap.test.ts), and
 *   "a late import landing before the next case's bootstrap is torn down"
 *   (injected-case-fence.test.ts).
 * - The bootstrap's relay client calls `api.execute` late-bound, so a relayed
 *   command goes through the wrap above. Test: "a command the relay delivers
 *   after its case ended is refused" (injected-case-fence.bootstrap.test.ts).
 * - A stale body that resumes after the next case booted holds only ITS
 *   case's handles: the boot's return value, kept in a test-local `const` or,
 *   where a file boots in `beforeEach`, in vitest's per-test context
 *   (`ctx.api` / `ctx.handlers`, typed below). Both are refused once that case
 *   ended. A cold-boot file reads `window.__uiBridgeInjected` only to delete
 *   it or to assert it is absent, never to drive it, since it may by then hold
 *   a later case's runtime. Test: "a stale body holding its case's handles is
 *   refused through them" (injected-case-fence.test.ts).
 *
 * Known limit: a late import's `setGlobalRegistry` replaces whatever registry
 * the next case installed before booting, and its dispose resets the slot
 * rather than restoring that one. No cold-boot file registers into the global
 * registry before it boots; one that does must boot first.
 *
 * Not fenced: nothing. In-process handlers a test builds in a case that boots
 * the runtime go through `fenceHandlers` too; a test that boots no runtime has
 * no case for the fence to end.
 *
 * The import stays in the test file so the relative specifier resolves there.
 */

import type { UIBridgeServerHandlers } from '../server/types';

declare module 'vitest' {
  /**
   * A cold-boot file that boots in `beforeEach` hands its case's handles to the
   * case's own tests through the per-test context — `beforeEach(async (ctx) =>
   * { ctx.api = … })` — never through a module-level `let` the next case's
   * `beforeEach` reassigns, so a stale body still holds ITS case's handles,
   * which the fence refuses.
   */
  interface TestContext {
    /** The case's fenced runtime (`bootInjected(…).api`). */
    api: InjectedRuntime;
    /** The case's fenced in-process handlers (`bootInjected(…).fenceHandlers(createHandlers(…))`). */
    handlers: UIBridgeServerHandlers;
    /** The case's handler fence (`bootInjected(…).fenceHandlers`), for handlers a test builds itself. */
    fenceHandlers: <H extends object>(handlers: H) => H;
  }
}

/** Below the package's 30 s hookTimeout, so the afterEach teardown still runs. */
const SETTLE_BOUND_MS = 20_000;

let caseEpoch = 0;
/**
 * Work tracked in the running case, until it settles: a boot (`label` null) or
 * a call, labelled with the case that made it.
 */
const pending = new Map<Promise<unknown>, string | null>();
/**
 * Calls still running when an earlier case's settle bound ran out. Each leaves
 * this set when it settles; until then every boot is refused, because the call
 * may still act on the DOM a new case builds.
 */
const leaked = new Map<Promise<unknown>, string>();
/** The case epoch each runtime was fenced for: each is fenced once, by the boot whose import installed it. */
const fencedIn = new WeakMap<object, number>();

/** The injected runtime a case drives. */
export type InjectedRuntime = NonNullable<Window['__uiBridgeInjected']>;

/** What a case's boot resolves to: the handles its body drives, fenced to that case. */
export interface InjectedCase {
  /** The runtime this case's import installed; its `execute` is refused once the case ends. */
  api: InjectedRuntime;
  /**
   * Wrap in-process handlers (`createHandlers(…)` output) with the same
   * refusal and tracking as `api.execute`: a call is refused once this case
   * ended, and a returned promise is waited on by `settleInjectedCase`.
   */
  fenceHandlers<T extends object>(handlers: T): T;
}

/** A call made after the case that booted its runtime ended: refused, never run. */
function refuse(what: string): Promise<never> {
  const message = `injected ${what} called after the case that booted this runtime ended`;
  console.warn(`[injected-case-fence] refused: ${message}`);
  const refused = Promise.reject(new Error(message));
  // Handled here so a fire-and-forget stale call is not an unhandled
  // rejection blamed on whichever case is running; an awaiting caller
  // still sees the rejection.
  refused.catch(() => undefined);
  return refused;
}

function fence(api: InjectedRuntime, bootedIn: number): void {
  fencedIn.set(api, bootedIn);
  const execute = api.execute;
  api.execute = (action: string, payload?: unknown) => {
    if (bootedIn !== caseEpoch) return refuse(`execute('${action}')`);
    const call = execute(action, payload);
    track(call, `case ${bootedIn}'s execute('${action}')`);
    return call;
  };
}

function fenceHandlersFor<T extends object>(handlers: T, bootedIn: number): T {
  const fenced = { ...handlers } as Record<string, unknown>;
  for (const [name, handler] of Object.entries(handlers)) {
    if (typeof handler !== 'function') continue;
    fenced[name] = (...args: unknown[]) => {
      if (bootedIn !== caseEpoch) return refuse(`handlers.${name}()`);
      const result: unknown = (handler as (...a: unknown[]) => unknown).apply(handlers, args);
      if (result instanceof Promise) track(result, `case ${bootedIn}'s handlers.${name}()`);
      return result;
    };
  }
  return fenced as T;
}

/**
 * Held until the case settles. No handler is attached here: a fire-and-forget
 * call that rejects inside its own case still surfaces as an unhandled
 * rejection, as it would without the fence.
 */
function track(work: Promise<unknown>, label: string | null): void {
  pending.set(work, label);
}

/**
 * Boot the injected runtime for the current case and fence its `execute`.
 * Resolves to the case's handles; a body drives those, never a re-read of
 * `window.__uiBridgeInjected` (which may by then hold a later case's runtime).
 */
export function bootInjected(load: () => Promise<unknown>): Promise<InjectedCase> {
  const bootedIn = caseEpoch;
  if (leaked.size > 0) {
    // Refused before the import: a call an earlier case left running past the
    // settle bound may still act on this case's DOM, and this case would fail
    // on effects it never caused.
    const names = [...leaked.values()].join(', ');
    return Promise.reject(
      new Error(
        `injected boot refused: ${names} was still running ${SETTLE_BOUND_MS} ms after its case ended and has not settled, so it may act on this case's page`
      )
    );
  }
  const boot = (async (): Promise<InjectedCase> => {
    await load();
    const api = window.__uiBridgeInjected;
    const installedByThisBoot = api !== undefined && !fencedIn.has(api);
    if (api && installedByThisBoot) {
      // Attributed to this boot's import: the first boot continuation to see
      // an unfenced runtime is taken to be the one whose import installed it.
      // That holds while a late import's continuation (microtasks only) runs
      // before a newer case's, which must first evaluate its own module graph.
      // Fenced with this case's epoch even when the boot outlived its case,
      // so a stale caller is refused.
      fence(api, bootedIn);
    }
    if (bootedIn !== caseEpoch) {
      // The case ended while its import was loading. Reject, so the timed-out
      // body throws at its `await` and never reads window — which by now may
      // hold a LATER case's runtime (the bootstrap's idempotence guard leaves
      // it there), and that one must neither be driven nor re-wrapped.
      if (api && installedByThisBoot) {
        // This late import landed on an empty window, so nothing booted after
        // its case yet: tear down what it installed (observer, capture, relay,
        // global registry) and take it off window, so the next case boots its
        // own runtime on a clean page.
        try {
          api.dispose();
        } finally {
          if (window.__uiBridgeInjected === api) delete window.__uiBridgeInjected;
        }
      }
      throw new Error(
        'injected boot finished after the case that started it ended; its body is stopped here'
      );
    }
    if (!api) {
      // The bootstrap installs synchronously whenever it evaluates, so no
      // runtime means the import was served from the module cache.
      throw new Error(
        'no injected runtime on window after the bootstrap import (module cached? call vi.resetModules() before booting)'
      );
    }
    if (fencedIn.get(api) !== bootedIn) {
      // A late import from an earlier, timed-out case installed this runtime
      // and its own continuation has not yet disposed it (it runs first while
      // the attribution above holds). This case cannot get a fresh runtime, so
      // fail loudly and say why.
      throw new Error(
        "injected runtime on window was installed by an earlier case's late import, not this case's boot (that case timed out mid-import)"
      );
    }
    return { api, fenceHandlers: (handlers) => fenceHandlersFor(handlers, bootedIn) };
  })();
  track(boot, null);
  return boot;
}

/**
 * End the case, then wait (bounded) for its boots, `execute` and fenced handler calls. A call
 * still running at the bound is carried into the leaked set, which refuses
 * every later boot until that call settles.
 */
export async function settleInjectedCase(): Promise<void> {
  caseEpoch++;
  const waited = [...pending];
  pending.clear();
  if (waited.length === 0) return;
  const unsettled = new Map(waited);
  const settledWork = waited.map(([work]) =>
    work.then(
      () => forget(work),
      () => forget(work)
    )
  );
  function forget(work: Promise<unknown>): void {
    unsettled.delete(work);
    leaked.delete(work);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), SETTLE_BOUND_MS);
  });
  const outcome = await Promise.race([Promise.all(settledWork).then(() => 'settled'), bound]);
  clearTimeout(timer);
  if (outcome === 'timeout') {
    // A boot still loading is not carried: when its import lands, its own
    // continuation finds its case ended and stops its body.
    for (const [work, label] of unsettled) if (label !== null) leaked.set(work, label);
    console.warn(
      `[injected-case-fence] ${unsettled.size} injected boot/execute call(s) tracked in the case had not settled ${SETTLE_BOUND_MS} ms after it ended; tearing down, and refusing the next boot while a call is still running`
    );
  }
}
