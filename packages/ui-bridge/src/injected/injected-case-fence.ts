/**
 * Test fixture: keeps one injected-runtime test case from acting on the next.
 *
 * The cold-boot injected tests (`src/injected/*.arming|parity|capture.test.*`)
 * each boot a fresh runtime with `vi.resetModules()` + `import('./bootstrap')`
 * and then drive it through `window.__uiBridgeInjected.execute(...)`. When a
 * case times out, vitest moves on but the case's body keeps running: its
 * still-pending `execute('controlBatch', …)` then clicks the NEXT case's
 * freshly-built DOM, and that case fails on a count it never caused (finding
 * ac099467 — `control-batch.arming.test.ts` saw `clicks === 1` where it
 * asserted 0).
 *
 * Two parts, one per file:
 *
 * - `bootInjected(() => import('./bootstrap'))` in place of the bare import.
 *   It records which case booted the runtime and wraps the runtime's `execute`
 *   in place (so `window.__uiBridgeInjected!.execute` is the wrapped one too):
 *   every call is tracked until it settles, and a call made after its case
 *   ended is refused without touching the page.
 * - `await settleInjectedCase()` FIRST in the file's `afterEach`, before the
 *   runtime or the DOM is torn down. It waits for every tracked call to settle
 *   (bounded by the hook timeout) and then ends the case.
 *
 * The import stays in the test file so the relative specifier resolves there.
 */

let caseEpoch = 0;
const pending = new Set<Promise<unknown>>();

/** Boot the injected runtime for the current case and fence its `execute`. */
export async function bootInjected(load: () => Promise<unknown>): Promise<void> {
  const bootedIn = caseEpoch;
  await load();
  const api = window.__uiBridgeInjected;
  if (!api) return;
  const execute = api.execute;
  api.execute = (action: string, payload?: unknown) => {
    if (bootedIn !== caseEpoch) {
      return Promise.reject(
        new Error(
          `injected execute('${action}') called after the case that booted this runtime ended`
        )
      );
    }
    const call = execute(action, payload);
    pending.add(call);
    const forget = () => pending.delete(call);
    call.then(forget, forget);
    return call;
  };
}

/** Wait for the case's in-flight `execute` calls, then end the case. */
export async function settleInjectedCase(): Promise<void> {
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
  }
  caseEpoch++;
}
