/**
 * Element and Component Registry
 *
 * Central registry for all UI elements and components registered with UI Bridge.
 * Provides methods for registration, lookup, and lifecycle management.
 */

import type {
  RegisteredElement,
  RegisteredComponent,
  Workflow,
  ElementState,
  GeometryPointerTarget,
  GeometryPointerVerb,
  GeometryReading,
  ElementType,
  StandardAction,
  CustomAction,
  BridgeEvent,
  BridgeEventType,
  BridgeEventListener,
  BridgeSnapshot,
  UIState,
  UIStateGroup,
  UITransition,
  PathResult,
  TransitionResult,
  NavigationResult,
  StateSnapshot,
  ComponentStateResponse,
  StateGetter,
  ContentMetadata,
  MediaObservation,
  MediaType,
  ElementLogLevel,
  ElementHistoryOptions,
  ElementLogEntry,
  SnapshotEnrichers,
  SnapshotEnricher,
  PointResolver,
  IREffect,
} from './types';
import type { EffectSignature } from '../control/effect-types';
import type { SemanticContribution, SemanticContributor } from '../ai/types';
import { readContribution } from '../ai/semantic-contribution-shape';
import type { SnapshotModalContext } from '../modal/types';
import type { ElementEventLog } from '../debug/element-event-log';
import type {
  IdleSignal,
  IdleSignalRegistryEvent,
  IdleSignalRegistryListener,
} from '../idle/signal';
import { createElementIdentifier } from './element-identifier';
import { computeElementFingerprint } from './element-fingerprint';
// The ONE `ElementState` reader. It lived here until plan
// `2026-11-08-ui-bridge-element-state-has-two-readers-and-no-aria-busy` moved
// it into its own module (moved there, then extended with the §4.6 scrubs and
// `ariaBusy`) so every DOM-reading builder can delegate to it rather than keep
// a private copy.
import { getElementState, readIdentityState } from './element-state';
import { inferActions, inferElementType, mediaElementKind } from './element-kind';
import type { SnapshotIdentity } from './snapshot-signature';
import { verdictOf, scrubContentByVerdict, scrubMediaMetadata } from './redaction';
// Re-export the sentinel so the historical `from './core/registry'` import
// path keeps resolving; the definition itself lives in the leaf `redaction`
// module (this file imports it above for its own internal scrubbing).
export { REDACTED_VALUE } from './redaction';
import type { SearchCriteria, SearchResult } from '../ai/types';
import {
  GEOMETRY_POINTER_VERBS,
  geometryIdentifier,
  isGeometryElement,
  readGeometry,
} from './geometry-element';
import { geometryStateWithOverlay } from './registry-serialize';
// The serializers moved to `./registry-serialize`; re-exported so the
// historical `from './core/registry'` import path keeps resolving.
export {
  measureFreshBbox,
  serializeRegisteredElement,
  serializeRegisteredComponent,
  captureDocumentVisibility,
} from './registry-serialize';
import { searchElements, findByText, findByAccessibleName } from './registry-search';
import { UIStateGraph } from './registry-ui-states';
import {
  createRegistrySnapshotHost,
  createSnapshot,
  mintSnapshotIdentity,
  type WithIdentityState,
  createSnapshotAsync,
  computeLiveMountFold,
  currentRoute,
  runSnapshotEnrichers,
  type RegistrySnapshotHost,
  type SnapshotBuildOptions,
} from './registry-snapshot';

/**
 * The attribute that opts an element (and its subtree) out of the
 * relay's snapshot. Used by §4.5's "AI in control" banner to make
 * itself unsnapshot-able / unclickable through the bridge.
 *
 * Cross-link: plans/2026-05-28-production-safe-ui-bridge-design.md §4.5.
 */
const BRIDGE_INVISIBLE_ATTR = 'data-bridge-invisible';

/**
 * Default window label. Single-window hosts (web, mobile, the runner's
 * main window) and any caller that omits `windowLabel` register under this
 * bucket, so every merged accessor returns the exact pre-window-aware
 * result. See plan `2026-06-03-runner-popout-terminal-windows.md` Phase 0.
 * An element action's `windowLabel` of this value, like an empty one, asks
 * for no particular window, as the runner reads it
 * (`control/request-field-handling.ts`).
 */
export const DEFAULT_WINDOW_LABEL = 'main';

/**
 * Walk from `el` up until we find `data-bridge-invisible="true"`. Returns
 * true when present. Auto-register checks this BEFORE registering an
 * element — invisible elements never enter the registry, so they don't
 * appear in snapshots and the bridge cannot drive them by id.
 */
export function isBridgeInvisible(el: HTMLElement | SVGElement): boolean {
  let cursor: HTMLElement | SVGElement | null = el;
  while (cursor !== null) {
    if (cursor.getAttribute(BRIDGE_INVISIBLE_ATTR) === 'true') return true;
    cursor = cursor.parentElement;
  }
  return false;
}

/**
 * Registry options
 */
/**
 * Duration (ms) to keep recently-unmounted element refs for fingerprint-based
 * ID preservation across React re-renders. Tunable per-registry via
 * `RegistryOptions.remountCacheWindowMs`.
 */
export const DEFAULT_REMOUNT_CACHE_WINDOW_MS = 2000;

/**
 * Hidden (non-enumerable) property holding a registered element's label
 * re-derivation closure. See `registerElement({ labelSource })` and
 * {@link UIBridgeRegistry.refreshScrapedText}.
 */
const LABEL_SOURCE_KEY = '__labelSource';

/**
 * Hidden (non-enumerable) property holding a registered element's `content`
 * re-derivation closure. `content` is frozen at registration by the IDENTICAL
 * mechanism `label` was — see `registerContentElement({ contentSource })` and
 * {@link UIBridgeRegistry.refreshScrapedText}.
 */
const CONTENT_SOURCE_KEY = '__contentSource';

/** A registry entry that may carry the hidden re-derivation closures. */
type WithScrapedTextSources = RegisteredElement & {
  __labelSource?: () => string | undefined;
  __contentSource?: () => string | undefined;
};

export interface RegistryOptions {
  /** Enable verbose logging */
  verbose?: boolean;
  /** Callback when an event occurs */
  onEvent?: BridgeEventListener;
  /** Element event log for per-element observability */
  elementEventLog?: ElementEventLog;
  /** Preserve element IDs across React remounts by fingerprint matching (default: false) */
  preserveIdAcrossRemount?: boolean;
  /** How long (ms) to keep recently-unmounted refs for remount matching (default: 2000) */
  remountCacheWindowMs?: number;
}

/**
 * UI Bridge Registry
 *
 * Central registry for managing elements, components, and workflows.
 */
export interface RegistrySnapshot {
  elements: RegisteredElement[];
  components: RegisteredComponent[];
  workflows: Workflow[];
  version: number;
}

export class UIBridgeRegistry {
  /**
   * Stable per-instance tag assigned at construction time. Used by
   * UI_BRIDGE_DEBUG_FIND diagnostics to detect duplicate registry instances
   * across the React-context path (`bridge.registry`) and the module-level
   * singleton path (`getGlobalRegistry()`). The runner has historically
   * shown a 193-vs-118 element divergence between the two paths; the tag
   * lets a single diagnostic run answer "is this the same registry or two
   * different ones?" empirically without re-deploying instrumentation.
   *
   * Six chars of base-36 entropy — collision-safe within a single page
   * lifetime (~2 billion possible values, dozens of registries at most).
   * Public so external diagnostic tools can read it via reflection without
   * needing a getter call.
   */
  public readonly __instanceTag: string;

  /** The default window label ({@link DEFAULT_WINDOW_LABEL}). */
  private static readonly DEFAULT_WINDOW_LABEL = DEFAULT_WINDOW_LABEL;

  // Element store partitioned by window label: windowLabel -> (id -> element).
  // A single-window host only ever populates the `"main"` bucket, so the
  // merged accessors below (allElements / elementCount / findElement) behave
  // byte-identically to the old flat `Map<id, element>`. Two windows can
  // register the SAME id without collision because each has its own inner Map.
  private elementsByWindow = new Map<string, Map<string, RegisteredElement>>();
  private components = new Map<string, RegisteredComponent>();
  private workflows = new Map<string, Workflow>();
  private eventListeners = new Map<BridgeEventType, Set<BridgeEventListener>>();
  private options: RegistryOptions;

  // State management — the states, groups, transitions and activations.
  private readonly uiStates = new UIStateGraph((type, data) => this.emit(type, data));

  // Recently removed elements for remount ID preservation
  private recentlyRemoved = new Map<
    string,
    { id: string; fingerprint: string; removedAt: number }
  >();

  // ── F3: Snapshot registration metadata ────────────────────────────────────
  // Sticky latch: flips true the first time any element registers and stays
  // true for the rest of this registry instance's lifetime, including across
  // unregister cycles. Lets snapshot consumers distinguish "bridge has never
  // seen a registration" (no SDK coverage on this page) from "registrations
  // happened but are all unmounted now". Never reset except on `clear()`.
  private everHadRegistrationsFlag = false;

  // Content elements a registration cap refused, keyed by the source that
  // refused them (the injected seeder, each `useAutoRegister`). Each source
  // reports its whole refused set, so a re-seed pass replaces its own set instead
  // of adding to it. `null` is a source that has begun but not yet measured: the
  // count is UNKNOWN while any source is pending. Elements, not numbers, so the
  // count is the UNION across sources less the elements some source has since
  // given a row — two sources over one page cannot double-count. Served as
  // `registration.contentDropped`; only the size leaves the registry.
  private contentDroppedBySource = new Map<string, ReadonlySet<HTMLElement | SVGElement> | null>();

  // ── Snapshot identity ─────────────────────────────────────────────────────
  // The identity of the most recent snapshot this registry stamped. Set by
  // `stampSnapshotIdentity` — the ONE funnel every snapshot-shaped payload
  // passes through — and read by the action path to answer "has a newer
  // snapshot superseded the one this caller cited?".
  //
  // `null` until the first snapshot is stamped, and that is a meaningful
  // value: it means "this registry has never been snapshotted", which is
  // UNKNOWN, not "nothing has changed". The action path must never read a
  // null here as freshness.
  private lastSnapshotIdentity: SnapshotIdentity | null = null;

  // Per-window, per-route element-id sets: windowLabel -> route -> Set<id>.
  // Single source of truth for BOTH the merged `byRoute` view (union across
  // windows — unchanged top-level semantics) AND the per-window
  // `byRoutePerWindow` view. Within a window `count === ids.size` always
  // holds. Elements registered without a route (non-DOM environment) are
  // tracked under the empty-string key `""`, which serialization filters out.
  // Drop-on-empty semantics keep a route/window with no live elements from
  // lingering. Replaces the pre-window-aware flat `routeCounts`/`routeIds`.
  private routeIdsByWindow = new Map<string, Map<string, Set<string>>>();

  // External store pattern for useSyncExternalStore
  private storeVersion = 0;
  private storeListeners = new Set<() => void>();
  private cachedSnapshot: RegistrySnapshot | null = null;
  private notifyScheduled = false;

  // ── Snapshot enricher slots ───────────────────────────────────────────────
  // Canonical enrichers wire the seven first-party trackers (navigation, modal,
  // toast, relationships, drag-drop, undo, shortcuts) into createSnapshot{,Async}
  // so any caller of those methods gets enriched output without manual glue.
  // `snapshotExtras` is the open-ended escape hatch for ad-hoc trackers (e.g.
  // a runner sidebar tab map) that aren't worth promoting into the canonical
  // set yet.
  private enrichers: SnapshotEnrichers = {};
  private snapshotExtras = new Map<string, SnapshotEnricher>();
  // What `./registry-snapshot` reads beyond the public API.
  private readonly snapshotHost: RegistrySnapshotHost = createRegistrySnapshotHost(this, {
    enrichers: () => this.enrichers,
    snapshotExtras: () => this.snapshotExtras,
    verbose: () => this.options.verbose,
    elementCount: () => this.elementCount(),
    hasNonDefaultWindow: () => this.hasNonDefaultWindow(),
    recordSnapshotIdentity: (identity) => {
      this.lastSnapshotIdentity = identity;
    },
  });

  // ── Semantic contributors ─────────────────────────────────────────────────
  // What a producer the element list cannot describe (a 3D scene, say) adds to
  // the SEMANTIC snapshot (`GET /ai/snapshot`) and its diff (`GET /ai/diff`),
  // keyed by name. Read by the semantic snapshot managers, never by
  // `createSnapshot`. Like the idle signals, NOT reset by `clear()`.
  private semanticContributors = new Map<string, SemanticContributor>();

