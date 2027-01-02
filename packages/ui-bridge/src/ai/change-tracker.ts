/**
 * Change Tracker
 *
 * Orchestrates element change diffing with:
 * - Action-integrated diffing (snapshot → action → settle → snapshot → diff)
 * - Conditional waits (waitForChange with declarative predicates)
 * - Semantic change categorization
 * - Scoped diffs (within a container)
 * - Change buffer with drain
 * - Snapshot bookmarks
 */

import type {
  SemanticSnapshot,
  SemanticDiff,
  ChangeCategory,
  CategorizedDiff,
  ActionWithDiffRequest,
  ActionDiffResult,
  ChangePredicate,
  WaitForChangeOptions,
  BufferedChange,
  BufferedRouteChange,
  BufferEntry,
  ChangeBufferDrainResult,
  DomMutationEntry,
  ConsoleErrorEntry,
  BufferedNetworkEntry,
  BufferedTauriEvent,
  SnapshotBookmark,
  NLActionRequest,
  NLActionResponse,
  NLActionWithDiffResponse,
  ChangeTimeline,
  DiffSummaryOptions,
  StructuredChangeAnalysis,
  TableChangeAnalysis,
  ListChangeAnalysis,
} from './types';
import type { ControlSnapshot } from '../control/types';
import {
  appearedCount,
  capDiff,
  computeDiff,
  DEFAULT_DIFF_CONFIG,
  disappearedCount,
  hasSignificantChanges,
} from './semantic-diff';
import { isVisibilityUnmeasured } from '../core/element-state';
import { truncateCodePoints } from '../core/text';
import { answersToNamedType } from '../core/element-kind';
import type { SemanticDiffConfig } from './semantic-diff';
import type { SemanticSnapshotManager } from './semantic-snapshot';
import type { CompositeIdleDetector } from '../idle';
import { detectTable, detectList } from './table-extraction';
import { classList } from '../core/class-name';
import { getGlobalBookmarkStore } from './bookmarks';
import { withoutInspectorPanelRecords } from '../core/inspector-panel';
import { probePerfEntrySupport, type PerfEntrySupport } from '../perf';
import {
  TimelineRecorder,
  type TimelineNetworkSubscriber,
  type TimelineStateSource,
} from './timeline-recorder';
import { buildTimelineSummary } from './timeline-summary';

/**
 * Semantic contribution changes do not count here: a running scene's digest
 * moves on every tick, and counting it would keep an action from settling.
 * `GET /ai/diff` reports them.
 */
const ELEMENTS_ONLY = { contributions: false } as const;

// ============================================================================
// Configuration
// ============================================================================

/** Dependencies injected into ChangeTracker */
export interface ChangeTrackerDeps {
  /** Creates semantic snapshots from control snapshots */
  snapshotManager: SemanticSnapshotManager;
  /** Idle detection (optional — falls back to timeout if null) */
  idleDetector: CompositeIdleDetector | null;
  /** Creates control snapshots from the current registry state */
  createControlSnapshot: () => ControlSnapshot;
  /** Executes a natural language action */
  executeNLAction?: (
    instruction: string,
    options?: Pick<NLActionRequest, 'timeout' | 'confidenceThreshold'>
  ) => Promise<NLActionResponse>;
  /** Executes an element action */
  executeElementAction?: (
    elementId: string,
    request: { action: string; params?: Record<string, unknown>; fromSnapshotId?: string }
  ) => Promise<unknown>;
  /** Refresh element references before snapshotting */
  refreshElements?: () => void;
  /**
   * Resolve element IDs within a CSS selector container (DOM containment).
   * When running in a browser, this uses actual `document.querySelector` + DOM traversal.
   * Returns the set of element IDs contained within the matched container.
   * If not provided, falls back to string-based scope matching.
   */
  resolveScope?: (scope: string) => Set<string> | null;
  /**
   * Subscribe to push-based change events (optional — falls back to polling).
   * Inspired by folk-js/allio's hybrid push-pull observation model.
   * When provided, waitForChange will use event-driven wakeups with a slower
   * safety-net poll instead of the default 200ms polling interval.
   */
  subscribeChanges?: (callback: (event: { type: string; timestamp: number }) => void) => () => void;

  // ── Tier 3.3 extended buffer hooks ──────────────────────────────────────────

  /**
   * Subscribe to browser console/error events (optional).
   * When provided, the change buffer will capture console errors while enabled.
   * The callback receives events that were emitted by the BrowserEventCapture
   * (or compatible) service. Returns an unsubscribe function.
   *
   * Delivery is not guaranteed for the subscription's life: from the handlers,
   * it stops when a later `createHandlers` on the same capture takes its feed.
   * Silence here is UNKNOWN, never evidence of no console events.
   */
  subscribeBrowserEvents?: (
    callback: (event: {
      type: string;
      timestamp: number;
      level?: string;
      message?: string;
      stack?: string;
    }) => void
  ) => () => void;

  /**
   * Subscribe to network request events (optional).
   * When provided, the change buffer will capture network requests while enabled.
   * The callback receives events from NetworkRequestTracker.onEvent.
   * Returns an unsubscribe function.
   */
  subscribeNetworkEvents?: TimelineNetworkSubscriber;

  /**
   * The app's declared UI states — the registry behind `useActiveStates`
   * (optional). When provided, the interaction timeline records
   * `state-entered` / `state-exited` events and `expectStates` can be
   * answered; without it an `expectStates` answer is `unknown`.
   */
  states?: TimelineStateSource;
}

/** ChangeTracker configuration */
export interface ChangeTrackerConfig {
  /** Default settle timeout for action-integrated diffing (ms) */
  defaultSettleTimeout: number;
  /** Default settle min stable time (ms) */
  defaultSettleMinStable: number;
  /** Default polling interval for waitForChange (ms) */
  defaultPollInterval: number;
  /** Default timeout for waitForChange (ms) */
  defaultWaitTimeout: number;
  /** Maximum buffer size before oldest entries are evicted */
  maxBufferSize: number;
  /** Maximum number of bookmarks */
  maxBookmarks: number;
  /**
   * Ceiling on a request's `withinMs` (ms): how long `expectStates` may keep a
   * recording open. Defaults to `defaultWaitTimeout`. A request over it is refused with
   * {@link ChangeTrackerRequestError} `WITHIN_MS_EXCEEDS_CEILING`.
   */
  maxWithinMs: number;
  /**
   * Per-event-type cap on the events one timeline keeps (a count, not a
   * timing). Overflow is counted and reported in the summary's
   * `provenance.coverage.unmeasured`.
   */
  timelineMaxEventsPerType: number;
  /**
   * Diff configuration to use. The tracker matches predicates, categorizes and
   * attributes against every appeared, disappeared and modified element, so it
   * computes each diff uncapped; `maxModifications` (default 20) caps only the
   * diffs it answers (`executeWithDiff`, `waitForChange`, `computeScopedDiff`,
   * `scopedDiffFromBookmark`, `diffFromBookmark`, `categorizeLastDiff` and
   * `drainBuffer`), with their totals beside each list. `summarizeLastDiff`
   * and `summarizeDiffFromBookmark` summarize the uncapped diff, so their
   * category matches `categorizeLastDiff`'s.
   */
  diffConfig?: Partial<SemanticDiffConfig>;
}

/** `maxWithinMs` defaults to the configured `defaultWaitTimeout` (see the constructor). */
const DEFAULT_CONFIG: Omit<ChangeTrackerConfig, 'maxWithinMs'> = {
  defaultSettleTimeout: 5000,
  defaultSettleMinStable: 300,
  defaultPollInterval: 200,
  defaultWaitTimeout: 10000,
  maxBufferSize: 1000,
  maxBookmarks: 50,
  timelineMaxEventsPerType: 500,
};

/** Why `executeWithDiff` refused a request before running anything. */
export type ChangeTrackerRequestErrorCode =
  | 'EXPECT_STATES_REQUIRES_TIMELINE'
  | 'EXPECT_STATES_REQUIRES_WITHIN_MS'
  | 'WITHIN_MS_EXCEEDS_CEILING';

/** A malformed `executeWithDiff` request. Typed so transports can surface `code`. */
export class ChangeTrackerRequestError extends Error {
  constructor(
    readonly code: ChangeTrackerRequestErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'ChangeTrackerRequestError';
  }
}

// ============================================================================
// ChangeTracker
// ============================================================================

export class ChangeTracker {
  private deps: ChangeTrackerDeps;
  private config: ChangeTrackerConfig;

  // Bookmarks — backed by the process-wide singleton store
  // (`getGlobalBookmarkStore()`). Previously this was a per-instance Map,
  // but parallel code paths (the SDK browser dispatcher and the runner-side
  // ChangeTracker) each owned their own map, so a `POST /ai/bookmarks` save
  // wasn't visible to a follow-up `GET /ai/bookmarks` list resolved through
  // the other path. The singleton ensures every reader/writer hits the
  // same backing storage. See B2 / `ai/bookmarks.ts`.

  // Change buffer — DOM mutations and SPA route changes share the same
  // buffer so a drain returns them interleaved by `recordedAt`. The DOM
  // entry shape is unchanged for backward compatibility; route entries
  // carry `type: "route-change"` as a discriminator (P1.3).
  private changeBuffer: BufferEntry[] = [];
  private bufferEnabled = false;
  private bufferSequence = 0;
  private bufferEnabledAt = 0;

  // Tier 3.3: Extended change-buffer sub-lists
  private domMutationBuffer: DomMutationEntry[] = [];
  private consoleErrorBuffer: ConsoleErrorEntry[] = [];
  private networkRequestBuffer: BufferedNetworkEntry[] = [];

  // Tier 3.3: Active subscriptions / observers (live while buffer is enabled)
  private mutationObserver: MutationObserver | null = null;
  private unsubscribeBrowserEvents: (() => void) | null = null;
  private unsubscribeNetworkEvents: (() => void) | null = null;

  // Phase 2a: Tauri events sub-buffer. Only populated inside a Tauri webview
  // (guarded by `window.__TAURI_INTERNALS__`). `@tauri-apps/api` is loaded via
  // dynamic import so non-Tauri hosts don't pay for the dependency.
  private tauriEventBuffer: BufferedTauriEvent[] = [];
  private tauriEventNames: string[] = [];
  private tauriEventUnlisteners: Array<() => void> = [];
  private readonly tauriEventBufferCap = 200;

