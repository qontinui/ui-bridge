/**
 * Test fixture: keeps one injected-runtime test case from acting on the next.
 *
 * The cold-boot injected tests (the `injected-cold-boot` project in
 * vitest.config.ts) each boot a fresh runtime with `vi.resetModules()` +
 * `import(<bootstrap>)` and then drive it through
 * `window.__uiBridgeInjected.execute(...)`. When a case times out, vitest moves
 * on but the case's body keeps running: its still-pending
 * `execute('controlBatch', …)` then clicks the NEXT case's freshly-built DOM,
 * and that case fails on a count it never caused (finding ac099467 —
 * `control-batch.arming.test.ts` saw `clicks === 1` where it asserted 0).
 *
 * Two parts, one per file:
 *
 * - `bootInjected(() => import('./bootstrap'))` in place of the bare import.
 *   The boot itself is in flight until it finishes, so a case does not end with
 *   its import still loading. It wraps the runtime's `execute` in place (so
 *   `window.__uiBridgeInjected!.execute` is the wrapped one too): every call is
 *   tracked until it settles, and a call made after its case ended is refused
 *   without touching the page.
 * - `await settleInjectedCase()` FIRST in the file's `afterEach`, before the
 *   runtime or the DOM is torn down. It ends the case, then waits — at most
 *   SETTLE_BOUND_MS, below the 30 s hook timeout, so the teardown after it
 *   always runs — for the case's boots and calls to settle.
 *
 * Not fenced: an execute the bootstrap's own relay client makes (it captures
 * `api.execute` during the import, before the wrap). No fenced file drives the
 * relay today.
 *
 * The import stays in the test file so the relative specifier resolves there.
 */

/** Below the package's 30 s hookTimeout, so the afterEach teardown still runs. */
const SETTLE_BOUND_MS = 20_000;

let caseEpoch = 0;
const pending = new Set<Promise<unknown>>();
/** Runtimes a boot has already fenced: each is fenced once, by its own boot. */
const fenced = new WeakSet<object>();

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
    if (!api) return;
    // A runtime another boot already fenced is not this boot's: the
    // bootstrap's idempotence guard (bootstrap.ts) skipped because a later
    // case had booted first. Leave it alone — re-wrapping it with this boot's
    // dead epoch would refuse that case's own calls.
    if (fenced.has(api)) {
      if (bootedIn !== caseEpoch) {
        console.warn(
          "[injected-case-fence] a boot finished after its case ended and found a later case's runtime on window; left it alone"
        );
      }
      return;
    }
    // Otherwise this boot's import installed it, and it is wrapped even when
    // the boot outlived its case: the timed-out case body resumes right after
    // this and reads it from window. Wrapped with the case's own epoch, every
    // call that body makes is refused rather than reaching the page raw.
    fenced.add(api);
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