  // ── Discovery rescanners ──────────────────────────────────────────────────
  // Installed by discovery (`useAutoRegister`) and run by
  // `requestDiscoveryRescan`. One wrapper object per install, so the same
  // function installed twice is two installs with two uninstalls. Owned by this
  // instance, so two registries on one page cannot trigger each other's
  // discovery, and deliberately NOT reset by `clear()`.
  private discoveryRescanners = new Set<{ run: () => void }>();

  // ── Registered idle signals ───────────────────────────────────────────────
  // Signals a producer (a 3D scene, say) contributes to every idle detector
  // built over this registry, before or after the registration
  // (`CompositeIdleDetector.attachRegistrySignals`). Keyed by name, as a
  // detector keys its signals. Like the rescanners, NOT reset by `clear()`:
  // the producer that registered one owns its life.
  private idleSignals = new Map<string, IdleSignal>();
  private idleSignalListeners = new Set<IdleSignalRegistryListener>();

  // ── Point resolvers ───────────────────────────────────────────────────────
  // What a producer that draws its own entities (a 3D scene, say) answers for
  // "which of my geometry rows is drawn at this client point", keyed by the
  // host node the entities are drawn in. The interaction recorder asks it for
  // a click inside the host (`recording/pointer-attribution.ts`). One wrapper
  // per registration, so a later registration on the same host wins and each
  // disposer removes only its own. Like the idle signals, NOT reset by
  // `clear()`: the producer that registered one owns its life.
  private pointResolvers: Array<{ host: HTMLElement; resolve: PointResolver }> = [];

  constructor(options: RegistryOptions = {}) {
    this.options = options;
    this.__instanceTag = Math.random().toString(36).slice(2, 8);
  }

  /**
   * Public accessor for the instance tag — equivalent to reading
   * `__instanceTag` directly, but kept as a method so external diagnostic
   * code (which sees the type from `dist/`) can call it without TypeScript
   * complaining about touching internal fields.
   */
  getInstanceTag(): string {
    return this.__instanceTag;
  }

  // ============================================================================
  // Discovery rescan
  // ============================================================================

  /**
   * Install a discovery rescanner: a callback that registers, synchronously,
   * every element its discovery would admit right now. Returns its uninstall,
   * which is idempotent. Several can be installed (one per `useAutoRegister`
   * root), and they survive {@link clear}, which runs on a route change and on
   * auth while the discovery that installed them stays mounted.
   */
  addDiscoveryRescanner(fn: () => void): () => void {
    const entry = { run: fn };
    this.discoveryRescanners.add(entry);
    return () => {
      this.discoveryRescanners.delete(entry);
    };
  }

  /**
   * Run every installed discovery rescanner, synchronously, and resolve in a
   * microtask with how many ran. A forced hover calls this so a control that
   * its CSS revealed, and that discovery therefore never saw, is registered
   * and can be reported and clicked.
   *
   * There is deliberately no animation-frame wait: `requestAnimationFrame` is
   * paused in an occluded window, and the registrations are synchronous, so a
   * caller that awaits this reads them at once. With none installed it
   * resolves `{ rescanners: 0 }`, which the caller must read as "no discovery
   * ran", not as "nothing to register". A rescanner that throws does not stop
   * the others; the promise then rejects with the first error.
   */
  requestDiscoveryRescan(): Promise<{ rescanners: number }> {
    const installed = Array.from(this.discoveryRescanners);
    let firstError: { error: unknown } | null = null;
    for (const entry of installed) {
      try {
        entry.run();
      } catch (error) {
        firstError ??= { error };
      }
    }
    if (firstError) return Promise.reject(firstError.error);
    return Promise.resolve({ rescanners: installed.length });
  }

  // ============================================================================
  // Snapshot Enricher Slots
  // ============================================================================

  /**
   * Register/replace canonical enrichers (navigation/modal/toast/relationships/
   * drag-drop/undo/shortcuts). HMR-safe — calling with a partial set merges into
   * existing slots instead of clobbering them, so a remount that re-runs init
   * for one tracker doesn't drop the others.
   */
  setEnrichers(e: Partial<SnapshotEnrichers>): void {
    this.enrichers = { ...this.enrichers, ...e };
  }

  /**
   * The tracked modal stack right now, or `undefined` when no `modalDetector`
   * enricher is registered.
   *
   * Same source as `snapshot.modalStack`, reachable without minting a whole
   * snapshot — `/control/visibility` needs the modal set to classify
   * occluders, and building the full element array to get it would be pure
   * waste.
   *
   * `undefined` also covers a detector that threw, matching `runEnrichers`:
   * a misbehaving tracker degrades the field, never the caller. It means
   * "nobody is watching for modals", NOT "no modals are open" — callers must
   * keep those apart.
   */
  getModalContext(): SnapshotModalContext | undefined {
    if (!this.enrichers.modalDetector) return undefined;
    try {
      return this.enrichers.modalDetector.getSnapshotModalContext();
    } catch (error) {
      if (this.options.verbose) {
        console.warn(`[ui-bridge] modalStack enricher threw:`, error);
      }
      return undefined;
    }
  }

  /**
   * Register a custom snapshot enricher. The returned object will be
   * `Object.assign`ed onto the snapshot, so use unique top-level keys to avoid
   * clobbering canonical fields. Returns a disposer.
   */
  registerSnapshotEnricher(name: string, fn: SnapshotEnricher): () => void {
    this.snapshotExtras.set(name, fn);
    return () => this.unregisterSnapshotEnricher(name);
  }

  /** Remove a custom snapshot enricher by name */
  unregisterSnapshotEnricher(name: string): void {
    this.snapshotExtras.delete(name);
  }

  // ============================================================================
  // Semantic contributors
  // ============================================================================

  /**
   * Contribute to every semantic snapshot built over this registry
   * (`GET /ai/snapshot`, and the snapshots `GET /ai/diff` compares): each one
   * carries a copy of `fn()`'s answer under `contributions[name]` (its
   * `summary`, `digest` and `facts`; an answer that is not a contribution is
   * left out whole, as `getSemanticContributions` says), and the diff reports
   * `contributionChanges` when its `digest` changes. Returns the
   * unregistration, which removes only this registration: a later
   * registration under the same name, which replaced this one, stays.
   *
   * The contributor owns its content's redaction: core redacts nothing it
   * answers.
   */
  registerSemanticContributor(name: string, fn: SemanticContributor): () => void {
    this.semanticContributors.set(name, fn);
    return () => {
      if (this.semanticContributors.get(name) === fn) this.semanticContributors.delete(name);
    };
  }

  /**
   * Every registered contributor's answer now, keyed by name, or `undefined`
   * when none answered. A contributor that throws, or answers something that
   * is not a contribution, is left out: a misbehaving contributor degrades its
   * own key, never the snapshot. Not a contribution (`readContribution` names
   * the defect): anything but an object whose `summary` and `digest` are
   * strings and whose `facts` is a plain object holding only scalar facts (a
   * string, a finite number, a boolean or `null`). One malformed fact leaves
   * the whole answer out, as a throw does, since its digest covers the state
   * that fact shows. What is served is a copy of the answer's `summary`,
   * `digest` and `facts` made by the one read that checked it, so neither a
   * getter that answers differently on a later read nor a contributor that
   * edits the object it answered changes a snapshot already taken; a `-0` fact
   * is served as `0`, the number JSON carries. With `verbose` on, the warning
   * names the defect that read found. An answer that throws while it is read
   * (a getter or a Proxy trap that throws, or a revoked Proxy of anything but a
   * function as the answer or as `facts`) is left out, and warned about, as a
   * contributor that threw.
   */
  getSemanticContributions(): Record<string, SemanticContribution> | undefined {
    const served: Array<[string, SemanticContribution]> = [];
    for (const [name, fn] of this.semanticContributors) {
      try {
        const c = fn();
        if (c === null || c === undefined) continue;
        const read = readContribution(c);
        if ('contribution' in read) {
          served.push([name, read.contribution]);
        } else if (this.options.verbose) {
          console.warn(
            `[ui-bridge] semantic contributor "${name}" answered a malformed contribution:`,
            read.defect
          );
        }
      } catch (error) {
        if (this.options.verbose) {
          console.warn(`[ui-bridge] semantic contributor "${name}" threw:`, error);
        }
      }
    }
    // `Object.fromEntries` defines each name as an own data property, so a
    // contributor registered as `__proto__` is served under its own name.
    return served.length > 0 ? Object.fromEntries(served) : undefined;
  }

  // ============================================================================
  // Registered idle signals
  // ============================================================================

  /**
   * Contribute `signal` to every idle detector built over this registry, now
   * or later: each detector that called `attachRegistrySignals` adds its own
   * view of it, so `GET /control/idle-status` lists it and an action's
   * `waitAfter` waits on it. Returns the unregistration, which is idempotent
   * and removes the signal from every such detector.
   *
   * The registrant owns the signal's life: no detector installs or destroys
   * it, so it is the registrant's to dispose of after unregistering. Throws
   * when a signal (this one included) is already registered under the same
   * name: one registration, one unregistration.
   */
  registerIdleSignal(signal: IdleSignal): () => void {
    if (this.idleSignals.has(signal.name)) {
      throw new Error(`An idle signal named "${signal.name}" is already registered`);
    }
    this.idleSignals.set(signal.name, signal);
    this.notifyIdleSignalListeners({ type: 'registered', signal });
    let registered = true;
    return () => {
      if (!registered) return;
      registered = false;
      if (this.idleSignals.get(signal.name) !== signal) return;
      this.idleSignals.delete(signal.name);
      this.notifyIdleSignalListeners({ type: 'unregistered', signal });
    };
  }

  // ============================================================================
  // Point resolvers
  // ============================================================================

  /**
   * Answer, for a pointer event inside `host`, which geometry row is drawn at
   * the event's client point: `resolve(clientX, clientY)` returns that row's
   * id, or `null` for "no entity here". The row must be drawn in `host`: its
   * `element` must be the innermost geometry host holding `host`, which is
   * `host` itself when a geometry row is registered on it and otherwise the
   * nearest ancestor one is registered on (the wrapper an app passed as a
   * scene's host), never an outer host. A click on a registered DOM control
   * inside `host` keeps that control's attribution. So register on the
   * drawing surface itself (the canvas), not on a wrapper that also holds
   * the canvas as a registered row. The interaction recorder asks it for a
   * click whose target sits inside `host`, so a human's click on a canvas is
   * recorded against the entity under the pointer rather than the canvas.
   *
   * Several hosts may register; the innermost host that contains the event
   * target wins, and on one host the latest registration wins. Returns the
   * unregistration, which is idempotent and removes only this registration.
   *
   * @example
   * ```ts
   * const dispose = registry.registerPointResolver(canvas, (x, y) =>
   *   pickEntityAt(x, y) // 'scene:city:plot-3' or null
   * );
   * ```
   */
  registerPointResolver(host: HTMLElement, resolve: PointResolver): () => void {
    const entry = { host, resolve };
    this.pointResolvers.push(entry);
    return () => {
      const i = this.pointResolvers.indexOf(entry);
      if (i >= 0) this.pointResolvers.splice(i, 1);
    };
  }

  /**
   * The point resolver for an event whose target is `target`: the one
   * registered on the innermost host that contains it (the target itself
   * included), the latest on that host, or `undefined` when no host with a
   * resolver contains it.
   */
  getPointResolverFor(target: Node): { host: HTMLElement; resolve: PointResolver } | undefined {
    if (this.pointResolvers.length === 0) return undefined;
    for (let node: Node | null = target; node; node = node.parentNode) {
      for (let i = this.pointResolvers.length - 1; i >= 0; i--) {
        const entry = this.pointResolvers[i];
        if (entry.host === node) return { host: entry.host, resolve: entry.resolve };
      }
    }
    return undefined;
  }

  /**
   * The point resolvers registered on hosts strictly inside `node`, latest
   * first: how a pointer event dispatched on a geometry row's own host (a
   * wrapper that holds the scene's canvas) reaches the resolver of the canvas
   * it holds. Each entry is a copy; the registration itself is not exposed.
   */
  getPointResolversWithin(node: Node): { host: HTMLElement; resolve: PointResolver }[] {
    const found: { host: HTMLElement; resolve: PointResolver }[] = [];
    for (let i = this.pointResolvers.length - 1; i >= 0; i--) {
      const entry = this.pointResolvers[i];
      if (entry.host !== node && node.contains(entry.host)) {
        found.push({ host: entry.host, resolve: entry.resolve });
      }
    }
    return found;
  }

  /** The idle signals registered on this registry, in registration order. */
  getIdleSignals(): IdleSignal[] {
    return [...this.idleSignals.values()];
  }