  // Recent route-change ring buffer — always on, independent of `bufferEnabled`.
  // Used by `/ai/wait-for-route-change` to resolve immediately when a matching
  // navigation happened between the HTTP request arriving and the subscription
  // being attached.
  private recentRouteChanges: Array<{ from: string; to: string; at: number }> = [];
  private readonly recentRouteChangesCap = 100;

  // Listeners fired synchronously from `pushRouteChange`. Independent of the
  // buffer-enabled gate so consumers like wait-for-route-change can subscribe
  // without first having to toggle the change buffer.
  private routeChangeListeners: Set<(event: { from: string; to: string; at: number }) => void> =
    new Set();

  /** The tracker that carries on this one's change buffer, once it is replaced. */
  private successor: ChangeTracker | undefined;

  // Last diff for categorization
  private lastDiff: SemanticDiff | null = null;

  /**
   * The configuration every tracker diff is computed with: the configured
   * `diffConfig`, uncapped. `computeDiff` caps `appeared`, `disappeared` and
   * `modified` at `maxModifications` for a door's answer, and a predicate such
   * as `elementAppeared` read against a capped list would miss its target past
   * the cap (as `effect-verifier.ts` and `workflow-engine.ts` also pass).
   */
  private matchingDiffConfig(): Partial<SemanticDiffConfig> {
    return { ...this.config.diffConfig, maxModifications: Infinity };
  }

  /**
   * An uncapped tracker diff as the tracker answers it: each list cut to the
   * configured `maxModifications` (default 20), with its total and truncation
   * flag, and a bounded summary ({@link capDiff}).
   */
  private answer(diff: SemanticDiff): SemanticDiff {
    return capDiff(
      diff,
      this.config.diffConfig?.maxModifications ?? DEFAULT_DIFF_CONFIG.maxModifications
    );
  }

  /**
   * What this webview's PerformanceObserver supports, probed once at install.
   * A missing entry type surfaces in every timeline summary as `unknown`
   * (`performance_observer_unsupported`), never as a measured 0.
   */
  readonly perfSupport: PerfEntrySupport;

  constructor(deps: ChangeTrackerDeps, config?: Partial<ChangeTrackerConfig>) {
    this.deps = deps;
    const merged = { ...DEFAULT_CONFIG, ...config };
    // The expectStates ceiling is the tracker's own wait budget unless set.
    this.config = { ...merged, maxWithinMs: config?.maxWithinMs ?? merged.defaultWaitTimeout };
    this.perfSupport = probePerfEntrySupport();
    // Propagate the configured cap to the shared bookmark store. Last
    // constructor wins, but every host today initialises with the same cap
    // (50) so this is fine in practice.
    getGlobalBookmarkStore().setMaxBookmarks(this.config.maxBookmarks);
  }

  // ==========================================================================
  // Feature 1: Action-Integrated Diffing
  // ==========================================================================

  /**
   * Execute an action and return the diff of what changed.
   *
   * Flow: snapshot before → execute action → wait for idle → snapshot after → diff
   */
  async executeWithDiff(request: ActionWithDiffRequest): Promise<ActionDiffResult> {
    // The timeline is the default; `timeline: false` is the only opt-out.
    const timelineOn = request.timeline !== false;
    const expect = this.validateExpect(request, timelineOn);

    const startTime = performance.now();

    // Track push events during action execution for fast-path optimization
    let changeReceivedDuringAction = false;
    const unsubscribeChanges = this.deps.subscribeChanges?.(() => {
      changeReceivedDuringAction = true;
    });

    // Push sources (layout shifts, long tasks, animations, network, states)
    // are installed before the action; the recorder keeps nothing until the
    // action start is marked.
    const recorder = timelineOn
      ? new TimelineRecorder({
          perfSupport: this.perfSupport,
          subscribeNetworkEvents: this.deps.subscribeNetworkEvents,
          states: this.deps.states,
          idleDetector: this.deps.idleDetector !== null,
          maxEventsPerType: this.config.timelineMaxEventsPerType,
        })
      : null;
    try {
      recorder?.start();
      return await this.executeWithDiffInner(
        request,
        startTime,
        recorder,
        expect,
        () => changeReceivedDuringAction
      );
    } finally {
      unsubscribeChanges?.();
      // Idempotent: a normal run has already stopped it; a throw must not leak listeners.
      recorder?.stop();
    }
  }

  /** Validate `expectStates` / `withinMs`; `null` when no states are expected. */
  private validateExpect(
    request: ActionWithDiffRequest,
    timelineOn: boolean
  ): { stateIds: string[]; withinMs: number } | null {
    if (!request.expectStates || request.expectStates.length === 0) return null;
    if (!timelineOn) {
      throw new ChangeTrackerRequestError(
        'EXPECT_STATES_REQUIRES_TIMELINE',
        'expectStates is answered from the timeline; it cannot be combined with timeline: false'
      );
    }
    const withinMs = request.withinMs;
    if (typeof withinMs !== 'number' || !Number.isFinite(withinMs) || withinMs < 0) {
      throw new ChangeTrackerRequestError(
        'EXPECT_STATES_REQUIRES_WITHIN_MS',
        'expectStates requires withinMs: a finite, non-negative number of ms'
      );
    }
    if (withinMs > this.config.maxWithinMs) {
      throw new ChangeTrackerRequestError(
        'WITHIN_MS_EXCEEDS_CEILING',
        `withinMs ${withinMs} exceeds this tracker's ceiling of ${this.config.maxWithinMs}ms (ChangeTrackerConfig.maxWithinMs)`
      );
    }
    return { stateIds: [...request.expectStates], withinMs };
  }

  private async executeWithDiffInner(
    request: ActionWithDiffRequest,
    startTime: number,
    recorder: TimelineRecorder | null,
    expect: { stateIds: string[]; withinMs: number } | null,
    changeReceivedDuringAction: () => boolean
  ): Promise<ActionDiffResult> {
    // Refresh elements for accurate snapshot
    this.deps.refreshElements?.();

    // 1. Snapshot before
    const beforeControl = this.deps.createControlSnapshot();
    const beforeSnapshot = this.deps.snapshotManager.createSnapshot(beforeControl);

    // 2. Execute action. Timeline offsets are from HERE — immediately before
    // the action call — not from the before-snapshot.
    let actionResult: unknown;
    let actionSuccess: boolean;
    recorder?.markActionStart(performance.now());

    if (request.instruction && this.deps.executeNLAction) {
      const nlResult = await this.deps.executeNLAction(request.instruction, {
        timeout: request.timeout,
        confidenceThreshold: request.confidenceThreshold,
      });
      actionResult = nlResult;
      // Strict: only a literal `true` is success. An absent or non-boolean
      // verdict is not a success, and must not read as one downstream.
      actionSuccess = nlResult?.success === true;
    } else if (request.elementAction && this.deps.executeElementAction) {
      // A ChangeTracker request carries `fromSnapshotId` as a param, but it is
      // a request field: the stale-snapshot gate reads it at the request root
      // and never in `params`. It is lifted here, once, so every transport's
      // `executeElementAction` hands its door the same request. The gate reads
      // only a string, so only a string is lifted, and a lifted one leaves
      // `params`: it is not a param, and an action with a strict `paramSchema`
      // under `enforce` would refuse it as one it never declared.
      const params = request.elementAction.params;
      const fromSnapshotId = params?.fromSnapshotId;
      let actionParams = params;
      if (params && typeof fromSnapshotId === 'string') {
        const { fromSnapshotId: _lifted, ...rest } = params;
        actionParams = rest;
      }
      const result = await this.deps.executeElementAction(request.elementAction.elementId, {
        action: request.elementAction.action,
        params: actionParams,
        ...(typeof fromSnapshotId === 'string' ? { fromSnapshotId } : {}),
      });
      actionResult = result;
      actionSuccess =
        result !== null &&
        typeof result === 'object' &&
        (result as { success?: unknown }).success === true;
    } else {
      throw new Error(
        'Either instruction (with executeNLAction) or elementAction (with executeElementAction) must be provided'
      );
    }

    // 3. Wait for idle / settle, recording the timeline unless opted out
    const settleTimeout = request.settleTimeout ?? this.config.defaultSettleTimeout;
    const settleMinStable = request.settleMinStable ?? this.config.defaultSettleMinStable;
    let settleTimedOut = false;
    let settleMeasured: false | undefined;
    let timeline: ChangeTimeline | undefined;

    if (recorder) {
      timeline = await this.recordTimeline(
        recorder,
        beforeSnapshot,
        settleTimeout,
        settleMinStable,
        request.timelineInterval ?? 100,
        request.scope,
        expect
      );
      settleTimedOut = !timeline.settled;
    } else if (this.deps.idleDetector) {
      try {
        await this.deps.idleDetector.waitForIdle({
          timeout: settleTimeout,
          minStableMs: settleMinStable,
        });
      } catch {
        settleTimedOut = true;
      }
    } else {
      // Nothing to settle on: a fixed delay, and the answer says so.
      await sleep(settleMinStable);
      settleMeasured = false;
    }

    // 4. Snapshot after
    this.deps.refreshElements?.();
    const afterControl = this.deps.createControlSnapshot();
    const afterSnapshot = this.deps.snapshotManager.createSnapshot(afterControl);

    // 5. Compute diff (optionally scoped)
    //    When push-based observation is available and reported no changes during
    //    the settle window, use a fast-path empty diff to avoid unnecessary computation.
    let diff: SemanticDiff;
    if (
      this.deps.subscribeChanges &&
      !changeReceivedDuringAction() &&
      afterControl.elements?.length === beforeControl.elements?.length
    ) {
      // Fast path: push events indicate nothing changed, element count matches
      diff = computeDiff(beforeSnapshot, afterSnapshot, this.matchingDiffConfig());
    } else if (request.scope) {
      diff = this.scopedDiff(beforeSnapshot, afterSnapshot, request.scope);
    } else {
      diff = computeDiff(beforeSnapshot, afterSnapshot, this.matchingDiffConfig());
    }

    // 6. Categorize
    const categorize = request.categorize !== false;
    const categorized = categorize ? this.categorizeChanges(diff) : undefined;

    // 7. Store in buffer if enabled
    this.lastDiff = diff;
    if (this.recordsChanges()) {
      this.appendToBuffer(diff, categorized?.category ?? this.categorizeChanges(diff).category);
    }

    // 8. Optional budget-aware summary
    const budgetSummary =
      request.summaryBudget != null
        ? this.summarizeDiff(diff, {
            budget: request.summaryBudget,
            includeCategory: !!categorized,
          })
        : undefined;

    // 9. Optional structured change analysis
    const structuredChanges = request.analyzeStructured
      ? analyzeStructuredChanges(beforeSnapshot, afterSnapshot)
      : undefined;

    // Matched, categorized and summarized uncapped above; answered capped.
    const answered = this.answer(diff);
    return {
      actionSuccess,
      actionResult,
      beforeSnapshot,
      afterSnapshot,
      diff: answered,
      categorized: categorized && { ...categorized, diff: answered },
      timeline,
      settleTimedOut,
      settleMeasured,
      budgetSummary,
      structuredChanges,
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
    };
  }

