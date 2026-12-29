/**
 * Shared types for the injected runtime — the in-page API the driver talks to
 * and the optional config it injects as a sibling init-script.
 */

/**
 * The API the injected bundle defines on `window.__uiBridgeInjected`. The
 * driver (Variant A) drives it directly via `page.evaluate`; the relay client
 * (Variant B) drives it over the network through the same dispatcher.
 */
export interface InjectedRuntimeApi {
  /**
   * `true` once the DOM-seeded registry is populated and the runtime is ready
   * to accept `execute` calls. The driver gates dispatch on this
   * (`page.waitForFunction('window.__uiBridgeInjected?.ready === true')`).
   * `execute` is callable before this flips, but the registry will be empty
   * until DOM-ready, so callers should wait.
   */
  ready: boolean;
  /**
   * `true` once the DOM has **settled** — the registry that commands read (see
   * {@link registrySource}) holds at least one interactive element AND neither
   * a re-seed nor a registration has happened for the quiet window (or the hard
   * settle timeout elapsed). On a client-rendered SPA the
   * registry is empty at `ready` and fills in as the app paints; `settled` is
   * the signal that the page is actually drivable, so a driver should gate its
   * first snapshot/find on `settled` rather than `ready`. Always becomes `true`
   * eventually (genuinely-empty and never-quiet pages resolve at the timeout).
   *
   * It can return to `false`: when the page's own provider installs its
   * registry after the runtime settled, commands read that registry from then
   * on, and it must hold elements and go quiet in turn. The hard timeout is not
   * restarted. A page whose provider is known to mount late sets
   * {@link InjectedRuntimeConfig.expectPageRegistry}.
   */
  readonly settled: boolean;
  /**
   * `true` when the settle was forced by the hard timeout cap rather than the
   * gating condition going quiet. A `settled` runtime with
   * `settledByTimeout: true` AND `expectSatisfied: false` means the expected
   * content never appeared in time — a driver should treat that as
   * BLOCKED/UNVERIFIED, not a clean settle.
   */
  readonly settledByTimeout: boolean;
  /**
   * Whether the settle gating condition was met. With no {@link expectSelector}
   * this tracks "≥1 element registered"; with one, "an element matching the
   * selector exists". Never `true` while the page's own registry is empty, nor,
   * under {@link InjectedRuntimeConfig.expectPageRegistry}, before the page has
   * one. On a clean (non-timeout) settle this is always `true`.
   */
  readonly expectSatisfied: boolean;
  /**
   * The expected-selector gate in effect, or `null` if settle gates only on
   * "any content present". When set, settle won't fire until an element matching
   * this CSS selector exists — so a driver gets the TARGET control, not just the
   * first chrome that paints.
   */
  expectSelector: string | null;
  /**
   * Interactive and media elements in the registry that commands read, as of
   * the most recent seed pass or registration. Content rows do not count, so
   * `getControlSnapshot` may list more.
   */
  readonly elementCount: number;
  /**
   * Which registry answers commands: `'injected'`, the one this runtime seeds
   * from the DOM, or `'page'`, the one the page's own `UIBridgeProvider`
   * installed over it.
   */
  readonly registrySource: 'injected' | 'page';
  /** SDK version the bundle was built from. */
  version: string;
  /**
   * Resolve once the DOM is {@link settled}, or after `timeoutMs` (default: the
   * runtime's configured settle timeout). Resolves immediately if already
   * settled. The resolved value reflects state at resolution time, so a
   * timed-out wait reports `settled: false`. Drivers prefer this over polling
   * `getControlSnapshot` through hydration.
   */
  whenSettled(timeoutMs?: number): Promise<{
    settled: boolean;
    elementCount: number;
    settledByTimeout: boolean;
    expectSatisfied: boolean;
    registrySource: 'injected' | 'page';
  }>;
  /**
   * Run a relay command action against the populated registry — the exact
   * dispatcher embedded apps use (`executeCommand`). Returns the action result
   * (or a `{ success: false }` envelope).
   */
  execute(action: string, payload?: unknown): Promise<unknown>;
  /**
   * Tear down what this runtime installed on the page: the MutationObserver
   * keeping the registry live, the settle tracker's quiet and cap timers, the console / network
   * capture it put in an empty slot (and the `consoleCapture` alias, when that
   * still names it), the relay client, and the global registry while it is
   * still this runtime's. Removes `window.__uiBridgeInjected` when that is this
   * runtime, so a later injection installs a fresh one. Leaves the
   * process-wide dev-controls flag, which every injected runtime sets the same
   * way. Idempotent.
   */
  dispose(): void;
}