  /**
   * Subscribe to idle-signal registrations and unregistrations. Returns the
   * unsubscribe. A listener that throws does not stop the others.
   */
  onIdleSignalsChanged(listener: IdleSignalRegistryListener): () => void {
    this.idleSignalListeners.add(listener);
    return () => {
      this.idleSignalListeners.delete(listener);
    };
  }

  private notifyIdleSignalListeners(event: IdleSignalRegistryEvent): void {
    for (const listener of [...this.idleSignalListeners]) {
      try {
        listener(event);
      } catch (error) {
        if (this.options.verbose) {
          console.warn('[ui-bridge] idle-signal listener threw:', error);
        }
      }
    }
  }

  /**
   * Subscribe to registry changes (for useSyncExternalStore).
   * Returns an unsubscribe function.
   */
  subscribe(callback: () => void): () => void {
    this.storeListeners.add(callback);
    return () => {
      this.storeListeners.delete(callback);
    };
  }

  /**
   * Get a stable snapshot reference that changes only when the registry mutates.
   * Designed for useSyncExternalStore.
   */
  getSnapshot(): RegistrySnapshot {
    if (!this.cachedSnapshot || this.cachedSnapshot.version !== this.storeVersion) {
      this.cachedSnapshot = {
        elements: this.allElements(),
        components: Array.from(this.components.values()),
        workflows: Array.from(this.workflows.values()),
        version: this.storeVersion,
      };
    }
    return this.cachedSnapshot;
  }

  private notifyStoreListeners(): void {
    this.storeVersion++;
    this.cachedSnapshot = null;
    // Defer listener invocation to a microtask so a burst of
    // register/unregister calls during a React commit phase only wakes
    // subscribers once, after commit. Calling listeners synchronously from
    // within a ref callback causes useSyncExternalStore consumers to
    // re-render mid-commit, which can cascade into React error #185
    // (maximum update depth exceeded).
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    queueMicrotask(() => {
      this.notifyScheduled = false;
      for (const listener of this.storeListeners) {
        listener();
      }
    });
  }