  // ==========================================================================
  // Feature 2: waitForChange
  // ==========================================================================

  /**
   * Wait for a specific change condition to be met.
   *
   * Polls at configurable intervals, computing diffs until the predicate matches.
   */
  async waitForChange(
    predicate: ChangePredicate,
    options?: WaitForChangeOptions
  ): Promise<SemanticDiff> {
    const timeout = options?.timeout ?? this.config.defaultWaitTimeout;
    const startTime = performance.now();

    // Take baseline snapshot
    this.deps.refreshElements?.();
    const baselineControl = this.deps.createControlSnapshot();
    const baselineSnapshot = this.deps.snapshotManager.createSnapshot(baselineControl);

    // Choose push-based or polling path
    if (this.deps.subscribeChanges) {
      return this.waitForChangePush(predicate, baselineSnapshot, options, startTime, timeout);
    }
    return this.waitForChangePoll(predicate, baselineSnapshot, options, startTime, timeout);
  }

  /**
   * Push-based path: subscribe to change events, snapshot + diff only when
   * a change event arrives. Safety-net poll at 2000ms to catch missed events.
   */
  private async waitForChangePush(
    predicate: ChangePredicate,
    baselineSnapshot: SemanticSnapshot,
    options: WaitForChangeOptions | undefined,
    startTime: number,
    timeout: number
  ): Promise<SemanticDiff> {
    const safetyPollMs = 2000; // Much slower than the 200ms default poll
    let changeReceived = false;
    let unsubscribe: (() => void) | null = null;

    try {
      // Subscribe to push events
      unsubscribe = this.deps.subscribeChanges!(() => {
        changeReceived = true;
      });

      while (performance.now() - startTime < timeout) {
        // Wait for either a push event or the safety-net poll interval
        await sleep(
          changeReceived ? 0 : Math.min(safetyPollMs, timeout - (performance.now() - startTime))
        );
        changeReceived = false;

        const { diff, current } = this.snapshotAndDiff(baselineSnapshot, options);
        if (
          this.matchesPredicate(diff, predicate) ||
          this.reachedVisible(baselineSnapshot, current, predicate, options?.scope)
        ) {
          this.lastDiff = diff;
          if (this.recordsChanges()) {
            this.appendToBuffer(diff, this.categorizeChanges(diff).category);
          }
          return this.answer(diff);
        }
      }
    } finally {
      unsubscribe?.();
    }

    return this.timeoutWithDiff(baselineSnapshot, options, timeout);
  }

  /**
   * Polling path: original behavior — poll at defaultPollInterval (200ms).
   */
  private async waitForChangePoll(
    predicate: ChangePredicate,
    baselineSnapshot: SemanticSnapshot,
    options: WaitForChangeOptions | undefined,
    startTime: number,
    timeout: number
  ): Promise<SemanticDiff> {
    const interval = options?.interval ?? this.config.defaultPollInterval;

    while (performance.now() - startTime < timeout) {
      await sleep(interval);

      const { diff, current } = this.snapshotAndDiff(baselineSnapshot, options);
      if (
        this.matchesPredicate(diff, predicate) ||
        this.reachedVisible(baselineSnapshot, current, predicate, options?.scope)
      ) {
        this.lastDiff = diff;
        if (this.recordsChanges()) {
          this.appendToBuffer(diff, this.categorizeChanges(diff).category);
        }
        return this.answer(diff);
      }
    }

    return this.timeoutWithDiff(baselineSnapshot, options, timeout);
  }

  /** Snapshot current state and diff against baseline. */
  private snapshotAndDiff(
    baselineSnapshot: SemanticSnapshot,
    options?: WaitForChangeOptions
  ): { diff: SemanticDiff; current: SemanticSnapshot } {
    this.deps.refreshElements?.();
    const currentControl = this.deps.createControlSnapshot();
    const current = this.deps.snapshotManager.createSnapshot(currentControl);

    const diff = options?.scope
      ? this.scopedDiff(baselineSnapshot, current, options.scope)
      : computeDiff(baselineSnapshot, current, this.matchingDiffConfig());
    return { diff, current };
  }

  /**
   * Has an element whose visibility the baseline did not measure since been
   * measured at the `expectedValue` a `visible` wait names? The caller asked for
   * a value and it was measured, so the wait is met whatever the start was. The
   * diff cannot say so: an unmeasured row carries `visible: false`, so reaching
   * hidden from it is no modification at all.
   */
  private reachedVisible(
    baseline: SemanticSnapshot,
    current: SemanticSnapshot,
    predicate: ChangePredicate,
    scope: string | undefined
  ): boolean {
    const { elementId, property, expectedValue } = predicate.propertyChanged ?? {};
    if (property !== 'visible' || expectedValue === undefined) return false;
    const before = baseline.elements.find((el) => el.id === elementId);
    if (before === undefined || !isVisibilityUnmeasured(before.state)) return false;
    return this.elementsInScope(current.elements, scope).some(
      (el) =>
        el.id === elementId &&
        !isVisibilityUnmeasured(el.state) &&
        String(el.state.visible) === expectedValue
    );
  }

  /** Handle timeout: capture final diff and throw. */
  private timeoutWithDiff(
    baselineSnapshot: SemanticSnapshot,
    options: WaitForChangeOptions | undefined,
    timeout: number
  ): never {
    const { diff: finalDiff } = this.snapshotAndDiff(baselineSnapshot, options);
    this.lastDiff = finalDiff;
    throw new Error(
      `waitForChange timed out after ${timeout}ms. ` +
        `Changes detected: ${appearedCount(finalDiff)} appeared, ` +
        `${disappearedCount(finalDiff)} disappeared, ` +
        `${finalDiff.modifiedTotal ?? finalDiff.changes.modified.length} modified`
    );
  }

  /**
   * Check if a diff matches a predicate
   */
  private matchesPredicate(diff: SemanticDiff, predicate: ChangePredicate): boolean {
    // anySignificantChange
    if (predicate.anySignificantChange) {
      if (hasSignificantChanges(withoutUnobservable(diff), ELEMENTS_ONLY)) return true;
    }

    // elementAppeared
    if (predicate.elementAppeared !== undefined) {
      const matcher = predicate.elementAppeared;
      if (typeof matcher === 'string') {
        // Match by ID or description substring
        const found = diff.changes.appeared.some(
          (e) =>
            e.elementId === matcher || e.description.toLowerCase().includes(matcher.toLowerCase())
        );
        if (found) return true;
      } else {
        // Match by criteria
        const found = diff.changes.appeared.some((e) => {
          if (matcher.text && !e.description.toLowerCase().includes(matcher.text.toLowerCase())) {
            return false;
          }
          if (matcher.type && !answersToNamedType(e.type, matcher.type)) {
            return false;
          }
          return true;
        });
        if (found) return true;
      }
    }

    // elementDisappeared
    if (predicate.elementDisappeared !== undefined) {
      const found = diff.changes.disappeared.some(
        (e) =>
          e.elementId === predicate.elementDisappeared ||
          e.description.toLowerCase().includes(predicate.elementDisappeared!.toLowerCase())
      );
      if (found) return true;
    }

    // propertyChanged
    if (predicate.propertyChanged) {
      const { elementId, property, expectedValue } = predicate.propertyChanged;
      const found = diff.changes.modified.some((m) => {
        if (m.elementId !== elementId) return false;
        if (m.property !== property) return false;
        // A `visible` change with an unmeasured side is not proven to have happened.
        // One that reached a measured `expectedValue` is met by `reachedVisible`.
        if (m.unmeasured !== undefined) return false;
        if (expectedValue !== undefined && m.to !== expectedValue) return false;
        return true;
      });
      if (found) return true;
    }

    // textContains
    if (predicate.textContains) {
      const { elementId, text } = predicate.textContains;
      const textLower = text.toLowerCase();

      if (elementId) {
        // Check specific element's text content change
        const found = diff.changes.modified.some(
          (m) =>
            m.elementId === elementId &&
            m.property === 'textContent' &&
            m.to.toLowerCase().includes(textLower)
        );
        if (found) return true;

        // Also check appeared elements
        const appeared = diff.changes.appeared.some(
          (e) => e.elementId === elementId && e.description.toLowerCase().includes(textLower)
        );
        if (appeared) return true;
      } else {
        // Check any element for text
        const inModified = diff.changes.modified.some(
          (m) => m.property === 'textContent' && m.to.toLowerCase().includes(textLower)
        );
        if (inModified) return true;

        const inAppeared = diff.changes.appeared.some((e) =>
          e.description.toLowerCase().includes(textLower)
        );
        if (inAppeared) return true;

        // Check content changes
        if (diff.contentChanges) {
          const inText = diff.contentChanges.textChanges.some((t) =>
            t.newText.toLowerCase().includes(textLower)
          );
          if (inText) return true;
        }
      }
    }

    // category
    if (predicate.category) {
      const categorized = this.categorizeChanges(diff);
      if (
        categorized.category === predicate.category ||
        categorized.secondaryCategories.includes(predicate.category)
      ) {
        return true;
      }
    }

    // elementCount — check that enough elements of a type/text exist in the "after" snapshot
    if (predicate.elementCount) {
      const { min, type, text } = predicate.elementCount;
      // Count matching appeared elements
      const matchingAppeared = diff.changes.appeared.filter((e) => {
        if (type && !answersToNamedType(e.type, type)) return false;
        if (text && !e.description.toLowerCase().includes(text.toLowerCase())) return false;
        return true;
      });
      if (matchingAppeared.length >= min) return true;
    }

    // urlChanged — wait for any URL change
    if (predicate.urlChanged) {
      if (diff.pageChanges?.urlChanged) return true;
    }

    // urlContains — wait for URL to contain a substring
    if (predicate.urlContains) {
      if (
        diff.pageChanges?.urlChanged &&
        diff.pageChanges.newUrl?.toLowerCase().includes(predicate.urlContains.toLowerCase())
      ) {
        return true;
      }
    }

    // formValid — wait for error elements to disappear
    if (predicate.formValid) {
      const { formId } = predicate.formValid;
      // Check that error-related elements have disappeared and none appeared
      const errorAppeared = diff.changes.appeared.some((e) => {
        const desc = e.description.toLowerCase();
        const inScope = !formId || e.elementId.toLowerCase().includes(formId.toLowerCase());
        return (
          inScope &&
          (desc.includes('error') || desc.includes('invalid') || desc.includes('validation'))
        );
      });
      const errorDisappeared = diff.changes.disappeared.some((e) => {
        const desc = e.description.toLowerCase();
        const inScope = !formId || e.elementId.toLowerCase().includes(formId.toLowerCase());
        return (
          inScope &&
          (desc.includes('error') || desc.includes('invalid') || desc.includes('validation'))
        );
      });
      // Form became valid: errors disappeared and none new appeared
      if (errorDisappeared && !errorAppeared) return true;
    }

    // statusChanged — wait for a status indicator to change direction
    if (predicate.statusChanged) {
      const { elementId, direction, newStatus } = predicate.statusChanged;
      if (diff.contentChanges?.statusChanges) {
        const found = diff.contentChanges.statusChanges.some((s) => {
          if (elementId && s.elementId !== elementId) return false;
          if (direction && s.direction !== direction) return false;
          if (newStatus && !s.newStatus.toLowerCase().includes(newStatus.toLowerCase()))
            return false;
          return true;
        });
        if (found) return true;
      }
    }

    return false;
  }

