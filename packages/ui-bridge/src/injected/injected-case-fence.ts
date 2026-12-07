/**
 * Test fixture: keeps one injected-runtime test case from acting on the next.
 *
 * The cold-boot injected tests (the `injected-cold-boot` project in
 * vitest.config.ts) each boot a fresh runtime with `vi.resetModules()` +
 * `import(<bootstrap>)` and then drive it through
 * `window.__uiBridgeInjected.execute(...)`. When a case times out, vitest moves
 * on but the case's body keeps running: its still-pending
 * `execute('controlBatch', …)` then clicks the NEXT case's freshly-built DOM,
 * and that case fails on a count it never caused (finding ac099467, as read
 * by plan 2026-12-07-ui-bridge-injected-arming-tests-time-out-under-ci-load:
 * `control-batch.arming.test.ts` saw `clicks === 1` where it asserted 0).
 *
 * Two parts, one per file:
 *
 * - `bootInjected(() => import('./bootstrap'))` in place of the bare import.
 *   The boot itself is in flight until it finishes, so a case does not end with
 *   its import still loading. It wraps the runtime's `execute` in place (so
 *   `window.__uiBridgeInjected!.execute` is the wrapped one too): every call is
 *   tracked until it settles, and a call made after its case ended is refused
 *   without touching the page. A boot that finishes after its case ended
 *   rejects, so the timed-out body stops at its `await`.
 * - `await settleInjectedCase()` FIRST in the file's `afterEach`, before the
 *   runtime or the DOM is torn down. It ends the case, then waits — at most
 *   SETTLE_BOUND_MS, below the 30 s hook timeout, so the teardown after it
 *   always runs — for the case's boots and calls to settle.
 *
 * Not fenced (each needs work to outlive the 20 s settle bound, a body still
 * running after its case settled, or the relay):
 * - an execute begun inside its case and still running past the bound keeps
 *   acting on the next case's DOM; only a warning says so (no cancellation
 *   path exists in executeCommand);
 * - the side effects of a late bootstrap that lands on an empty window —
 *   setGlobalRegistry, the MutationObserver seeding document.body, the console
 *   / network capture — carry into the next case;
 * - an execute the bootstrap's own relay client makes (it captures
 *   `api.execute` during the import, before the wrap). No fenced file drives
 *   the relay today;
 * - a stale body that resumes after the next case booted and reaches THAT
 *   case's runtime — by re-reading `window.__uiBridgeInjected`, or through a
 *   module-level `let api` / `let handlers` the next beforeEach reassigned (the
 *   three parity files). The refusal is keyed to the runtime's boot, not to
 *   the calling case, so it admits such a call. The in-process `handlers.*`
 *   path those files drive is not fenced at all: the fence never sees it.
 *   Both need a stale body still running after its own case settled — e.g.
 *   one parked on `whenSettled`, a timer or another import when it timed out,
 *   none of which settle waits for.
 *
 * The import stays in the test file so the relative specifier resolves there.
 */

/** Below the package's 30 s hookTimeout, so the afterEach teardown still runs. */
const SETTLE_BOUND_MS = 20_000;

let caseEpoch = 0;
const pending = new Set<Promise<unknown>>();
/** The case epoch each runtime was fenced for: each is fenced once, by the boot whose import installed it. */
const fencedIn = new WeakMap<object, number>();

function fence(api: NonNullable<Window['__uiBridgeInjected']>, bootedIn: number): void {
  fencedIn.set(api, bootedIn);
  const execute = api.execute;
  api.execute = (action: string, payload?: unknown) => {
    if (bootedIn !== caseEpoch) {
      const message = `injected execute('${action}') called after the case that booted this runtime ended`;
      console.warn(`[injected-case-fence] refused: ${message}`);
      const refused = Promise.reject(new Error(message));
      // Handled here so a fire-and-forget stale call is not an unhandled
      // rejection blamed on whichever case is running; an awaiting caller
      // still sees the rejection.
      refused.catch(() => undefined);
      return refused;
    }
    const call = execute(action, payload);
    track(call);
    return call;
  };
}

/**
 * Held until the case settles. No handler is attached here: a fire-and-forget
 * call that rejects inside its own case still surfaces as an unhandled
 * rejection, as it would without the fence.
 */
function track(work: Promise<unknown>): void {
  pending.add(work);
}

/** Boot the injected runtime for the current case and fence its `execute`. */
export function bootInjected(load: () => Promise<unknown>): Promise<void> {
  const bootedIn = caseEpoch;
  const boot = (async () => {
    await load();
    const api = window.__uiBridgeInjected;
    if (api && !fencedIn.has(api)) {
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
      // between this case's teardown and its own bootstrap, and the guard kept
      // it. This case cannot get a fresh runtime, so fail loudly and say why.
      throw new Error(
        "injected runtime on window was installed by an earlier case's late import, not this case's boot (that case timed out mid-import)"
      );
    }
  })();
  track(boot);
  return boot;
}

/** End the case, then wait (bounded) for its boots and `execute` calls. */
export async function settleInjectedCase(): Promise<void> {
  caseEpoch++;
  const waited = [...pending];
  pending.clear();
  if (waited.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), SETTLE_BOUND_MS);
  });
  const outcome = await Promise.race([Promise.allSettled(waited).then(() => 'settled'), bound]);
  clearTimeout(timer);
  if (outcome === 'timeout') {
    console.warn(
      `[injected-case-fence] ${waited.length} injected boot/execute call(s) tracked in the case had not all settled ${SETTLE_BOUND_MS} ms after it ended; tearing down anyway`
    );
  }
}