  /**
   * Emit an event
   */
  private emit<T>(type: BridgeEventType, data: T): void {
    const event: BridgeEvent<T> = {
      type,
      timestamp: Date.now(),
      data,
    };

    // Call global handler
    this.options.onEvent?.(event);

    // Call specific listeners
    const listeners = this.eventListeners.get(type);
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          console.error(`Error in event listener for ${type}:`, error);
        }
      }
    }

    if (this.options.verbose) {
      console.log('[UIBridge]', type, data);
    }

    // Notify external store subscribers on mutation events
    if (
      typeof type === 'string' &&
      (type.startsWith('element:') || type.startsWith('component:') || type.startsWith('workflow:'))
    ) {
      this.notifyStoreListeners();
    }

    this.options.elementEventLog?.ingest(event as BridgeEvent);
  }

  /**
   * Register an event listener
   */
  on<T = unknown>(type: BridgeEventType, listener: BridgeEventListener<T>): () => void {
    if (!this.eventListeners.has(type)) {
      this.eventListeners.set(type, new Set());
    }
    this.eventListeners.get(type)!.add(listener as BridgeEventListener);

    // Return unsubscribe function
    return () => {
      this.eventListeners.get(type)?.delete(listener as BridgeEventListener);
    };
  }

  /**
   * Dispatch an event from external sources (e.g., NavigationTracker).
   * Prefer using registry methods (registerElement, etc.) for internal events.
   */
  dispatchEvent<T>(type: BridgeEventType, data: T): void {
    this.emit(type, data);
  }

  /**
   * Remove an event listener
   */
  off<T = unknown>(type: BridgeEventType, listener: BridgeEventListener<T>): void {
    this.eventListeners.get(type)?.delete(listener as BridgeEventListener);
  }

  /**
   * Register an element
   */
  // ── Windowed element store helpers ─────────────────────────────────────────
  // These keep the multi-window store transparent to every existing accessor:
  // a single-window registry has exactly one ("main") bucket, so each merged
  // helper returns the same result the old flat `Map<id, element>` did.

  /** Get (creating if absent) the element bucket for a window label. */
  private windowBucket(label: string): Map<string, RegisteredElement> {
    let bucket = this.elementsByWindow.get(label);
    if (!bucket) {
      bucket = new Map();
      this.elementsByWindow.set(label, bucket);
    }
    return bucket;
  }

  /** All registered elements across every window (merged union). */
  private allElements(): RegisteredElement[] {
    // Fast path: the single-window common case allocates exactly like the
    // pre-window-aware code (one `Array.from` over the sole bucket).
    if (this.elementsByWindow.size === 1) {
      const only = this.elementsByWindow.values().next().value;
      return only ? Array.from(only.values()) : [];
    }
    const out: RegisteredElement[] = [];
    for (const bucket of this.elementsByWindow.values()) {
      for (const el of bucket.values()) out.push(el);
    }
    return out;
  }

  /** Total registered element count across all windows. */
  private elementCount(): number {
    let n = 0;
    for (const bucket of this.elementsByWindow.values()) n += bucket.size;
    return n;
  }

  /**
   * Look up an element by id. When `windowLabel` is given the lookup is scoped
   * to that window; otherwise the default ("main") window is resolved first so
   * single-window behavior is identical, falling back to other windows only
   * when the id isn't in the default bucket. Multi-window hosts pass an
   * explicit `windowLabel` to avoid the cross-window ambiguity entirely.
   */
  private findElement(id: string, windowLabel?: string): RegisteredElement | undefined {
    if (windowLabel !== undefined) {
      return this.elementsByWindow.get(windowLabel)?.get(id);
    }
    const def = this.elementsByWindow.get(UIBridgeRegistry.DEFAULT_WINDOW_LABEL);
    const hit = def?.get(id);
    if (hit) return hit;
    for (const [label, bucket] of this.elementsByWindow) {
      if (label === UIBridgeRegistry.DEFAULT_WINDOW_LABEL) continue;
      const e = bucket.get(id);
      if (e) return e;
    }
    return undefined;
  }

  /**
   * True when any element is registered under a non-default window. Gates the
   * optional `byRoutePerWindow` snapshot field so single-window hosts keep
   * emitting the byte-identical pre-window-aware registration shape.
   */
  private hasNonDefaultWindow(): boolean {
    for (const [label, bucket] of this.elementsByWindow) {
      if (label !== UIBridgeRegistry.DEFAULT_WINDOW_LABEL && bucket.size > 0) return true;
    }
    return false;
  }

  /**
   * Update a registered element's metadata/options in place.
   * See `updateComponent` for rationale. Does not replace the DOM element
   * reference — use `registerElement` if the element itself changed.
   */
  updateElement(
    id: string,
    options: {
      type?: ElementType;
      label?: string;
      actions?: StandardAction[];
      customActions?: Record<string, CustomAction>;
      category?: 'interactive' | 'content' | 'media';
      contentMetadata?: ContentMetadata;
      mediaMetadata?: MediaObservation;
      /** Disambiguation hint — semantic role/intent. See RegisteredElement.variant. */
      variant?: string;
      /** Disambiguation hint — positional. See RegisteredElement.position. */
      position?: string;
      /** Disambiguation hint — dominant color. See RegisteredElement.color. */
      color?: string;
      /** Disambiguation hint — hierarchical semantic path. See RegisteredElement.contextPath. */
      contextPath?: string;
      /** Phase 3.2: ids/globs this control reveals. See RegisteredElement.reveals. */
      reveals?: string[];
    }
  ): boolean {
    const existing = this.findElement(id);
    if (!existing) return false;
    if (options.type !== undefined) existing.type = options.type;
    if (options.label !== undefined) existing.label = options.label;
    if (options.actions !== undefined) existing.actions = options.actions;
    if (options.customActions !== undefined) existing.customActions = options.customActions;
    if (options.category !== undefined) existing.category = options.category;
    if (options.contentMetadata !== undefined) existing.contentMetadata = options.contentMetadata;
    if (options.mediaMetadata !== undefined) existing.mediaMetadata = options.mediaMetadata;
    // Disambiguation metadata — mirror consumer updates verbatim.
    if (options.variant !== undefined) existing.variant = options.variant;
    if (options.position !== undefined) existing.position = options.position;
    if (options.color !== undefined) existing.color = options.color;
    if (options.contextPath !== undefined) existing.contextPath = options.contextPath;
    if (options.reveals !== undefined) existing.reveals = options.reveals;
    return true;
  }

  /**
   * Point ONE element entry's `customActions` at `customActions` — and clear the
   * field when it is `undefined`. `useUIElement` calls this at every commit, so
   * the advertised custom actions, their `effect` classes and the handler a
   * call runs all come from the latest committed render.
   *
   * It differs from {@link updateElement} in the three ways that job needs:
   *
   * - **Absent clears.** `updateElement` reads an absent option as "keep", so a
   *   call site that dropped `customActions` went on advertising, and running,
   *   every action it used to declare. Here `undefined` withdraws them all, and
   *   the executor's unknown-verb gate then refuses a call to one with
   *   `UB-UNSUPPORTED-ACTION` (a name that is also a built-in verb gets the
   *   built-in, as for an element that never declared it).
   * - **Owner-guarded.** Ids are a shared, last-write-wins key space (see
   *   {@link unregisterElement}), so the write lands only when the entry still
   *   holds `element`. An instance whose id another instance took over cannot
   *   overwrite that instance's handlers. A geometry-backed entry holds no
   *   node: its `element` is the host every entity drawn there shares, so an
   *   instance registered on that host never writes an entity's handlers.
   * - **Window-exact.** The entry is read from `windowLabel`'s bucket alone
   *   (`undefined` is the default `"main"` window, where `registerElement`
   *   files it), never through `findElement`'s default-window-first search,
   *   which could hand back another window's entry for the same id.
   *
   * A pointer write: it emits no event and does not bump the store version,
   * exactly like `updateElement`. Returns `false` when no entry was written.
   *
   * Deliberately limited to `customActions`. `updateElement`'s "absent means
   * keep" strands other dropped options too, but those are declarations rather
   * than closures, and widening this setter would change them for every caller.
   */
  setElementCustomActions(
    id: string,
    element: HTMLElement | SVGElement,
    customActions: Record<string, CustomAction> | undefined,
    windowLabel?: string
  ): boolean {
    const entry = this.elementsByWindow
      .get(windowLabel ?? UIBridgeRegistry.DEFAULT_WINDOW_LABEL)
      ?.get(id);
    if (!entry || entry.element !== element || isGeometryElement(entry)) return false;
    entry.customActions = customActions;
    return true;
  }

  /**
   * Re-derive every DOM-SCRAPED text field (`label` and `content`) from the
   * live DOM and write back the ones that changed. Returns how many FIELDS
   * moved.
   *
   * ## Why this exists
   *
   * `RegisteredElement.label` is a value COPIED out of the DOM at
   * `registerElement` time. Every scanner that produces one is idempotent by
   * element identity — the injected seeder skips nodes already in its `tracked`
   * map, `useAutoRegister` returns early on `registeredElementsRef.has(element)`
   * — so a node discovered once is never re-labelled, no matter how many times
   * it is re-scanned or how explicitly a client asks to `discover`. An
   * `aria-label` that changes after first discovery therefore leaves the
   * registry serving a plausible-looking WRONG string forever, while
   * `ariaLabel` and `accessibleName` on the same snapshot entry
   * (`serializeRegisteredElement`) are re-derived live on every read. A
   * verification instrument that fabricates a stale value is worse than one
   * that fails, so the read paths call this first.
   *
   * `content` is frozen by the IDENTICAL mechanism — a `textContent` copy taken
   * at `registerContentElement`, emitted beside a `text` that is re-derived
   * live — and `cc9d534`, which fixed `label`, named it as the outstanding
   * follow-up. Both are swept here rather than by two methods: a second sweep
   * is a second thing to keep in step, which is the defect class this whole
   * mechanism exists to close.
   *
   * ## What it touches
   *
   * ONLY entries whose registration supplied a `labelSource` / `contentSource`
   * closure — i.e. values that were scraped out of the DOM in the first place.
   * A developer-SET label or content (`useUIElement({ label })`, any direct
   * `registerElement` call) carries no closure and is left verbatim: it is not
   * a DOM mirror and must not be overwritten. Detached nodes are skipped
   * (`isConnected === false`) so a mid-unmount read cannot blank a value; a
   * throwing closure is skipped rather than allowed to break the read.
   *
   * Returns the number of FIELDS changed, so an entry whose label and content
   * both moved counts twice.
   *
   * ## Cost
   *
   * O(scraped elements), one closure call each, and it runs only on the
   * label-emitting read paths — `createSnapshot`/`createSnapshotAsync` and the
   * find/discover/AI command handlers. Those paths already call `getState()`
   * (`getComputedStyle` + `getBoundingClientRect`), `computeVisibleText`
   * (`innerText`) and the full `dom-accessibility-api` name algorithm PER
   * ELEMENT, so a label re-derivation — which short-circuits on `aria-label`
   * before any layout-forcing read — is a small fraction of work already being
   * done there. It is deliberately NOT wired into `getAllElements()` or the
   * action paths, which must stay layout-free.
   *
   * A read of ONE element (`getElement`) re-derives only that element's
   * fields through {@link refreshScrapedTextOf}, the per-entry body this sweep
   * is a loop over, so a point read costs O(1) rather than O(page) and the
   * two can never disagree on what "refreshed" means.
   */
  refreshScrapedText(): number {
    let changed = 0;
    for (const bucket of this.elementsByWindow.values()) {
      for (const entry of bucket.values()) {
        changed += this.refreshScrapedTextOf(entry);
      }
    }
    return changed;
  }

  /**
   * Re-derive ONE entry's DOM-scraped `label` / `content`: the per-entry body
   * of {@link refreshScrapedText}, with the same rules. An entry with no
   * scraped source (a developer-set value) and an entry whose node is
   * detached are left verbatim; a throwing closure leaves its field verbatim.
   * Returns the number of fields it changed (0, 1 or 2).
   */
  refreshScrapedTextOf(entry: RegisteredElement): number {
    const withSources = entry as WithScrapedTextSources;
    const labelSource = withSources.__labelSource;
    const contentSource = withSources.__contentSource;
    if (!labelSource && !contentSource) return 0;
    const node = entry.element;
    // A node being torn down can report an empty accessible name; keeping
    // the last known value is strictly better than blanking it. A geometry
    // row's `element` is the host it is drawn in: an entity whose host is
    // being torn down keeps its last value too.
    if (!node || node.isConnected === false) return 0;
    let changed = 0;
    if (labelSource) {
      changed += this.applyScraped(entry, 'label', labelSource);
    }
    if (contentSource) {
      changed += this.applyScraped(entry, 'content', contentSource);
    }
    return changed;
  }

  /**
   * Re-derive ONE scraped field on one entry. A throwing closure leaves the
   * field verbatim rather than blanking it or breaking the sweep.
   */
  private applyScraped(
    entry: RegisteredElement,
    field: 'label' | 'content',
    source: () => string | undefined
  ): number {
    let next: string | undefined;
    try {
      next = source();
    } catch {
      return 0;
    }
    if (next === entry[field]) return 0;
    entry[field] = next;
    return 1;
  }

  /**
   * Update the live viewport-relative bounding box and visibility for a
   * registered element. Called by `useUIElement`'s ResizeObserver + scroll
   * listeners and MUST NOT emit events or bump `storeVersion` — bbox updates
   * fire on every scroll/resize and would cause `useSyncExternalStore`
   * consumers to re-render continuously (React error #185).
   *
   * Returns `false` if the element is not registered, or is geometry-backed
   * (`./geometry-element`): such a row's box and visibility are its reader's,
   * so a tracker measuring its host canvas never writes them.
   */
  updateElementBbox(
    id: string,
    bbox: { x: number; y: number; width: number; height: number } | undefined,
    visible: boolean | undefined
  ): boolean {
    const existing = this.findElement(id);
    if (!existing || isGeometryElement(existing)) return false;
    existing.bbox = bbox;
    existing.visible = visible;
    return true;
  }

  /**
   * Action-driven state refresh.
   *
   * Action handlers (`type`, `clear`, `setValue`, `check`, `uncheck`, `toggle`,
   * `select`, `sendKeys`, `focus`, `blur`) call this after mutating the DOM so
   * subsequent `getElement(id)` / snapshot reads see the post-action state
   * even when React detaches/re-creates the underlying DOM node between the
   * action and the next read.
   *
   * The fields in `updates` overlay the live `getElementState(element)` read
   * (cached values win for `value`, `checked`, `focused`, etc.). Other fields
   * (rect, computedStyles, scrollInfo) keep flowing from the live DOM read so
   * layout stays accurate. Pass `undefined` for `updates` to clear the
   * overlay.
   *
   * Returns `false` if `id` is not registered.
   */
  refreshElement(id: string, updates: Partial<ElementState> | undefined): boolean {
    const existing = this.findElement(id) as
      | (RegisteredElement & {
          __stateOverridesRef?: { value: Partial<ElementState> | undefined };
        })
      | undefined;
    if (!existing) return false;
    const ref = existing.__stateOverridesRef;
    if (!ref) {
      // Older entry (registered before this slot existed) — fall back to
      // setting the public field. Without the closure ref, getState() won't
      // pick this up, but at least serializers that read `cachedStateOverrides`
      // directly stay consistent.
      existing.cachedStateOverrides = updates;
      return true;
    }
    if (updates === undefined) {
      ref.value = undefined;
      existing.cachedStateOverrides = undefined;
    } else {
      // Merge so partial refreshes (e.g. focus() updates only `focused`)
      // don't clobber a prior `value` overlay from a `type` action.
      const merged: Partial<ElementState> = { ...(ref.value ?? {}), ...updates };
      ref.value = merged;
      existing.cachedStateOverrides = merged;
    }
    return true;
  }

  registerElement(
    id: string,
    element: HTMLElement | SVGElement,
    options: {
      type?: ElementType;
      label?: string;
      actions?: StandardAction[];
      customActions?: Record<string, CustomAction>;
      category?: 'interactive' | 'content' | 'media';
      contentMetadata?: ContentMetadata;
      mediaMetadata?: MediaObservation;
      /**
       * Re-derivation closure for a DOM-SCRAPED `label`, supplied by whichever
       * scanner scraped it (the injected seeder, `useAutoRegister`).
       *
       * `label` above is a *copy* of a DOM-derived value taken at registration.
       * Nothing in the registry re-reads it, so an `aria-label` that changes
       * after the element was first discovered leaves the cached `label`
       * permanently wrong — while `ariaLabel` / `accessibleName` in the SAME
       * snapshot entry (`serializeRegisteredElement`) are re-derived live. That
       * asymmetry is the stale-label defect: a snapshot showing
       * `"Section: Account Usage (0 accounts)"` beside a live DOM reading
       * `"(2 accounts)"`.
       *
       * Supplying this closure opts the element into {@link refreshScrapedText},
       * which the snapshot / find / discover read paths call so the emitted
       * `label` is current. Registrations that do NOT pass it (every
       * developer-set `useUIElement` label) keep their value verbatim forever —
       * a dev-authored label is not a DOM mirror and must never be overwritten.
       *
       * The closure MUST reproduce the same derivation (and the same §4.6
       * CONTENT scrub) the initial scrape used, so a refresh can only remove
       * staleness, never change the labelling algorithm.
       */
      labelSource?: () => string | undefined;
      /**
       * Re-derivation closure for a DOM-SCRAPED `content`, supplied by whichever
       * scanner scraped it.
       *
       * Exactly the same defect and exactly the same contract as
       * {@link labelSource}: `content` is a *copy* of `textContent` taken at
       * registration, emitted by `serializeRegisteredElement` beside a `text`
       * that IS re-derived live — so one snapshot entry could read
       * `content: "Waiting for coord…"` beside `text: "No work units in this
       * window"`. `cc9d534` fixed `label` and named this as the outstanding
       * follow-up.
       *
       * Supplying this closure opts the element into
       * {@link refreshScrapedText}. A developer-SET `content` carries no
       * closure and is never overwritten.
       */
      contentSource?: () => string | undefined;
      /** Component that owns this element (set by <UIBridgeComponentScope>). */
      ownedByComponent?: string;
      /**
       * How this registration happened — `'hook'` (explicit useUIElement /
       * useUIComponent) or `'auto'` (DOM walker in useAutoRegister). Defaults
       * to `'hook'` so any programmatic caller that doesn't know about this
       * field is treated as a developer-instrumented registration. The
       * auto-register path overrides to `'auto'`. Never `'auto'` with
       * `geometry`: the reads that require `'auto'` take the row's `element`
       * for the node the scanner registered, and a geometry row's `element` is
       * only the host it is drawn in, so this throws a `TypeError` for the
       * pair, before it registers anything.
       */
      origin?: 'hook' | 'auto';
      /** Disambiguation hint — semantic role/intent. See RegisteredElement.variant. */
      variant?: string;
      /** Disambiguation hint — positional. See RegisteredElement.position. */
      position?: string;
      /** Disambiguation hint — dominant color. See RegisteredElement.color. */
      color?: string;
      /** Disambiguation hint — hierarchical semantic path. See RegisteredElement.contextPath. */
      contextPath?: string;
      /**
       * Page route the element is registered under. Defaults to
       * `window.location.pathname` when available; used to populate
       * `BridgeSnapshot.registration.byRoute`. Pass `null` to explicitly
       * opt out of route tracking; pass a string (e.g. a framework router's
       * matched pattern) to override the `pathname` default.
       */
      route?: string | null;
      /**
       * Normalized text content for `data-ui-bridge-content` semantic
       * elements (cards/badges/pills). Surfaced on the snapshot element
       * as `content`.
       */
      content?: string;
      /**
       * ARIA/semantic role hint for content elements (e.g. `"article"`,
       * `"listitem"`, `"status"`). Surfaced on the snapshot element as
       * `role`. Sourced from `data-ui-bridge-role` with a fallback to
       * the DOM `role` attribute.
       */
      role?: string;
      /**
       * Phase 3.2 (plan 2026-05-03) — ids or `*`-globs this control unhides.
       * Used by `GET /control/elements?revealsAny=<id-or-glob>`. See
       * `RegisteredElement.reveals`.
       */
      reveals?: string[];
      /**
       * Window this element belongs to (multi-window hosts only). Defaults to
       * `"main"`. A non-default label is the real Tauri webview label
       * (`getCurrentWindow().label`) and isolates this element's bucket so two
       * windows can register the same id without collision. Omit (or pass
       * `"main"`) for single-window hosts — the registry then stores the
       * element with `RegisteredElement.windowLabel` left undefined and the
       * snapshot stays byte-identical to the pre-window-aware shape.
       */
      windowLabel?: string;
      /**
       * Register a GEOMETRY-BACKED element: one with no DOM node of its own,
       * such as a 3D entity drawn in a WebGL canvas. `element` is then the
       * host node it is drawn inside (the canvas), shared by every entity
       * there, and this reader supplies the element's rect and visibility
       * (see {@link GeometryReading}). It is read at every snapshot and every
       * state read. Nothing about the element is read off the host except
       * the §4.6 redaction boundary it sits in: its `tagName`, identifier,
       * stable ref, role and accessible name come from `id`, `label` and
       * `role`; its type defaults to `'custom'` and its verbs to none (the
       * six pointer verbs when `pointerTarget` is given), and its `origin`
       * cannot be `'auto'` (see `origin`). Unregister it with
       * `skipRemountCache: true` and this same reader as `expectedGeometry`
       * (see {@link unregisterElement}).
       */
      geometry?: () => GeometryReading;
      /**
       * The pointer reader of a geometry-backed element (see
       * {@link RegisteredElement.pointerTarget}): where on the host each
       * pointer verb lands, or why it cannot. Only with `geometry`; passing it
       * without one throws. With it, and no declared `actions`, the row
       * advertises the six pointer verbs instead of none.
       */
      pointerTarget?: (verb: GeometryPointerVerb) => GeometryPointerTarget;
      /**
       * What a geometry-backed element is in its app's domain (`plot`,
       * `building`, …). Read only with `geometry`; ignored on a DOM row.
       * Stored raw and scrubbed by the host's §4.6 verdict wherever it leaves
       * the registry (the row, the `element:registered` event), as `label`
       * is. `POST /control/find` filters on it with `entityKind`.
       */
      entityKind?: string;
    } = {}
  ): RegisteredElement {
    // `core/element-kind`: the ONE inferrer and verb table every producer reads,
    // so a node registered here advertises what it does on every other path.
    // A geometry-backed element (`options.geometry`) has no node of its own:
    // `element` is the host it is drawn inside, shared by every entity there.
    // Nothing below may be inferred from that host — not its type, its verbs,
    // its identifier, its state or its remount fingerprint. Its verbs default
    // to none: a host-inferred list would advertise the canvas's DOM verbs.
    const geometry = options.geometry;
    // The scanners' reads that require `origin: 'auto'` take the row's
    // `element` for the node they registered, which a geometry row's is not.
    if (geometry && options.origin === 'auto') {
      throw new TypeError(
        `registerElement(${id}): a geometry-backed element cannot have origin 'auto', which marks a DOM node a scanner registered`
      );
    }
    const pointerTarget = options.pointerTarget;
    if (pointerTarget && !geometry) {
      throw new Error(
        `registerElement(${id}): pointerTarget is a geometry element's pointer reader; pass it with geometry`
      );
    }
    const type = options.type ?? (geometry ? 'custom' : inferElementType(element));
    // A declared list is served as declared. An inferred one is re-inferred on
    // every read (the `actions` accessor below), because the verbs follow the
    // node's live structure: a `tabindex` added after mount (a roving tabindex,
    // a late-enabled widget) makes `focus` dispatch, and the runner refuses any
    // verb a row does not advertise before the SDK sees it. Frozen at
    // registration, the row would lose a verb that works.
    // A geometry row with a pointer reader advertises the six verbs it
    // dispatches at the reader's point (plan
    // 2026-12-06-game-bridge-followups-scene-adapter D4), so the runner does
    // not refuse them before the SDK sees them; without one it dispatches
    // none of them.
    let declaredActions =
      options.actions ??
      (geometry ? (pointerTarget ? [...GEOMETRY_POINTER_VERBS] : []) : undefined);

    // Resolve the owning window. Default ("main") elements leave the
    // serialized `windowLabel` undefined so single-window snapshots are
    // byte-identical; non-default elements carry the real webview label.
    const windowLabel = options.windowLabel ?? UIBridgeRegistry.DEFAULT_WINDOW_LABEL;

    // Elements are identified through the internal bridge registry, not DOM attributes
    let actualId = id;

    // Preserve ID across remounts: match by fingerprint against recently-removed elements
    // Never for a geometry element: every entity shares one host, so a
    // fingerprint match would hand a new entity a removed entity's id.
    if (this.options.preserveIdAcrossRemount && !geometry) {
      const now = Date.now();
      const cacheWindow = this.options.remountCacheWindowMs ?? DEFAULT_REMOUNT_CACHE_WINDOW_MS;
      const fp = computeElementFingerprint(element).hash;
      for (const [key, entry] of this.recentlyRemoved) {
        if (now - entry.removedAt > cacheWindow) {
          this.recentlyRemoved.delete(key);
          continue;
        }
        if (entry.fingerprint === fp) {
          actualId = entry.id;
          this.recentlyRemoved.delete(key);
          break;
        }
      }
    }

    // Fallback: if the caller didn't pass ownedByComponent (e.g. auto-scanned
    // elements outside the React hook path), walk up the DOM looking for a
    // `<UIBridgeComponentScope>` marker attribute.
    let ownedByComponent = options.ownedByComponent;
    if (!ownedByComponent && element && typeof element.closest === 'function') {
      const scope = element.closest('[data-ui-bridge-component]');
      const attr = scope?.getAttribute('data-ui-bridge-component');
      if (attr) ownedByComponent = attr;
    }

    // Resolve the route to tag this element with for registration
    // diagnostics. `route === null` explicitly opts out (stays undefined).
    // Any string (even empty) is taken as-is. When the option is absent,
    // fall back to `window.location.pathname` in DOM environments;
    // otherwise leave undefined (SSR, tests without jsdom).
    let route: string | undefined;
    if (options.route === null) {
      route = undefined;
    } else if (typeof options.route === 'string') {
      route = options.route;
    } else if (typeof window !== 'undefined' && window.location?.pathname) {
      route = window.location.pathname;
    }

    // Captured in `computeState` so action-executor's `refreshElement(id,
    // state)` can push post-action state into the same closure the registry
    // returns from `getState()`. Mutated through the registered entry's
    // `cachedStateOverrides` field for external consumers; this local lets
    // the closure stay O(1) without re-resolving via `this.elements`.
    const stateOverridesRef: { value: Partial<ElementState> | undefined } = {
      value: undefined,
    };
    const computeState = (): ElementState => {
      // A geometry element's state is its reader's (one read per call) plus
      // the action overlay — nothing is borrowed from the host node.
      if (isGeometryElement(registered)) {
        return geometryStateWithOverlay(registered, readGeometry(registered));
      }
      const live = getElementState(element);
      const overlay = stateOverridesRef.value;
      if (!overlay) return live;
      // Shallow-merge: cached overlay wins for fields the action wrote
      // (value, checked, focused, ...). Live read still provides rect,
      // computedStyles, scrollInfo, etc. so layout stays accurate.
      return { ...live, ...overlay } as ElementState;
    };
    const registered: RegisteredElement &
      WithIdentityState & {
        __stateOverridesRef?: { value: Partial<ElementState> | undefined };
      } = {
      id: actualId,
      element,
      type,
      label: options.label,
      get actions(): StandardAction[] {
        return declaredActions ?? inferActions(registered.type, element);
      },
      set actions(value: StandardAction[]) {
        declaredActions = value;
      },
      customActions: options.customActions,
      getState: computeState,
      // A geometry row has no node to read; `mintSnapshotIdentity` uses its
      // `getState()`, which reads no DOM.
      ...(geometry
        ? {}
        : {
            __identityState: () => ({
              ...readIdentityState(element),
              ...stateOverridesRef.value,
            }),
          }),
      getIdentifier: geometry
        ? () => geometryIdentifier(registered.id)
        : () => createElementIdentifier(element),
      ...(geometry ? { geometry } : {}),
      ...(pointerTarget ? { pointerTarget } : {}),
      ...(geometry && options.entityKind !== undefined ? { entityKind: options.entityKind } : {}),
      registeredAt: Date.now(),
      mounted: true,
      category: options.category ?? 'interactive',
      contentMetadata: options.contentMetadata,
      mediaMetadata: options.mediaMetadata,
      ownedByComponent,
      // Default programmatic registrations to `'hook'` — only the DOM walker
      // in useAutoRegister passes `'auto'`. Tests and external callers that
      // pre-date this field stay on the `'hook'` side of any filter.
      origin: options.origin ?? 'hook',
      // Structured disambiguation metadata (all optional). Snapshots echo
      // these through verbatim so NL queries can rank candidates without
      // VLM pixel grounding.
      variant: options.variant,
      position: options.position,
      color: options.color,
      contextPath: options.contextPath,
      route,
      // Undefined for default-window elements (keeps single-window snapshots
      // byte-identical); the real webview label for multi-window hosts.
      windowLabel: windowLabel === UIBridgeRegistry.DEFAULT_WINDOW_LABEL ? undefined : windowLabel,
      // Content/role fields for data-ui-bridge-content semantic elements.
      // Undefined for interactive elements and for content registered via
      // the heading/paragraph/table-cell content-discovery path.
      content: options.content,
      role: options.role,
      // Phase 3.2 — ids/globs this control reveals. Undefined for elements
      // that don't gate any visibility (the common case).
      reveals: options.reveals,
    };
    // Hidden non-enumerable hook so `refreshElement` can mutate the same
    // closure-captured ref. Stored on the entry rather than via a side map
    // so re-registering an id with a fresh DOM node automatically resets
    // the ref (the new closure carries its own).
    Object.defineProperty(registered, '__stateOverridesRef', {
      value: stateOverridesRef,
      enumerable: false,
      writable: false,
      configurable: true,
    });

    // Same hidden-hook pattern for the label re-derivation closure. Held
    // NON-enumerably so it can never reach the wire: `serializeRegisteredElement`
    // and every `{...el}` spread skip it, and `JSON.stringify` cannot see it.
    // Re-registering an id installs a fresh entry (and therefore a fresh
    // closure over the new node), so the hook can never outlive its element.
    if (options.labelSource) {
      Object.defineProperty(registered, LABEL_SOURCE_KEY, {
        value: options.labelSource,
        enumerable: false,
        writable: false,
        configurable: true,
      });
    }
    if (options.contentSource) {
      Object.defineProperty(registered, CONTENT_SOURCE_KEY, {
        value: options.contentSource,
        enumerable: false,
        writable: false,
        configurable: true,
      });
    }

    // If this id is already registered IN THE SAME WINDOW, reverse the
    // previous entry's route bookkeeping so we don't double-count an
    // overwrite. The same id in a different window is a distinct entry.
    const bucket = this.windowBucket(windowLabel);
    const prior = bucket.get(actualId);
    if (prior) {
      this.decrementRouteCount(windowLabel, prior.route, actualId);
    }
    bucket.set(actualId, registered);
    // F3: sticky latch + per-window/per-route tally
    this.everHadRegistrationsFlag = true;
    this.incrementRouteCount(windowLabel, route, actualId);
    // §4.6 CONTENT axis: the stored row keeps the raw label (scrubbed only on
    // serialization), but this payload leaves the registry — listeners, the
    // per-element event log behind the `getElementHistory` route, and the
    // `verbose` console line all receive it — so a `data-bridge-redact`
    // element's label collapses here.
    const registeredVerdict = verdictOf(element);
    this.emit('element:registered', {
      id: actualId,
      type,
      label: scrubContentByVerdict(options.label, registeredVerdict),
      ...(registered.entityKind !== undefined
        ? { entityKind: scrubContentByVerdict(registered.entityKind, registeredVerdict) }
        : {}),
    });

    return registered;
  }

  private incrementRouteCount(windowLabel: string, route: string | undefined, id: string): void {
    // Use `""` as the key for undefined-route elements so the inner map stays
    // typed as `Map<string, Set<string>>`; snapshot serialization filters
    // this bucket out. Per-window `count` is derived as the set's size.
    const key = route ?? '';
    let byRoute = this.routeIdsByWindow.get(windowLabel);
    if (!byRoute) {
      byRoute = new Map();
      this.routeIdsByWindow.set(windowLabel, byRoute);
    }
    let ids = byRoute.get(key);
    if (!ids) {
      ids = new Set();
      byRoute.set(key, ids);
    }
    ids.add(id);
  }

  private decrementRouteCount(windowLabel: string, route: string | undefined, id: string): void {
    const key = route ?? '';
    const byRoute = this.routeIdsByWindow.get(windowLabel);
    if (!byRoute) return;
    const ids = byRoute.get(key);
    if (ids) {
      ids.delete(id);
      if (ids.size === 0) {
        byRoute.delete(key);
      }
    }
    // Drop an empty window so it doesn't linger in `byRoutePerWindow`.
    if (byRoute.size === 0) {
      this.routeIdsByWindow.delete(windowLabel);
    }
  }

  /**
   * @internal Re-tag the element registered under `id` with the current page
   * route, as registering it now would tag it, keeping the per-window route
   * tally consistent: the id leaves its old route bucket and joins the new one.
   * Ownership-guarded like {@link unregisterElement}: a no-op returning `false`
   * when `id` is not registered to `expectedElement`, which a geometry-backed
   * entry never is (its `element` is a host it shares). Emits nothing.
   *
   * It always writes the current `window.location.pathname` (or `undefined`
   * outside a DOM). A row registered with an explicit `route` option, or with
   * `route: null`, would have that choice overwritten. Its one caller,
   * `useAutoRegister`'s route-change reset, keeps a still-valid scanner row
   * registered instead of re-registering it, and passes only rows it
   * registered itself, never with a `route` option. Not a user-facing API.
   */
  retagElementRoute(id: string, expectedElement: HTMLElement | SVGElement): boolean {
    const registered = this.findElement(id);
    if (!registered || registered.element !== expectedElement || isGeometryElement(registered)) {
      return false;
    }
    const route = currentRoute();
    if (registered.route === route) return true;
    const windowLabel = registered.windowLabel ?? UIBridgeRegistry.DEFAULT_WINDOW_LABEL;
    this.decrementRouteCount(windowLabel, registered.route, id);
    registered.route = route;
    this.incrementRouteCount(windowLabel, route, id);
    return true;
  }

  /**
   * Register a content (non-interactive) element
   */
  registerContentElement(
    id: string,
    element: HTMLElement | SVGElement,
    options: {
      contentType: string;
      contentMetadata: ContentMetadata;
      label?: string;
      /**
       * Re-derivation closure for a DOM-scraped `label` — see
       * `registerElement({ labelSource })`. The content scanner scrapes
       * `data-content-label` / `textContent`, so its labels go stale the same
       * way an interactive element's do.
       */
      labelSource?: () => string | undefined;
      /**
       * Re-derivation closure for the scraped `content` — see
       * `registerElement({ contentSource })`. The content scanner scrapes
       * `textContent`, so its `content` goes stale exactly the way its `label`
       * did.
       */
      contentSource?: () => string | undefined;
      /**
       * Full normalized text content (whitespace-collapsed, trimmed). Surfaced
       * verbatim on the snapshot element's `content` field. Populated by the
       * heading/paragraph/table-cell auto-register path so consumers can
       * recover the full text without relying on the 50-char `label` truncation
       * (B1 — manual-test remediation 2026-05-10).
       */
      content?: string;
      /** Defaults to `'auto'` — content elements only flow from the DOM scanner. */
      origin?: 'hook' | 'auto';
    }
  ): RegisteredElement {
    return this.registerElement(id, element, {
      type: options.contentType as ElementType,
      label: options.label,
      labelSource: options.labelSource,
      // Outside the verb table: a `ContentType` is not an `ElementType`.
      actions: [],
      category: 'content',
      contentMetadata: options.contentMetadata,
      content: options.content,
      contentSource: options.contentSource,
      origin: options.origin ?? 'auto',
    });
  }

  /**
   * Get all content (non-interactive) elements
   */
  getAllContentElements(): RegisteredElement[] {
    return this.allElements().filter((el) => el.category === 'content');
  }

  /**
   * Register a media element (image, video, canvas, SVG, etc.)
   *
   * If a `refreshMetadata` callback is provided, the media observation is
   * re-captured on every `getState()` call — and on demand through
   * `refreshMediaMetadata()`, which the canonical find filter calls before
   * deciding a media predicate — so loading transitions and video state stay
   * fresh.
   *
   * `state.mediaMetadata` is minted through `scrubMediaMetadata` with the
   * element's OWN §4.6 verdict, here, at the state builder. Every emission path
   * (the snapshot serializer, the server materializer, the relay's find row,
   * the executor's find row) ships `state` beside its scrubbed top-level
   * `mediaMetadata`; this override used to write the RAW capture into
   * `state`, so a redacted image's `src` / `srcset` / alt / poster rode out
   * through `state` on every one of them. The field's `Scrubbed<…>` type makes
   * a raw write here a compile error.
   */
  registerMediaElement(
    id: string,
    element: HTMLElement | SVGElement,
    options: {
      mediaType: MediaType;
      mediaMetadata: MediaObservation;
      label?: string;
      refreshMetadata?: (el: HTMLElement | SVGElement) => MediaObservation;
      /** Defaults to `'auto'` — media elements only flow from the DOM scanner. */
      origin?: 'hook' | 'auto';
    }
  ): RegisteredElement {
    // A media element reads the verb table like any other: a registered canvas
    // takes keyboard input (`sendKeys`), and the runner refuses every verb an
    // element does not advertise.
    const type = mediaElementKind(options.mediaType, element);
    const registered = this.registerElement(id, element, {
      type,
      label: options.label,
      category: 'media',
      mediaMetadata: options.mediaMetadata,
      origin: options.origin ?? 'auto',
    });

    const refreshFn = options.refreshMetadata;
    if (refreshFn) {
      registered.refreshMediaMetadata = () => {
        const fresh = refreshFn(element);
        registered.mediaMetadata = fresh;
        return fresh;
      };
    }

    // Override getState to carry the (re-captured, scrubbed) media observation.
    const originalGetState = registered.getState;
    registered.getState = () => {
      const state = originalGetState();
      const meta = registered.refreshMediaMetadata
        ? registered.refreshMediaMetadata()
        : registered.mediaMetadata;
      state.mediaMetadata = scrubMediaMetadata(meta, verdictOf(element));
      return state;
    };

    return registered;
  }

  /**
   * Get all interactive elements
   */
  getAllInteractiveElements(): RegisteredElement[] {
    return this.allElements().filter((el) => el.category !== 'content' && el.category !== 'media');
  }

  /**
   * Get all media elements
   */
  getAllMediaElements(): RegisteredElement[] {
    return this.allElements().filter((el) => el.category === 'media');
  }

  /**
   * Unregister an element.
   *
   * `windowLabel` scopes the removal to one window; when omitted the default
   * ("main") window is resolved first, falling back to whichever window holds
   * the id (so single-window callers — `useUIElement`'s cleanup — behave
   * exactly as before).
   *
   * `expectedElement` is an OWNERSHIP guard. Ids are a shared key space and
   * `registerElement` is last-write-wins, so two components can legitimately
   * hold the same id at different moments — consumers routinely key ids on a
   * *slot* (`panel-<zoneIndex>`, `terminal-<thing>-<zoneIndex>`) rather than on
   * a component instance. Across a re-layout that produces: A mounts as slot 1,
   * the layout shifts, B mounts as slot 1 and overwrites the entry, then A
   * unmounts. An unconditional delete there strands B — live in the DOM, gone
   * from the registry, permanently, because nothing re-registers it.
   *
   * Callers that know which DOM node they registered pass it here; when the
   * entry now points at a DIFFERENT node the id has been taken over by another
   * owner and the removal is a no-op returning `false`. Omitting the argument
   * keeps the historical unconditional behavior for callers that only hold an
   * id. A geometry-backed entry never matches `expectedElement`: its `element`
   * is the host every entity drawn there shares, not a node of its own, so the
   * host's own registrar cannot remove an entity that took its id.
   *
   * `options.expectedGeometry` is the same guard for a geometry registrar: it
   * passes its own reader, the `geometry` function it registered the entry
   * with, and the removal happens only while the entry still carries that very
   * function. Otherwise another registration has taken the id, and the removal
   * is a no-op returning `false`, as on an `expectedElement` mismatch. A DOM
   * entry carries no reader, so it never matches either.
   *
   * The two guards are exclusive: a DOM registrar passes `expectedElement`, and
   * a geometry registrar passes `options.expectedGeometry`. No entry can pass
   * both (a geometry entry fails `expectedElement`, a DOM entry fails
   * `expectedGeometry`), so a call that passes both matches no row and removes
   * nothing, returning `false`.
   *
   * `options.skipRemountCache`: do not record the node for
   * `preserveIdAcrossRemount`. For a caller that removes a registration of a
   * node that stays mounted under another id (an id MOVE): recording it would
   * hand the old id to the node's next remount.
   */
  unregisterElement(
    id: string,
    windowLabel?: string,
    expectedElement?: HTMLElement | SVGElement | null,
    options?: { skipRemountCache?: boolean; expectedGeometry?: () => GeometryReading }
  ): boolean {
    // Resolve which window's bucket owns this id.
    let ownerLabel: string | undefined;
    let bucket: Map<string, RegisteredElement> | undefined;
    if (windowLabel !== undefined) {
      bucket = this.elementsByWindow.get(windowLabel);
      if (bucket?.has(id)) ownerLabel = windowLabel;
    } else {
      const def = this.elementsByWindow.get(UIBridgeRegistry.DEFAULT_WINDOW_LABEL);
      if (def?.has(id)) {
        ownerLabel = UIBridgeRegistry.DEFAULT_WINDOW_LABEL;
        bucket = def;
      } else {
        for (const [label, b] of this.elementsByWindow) {
          if (b.has(id)) {
            ownerLabel = label;
            bucket = b;
            break;
          }
        }
      }
    }
    const registered = ownerLabel !== undefined ? bucket?.get(id) : undefined;
    // Ownership guard — see `expectedElement` in the doc comment above. A
    // mismatch means someone else owns this id now; deleting would strand a
    // live element. A geometry entry is never held by a node: its `element` is
    // a shared host.
    if (
      expectedElement != null &&
      registered &&
      (registered.element !== expectedElement || isGeometryElement(registered))
    ) {
      return false;
    }
    // The same guard keyed on the reader — see `expectedGeometry` above.
    if (
      options?.expectedGeometry != null &&
      registered &&
      registered.geometry !== options.expectedGeometry
    ) {
      return false;
    }
    if (registered && ownerLabel !== undefined && bucket) {
      // Track recently removed for remount ID preservation. Never for a
      // geometry element, whatever the caller passed: its `element` is the
      // host every entity shares, so recording the host's fingerprint would
      // let the host's own DOM row inherit this entity's id on re-register.
      if (
        this.options.preserveIdAcrossRemount &&
        registered.element &&
        !isGeometryElement(registered) &&
        !options?.skipRemountCache
      ) {
        const fp = computeElementFingerprint(registered.element).hash;
        this.recentlyRemoved.set(fp, { id, fingerprint: fp, removedAt: Date.now() });
        // Bound the map at 100 entries
        if (this.recentlyRemoved.size > 100) {
          const firstKey = this.recentlyRemoved.keys().next().value;
          if (firstKey !== undefined) {
            this.recentlyRemoved.delete(firstKey);
          }
        }
      }
      registered.mounted = false;
      bucket.delete(id);
      // F3: drop this element from the per-window/per-route tally. Note we do
      // NOT clear `everHadRegistrationsFlag` — it's a one-way latch that stays
      // true for the rest of the registry's lifetime so callers can tell
      // "had coverage, all unmounted" from "never had coverage".
      this.decrementRouteCount(ownerLabel, registered.route, id);
      this.emit('element:unregistered', { id });
      this.options.elementEventLog?.removeElement(id);
      return true;
    }
    return false;
  }

  /**
   * Get a registered element
   */
  getElement(id: string): RegisteredElement | undefined {
    return this.findElement(id);
  }

  /**
   * Get all registered elements
   */
  getAllElements(): RegisteredElement[] {
    return this.allElements();
  }

  /**
   * Find element by DOM element reference
   */
  findByDOMElement(element: HTMLElement | SVGElement): RegisteredElement | undefined {
    for (const registered of this.allElements()) {
      // A geometry element's `element` is only its host: the node is the
      // host's own registration's, never one of the entities drawn in it.
      if (isGeometryElement(registered)) continue;
      if (registered.element === element) {
        return registered;
      }
    }
    return undefined;
  }

  /**
   * Get element event history from the element event log.
   */
  getElementHistory(elementId: string, options?: ElementHistoryOptions): ElementLogEntry[] {
    return this.options.elementEventLog?.getHistory(elementId, options) ?? [];
  }

  /**
   * Does this registry keep element history at all? `false` when it was built
   * without an `elementEventLog`, so {@link getElementHistory}'s `[]` means
   * "nothing is recorded here", not "nothing happened" — the history reads
   * (`react/history-commands.ts`) answer that as a capability statement.
   */
  hasElementHistory(): boolean {
    return this.options.elementEventLog !== undefined;
  }

  /**
   * Set the log level override for a specific element.
   */
  setElementLogLevel(elementId: string, level: ElementLogLevel): void {
    this.options.elementEventLog?.setElementLogLevel(elementId, level);
  }

  /**
   * Get the effective log level for an element.
   */
  getElementLogLevel(elementId: string): ElementLogLevel {
    return this.options.elementEventLog?.getElementLogLevel(elementId) ?? 'silent';
  }

  /** Search for elements using AI search criteria */
  searchElements(criteria: SearchCriteria): SearchResult[] {
    return searchElements(this, criteria);
  }

  /** Find element by visible text */
  findByText(text: string, fuzzy: boolean = true): RegisteredElement | undefined {
    return findByText(this, text, fuzzy);
  }

  /** Find element by accessible name */
  findByAccessibleName(name: string): RegisteredElement | undefined {
    return findByAccessibleName(this, name);
  }

  /**
   * Update a component's options in place, without emitting a
   * `component:registered` event. Returns `false` if the component is not
   * currently registered — callers should fall back to `registerComponent`.
   *
   * Preserves `registeredAt` and `mounted`. Intended for React hooks that
   * want to reflect option changes on the same mounted consumer without
   * firing a full re-register (which would churn `useSyncExternalStore`
   * subscribers).
   */
  updateComponent(
    id: string,
    options: {
      name?: string;
      description?: string;
      actions?: Array<{
        id: string;
        label?: string;
        description?: string;
        paramSchema?: Record<string, unknown>;
        /**
         * Phase 4 (same plan): the safety annotation, overriding the static
         * `STANDARD_ACTION_EFFECTS` verb map. Structural for the same reason
         * `handler` is — this signature inlines the action shape rather than
         * importing `ComponentAction`.
         */
        effect?: IREffect;
        /**
         * Phase 5 (plan
         * `2026-09-04-effect-calculus-joins-the-component-action-registry`):
         * the D3 effect signature — what this action predicts will change.
         * Runtime-only (it holds a closure), so it never reaches the wire;
         * it must still be named in this inlined signature or an author
         * simply cannot pass one, and named in the map below or it is
         * dropped at registration time.
         */
        signature?: EffectSignature;
        /**
         * Phase 3 (plan 2026-08-20-ui-bridge-action-declaration-shape): the
         * second argument is the `ActionHandlerOptions` bag carrying the
         * cancellation signal. Kept structural (not `ActionHandler`) to match
         * the pre-existing shape of this inlined signature; a 1-arity handler
         * stays assignable.
         */
        handler: (
          params?: unknown,
          options?: { signal?: AbortSignal }
        ) => unknown | Promise<unknown>;
      }>;
      elementIds?: string[];
      getState?: StateGetter<Record<string, unknown>>;
      getComputed?: () => Record<string, unknown>;
      /** Phase 3.1: discoverability scope. See RegisteredComponent.scope. */
      scope?: 'global' | 'route';
    }
  ): boolean {
    const existing = this.components.get(id);
    if (!existing) return false;
    if (options.name !== undefined) existing.name = options.name;
    if (options.description !== undefined) existing.description = options.description;
    if (options.actions !== undefined) {
      existing.actions = options.actions.map((a) => ({
        id: a.id,
        label: a.label,
        description: a.description,
        paramSchema: a.paramSchema,
        // ⚠ CLOSED FIELD LIST. Any field added to `ComponentAction` and not
        // listed here is dropped at registration time, silently: the literal
        // stays assignable, the serializer still runs, the field is simply
        // never there. Phase 3 added no field (it changed `handler`'s arity,
        // and `handler` is already copied); Phase 4's `effect` and Phase 5's
        // `signature` are the next two and are carried below. Prove additions
        // by round-trip, not typecheck.
        effect: a.effect,
        signature: a.signature,
        handler: a.handler,
      }));
    }
    if (options.elementIds !== undefined) existing.elementIds = options.elementIds;
    if (options.getState !== undefined) existing.getState = options.getState;
    if (options.getComputed !== undefined) existing.getComputed = options.getComputed;
    if (options.scope !== undefined) existing.scope = options.scope;
    return true;
  }

  /**
   * Register a component
   */
  registerComponent(
    id: string,
    options: {
      name: string;
      description?: string;
      actions?: Array<{
        id: string;
        label?: string;
        description?: string;
        paramSchema?: Record<string, unknown>;
        /**
         * Phase 4 (same plan): the safety annotation, overriding the static
         * `STANDARD_ACTION_EFFECTS` verb map. Structural for the same reason
         * `handler` is — this signature inlines the action shape rather than
         * importing `ComponentAction`.
         */
        effect?: IREffect;
        /**
         * Phase 5 (plan
         * `2026-09-04-effect-calculus-joins-the-component-action-registry`):
         * the D3 effect signature — what this action predicts will change.
         * Runtime-only (it holds a closure), so it never reaches the wire;
         * it must still be named in this inlined signature or an author
         * simply cannot pass one, and named in the map below or it is
         * dropped at registration time.
         */
        signature?: EffectSignature;
        /**
         * Phase 3 (plan 2026-08-20-ui-bridge-action-declaration-shape): the
         * second argument is the `ActionHandlerOptions` bag carrying the
         * cancellation signal. Kept structural (not `ActionHandler`) to match
         * the pre-existing shape of this inlined signature; a 1-arity handler
         * stays assignable.
         */
        handler: (
          params?: unknown,
          options?: { signal?: AbortSignal }
        ) => unknown | Promise<unknown>;
      }>;
      elementIds?: string[];
      getState?: StateGetter<Record<string, unknown>>;
      getComputed?: () => Record<string, unknown>;
      /**
       * Phase 3.1 discoverability scope (plan 2026-05-03). Default behavior
       * is `'route'` (treated as undefined here — component shows up only
       * while its mounting page is active). Pass `'global'` to advertise
       * intended cross-route availability.
       */
      scope?: 'global' | 'route';
    }
  ): RegisteredComponent {
    const registered: RegisteredComponent = {
      id,
      name: options.name,
      description: options.description,
      actions:
        options.actions?.map((a) => ({
          id: a.id,
          label: a.label,
          description: a.description,
          paramSchema: a.paramSchema,
          // ⚠ CLOSED FIELD LIST — see the note on `updateComponent`'s twin
          // above. A new `ComponentAction` field must be added here too or it
          // never reaches `RegisteredComponent`.
          effect: a.effect,
          signature: a.signature,
          handler: a.handler,
        })) ?? [],
      elementIds: options.elementIds,
      registeredAt: Date.now(),
      mounted: true,
      getState: options.getState,
      getComputed: options.getComputed,
      scope: options.scope,
    };

    this.components.set(id, registered);
    this.emit('component:registered', { id, name: options.name });

    return registered;
  }

  /**
   * Unregister a component
   */
  unregisterComponent(id: string): boolean {
    const component = this.components.get(id);
    if (component) {
      component.mounted = false;
      this.components.delete(id);
      this.emit('component:unregistered', { id });
      return true;
    }
    return false;
  }

  /**
   * Get a registered component
   */
  getComponent(id: string): RegisteredComponent | undefined {
    return this.components.get(id);
  }

  /**
   * Get all registered components
   */
  getAllComponents(): RegisteredComponent[] {
    return Array.from(this.components.values());
  }

  /**
   * Get the current state and computed properties of a component
   */
  getComponentState(id: string): ComponentStateResponse | null {
    const component = this.components.get(id);
    if (!component || !component.mounted) {
      return null;
    }

    return {
      state: component.getState?.() ?? {},
      computed: component.getComputed?.() ?? {},
      timestamp: Date.now(),
    };
  }

  /**
   * Register a workflow
   */
  registerWorkflow(workflow: Workflow): Workflow {
    this.workflows.set(workflow.id, workflow);
    this.notifyStoreListeners();
    return workflow;
  }

  /**
   * Unregister a workflow
   */
  unregisterWorkflow(id: string): boolean {
    const deleted = this.workflows.delete(id);
    if (deleted) this.notifyStoreListeners();
    return deleted;
  }

  /**
   * Get a workflow
   */
  getWorkflow(id: string): Workflow | undefined {
    return this.workflows.get(id);
  }

  /**
   * Get all workflows
   */
  getAllWorkflows(): Workflow[] {
    return Array.from(this.workflows.values());
  }

  // ==========================================================================
  // State Management — each method delegates to the same-named method of
  // `UIStateGraph` (`./registry-ui-states`), which documents it.
  // ==========================================================================

  registerState(state: UIState): UIState {
    return this.uiStates.registerState(state);
  }

  /** Update a state's stored options in place (see `UIStateGraph.updateState`). */
  updateState(state: UIState): boolean {
    return this.uiStates.updateState(state);
  }

  unregisterState(id: string): boolean {
    return this.uiStates.unregisterState(id);
  }

  getState(id: string): UIState | undefined {
    return this.uiStates.getState(id);
  }

  getAllStates(): UIState[] {
    return this.uiStates.getAllStates();
  }

  registerStateGroup(group: UIStateGroup): UIStateGroup {
    return this.uiStates.registerStateGroup(group);
  }

  updateStateGroup(group: UIStateGroup): boolean {
    return this.uiStates.updateStateGroup(group);
  }

  unregisterStateGroup(id: string): boolean {
    return this.uiStates.unregisterStateGroup(id);
  }

  getStateGroup(id: string): UIStateGroup | undefined {
    return this.uiStates.getStateGroup(id);
  }

  getAllStateGroups(): UIStateGroup[] {
    return this.uiStates.getAllStateGroups();
  }

  registerTransition(transition: UITransition): UITransition {
    return this.uiStates.registerTransition(transition);
  }

  updateTransition(transition: UITransition): boolean {
    return this.uiStates.updateTransition(transition);
  }

  unregisterTransition(id: string): boolean {
    return this.uiStates.unregisterTransition(id);
  }

  getTransition(id: string): UITransition | undefined {
    return this.uiStates.getTransition(id);
  }

  getAllTransitions(): UITransition[] {
    return this.uiStates.getAllTransitions();
  }

  getActiveStates(): string[] {
    return this.uiStates.getActiveStates();
  }

  isStateActive(id: string): boolean {
    return this.uiStates.isStateActive(id);
  }

  activateState(id: string): boolean {
    return this.uiStates.activateState(id);
  }

  deactivateState(id: string): boolean {
    return this.uiStates.deactivateState(id);
  }

  activateStates(ids: string[]): string[] {
    return this.uiStates.activateStates(ids);
  }

  deactivateStates(ids: string[]): string[] {
    return this.uiStates.deactivateStates(ids);
  }

  activateStateGroup(groupId: string): string[] {
    return this.uiStates.activateStateGroup(groupId);
  }

  deactivateStateGroup(groupId: string): string[] {
    return this.uiStates.deactivateStateGroup(groupId);
  }

  canExecuteTransition(transitionId: string): boolean {
    return this.uiStates.canExecuteTransition(transitionId);
  }

  async executeTransition(transitionId: string): Promise<TransitionResult> {
    return this.uiStates.executeTransition(transitionId);
  }

  /**
   * Find a path from current state to target states (a simple BFS; see
   * `UIStateGraph.findPath`).
   */
  findPath(targetStates: string[]): PathResult {
    return this.uiStates.findPath(targetStates);
  }

  async navigateTo(targetStates: string[]): Promise<NavigationResult> {
    return this.uiStates.navigateTo(targetStates);
  }

  createStateSnapshot(): StateSnapshot {
    return this.uiStates.createStateSnapshot();
  }

  /**
   * Whether this registry instance has ever had an element register in its
   * lifetime. Sticky — flips true on first `registerElement` and stays true
   * until `clear()`.  Exposed primarily for tests; production code should
   * read `BridgeSnapshot.registration.everHadRegistrations`.
   */
  hasEverHadRegistrations(): boolean {
    return this.everHadRegistrationsFlag;
  }

  /**
   * Mark `source` as counting but not yet measured. Until its first
   * {@link reportContentDropped}, {@link getContentDropped} answers `undefined`
   * (UNKNOWN) and the snapshot omits `contentDropped`: a source that has not
   * looked has not said that nothing was dropped.
   */
  beginContentCount(source: string): void {
    this.contentDroppedBySource.set(source, null);
  }

  /**
   * Record the content elements `source` found registrable (they passed
   * `shouldRegisterContent`) but refused a row because its cap was full. This is
   * the source's whole current set, not an increment: a later report from the
   * same source replaces it. The registry keeps a copy; only its size is served.
   */
  reportContentDropped(source: string, refused: Iterable<HTMLElement | SVGElement>): void {
    this.contentDroppedBySource.set(source, new Set(refused));
  }

  /**
   * Withdraw `source` entirely (an unmounted hook, a stopped seeder): what it
   * refused is no longer anyone's claim about the page.
   */
  endContentCount(source: string): void {
    this.contentDroppedBySource.delete(source);
  }

  /**
   * Registrable content elements on the page with no row because a cap refused
   * them: the union of every source's refused set, less elements that have left
   * the page or that any source has since given a row. `undefined` while any
   * source is pending (UNKNOWN); 0 when no source refused anything.
   */
  getContentDropped(): number | undefined {
    const refused = new Set<HTMLElement | SVGElement>();
    for (const set of this.contentDroppedBySource.values()) {
      if (set === null) return undefined;
      set.forEach((el) => refused.add(el));
    }
    if (refused.size === 0) return 0;
    const held = new Set<HTMLElement | SVGElement>();
    // A geometry element holds no node: its `element` is a host it shares.
    for (const row of this.allElements()) {
      if (!isGeometryElement(row)) held.add(row.element);
    }
    let dropped = 0;
    refused.forEach((el) => {
      if (el.isConnected && !held.has(el)) dropped++;
    });
    return dropped;
  }

  /**
   * Per-route counts of currently-registered elements, plus the ids that
   * make up each count. Returns a plain object copy so callers can't mutate
   * internal state. Elements with an undefined route are omitted. Exposed
   * primarily for tests; production code should read
   * `BridgeSnapshot.registration.byRoute`.
   *
   * Each value is `{ count: number; ids: string[] }`. The `count` field
   * mirrors the prior `Record<string, number>` shape (kept verbatim so
   * existing readers like the cross-route 404 hint can detect coverage),
   * and `ids` enumerates the element ids registered on that route at
   * snapshot time. Phase 1.2 — see plan dated 2026-05-03.
   */
  getCountsByRoute(): Record<string, { count: number; ids: string[] }> {
    // Merge across windows: `count` is the SUM of per-window counts, `ids` is
    // their UNION. For a single (default) window this is byte-identical to the
    // pre-window-aware output — one bucket, count === ids.length, same
    // route-insertion and id-insertion order. With multiple windows the same
    // id can appear in two windows, so `count` may exceed `ids.length`.
    const counts = new Map<string, number>();
    const idsByRoute = new Map<string, Set<string>>();
    for (const byRoute of this.routeIdsByWindow.values()) {
      for (const [route, idSet] of byRoute) {
        // Empty-string key = undefined-route bucket — exclude from the
        // user-visible map so it never shows up as `"": { ... }`.
        if (route === '') continue;
        counts.set(route, (counts.get(route) ?? 0) + idSet.size);
        let merged = idsByRoute.get(route);
        if (!merged) {
          merged = new Set();
          idsByRoute.set(route, merged);
        }
        for (const id of idSet) merged.add(id);
      }
    }
    const out: Record<string, { count: number; ids: string[] }> = {};
    for (const [route, count] of counts) {
      if (count > 0) {
        out[route] = { count, ids: Array.from(idsByRoute.get(route) ?? []) };
      }
    }
    return out;
  }

  /**
   * Per-window breakdown of {@link getCountsByRoute}, keyed first by
   * `windowLabel` then by route. Within each window `count === ids.length`.
   * The empty-string (undefined-route) bucket and any window with no routed
   * elements are omitted. Backs `BridgeSnapshot.registration.byRoutePerWindow`.
   */
  getCountsByRoutePerWindow(): Record<string, Record<string, { count: number; ids: string[] }>> {
    const out: Record<string, Record<string, { count: number; ids: string[] }>> = {};
    for (const [windowLabel, byRoute] of this.routeIdsByWindow) {
      const routes: Record<string, { count: number; ids: string[] }> = {};
      for (const [route, idSet] of byRoute) {
        if (route === '') continue;
        if (idSet.size > 0) {
          routes[route] = { count: idSet.size, ids: Array.from(idSet) };
        }
      }
      if (Object.keys(routes).length > 0) out[windowLabel] = routes;
    }
    return out;
  }

  /**
   * Run every registered snapshot enricher onto `snapshot` and stamp its
   * identity: the public entry for callers that build a snapshot shape outside
   * `createSnapshot{,Async}` (see `runSnapshotEnrichers` in `./registry-snapshot`).
   */
  runSnapshotEnrichers(
    snapshot: BridgeSnapshot,
    options: { getActiveTab?: () => string | null | undefined } = {}
  ): void {
    runSnapshotEnrichers(this.snapshotHost, snapshot, options);
  }

  /**
   * The identity of the most recent snapshot this registry stamped, or `null`
   * if it has never stamped one.
   *
   * `null` is UNKNOWN, not "fresh" — a caller may legitimately hold a snapshot
   * id that was minted by a different registry instance (or a different
   * process entirely, since the id is content-addressed). Consumers must treat
   * the absence of a stamped identity as "cannot judge".
   */
  getLastSnapshotIdentity(): SnapshotIdentity | null {
    return this.lastSnapshotIdentity;
  }

  /**
   * The `count` + `generation` half of the snapshot signature, from the LIVE
   * element set (see `computeLiveMountFold` in `./registry-snapshot`).
   */
  computeLiveMountFold(): { count: number; generation: string; mountEvidence: number } {
    return computeLiveMountFold(this);
  }

  /**
   * Mint and record the identity a snapshot taken now would carry, without
   * serializing one (see `mintSnapshotIdentity` in `./registry-snapshot`).
   */
  mintSnapshotIdentity(): SnapshotIdentity {
    return mintSnapshotIdentity(this.snapshotHost);
  }

  /** Create a snapshot of the current state */
  createSnapshot(options: SnapshotBuildOptions = {}): BridgeSnapshot {
    return createSnapshot(this.snapshotHost, options);
  }

  /**
   * Create a snapshot asynchronously, in batches that yield to the main thread
   * (see `createSnapshotAsync` in `./registry-snapshot`).
   */
  async createSnapshotAsync(
    batchSize = 50,
    options: SnapshotBuildOptions = {}
  ): Promise<BridgeSnapshot> {
    return createSnapshotAsync(this.snapshotHost, batchSize, options);
  }

  /**
   * Clear all registrations: elements, components, workflows, states, state
   * groups, transitions, active states, the route tally, the
   * `everHadRegistrations` latch, the last snapshot identity, and every
   * source's content-dropped count (made pending).
   *
   * It KEEPS what belongs to a subscriber rather than to the registered page:
   * the `on()` event listeners and the `discoveryRescanners`. Each is removed
   * by the closure its subscriber was handed, and dropping one here would
   * leave that subscriber silently deaf for the rest of the registry's life.
   * The `subscribe()` store listeners are kept too, and woken: the cached
   * snapshot is dropped and they are notified after the microtask, so a
   * `useSyncExternalStore` consumer sees the teardown.
   *
   * Subscribers are NOT told about the dropped rows: no `element:unregistered`
   * (or other per-row event) is emitted for them. `clear()` is a teardown for
   * tests and hosts. Its production caller is the injected runtime's dispose
   * (`injected/bootstrap.ts`), which reaches it through
   * {@link resetGlobalRegistryIfOwnedBy} -> {@link resetGlobalRegistry}, and
   * only while the global registry is still the one that runtime created. The
   * React provider never calls it, and `useAutoRegister`'s route-change reset
   * releases its own rows one by one instead.
   */
  clear(): void {
    this.elementsByWindow.clear();
    this.components.clear();
    this.workflows.clear();
    this.uiStates.clear();
    // F3: a full `clear()` is an explicit teardown — unlike per-element
    // unregister it resets the route tally AND the sticky latch, matching
    // the lifetime semantics expected after `resetGlobalRegistry()`.
    this.routeIdsByWindow.clear();
    this.everHadRegistrationsFlag = false;
    // The rows a cap refused were refused against what this teardown removed.
    // Every known source becomes pending, so the count reads UNKNOWN until each
    // has measured again — never a 0 nobody measured.
    for (const source of this.contentDroppedBySource.keys()) {
      this.contentDroppedBySource.set(source, null);
    }
    // Same lifetime semantics as the latch above: a full teardown means this
    // registry has never been snapshotted again, which is UNKNOWN rather than
    // a stale identity the action path could reject against.
    this.lastSnapshotIdentity = null;
    // `eventListeners` and `discoveryRescanners` are NOT cleared: each belongs
    // to the subscriber or discovery that installed it, which outlives this
    // teardown and removes it itself.
    this.notifyStoreListeners();
  }

  /**
   * Get registry statistics
   */
  getStats(): {
    elementCount: number;
    componentCount: number;
    workflowCount: number;
    mountedElementCount: number;
    mountedComponentCount: number;
    stateCount: number;
    stateGroupCount: number;
    transitionCount: number;
    activeStateCount: number;
  } {
    const elements = this.getAllElements();
    const components = this.getAllComponents();

    return {
      elementCount: elements.length,
      componentCount: components.length,
      workflowCount: this.workflows.size,
      mountedElementCount: elements.filter((e) => e.mounted).length,
      mountedComponentCount: components.filter((c) => c.mounted).length,
      ...this.uiStates.counts(),
    };
  }
}