  // ==========================================================================
  // Feature: Change Timeline
  // ==========================================================================

  /**
   * Record the interaction timeline for one action.
   *
   * Polls registry snapshots at `intervalMs` and records element / page
   * changes into `recorder` (which is already collecting the push sources).
   * The UI is settled once no significant change has been seen for
   * `settleMinStable` AND, when an idle detector is wired, it reports idle —
   * so network / loading signals still hold settle back. When `expect` is
   * set, recording continues past settle until every expected state has
   * entered or the caller's `withinMs` has elapsed, so a negative answer is a
   * measured one. The recorder is stopped here and the summary derived.
   */
  private async recordTimeline(
    recorder: TimelineRecorder,
    beforeSnapshot: SemanticSnapshot,
    settleTimeout: number,
    settleMinStable: number,
    intervalMs: number,
    scope: string | undefined,
    expect: { stateIds: string[]; withinMs: number } | null
  ): Promise<ChangeTimeline> {
    let lastSnapshot = beforeSnapshot;
    // What each element's visibility last MEASURED, carried over unmeasured ticks.
    let lastMeasured = measuredVisibility(
      this.elementsInScope(beforeSnapshot.elements, scope),
      new Map()
    );
    let stableMs = 0;
    let settled = false;
    const timelineStart = performance.now();
    const actionStartTime = recorder.getActionStart() ?? timelineStart;

    while (performance.now() - timelineStart < settleTimeout) {
      await sleep(intervalMs);
      const offsetMs = Math.round(performance.now() - actionStartTime);

      this.deps.refreshElements?.();
      const control = this.deps.createControlSnapshot();
      const currentSnapshot = this.deps.snapshotManager.createSnapshot(control);

      // Compute incremental diff from last snapshot
      const incrementalDiff = scope
        ? this.scopedDiff(lastSnapshot, currentSnapshot, scope)
        : computeDiff(lastSnapshot, currentSnapshot, this.matchingDiffConfig());

      // A change that passed through an unmeasured tick can have an unmeasured
      // side in every incremental diff. Compare what was last measured with what
      // this tick measured instead, less what the diff already lists as measured.
      const previouslyMeasured = lastMeasured;
      lastMeasured = measuredVisibility(
        this.elementsInScope(currentSnapshot.elements, scope),
        previouslyMeasured
      );
      const inDiff = new Set(
        incrementalDiff.changes.modified
          .filter((m) => m.property === 'visible' && m.unmeasured === undefined)
          .map((m) => m.elementId)
      );
      const throughUnmeasured = [...lastMeasured]
        .filter(([id, visible]) => {
          const previous = previouslyMeasured.get(id);
          return previous !== undefined && previous !== visible && !inDiff.has(id);
        })
        .map(([id]) => id);

      if (throughUnmeasured.length > 0 || hasSignificantChanges(incrementalDiff, ELEMENTS_ONLY)) {
        stableMs = 0;
        const { appeared, disappeared, modified } = incrementalDiff.changes;

        if (appeared.length > 0) {
          recorder.record({
            offsetMs,
            type: 'elements-appeared',
            summary: `${appeared.length} element(s) appeared`,
            elementIds: appeared.map((e) => e.elementId),
            count: appeared.length,
          });
        }

        if (disappeared.length > 0) {
          recorder.record({
            offsetMs,
            type: 'elements-disappeared',
            summary: `${disappeared.length} element(s) disappeared`,
            elementIds: disappeared.map((e) => e.elementId),
            count: disappeared.length,
          });
        }

        // An unmeasured `visible` change restarts the settle timer above, since
        // it may have happened, but it is not recorded as one that did.
        const modifiedIds = [
          ...modified
            .filter((m) => m.significant && m.unmeasured === undefined)
            .map((m) => m.elementId),
          ...throughUnmeasured,
        ];
        if (modifiedIds.length > 0) {
          recorder.record({
            offsetMs,
            type: 'elements-modified',
            summary: `${modifiedIds.length} element(s) modified`,
            elementIds: modifiedIds,
            count: modifiedIds.length,
          });
        }

        if (incrementalDiff.pageChanges?.urlChanged) {
          const url = incrementalDiff.pageChanges.newUrl ?? null;
          recorder.record({
            offsetMs,
            type: 'page-changed',
            summary: `URL changed to ${url ?? 'unknown'}`,
            url,
          });
        }

        lastSnapshot = currentSnapshot;
      } else {
        stableMs += intervalMs;
        const idle = this.deps.idleDetector ? this.deps.idleDetector.isIdle() : true;
        if (stableMs >= settleMinStable && idle) {
          settled = true;
          recorder.record({
            offsetMs,
            type: 'settled',
            summary: `UI settled after ${stableMs}ms of stability`,
          });
          break;
        }
      }
    }

    // Keep observing until every expected DECLARED state has entered or the
    // caller's window has closed. Nothing to wait for without a state source
    // (the answer is unknown), or for an undeclared id (likewise).
    const states = this.deps.states;
    if (expect && states) {
      const watched = expect.stateIds.filter((id) => states.isDeclared(id));
      while (watched.some((id) => !recorder.hasEntered(id))) {
        const remaining = expect.withinMs - recorder.elapsedMs();
        if (remaining <= 0) break;
        await sleep(Math.min(intervalMs, remaining));
      }
    }

    const capture = recorder.stop();
    return {
      events: capture.events,
      recordedMs: Math.round(capture.recordedUntilMs),
      settled,
      observedSources: capture.observedSources,
      summary: buildTimelineSummary({
        capture,
        settled,
        expect,
        isDeclared: (id) => states?.isDeclared(id) ?? false,
      }),
    };
  }

  // ==========================================================================
  // Feature 3: Semantic Change Categories
  // ==========================================================================

  /**
   * Classify a diff into a semantic category.
   *
   * A `visible` change with an unmeasured side ({@link ElementModification}
   * `unmeasured`) scores nothing: whether it happened is unknown. A diff that
   * holds nothing else reads `no-op` with confidence 0, and the summary names
   * the change.
   */
  categorizeChanges(diff: SemanticDiff): CategorizedDiff {
    const scores: Record<ChangeCategory, number> = {
      navigation: 0,
      feedback: 0,
      'data-update': 0,
      'ui-state': 0,
      loading: 0,
      'no-op': 0,
    };

    // No changes at all
    if (!hasSignificantChanges(diff, ELEMENTS_ONLY)) {
      return {
        category: 'no-op',
        confidence: 1.0,
        secondaryCategories: [],
        diff,
      };
    }

    // Navigation signals
    if (diff.pageChanges?.urlChanged) {
      scores.navigation += 0.8;
    }
    if (appearedCount(diff) > 10 && disappearedCount(diff) > 10) {
      scores.navigation += 0.4;
    }
    if (diff.probableTrigger === 'Page navigation') {
      scores.navigation += 0.6;
    }

    // Feedback signals (errors, success messages, toasts, validation)
    const feedbackAppeared = diff.changes.appeared.filter((e) => {
      const desc = e.description.toLowerCase();
      return (
        desc.includes('error') ||
        desc.includes('success') ||
        desc.includes('warning') ||
        desc.includes('toast') ||
        desc.includes('notification') ||
        desc.includes('alert') ||
        desc.includes('validation') ||
        e.type === 'dialog'
      );
    });
    if (feedbackAppeared.length > 0) {
      scores.feedback += 0.3 + Math.min(feedbackAppeared.length * 0.2, 0.5);
    }
    if (diff.probableTrigger === 'Form validation') {
      scores.feedback += 0.6;
    }
    if (diff.probableTrigger === 'Modal opened' || diff.probableTrigger === 'Modal closed') {
      scores.feedback += 0.3;
    }
    if (diff.contentChanges?.statusChanges && diff.contentChanges.statusChanges.length > 0) {
      scores.feedback += 0.3;
    }

    // Data-update signals
    if (diff.contentChanges?.metricChanges && diff.contentChanges.metricChanges.length > 0) {
      scores['data-update'] += 0.3 + Math.min(diff.contentChanges.metricChanges.length * 0.15, 0.5);
    }
    if (diff.contentChanges?.textChanges) {
      const dataTextChanges = diff.contentChanges.textChanges.filter(
        (t) => t.changeType === 'modified'
      );
      if (dataTextChanges.length > 0) {
        scores['data-update'] += 0.2 + Math.min(dataTextChanges.length * 0.1, 0.4);
      }
    }

    // UI-state signals (visibility, enabled, expanded toggling)
    const visibilityMods = diff.changes.modified.filter(
      (m) =>
        (m.property === 'visible' && m.unmeasured === undefined) ||
        m.property === 'enabled' ||
        m.property === 'checked'
    );
    if (visibilityMods.length > 0) {
      scores['ui-state'] += 0.3 + Math.min(visibilityMods.length * 0.15, 0.5);
    }
    if (
      diff.probableTrigger === 'UI expansion/collapse' ||
      diff.probableTrigger === 'Focus changed'
    ) {
      scores['ui-state'] += 0.4;
    }

    // Loading signals
    const loadingAppeared = diff.changes.appeared.filter((e) => {
      const desc = e.description.toLowerCase();
      return (
        desc.includes('loading') ||
        desc.includes('spinner') ||
        desc.includes('skeleton') ||
        desc.includes('progress')
      );
    });
    const loadingDisappeared = diff.changes.disappeared.filter((e) => {
      const desc = e.description.toLowerCase();
      return (
        desc.includes('loading') ||
        desc.includes('spinner') ||
        desc.includes('skeleton') ||
        desc.includes('progress')
      );
    });
    if (loadingAppeared.length > 0 || loadingDisappeared.length > 0) {
      scores.loading +=
        0.5 + Math.min((loadingAppeared.length + loadingDisappeared.length) * 0.15, 0.4);
    }
    if (diff.probableTrigger === 'Loading state change') {
      scores.loading += 0.5;
    }

    // Find primary and secondary categories
    const sortedCategories = (Object.entries(scores) as [ChangeCategory, number][])
      .filter(([, score]) => score > 0)
      .sort(([, a], [, b]) => b - a);

    if (sortedCategories.length === 0) {
      if (!hasSignificantChanges(withoutUnobservable(diff), ELEMENTS_ONLY)) {
        // Every significant change is a `visible` one nothing measured.
        return { category: 'no-op', confidence: 0, secondaryCategories: [], diff };
      }
      // Something changed but doesn't match known patterns
      return {
        category: 'ui-state',
        confidence: 0.3,
        secondaryCategories: [],
        diff,
      };
    }

    const [primary, primaryScore] = sortedCategories[0];
    const secondaryCategories = sortedCategories
      .slice(1)
      .filter(([, score]) => score > 0.2)
      .map(([cat]) => cat);

    // Confidence is the primary score normalized (capped at 1.0)
    const confidence = Math.min(primaryScore, 1.0);

    return {
      category: primary,
      confidence,
      secondaryCategories,
      diff,
    };
  }