/**
 * Optional configuration the driver injects as a sibling init-script
 * (`window.__uiBridgeInjectedConfig`) ahead of the bundle. When
 * `uiBridgeBase` is present, the bundle starts a relay client (Variant B) so
 * the injected page registers as a tab and is drivable through the standard
 * `/control/*` plane. When absent, the bundle is direct-drive only (Variant A).
 */
export interface InjectedRuntimeConfig {
  /** Relay base path/URL (e.g. `https://qontinui.io/api/ui-bridge`). */
  uiBridgeBase?: string;
  /** Bearer token for the auth-gated relay. */
  authToken?: string;
  /** Strict per-user tab-scoping metadata for heartbeats. */
  registrationMetadata?: { userId: string; sessionId: string };
  /** Stable per-tab id override. Defaults to a persisted random uuid. */
  tabId?: string;
  /**
   * Random key the injector generates once per launch whenever it pins
   * `tabId`, published beside the pin on every document. Sent as
   * `X-UI-Bridge-Tab-Key` to a loopback relay only, so the runner binds the
   * pinned tab to the key rather than to an origin it will cross.
   */
  tabKey?: string;
  /** App id reported to the relay registry. */
  appId?: string;
  /** Display name reported to the relay registry. */
  appName?: string;
  /**
   * Quiet window (ms) with no further DOM re-seed before the runtime declares
   * itself {@link InjectedRuntimeApi.settled}. Default 500.
   */
  settleQuietMs?: number;
  /**
   * Hard cap (ms) after which the runtime declares itself settled regardless of
   * ongoing mutations (never-quiet or empty pages). Default 10000.
   */
  settleTimeoutMs?: number;
  /**
   * Optional CSS selector that must match an element before the runtime
   * considers the DOM settled. Use it when the target control (e.g. a login
   * form) mounts lazily AFTER unrelated chrome — without it, settle can fire on
   * the chrome and `ready()` returns before the target exists. A malformed
   * selector is ignored (treated as no gate).
   */
  expectSelector?: string;
  /**
   * Set `true` when the page mounts its own `UIBridgeProvider`. The runtime then
   * does not settle until that provider's registry is the one commands read,
   * holds an element and has been quiet for {@link settleQuietMs}; without it,
   * a page that hydrates late settles first on the registry seeded from its
   * server-rendered DOM. On the hard cap a page that never installed one
   * settles with `settledByTimeout: true`, `expectSatisfied: false` and
   * `registrySource: 'injected'`. Default `false`.
   */
  expectPageRegistry?: boolean;
  /**
   * Whether the runtime records action history and metrics, for
   * `getActionHistory`, `getMetrics` and an error snapshot's `recentActions`.
   * Default `true`; `false` makes the two reads refuse with
   * `METRICS_UNAVAILABLE`.
   *
   * It keeps what an `action:*` event carries (target id, verb or declared
   * action id, verdict, duration, timestamp, failure code, allowlisted element
   * state), never params, result or error text, for the actions run through the
   * runtime and not for what a person does on the page. The newest 1000 are
   * held in page memory only: gone on navigation, reload or `dispose()`, and
   * nothing is stored or sent unless a caller reads it.
   */
  metrics?: boolean;
}

declare global {
  interface Window {
    __uiBridgeInjected?: InjectedRuntimeApi;
    __uiBridgeInjectedConfig?: InjectedRuntimeConfig;
  }
}