/**
 * Default global registry instance.
 *
 * ── Why this lives on `globalThis` instead of module scope ────────────────
 *
 * The SDK is published with multiple subpath exports (./, ./core, ./react,
 * ./ai, …) and each subpath is bundled independently by tsup. A consumer
 * that imports `getGlobalRegistry` from `@qontinui/ui-bridge` (root) loads
 * `dist/index.mjs`; an import from `@qontinui/ui-bridge/core` loads
 * `dist/core/index.mjs`; and so on. Each bundle *physically duplicates* the
 * registry module's source — including any `let globalRegistry = null`
 * declaration. With a module-scope binding, every bundle would have its
 * own private slot and `setGlobalRegistry` calls in one bundle would be
 * invisible to `getGlobalRegistry` callers in another. That is exactly the
 * 193-vs-118 element divergence reported between `/control/snapshot` (which
 * iterates the React-context registry) and `/ui-bridge/ai/find` (which
 * reads the global singleton): the runner pulls `useBuildIdWatcher` from
 * `@qontinui/ui-bridge/react` and other code from the root entry, so two
 * different `globalRegistry` slots ended up in flight.
 *
 * Storing the slot on a Symbol-keyed `globalThis` property fixes this:
 * every bundle's `getGlobalRegistry`/`setGlobalRegistry` reads and writes
 * the same global property, no matter how many SDK-bundle copies are loaded.
 * Symbol.for('@qontinui/ui-bridge/registry') is intentionally cross-realm
 * stable so even when two copies of the registry source are bundled into
 * separate vite chunks, they coordinate through the well-known symbol key.
 */