  /**
   * A budgeted summary ({@link summarizeDiff}) of the last diff the tracker
   * computed, read uncapped so its category is `categorizeLastDiff`'s.
   * `null` when no diff has been computed yet.
   */
  summarizeLastDiff(options: DiffSummaryOptions): string | null {
    return this.lastDiff ? this.summarizeDiff(this.lastDiff, options) : null;
  }

  /**
   * Categorize the last computed diff (convenience for the server handler).
   */
  categorizeLastDiff(): CategorizedDiff | null {
    if (!this.lastDiff) return null;
    // Categorized from every change, answered with the capped diff.
    return { ...this.categorizeChanges(this.lastDiff), diff: this.answer(this.lastDiff) };
  }

  // ==========================================================================
  // Feature: Budget-Aware Diff Summary
  // ==========================================================================

  /**
   * Generate a text summary of a diff that fits within a character budget.
   *
   * Prioritizes information by importance:
   * 1. Category header (if available)
   * 2. Page changes (URL/title)
   * 3. Appeared elements
   * 4. Disappeared elements
   * 5. Significant modifications
   * 6. Content changes (metrics, statuses, text)
   * 7. Minor modifications
   *
   * Each section is only included if there's remaining budget.
   */
  summarizeDiff(diff: SemanticDiff, options: DiffSummaryOptions): string {
    const { budget, includeIds = false, includeCategory = true } = options;
    const sections: string[] = [];
    let remaining = budget;

    const addSection = (text: string): boolean => {
      if (text.length + 1 > remaining) return false; // +1 for newline
      sections.push(text);
      remaining -= text.length + 1;
      return true;
    };

    const truncateText = (text: string, max: number): string => {
      if (text.length <= max) return text;
      return truncateCodePoints(text, max - 3) + '...';
    };

    // 1. Category header
    if (includeCategory) {
      const cat = this.categorizeChanges(diff);
      const header = `[${cat.category}] (${Math.round(cat.confidence * 100)}% confidence)`;
      addSection(header);
    }

    // 2. Page changes
    if (diff.pageChanges?.urlChanged) {
      addSection(`Page: navigated to ${diff.pageChanges.newUrl ?? 'new URL'}`);
    } else if (diff.pageChanges?.titleChanged) {
      addSection(`Page: title changed to "${diff.pageChanges.newTitle ?? ''}"`);
    }

    // 3. Appeared elements
    if (appearedCount(diff) > 0) {
      const count = appearedCount(diff);
      if (count <= 3 && remaining > 80) {
        const details = diff.changes.appeared
          .map((e) => {
            const id = includeIds ? ` [${e.elementId}]` : '';
            return `  + ${truncateText(e.description, 40)}${id}`;
          })
          .join('\n');
        addSection(`Appeared (${count}):\n${details}`);
      } else {
        const firstFew = diff.changes.appeared
          .slice(0, 2)
          .map((e) => e.description)
          .join(', ');
        addSection(`Appeared: ${count} elements (${truncateText(firstFew, 50)}...)`);
      }
    }

    // 4. Disappeared elements
    if (disappearedCount(diff) > 0) {
      const count = disappearedCount(diff);
      if (count <= 3 && remaining > 80) {
        const details = diff.changes.disappeared
          .map((e) => {
            const id = includeIds ? ` [${e.elementId}]` : '';
            return `  - ${truncateText(e.description, 40)}${id}`;
          })
          .join('\n');
        addSection(`Disappeared (${count}):\n${details}`);
      } else {
        addSection(`Disappeared: ${count} elements`);
      }
    }

    // 5. Significant modifications
    const significantMods = diff.changes.modified.filter((m) => m.significant);
    if (significantMods.length > 0 && remaining > 40) {
      const maxItems = Math.min(significantMods.length, 3);
      const details = significantMods
        .slice(0, maxItems)
        .map(
          (m) =>
            `  ~ ${m.description}: ${m.property} "${m.from}" -> "${m.to}"` +
            (m.unmeasured === undefined ? '' : ' (visibility unmeasured)')
        )
        .join('\n');
      const suffix =
        significantMods.length > maxItems
          ? `\n  ... +${significantMods.length - maxItems} more`
          : '';
      addSection(
        `Modified (${significantMods.length} significant):\n${truncateText(details + suffix, remaining - 30)}`
      );
    }

    // 6. Content changes
    if (diff.contentChanges && remaining > 30) {
      const { metricChanges, statusChanges, textChanges } = diff.contentChanges;

      if (metricChanges.length > 0) {
        const metricSummary = metricChanges
          .slice(0, 2)
          .map((m) => `${m.label}: ${m.oldValue} -> ${m.newValue}`)
          .join(', ');
        addSection(`Metrics: ${truncateText(metricSummary, remaining - 12)}`);
      }

      if (statusChanges.length > 0 && remaining > 20) {
        const statusSummary = statusChanges
          .slice(0, 2)
          .map((s) => `${s.label}: ${s.oldStatus} -> ${s.newStatus} (${s.direction})`)
          .join(', ');
        addSection(`Statuses: ${truncateText(statusSummary, remaining - 12)}`);
      }

      if (textChanges.length > 0 && remaining > 20) {
        addSection(`Text changes: ${textChanges.length}`);
      }
    }

    // 7. Minor modifications (only if plenty of budget left)
    const minorMods = diff.changes.modified.filter((m) => !m.significant);
    if (minorMods.length > 0 && remaining > 30) {
      addSection(`Minor changes: ${minorMods.length}`);
    }

    // A capped diff lists only its first modifications: say how many there were.
    const modifiedTotal = diff.modifiedTotal ?? diff.changes.modified.length;
    if (modifiedTotal > diff.changes.modified.length && remaining > 30) {
      addSection(
        `Modified in all: ${modifiedTotal} (first ${diff.changes.modified.length} listed)`
      );
    }

    if (sections.length === 0) {
      return 'No changes detected';
    }

    return sections.join('\n');
  }

  // ==========================================================================
  // Feature 4: Scoped Diffs
  // ==========================================================================

  /**
   * Compute a diff scoped to elements within a CSS selector container.
   *
   * When `resolveScope` is provided (browser environment), uses actual DOM containment
   * to determine which elements are inside the container. Falls back to string-based
   * matching on parentContext, ID prefix, and description.
   */
  computeScopedDiff(
    fromSnapshot: SemanticSnapshot,
    toSnapshot: SemanticSnapshot,
    scope: string
  ): SemanticDiff {
    return this.answer(this.scopedDiff(fromSnapshot, toSnapshot, scope));
  }

  /** The elements a scope holds; every element when there is no scope. */
  private elementsInScope(
    elements: SemanticSnapshot['elements'],
    scope: string | undefined
  ): SemanticSnapshot['elements'] {
    return scope ? this.scopeFilter(scope)(elements) : elements;
  }

  /** Resolve `scope` once, into a filter over snapshot elements. */
  private scopeFilter(
    scope: string
  ): (elements: SemanticSnapshot['elements']) => SemanticSnapshot['elements'] {
    // Try DOM containment first
    const domScopedIds = this.deps.resolveScope?.(scope) ?? null;
    if (domScopedIds) {
      // DOM containment: only include elements whose ID is in the resolved set
      return (elements) => elements.filter((el) => domScopedIds.has(el.id));
    }

    // Fallback: string-based matching
    const scopeLower = scope.toLowerCase();
    return (elements) =>
      elements.filter(
        (el) =>
          el.parentContext?.toLowerCase().includes(scopeLower) ||
          el.id.toLowerCase().startsWith(scopeLower) ||
          el.description.toLowerCase().includes(scopeLower)
      );
  }

  /** {@link computeScopedDiff} uncapped, for matching and categorizing. */
  private scopedDiff(
    fromSnapshot: SemanticSnapshot,
    toSnapshot: SemanticSnapshot,
    scope: string
  ): SemanticDiff {
    const inScope = this.scopeFilter(scope);

    const scopedFrom: SemanticSnapshot = {
      ...fromSnapshot,
      snapshotId: `${fromSnapshot.snapshotId}:scoped(${scope})`,
      elements: inScope(fromSnapshot.elements),
    };

    const scopedTo: SemanticSnapshot = {
      ...toSnapshot,
      snapshotId: `${toSnapshot.snapshotId}:scoped(${scope})`,
      elements: inScope(toSnapshot.elements),
    };

    return computeDiff(scopedFrom, scopedTo, this.matchingDiffConfig());
  }

  /**
   * Get a scoped diff from the current state vs. a named bookmark.
   */
  scopedDiffFromBookmark(bookmarkName: string, scope: string): SemanticDiff | null {
    const bookmark = getGlobalBookmarkStore().get(bookmarkName);
    if (!bookmark) return null;

    this.deps.refreshElements?.();
    const currentControl = this.deps.createControlSnapshot();
    const currentSnapshot = this.deps.snapshotManager.createSnapshot(currentControl);

    return this.computeScopedDiff(bookmark.snapshot, currentSnapshot, scope);
  }

  // ==========================================================================
  // Feature 5: Change Buffer
  // ==========================================================================