const REGISTRY_KEY = Symbol.for('@qontinui/ui-bridge/globalRegistry');

interface GlobalRegistrySlot {
  [REGISTRY_KEY]?: UIBridgeRegistry | null;
}

function getRegistrySlot(): GlobalRegistrySlot {
  return globalThis as GlobalRegistrySlot;
}

/**
 * Get or create the global registry.
 *
 * Reads from the cross-bundle `globalThis[Symbol.for(...)]` slot so every
 * SDK bundle shares one live instance, then lazily creates one if no
 * provider has yet called `setGlobalRegistry`.
 */
export function getGlobalRegistry(): UIBridgeRegistry {
  const slot = getRegistrySlot();
  let current = slot[REGISTRY_KEY] ?? null;
  if (!current) {
    current = new UIBridgeRegistry();
    slot[REGISTRY_KEY] = current;
  }
  return current;
}

/**
 * Set the global registry.
 *
 * Writes the cross-bundle `globalThis[Symbol.for(...)]` slot so subsequent
 * `getGlobalRegistry()` calls — from any bundle — see this exact instance.
 * Called by `UIBridgeProviderInit.initializeUIBridge` and re-asserted on
 * every mount of `UIBridgeProvider` (see the useEffect there) so a remount
 * never strands the global at a torn-down instance.
 */