  /** Enable change buffering. Starts MutationObserver and subscribes to
   * console/network events. When running inside a Tauri webview and
   * `setTauriEventNames()` has been called, also subscribes to those Tauri
   * backend events. The returned promise resolves once Tauri-event
   * subscriptions are in place; all other subscriptions are synchronous. In
   * non-Tauri hosts the promise resolves immediately. */
  async enableBuffer(): Promise<void> {
    this.bufferEnabled = true;
    this.bufferEnabledAt = Date.now();

    // Start MutationObserver for raw DOM mutations
    if (
      typeof MutationObserver !== 'undefined' &&
      typeof document !== 'undefined' &&
      !this.mutationObserver
    ) {
      this.mutationObserver = new MutationObserver((records) => {
        // The debug inspector panel's own DOM (its root's `pointer-events`
        // toggle, its re-renders) is not a page change.
        for (const record of withoutInspectorPanelRecords(records)) {
          if (this.domMutationBuffer.length >= 500) {
            // Cap at 500: drop the oldest entry
            this.domMutationBuffer.shift();
          }
          const entry: DomMutationEntry = {
            type: record.type as DomMutationEntry['type'],
            target_selector: this.selectorFor(record.target),
            timestamp: Date.now(),
          };
          if (record.type === 'childList') {
            entry.added = record.addedNodes.length;
            entry.removed = record.removedNodes.length;
          } else if (record.type === 'attributes') {
            entry.attribute_name = record.attributeName ?? undefined;
          }
          this.domMutationBuffer.push(entry);
        }
      });
      try {
        this.mutationObserver.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
          attributeOldValue: false,
          characterDataOldValue: false,
        });
      } catch {
        // document.body may not be available (SSR / test env) — silently skip
        this.mutationObserver = null;
      }
    }

    // Subscribe to browser console/error events
    if (this.deps.subscribeBrowserEvents && !this.unsubscribeBrowserEvents) {
      const enabledAt = this.bufferEnabledAt;
      this.unsubscribeBrowserEvents = this.deps.subscribeBrowserEvents((event) => {
        if (event.timestamp < enabledAt) return;
        // Only capture console-level events (errors, warns, unhandled rejections)
        if (event.type !== 'console') return;
        if (this.consoleErrorBuffer.length >= 100) {
          this.consoleErrorBuffer.shift();
        }
        this.consoleErrorBuffer.push({
          level: (event.level ?? 'error') as ConsoleErrorEntry['level'],
          message: event.message ?? '',
          stack: event.stack,
          timestamp: event.timestamp,
        });
      });
    }

    // Subscribe to network events
    if (this.deps.subscribeNetworkEvents && !this.unsubscribeNetworkEvents) {
      const enabledAt = this.bufferEnabledAt;
      this.unsubscribeNetworkEvents = this.deps.subscribeNetworkEvents((event) => {
        // Only record when a request starts (to capture timestamp of start accurately)
        // We update/overwrite on completion to add status and duration.
        if (event.type === 'request-start') {
          if (event.entry.request.startedAt < enabledAt) return;
          if (this.networkRequestBuffer.length >= 200) {
            this.networkRequestBuffer.shift();
          }
          this.networkRequestBuffer.push({
            url: event.entry.request.url,
            method: event.entry.request.method,
            timestamp: event.entry.request.startedAt,
          });
        } else if (event.type === 'request-complete' || event.type === 'request-error') {
          if (event.entry.request.startedAt < enabledAt) return;
          // Update existing entry with status + duration, or append if not found
          const existing = this.networkRequestBuffer.find(
            (e) =>
              e.url === event.entry.request.url && e.timestamp === event.entry.request.startedAt
          );
          if (existing) {
            existing.status = event.entry.response?.statusCode;
            existing.duration_ms = event.entry.response?.durationMs;
          } else {
            // Request started before subscription began but finished after — append
            if (this.networkRequestBuffer.length >= 200) {
              this.networkRequestBuffer.shift();
            }
            this.networkRequestBuffer.push({
              url: event.entry.request.url,
              method: event.entry.request.method,
              status: event.entry.response?.statusCode,
              duration_ms: event.entry.response?.durationMs,
              timestamp: event.entry.request.startedAt,
            });
          }
        }
      });
    }

    // Subscribe to Tauri backend events (no-op outside a Tauri webview).
    await this.subscribeTauriEvents();
  }

  /** Disable change buffering. Stops MutationObserver and unsubscribes from services. */
  disableBuffer(): void {
    this.bufferEnabled = false;
    this._teardownExtendedObservers();
  }

  /**
   * Set the list of Tauri event names to capture in the change buffer.
   * Safe to call before or after `enableBuffer()`. When the buffer is
   * currently enabled, this unsubscribes from the previous names and
   * subscribes to the new ones (best-effort — returns a promise that
   * resolves once resubscription completes).
   */
  async setTauriEventNames(names: string[]): Promise<void> {
    // Clone so external mutations to the caller's array don't affect us.
    this.tauriEventNames = [...names];
    if (this.bufferEnabled) {
      this.unsubscribeTauriEvents();
      await this.subscribeTauriEvents();
    }
  }

  /**
   * Subscribe to Tauri backend events. No-op when not running inside a
   * Tauri webview (detected via `window.__TAURI_INTERNALS__`) or when the
   * event-name list is empty. Loads `@tauri-apps/api/event` via dynamic
   * import so the SDK stays usable in non-Tauri hosts without the optional
   * dependency installed.
   */
  private async subscribeTauriEvents(): Promise<void> {
    // Idempotent: if listeners are already registered (e.g., enableBuffer was
    // called twice without an intervening disableBuffer, or a concurrent
    // setTauriEventNames raced the first subscribe), bail out so we don't
    // accumulate duplicate subscriptions that fire each event multiple times.
    if (this.tauriEventUnlisteners.length > 0) return;
    // Guard: only run in a Tauri webview.
    if (
      typeof window === 'undefined' ||
      !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    ) {
      return;
    }
    if (this.tauriEventNames.length === 0) return;

    type ListenFn = (
      name: string,
      handler: (e: { event: string; payload: unknown }) => void
    ) => Promise<() => void>;

    // Prefer the globally exposed Tauri event API. When the Tauri frontend
    // runs with `withGlobalTauri: true` (the default for v2), the helpers are
    // published at `window.__TAURI__.event.listen`. This avoids the dynamic-
    // import path entirely, which otherwise fails in production bundles
    // where bare specifiers like `@tauri-apps/api/event` can't be resolved
    // at runtime by the browser (Vite's `@vite-ignore` opts out of bundling
    // and rewriting, so the specifier reaches the browser unchanged and
    // throws `Failed to resolve module specifier`).
    const globalTauri = (
      window as unknown as {
        __TAURI__?: { event?: { listen?: ListenFn } };
      }
    ).__TAURI__;
    let listen: ListenFn | undefined = globalTauri?.event?.listen;

    if (typeof listen !== 'function') {
      try {
        // Fallback: dynamic import of `@tauri-apps/api/event` for hosts
        // that don't expose the global (e.g. `withGlobalTauri: false`).
        // Kept out of the static dep tree via the helper below so vitest
        // can mock by specifier.
        const specifier = `@tauri-apps/api/event`;
        const mod = await loadTauriEventModule(specifier);
        const dynListen = (mod as { listen?: unknown }).listen;
        if (typeof dynListen === 'function') {
          listen = dynListen as ListenFn;
        }
      } catch (err) {
        console.warn('[ui-bridge] Tauri event subscription unavailable:', err);
        return;
      }
    }

    if (typeof listen !== 'function') {
      // Neither global nor dynamic-import path produced a usable listen fn.
      return;
    }

    for (const name of this.tauriEventNames) {
      try {
        const unlisten = await listen(name, (e) => {
          // Skip events when the buffer is disabled — handlers registered
          // mid-flight may fire after a concurrent disableBuffer cleared the
          // array, and the push would otherwise silently grow the buffer.
          if (!this.bufferEnabled) return;
          if (this.tauriEventBuffer.length >= this.tauriEventBufferCap) return;
          this.tauriEventBuffer.push({
            event: e.event,
            payload: e.payload,
            timestamp: Date.now(),
          });
        });
        // Race guard: if disableBuffer ran while we were awaiting listen(),
        // the unlisteners array was already cleared. Tear down this new
        // subscription immediately so it doesn't leak.
        if (!this.bufferEnabled) {
          try {
            unlisten();
          } catch {
            /* ignore */
          }
          // Don't keep subscribing — disableBuffer asked us to stop.
          return;
        }
        this.tauriEventUnlisteners.push(unlisten);
      } catch (err) {
        // One bad name shouldn't block the others.

        console.warn(`[ui-bridge] Failed to subscribe to Tauri event "${name}":`, err);
      }
    }
  }

  /** Invoke every stored unlisten function and clear the list. */
  private unsubscribeTauriEvents(): void {
    for (const unlisten of this.tauriEventUnlisteners) {
      try {
        unlisten();
      } catch {
        /* ignore */
      }
    }
    this.tauriEventUnlisteners = [];
  }

  /** Stop MutationObserver and unsubscribe from console/network services. */
  private _teardownExtendedObservers(): void {
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
    if (this.unsubscribeBrowserEvents) {
      try {
        this.unsubscribeBrowserEvents();
      } catch {
        /* ignore */
      }
      this.unsubscribeBrowserEvents = null;
    }
    if (this.unsubscribeNetworkEvents) {
      try {
        this.unsubscribeNetworkEvents();
      } catch {
        /* ignore */
      }
      this.unsubscribeNetworkEvents = null;
    }
    // Clear Tauri listeners and drop any queued events — buffer semantics
    // match the other sub-lists which are not preserved across disable.
    this.unsubscribeTauriEvents();
    this.tauriEventBuffer = [];
  }

  /** Whether the buffer is enabled */
  isBufferEnabled(): boolean {
    return this.bufferEnabled;
  }

  /** Get buffer size (registry-level changes only, for backward compat) */
  getBufferSize(): number {
    return this.changeBuffer.length;
  }

  /**
   * Drain all buffered changes and clear the four sub-lists.
   * Observers remain active if the buffer is still enabled (incremental semantics:
   * subsequent drains return only events since the previous drain).
   *
   * Route-change and registry-diff entries are returned in `changes`, interleaved by
   * `recordedAt`. Raw DOM mutations, console errors, and network requests are returned
   * in separate typed lists.
   */
  drainBuffer(): ChangeBufferDrainResult {
    // Each registry diff is answered capped at `diffConfig.maxModifications`,
    // with its totals; the buffer itself keeps the uncapped diffs.
    const changes = this.changeBuffer.map((entry) =>
      'diff' in entry ? { ...entry, diff: this.answer(entry.diff) } : entry
    );
    this.changeBuffer = [];
    // Defensive sort in case route-change events were pushed slightly out
    // of order (e.g. queued microtask ran after a synchronous DOM mutation
    // appended later).
    changes.sort((a, b) => a.recordedAt - b.recordedAt || a.sequence - b.sequence);

    // Drain extended sub-lists
    const dom = [...this.domMutationBuffer];
    this.domMutationBuffer = [];

    const console_errors = [...this.consoleErrorBuffer];
    this.consoleErrorBuffer = [];

    const network_requests = [...this.networkRequestBuffer];
    this.networkRequestBuffer = [];

    const tauri_events = [...this.tauriEventBuffer];
    this.tauriEventBuffer = [];

    return {
      changes,
      dom,
      console_errors,
      network_requests,
      tauri_events,
      count: changes.length,
      enabled_at: this.bufferEnabledAt,
      fromTimestamp: changes.length > 0 ? changes[0].recordedAt : 0,
      toTimestamp: changes.length > 0 ? changes[changes.length - 1].recordedAt : 0,
    };
  }

  /**
   * Return a shallow copy of the registry-level change buffer without
   * draining it. Safe to call repeatedly — does not advance the drain
   * cursor.
   *
   * Used by callers that filter by timestamp (`getChangesSince`) or by
   * element id (`getElementHistory`) and need to read the same window
   * across multiple calls. Compare with `drainBuffer()`, which is the
   * incremental "give me everything since last drain" reader and
   * clears the buffer.
   *
   * Only the registry-level `changeBuffer` (`BufferedChange |
   * BufferedRouteChange`) is exposed here. Sub-buffers (DOM mutations,
   * console errors, network requests, Tauri events) intentionally
   * remain drain-only — peek is for the change/route-change feed that
   * external HTTP endpoints filter against.
   *
   * Unlike `drainBuffer`, the diffs are the UNCAPPED ones the buffer keeps
   * (every appeared, disappeared and modified element), so a filter by
   * element id sees every change: cap what you answer with `capDiff`.
   * Their `summary` is `''` until `capDiff` writes it.
   */
  peekBuffer(): BufferEntry[] {
    return [...this.changeBuffer];
  }

  /**
   * Carry on the change buffer of the tracker this one replaces: its entries,
   * and its recording if it was. What the replaced tracker still has to record
   * is recorded here.
   */
  continueBufferOf(previous: ChangeTracker): void {
    previous.successor = this;
    this.changeBuffer = [...previous.changeBuffer, ...this.changeBuffer];
    this.bufferSequence = Math.max(this.bufferSequence, previous.bufferSequence);
    this.evictIfOverLimit();
    if (!previous.bufferEnabled) return;
    previous.disableBuffer();
    void this.enableBuffer();
  }

  /**
   * Derive a best-effort CSS selector string for a DOM node.
   * Used for DomMutationEntry.target_selector.
   */
  private selectorFor(node: Node): string {
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return node.nodeName.toLowerCase();
    }
    const el = node as Element;
    const parts: string[] = [el.tagName.toLowerCase()];
    if (el.id) {
      return `#${el.id}`;
    }
    const cls = classList(el).slice(0, 2).join('.');
    if (cls) parts.push(`.${cls}`);
    return parts.join('');
  }

  /**
   * Push a SPA route-change entry into the buffer (P1.3). Called by the
   * runner's `useChangeTrackingEvents` integration when the
   * NavigationTracker fires a `navigation:change` event.
   *
   * Always feeds the always-on `recentRouteChanges` ring buffer and fires
   * any `subscribeRouteChange` listeners, regardless of `bufferEnabled`, so
   * that `/ai/wait-for-route-change` can resolve without the change buffer
   * being explicitly enabled. The existing `changeBuffer` append remains
   * gated on `bufferEnabled` for backward compatibility with drain semantics.
   */
  pushRouteChange(from: string, to: string, at?: number): void {
    const recordedAt = at ?? Date.now();

    // Always-on tracking for wait-for-route-change race mitigation.
    this.recentRouteChanges.push({ from, to, at: recordedAt });
    if (this.recentRouteChanges.length > this.recentRouteChangesCap) {
      this.recentRouteChanges.splice(
        0,
        this.recentRouteChanges.length - this.recentRouteChangesCap
      );
    }
    // Fire listeners synchronously — subscribers are expected to be cheap.
    for (const listener of this.routeChangeListeners) {
      try {
        listener({ from, to, at: recordedAt });
      } catch {
        /* ignore listener errors — one bad subscriber shouldn't block others */
      }
    }

    if (!this.bufferEnabled) return;
    const entry: BufferedRouteChange = {
      type: 'route-change',
      from,
      to,
      at: recordedAt,
      recordedAt,
      sequence: this.bufferSequence++,
    };
    this.changeBuffer.push(entry);
    this.evictIfOverLimit();
  }

  /**
   * Subscribe to SPA route-change events.
   *
   * Fires synchronously from `pushRouteChange`, regardless of whether the
   * change buffer is enabled. Returns an unsubscribe function.
   */
  subscribeRouteChange(
    listener: (event: { from: string; to: string; at: number }) => void
  ): () => void {
    this.routeChangeListeners.add(listener);
    return () => {
      this.routeChangeListeners.delete(listener);
    };
  }

  /**
   * Return recent route-change events from the always-on ring buffer,
   * optionally filtered to entries recorded at or after `sinceMs`.
   *
   * Used by `/ai/wait-for-route-change` to resolve immediately when a
   * matching navigation occurred between the HTTP request arriving and the
   * listener being attached.
   */
  getRecentRouteChanges(sinceMs?: number): Array<{ from: string; to: string; at: number }> {
    if (sinceMs === undefined) return [...this.recentRouteChanges];
    return this.recentRouteChanges.filter((entry) => entry.at >= sinceMs);
  }

  /** Whether a diff this tracker computes now is recorded, here or in the tracker that replaced it. */
  private recordsChanges(): boolean {
    return this.successor ? this.successor.recordsChanges() : this.bufferEnabled;
  }

  /** Append a diff to the buffer */
  private appendToBuffer(diff: SemanticDiff, category: ChangeCategory): void {
    // An action can still be running when its tracker is replaced.
    if (this.successor) return this.successor.appendToBuffer(diff, category);
    if (!this.bufferEnabled) return;

    const entry: BufferedChange = {
      // Kept uncapped, so a reader filtering by element id sees every change;
      // `drainBuffer` caps each diff it answers.
      diff,
      category,
      recordedAt: Date.now(),
      sequence: this.bufferSequence++,
    };
    this.changeBuffer.push(entry);
    this.evictIfOverLimit();
  }

  /** Trim oldest entries when the buffer exceeds its configured size. */
  private evictIfOverLimit(): void {
    if (this.changeBuffer.length > this.config.maxBufferSize) {
      this.changeBuffer = this.changeBuffer.slice(
        this.changeBuffer.length - this.config.maxBufferSize
      );
    }
  }

  // ==========================================================================
  // Feature 6: Snapshot Bookmarks
  // ==========================================================================

  /**
   * Save a named snapshot of the current state.
   */
  saveBookmark(name: string): SnapshotBookmark {
    this.deps.refreshElements?.();
    const controlSnapshot = this.deps.createControlSnapshot();
    const snapshot = this.deps.snapshotManager.createSnapshot(controlSnapshot);

    const bookmark: SnapshotBookmark = {
      name,
      snapshot,
      savedAt: Date.now(),
    };

    // Persist via the shared bookmark store. Eviction policy lives in the
    // store so every code path benefits.
    getGlobalBookmarkStore().save(bookmark);
    return bookmark;
  }

  /**
   * Get a named bookmark.
   */
  getBookmark(name: string): SnapshotBookmark | null {
    return getGlobalBookmarkStore().get(name);
  }

  /**
   * Delete a named bookmark.
   */
  deleteBookmark(name: string): boolean {
    return getGlobalBookmarkStore().delete(name);
  }

  /**
   * List all bookmark names.
   */
  listBookmarks(): string[] {
    return getGlobalBookmarkStore().listNames();
  }

  /**
   * Compute a diff from a named bookmark to the current state.
   */
  diffFromBookmark(name: string): SemanticDiff | null {
    const diff = this.uncappedDiffFromBookmark(name);
    return diff ? this.answer(diff) : null;
  }

  /**
   * A budgeted summary ({@link summarizeDiff}) of the diff from a named
   * bookmark to the current state, read uncapped, so its category is the one
   * `categorizeLastDiff` answers next. `null` when no such bookmark exists.
   */
  summarizeDiffFromBookmark(name: string, options: DiffSummaryOptions): string | null {
    const diff = this.uncappedDiffFromBookmark(name);
    return diff ? this.summarizeDiff(diff, options) : null;
  }

  /** The diff from a named bookmark to the current state, uncapped; it becomes the last diff. */
  private uncappedDiffFromBookmark(name: string): SemanticDiff | null {
    const bookmark = getGlobalBookmarkStore().get(name);
    if (!bookmark) return null;

    this.deps.refreshElements?.();
    const currentControl = this.deps.createControlSnapshot();
    const currentSnapshot = this.deps.snapshotManager.createSnapshot(currentControl);

    const diff = computeDiff(bookmark.snapshot, currentSnapshot, this.matchingDiffConfig());
    this.lastDiff = diff;
    return diff;
  }
}

// ============================================================================
// Structured Change Analysis (List/Table-Aware Diffing)
// ============================================================================

/**
 * Analyze structural changes between two snapshots at the table/list level.
 *
 * Detects tables and lists in both snapshots using spatial layout analysis,
 * then compares them to identify added/removed/modified rows or items.
 */
export function analyzeStructuredChanges(
  before: SemanticSnapshot,
  after: SemanticSnapshot
): StructuredChangeAnalysis {
  const tableChanges: TableChangeAnalysis[] = [];
  const listChanges: ListChangeAnalysis[] = [];

  // Detect tables in before/after
  const beforeTable = detectTable(before.elements);
  const afterTable = detectTable(after.elements);

  if (beforeTable || afterTable) {
    const analysis = diffTables(beforeTable, afterTable);
    if (analysis) {
      tableChanges.push(analysis);
    }
  }

  // Detect lists in before/after
  const beforeList = detectList(before.elements);
  const afterList = detectList(after.elements);

  if (beforeList || afterList) {
    const analysis = diffLists(beforeList, afterList);
    if (analysis) {
      listChanges.push(analysis);
    }
  }

  return {
    tableChanges,
    listChanges,
    hasStructuredData: tableChanges.length > 0 || listChanges.length > 0,
  };
}

/**
 * Diff two detected tables at the row level.
 */
function diffTables(
  before: ReturnType<typeof detectTable>,
  after: ReturnType<typeof detectTable>
): TableChangeAnalysis | null {
  // Table appeared
  if (!before && after) {
    return {
      label: after.label,
      columns: after.columns.map((c) => c.header),
      addedRows: after.rows,
      removedRows: [],
      modifiedRows: [],
      summary: `Table "${after.label}" appeared with ${after.rows.length} rows`,
    };
  }

  // Table disappeared
  if (before && !after) {
    return {
      label: before.label,
      columns: before.columns.map((c) => c.header),
      addedRows: [],
      removedRows: before.rows,
      modifiedRows: [],
      summary: `Table "${before.label}" disappeared (had ${before.rows.length} rows)`,
    };
  }

  // Both exist — compare rows
  if (before && after) {
    const columns = after.columns.map((c) => c.header);
    const addedRows: string[][] = [];
    const removedRows: string[][] = [];
    const modifiedRows: TableChangeAnalysis['modifiedRows'] = [];

    // Build row keys (first column as identifier, or full row stringified)
    const keyFn = (row: string[]): string => row[0] ?? row.join('|');

    const beforeRowMap = new Map<string, { row: string[]; index: number }>();
    for (let i = 0; i < before.rows.length; i++) {
      beforeRowMap.set(keyFn(before.rows[i]), { row: before.rows[i], index: i });
    }

    const afterRowMap = new Map<string, { row: string[]; index: number }>();
    for (let i = 0; i < after.rows.length; i++) {
      afterRowMap.set(keyFn(after.rows[i]), { row: after.rows[i], index: i });
    }

    // Find added rows
    for (const [key, { row }] of afterRowMap) {
      if (!beforeRowMap.has(key)) {
        addedRows.push(row);
      }
    }

    // Find removed rows
    for (const [key, { row }] of beforeRowMap) {
      if (!afterRowMap.has(key)) {
        removedRows.push(row);
      }
    }

    // Find modified rows (same key, different cell values)
    for (const [key, afterEntry] of afterRowMap) {
      const beforeEntry = beforeRowMap.get(key);
      if (beforeEntry) {
        const changes: { column: string; from: string; to: string }[] = [];
        const maxCols = Math.max(beforeEntry.row.length, afterEntry.row.length);
        for (let c = 0; c < maxCols; c++) {
          const fromVal = beforeEntry.row[c] ?? '';
          const toVal = afterEntry.row[c] ?? '';
          if (fromVal !== toVal) {
            changes.push({
              column: columns[c] ?? `col_${c}`,
              from: fromVal,
              to: toVal,
            });
          }
        }
        if (changes.length > 0) {
          modifiedRows.push({ rowIndex: afterEntry.index, changes });
        }
      }
    }

    if (addedRows.length === 0 && removedRows.length === 0 && modifiedRows.length === 0) {
      return null; // No table-level changes
    }

    const parts: string[] = [];
    if (addedRows.length > 0) parts.push(`${addedRows.length} rows added`);
    if (removedRows.length > 0) parts.push(`${removedRows.length} rows removed`);
    if (modifiedRows.length > 0) parts.push(`${modifiedRows.length} rows modified`);

    return {
      label: after.label,
      columns,
      addedRows,
      removedRows,
      modifiedRows,
      summary: `Table "${after.label}": ${parts.join(', ')}`,
    };
  }

  return null;
}

/**
 * Diff two detected lists at the item level.
 */
function diffLists(
  before: ReturnType<typeof detectList>,
  after: ReturnType<typeof detectList>
): ListChangeAnalysis | null {
  // List appeared
  if (!before && after) {
    return {
      label: after.label,
      addedItems: after.items,
      removedItems: [],
      summary: `List appeared with ${after.items.length} items`,
    };
  }

  // List disappeared
  if (before && !after) {
    return {
      label: before.label,
      addedItems: [],
      removedItems: before.items,
      summary: `List disappeared (had ${before.items.length} items)`,
    };
  }

  // Both exist — compare items
  if (before && after) {
    const itemKey = (item: Record<string, string>): string => Object.values(item).join('|');

    const beforeKeys = new Set(before.items.map(itemKey));
    const afterKeys = new Set(after.items.map(itemKey));

    const addedItems = after.items.filter((item) => !beforeKeys.has(itemKey(item)));
    const removedItems = before.items.filter((item) => !afterKeys.has(itemKey(item)));

    if (addedItems.length === 0 && removedItems.length === 0) {
      return null;
    }

    const parts: string[] = [];
    if (addedItems.length > 0) parts.push(`${addedItems.length} items added`);
    if (removedItems.length > 0) parts.push(`${removedItems.length} items removed`);

    return {
      label: after.label,
      addedItems,
      removedItems,
      summary: `List: ${parts.join(', ')}`,
    };
  }

  return null;
}

// ============================================================================
// aiExecute + withDiff
// ============================================================================

/**
 * Merge an NL-driven {@link ActionDiffResult} into the NL action's own
 * response — the one shape `aiExecute` with `withDiff: true` answers on every
 * transport. `success` is the tracker's strict `actionSuccess`; a failed action
 * always carries an `error` (the action's own, or a stated fallback), so the
 * caller can lift it to an outer failure.
 */
export function mergeNLActionWithDiff(result: ActionDiffResult): NLActionWithDiffResponse {
  const nl =
    result.actionResult !== null &&
    typeof result.actionResult === 'object' &&
    !Array.isArray(result.actionResult)
      ? (result.actionResult as NLActionResponse)
      : ({} as NLActionResponse);
  const error =
    result.actionSuccess || (typeof nl.error === 'string' && nl.error.length > 0)
      ? nl.error
      : 'The action did not report success and supplied no error message.';
  return {
    ...nl,
    success: result.actionSuccess,
    ...(error !== undefined ? { error } : {}),
    actionSuccess: result.actionSuccess,
    diff: result.diff,
    categorized: result.categorized,
    budgetSummary: result.budgetSummary,
    structuredChanges: result.structuredChanges,
    settleTimedOut: result.settleTimedOut,
    settleMeasured: result.settleMeasured,
    timeline: result.timeline,
  };
}

// ============================================================================
// Factory
// ============================================================================

export function createChangeTracker(
  deps: ChangeTrackerDeps,
  config?: Partial<ChangeTrackerConfig>
): ChangeTracker {
  return new ChangeTracker(deps, config);
}

// ============================================================================
// Helpers
// ============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Dynamic-import wrapper for `@tauri-apps/api/event`.
 *
 * The specifier is passed in as a variable so neither Vite (vitest) nor tsup
 * tries to resolve the module at transform/build time. This is load-bearing:
 * the SDK is published without `@tauri-apps/api` as a hard dependency, so the
 * module may not exist in the consumer's or test runner's node_modules, and a
 * static import would hard-fail at import-analysis. At runtime in a Tauri
 * webview the module is always present. Vitest's `vi.mock()` still matches
 * by module name and intercepts the dynamic import.
 *
 * Magic comments below silence each bundler's import analyzer:
 * - `@vite-ignore` keeps Vite (and vitest) quiet for consumers that bundle
 *   the SDK through Vite.
 * - `turbopackIgnore: true` does the same for Next.js Turbopack consumers
 *   (Next 15+; required by `examples/nextjs-app` on Next 16).
 * - `webpackIgnore: true` does the same for webpack-based consumers
 *   (Next.js default bundler, CRA, etc.) — silences the
 *   "Critical dependency: the request of a dependency is an expression"
 *   warning that fires on a variable-specifier dynamic import.
 */
async function loadTauriEventModule(specifier: string): Promise<unknown> {
  return import(/* @vite-ignore */ /* turbopackIgnore: true */ /* webpackIgnore: true */ specifier);
}

/** `diff` without the `visible` changes that have an unmeasured side. */
function withoutUnobservable(diff: SemanticDiff): SemanticDiff {
  const modified = diff.changes.modified.filter((m) => m.unmeasured === undefined);
  return { ...diff, changes: { ...diff.changes, modified } };
}

/**
 * Each element's last measured `visible`: this tick's where it measured one,
 * else the one carried in `previous`. An element that left the page is dropped.
 */
function measuredVisibility(
  elements: SemanticSnapshot['elements'],
  previous: ReadonlyMap<string, boolean>
): Map<string, boolean> {
  const measured = new Map<string, boolean>();
  for (const { id, state } of elements) {
    const visible = isVisibilityUnmeasured(state) ? previous.get(id) : state.visible;
    if (visible !== undefined) measured.set(id, visible);
  }
  return measured;
}