export function setGlobalRegistry(registry: UIBridgeRegistry): void {
  const slot = getRegistrySlot();
  slot[REGISTRY_KEY] = registry;
}

/**
 * Call `onChange` each time a different registry is installed as the global one
 * (`null` when the slot is cleared). Returns a function that stops observing.
 *
 * Observes the slot itself, as an accessor property, not `setGlobalRegistry`:
 * the page's provider writes the slot through the page's own copy of this
 * module, which may be another SDK version. The listener runs inside that
 * write, so what it throws is swallowed: an observer must not break the page's
 * provider.
 */
export function observeGlobalRegistry(
  onChange: (registry: UIBridgeRegistry | null) => void
): () => void {
  const slot = getRegistrySlot();
  const previous = Object.getOwnPropertyDescriptor(slot, REGISTRY_KEY);
  let current = slot[REGISTRY_KEY] ?? null;
  let observing = true;
  const get = (): UIBridgeRegistry | null => current;
  Object.defineProperty(slot, REGISTRY_KEY, {
    configurable: true,
    enumerable: previous?.enumerable ?? true,
    get,
    set(next: UIBridgeRegistry | null | undefined) {
      const changed = (next ?? null) !== current;
      current = next ?? null;
      // Pass the write on to an observer installed before this one.
      previous?.set?.call(slot, next);
      if (!changed || !observing) return;
      try {
        onChange(current);
      } catch {
        // See above: never into the page's own write.
      }
    },
  });
  return () => {
    observing = false;
    // Another observer installed since still wraps this one: leave the chain.
    if (Object.getOwnPropertyDescriptor(slot, REGISTRY_KEY)?.get !== get) return;
    if (previous?.set) {
      Object.defineProperty(slot, REGISTRY_KEY, previous);
    } else {
      Object.defineProperty(slot, REGISTRY_KEY, {
        configurable: true,
        enumerable: previous?.enumerable ?? true,
        writable: true,
        value: current,
      });
    }
  };
}

/**
 * Reset the global registry.
 *
 * Clears the live instance and removes the cross-bundle slot so the next
 * `getGlobalRegistry()` lazily creates a fresh one. Tests use this, and in
 * production the injected runtime's dispose (`injected/bootstrap.ts`) reaches
 * it through {@link resetGlobalRegistryIfOwnedBy}, only while the global is
 * still the registry that runtime created. The provider deliberately does NOT
 * call this on unmount to avoid stranding sibling consumers at a torn-down
 * singleton mid-lifecycle.
 */
export function resetGlobalRegistry(): void {
  const slot = getRegistrySlot();
  const current = slot[REGISTRY_KEY] ?? null;
  current?.clear();
  slot[REGISTRY_KEY] = null;
}

/**
 * Reset the global registry only while it is still `registry`, so an owner
 * tearing itself down never clears a successor's. Returns whether it reset.
 */
export function resetGlobalRegistryIfOwnedBy(registry: UIBridgeRegistry): boolean {
  if ((getRegistrySlot()[REGISTRY_KEY] ?? null) !== registry) return false;
  resetGlobalRegistry();
  return true;
}
