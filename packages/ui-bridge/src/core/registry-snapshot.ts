/**
 * Registry snapshot assembly — the run path of the enricher slots
 * (`runSnapshotEnrichers`, `runEnrichers`), the identity stamp every
 * snapshot-shaped payload ends with, and `createSnapshot` /
 * `createSnapshotAsync`.
 *
 * Moved out of `./registry` (plan `2026-12-14-game-bridge-residue-followups`
 * Phase 11b) unchanged. The enricher maps stay `UIBridgeRegistry` fields: the
 * registry hands these functions a {@link RegistrySnapshotHost} that reads them,
 * and its public snapshot methods delegate here. `./registry` is imported as a
 * type only, so there is no runtime cycle.
 */

import type { BridgeSnapshot, SnapshotEnrichers, SnapshotEnricher } from './types';
import type { UIBridgeRegistry } from './registry';
import { withSiblingIndexPass } from './sibling-index';
import { withVisibilityPass } from './element-state';
import {
  computeMountFold,
  computeSnapshotIdentity,
  type SnapshotIdentity,
} from './snapshot-signature';
import { domRowsOnly } from './geometry-element';
import {
  serializeRegisteredElement,
  serializeRegisteredComponent,
  captureDocumentVisibility,
} from './registry-serialize';

/**
 * What the snapshot path reads from its registry beyond the public API: the
 * enricher slots (read on every access, since `setEnrichers` replaces the
 * object), the `verbose` option, the element count and window check, and the
 * one writer of the registry's last snapshot identity.
 */
export interface RegistrySnapshotHost {
  readonly registry: UIBridgeRegistry;
  readonly enrichers: SnapshotEnrichers;
  readonly snapshotExtras: ReadonlyMap<string, SnapshotEnricher>;
  readonly verbose: boolean | undefined;
  elementCount(): number;
  hasNonDefaultWindow(): boolean;
  recordSnapshotIdentity(identity: SnapshotIdentity): void;
}

/**
 * A snapshot before its identity has been stamped.
 *
 * `snapshotId` and `signature` are REQUIRED on {@link BridgeSnapshot} — a
 * snapshot without an identity is exactly the hole this plan closed, so they
 * are not optional. They are assigned in exactly ONE place,
 * `stampSnapshotIdentity`, at the tail of `runEnrichers`. The builders below
 * therefore type their local literal without them and hand the draft to the
 * funnel that completes it.
 */
type UnstampedSnapshot = Omit<BridgeSnapshot, 'snapshotId' | 'signature'>;

/** The options `createSnapshot` and `createSnapshotAsync` take. */
export interface SnapshotBuildOptions {
  componentBasePath?: string;
  /**
   * Optional provider for the snapshot's `activeTab` field. Apps that
   * own their own tab system (the runner) inject the active tab id here.
   * Returning a falsy value or omitting the provider leaves the field
   * undefined. `createSnapshotAsync` invokes it once at the end of the
   * snapshot build so it observes the same wall-clock as the registration
   * metadata.
   */
  getActiveTab?: () => string | null | undefined;
  /**
   * The focused window's label for multi-window hosts. ADDITIVE — when
   * provided it is emitted as `BridgeSnapshot.activeWindowLabel`; omitted
   * entirely otherwise so single-window snapshots stay byte-identical.
   */
  activeWindowLabel?: string;
}

/**
 * Build the {@link RegistrySnapshotHost} a registry hands this module: each
 * read is a closure over the registry's own fields, called on every access.
 */
export function createRegistrySnapshotHost(
  registry: UIBridgeRegistry,
  reads: {
    enrichers: () => SnapshotEnrichers;
    snapshotExtras: () => ReadonlyMap<string, SnapshotEnricher>;
    verbose: () => boolean | undefined;
    elementCount: () => number;
    hasNonDefaultWindow: () => boolean;
    recordSnapshotIdentity: (identity: SnapshotIdentity) => void;
  }
): RegistrySnapshotHost {
  return {
    registry,
    get enrichers() {
      return reads.enrichers();
    },
    get snapshotExtras() {
      return reads.snapshotExtras();
    },
    get verbose() {
      return reads.verbose();
    },
    elementCount: reads.elementCount,
    hasNonDefaultWindow: reads.hasNonDefaultWindow,
    recordSnapshotIdentity: reads.recordSnapshotIdentity,
  };
}

/**
 * Build the F3 registration-diagnostics metadata for a snapshot. Shared
 * by `createSnapshot` and `createSnapshotAsync` so both paths emit the
 * same shape.
 */
export function buildRegistrationMetadata(host: RegistrySnapshotHost): {
  totalRegistered: number;
  everHadRegistrations: boolean;
  byRoute: Record<string, { count: number; ids: string[] }>;
  byRoutePerWindow?: Record<string, Record<string, { count: number; ids: string[] }>>;
  contentDropped?: number;
} {
  const meta: {
    totalRegistered: number;
    everHadRegistrations: boolean;
    byRoute: Record<string, { count: number; ids: string[] }>;
    byRoutePerWindow?: Record<string, Record<string, { count: number; ids: string[] }>>;
    contentDropped?: number;
  } = {
    totalRegistered: host.elementCount(),
    everHadRegistrations: host.registry.hasEverHadRegistrations(),
    byRoute: host.registry.getCountsByRoute(),
  };
  // Absent while a counting source has not measured: UNKNOWN, not 0.
  const contentDropped = host.registry.getContentDropped();
  if (contentDropped !== undefined) meta.contentDropped = contentDropped;
  // Only attach the per-window breakdown when a non-default window is in
  // play, so single-window hosts keep emitting the byte-identical
  // pre-window-aware registration shape (no extra key).
  if (host.hasNonDefaultWindow()) {
    meta.byRoutePerWindow = host.registry.getCountsByRoutePerWindow();
  }
  return meta;
}

/**
 * Best-effort read of the current page route. Matches the default source
 * `registerElement` uses, so the snapshot's top-level `route` lines up
 * with the `byRoute` keys under normal operation.
 */
export function currentRoute(): string | undefined {
  if (typeof window !== 'undefined' && window.location?.pathname) {
    return window.location.pathname;
  }
  return undefined;
}

/**
 * Resolve the optional `activeTab` field for a snapshot. Applications that
 * decouple their visible pane from `window.location` (e.g. the runner's
 * tab-based shell) supply a `getActiveTab` callback in the snapshot options;
 * the SDK itself has no concept of "tab", so without a provider the field
 * stays undefined and non-tab-based consumers are unaffected. Errors thrown
 * by the provider are swallowed so a buggy host can never break the rest of
 * the snapshot.
 */
function resolveActiveTab(getActiveTab?: () => string | null | undefined): string | undefined {
  if (!getActiveTab) return undefined;
  try {
    const value = getActiveTab();
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Run every registered snapshot enricher (canonical + pluggable extras) and
 * mutate `snapshot` in place with their output. Each call is wrapped in its
 * own try/catch so a misbehaving tracker can never break the rest of the
 * snapshot. Shared by `createSnapshot` and `createSnapshotAsync` so both
 * paths emit identically-enriched output.
 *
 * This is the public entry point (the registry's `runSnapshotEnrichers` method
 * delegates here) for callers that build a snapshot shape outside
 * `createSnapshot{,Async}` (e.g. the relay/WS dispatcher in
 * `commandHandlers.getControlSnapshot`, which keeps a richer workflow +
 * component shape but still wants the seven canonical fields). Routing both
 * shapes through this single helper keeps the snapshot-two-channel-drift class
 * structurally impossible — see memory note
 * `proj_issue_snapshot_two_channel_drift.md`.
 */
export function runSnapshotEnrichers(
  host: RegistrySnapshotHost,
  snapshot: BridgeSnapshot,
  options: { getActiveTab?: () => string | null | undefined } = {}
): void {
  runEnrichers(host, snapshot, options);
}

/**
 * Stamp `snapshotId` + `signature` onto a snapshot and record the result as
 * this registry's most recent snapshot identity.
 *
 * Called at the tail of {@link runEnrichers}, which is deliberately the LAST
 * thing every snapshot-shaped payload does — `createSnapshot`,
 * `createSnapshotAsync` and the relay's `getControlSnapshot` all funnel
 * through it. Putting the stamp anywhere else would recreate the
 * snapshot-two-channel drift class that funnel exists to prevent (see memory
 * note `proj_issue_snapshot_two_channel_drift.md`), and stamping *after* the
 * custom enrichers means the identity covers the element array as the caller
 * will actually see it, even if an enricher rewrote it.
 *
 * The fold itself is `core/snapshot-signature.ts` — see it for the normative
 * spec and for the millisecond residual this inherits.
 */
export function stampSnapshotIdentity(host: RegistrySnapshotHost, snapshot: BridgeSnapshot): void {
  const identity = computeSnapshotIdentity(snapshot.elements ?? []);
  snapshot.snapshotId = identity.snapshotId;
  snapshot.signature = identity.signature;
  host.recordSnapshotIdentity(identity);
}

/**
 * Recompute the `count` + `generation` half of the snapshot signature from
 * the LIVE element set, without serializing anything.
 *
 * This is the arm the action path can afford: the generation fold reads only
 * `id` and `registeredAt`, both plain fields on a `RegisteredElement`, so it
 * costs no `getState()` calls and forces no layout. Because
 * `serializeRegisteredElement` emits those two fields verbatim, this
 * reproduces a stamped snapshot's `generation` exactly when nothing has
 * changed — it is a cheaper projection of the same spec, not a second
 * definition of it.
 *
 * What it deliberately does NOT recompute is `content`, which would need
 * `state.textContent` / `state.ariaPressed` per element. See
 * `computeMountFold` for why.
 *
 * `mountEvidence` comes back too, and on this path it is effectively a
 * health check rather than a variable: every `RegisteredElement` is stamped
 * with a `registeredAt` at registration, so a live fold over a non-empty
 * registry always has full evidence. A **zero** here therefore means the
 * registry is empty — nothing to testify about — and the freshness gate must
 * report that as "cannot judge", not as "nothing remounted".
 */
export function computeLiveMountFold(registry: UIBridgeRegistry): {
  count: number;
  generation: string;
  mountEvidence: number;
} {
  return computeMountFold(registry.getAllElements());
}

/**
 * Enricher run used by `createSnapshot` and `createSnapshotAsync`; see
 * {@link runSnapshotEnrichers} for the contract.
 */
export function runEnrichers(
  host: RegistrySnapshotHost,
  snapshot: BridgeSnapshot,
  options: { getActiveTab?: () => string | null | undefined } = {}
): void {
  // Canonical enrichers — each in its own try/catch so a misbehaving tracker
  // can never break the rest of the snapshot.
  if (host.enrichers.navigationTracker) {
    try {
      snapshot.page = host.enrichers.navigationTracker.getSnapshotPageContext();
    } catch (error) {
      if (host.verbose) {
        console.warn(`[ui-bridge] page enricher threw:`, error);
      }
    }
  }
  if (host.enrichers.modalDetector) {
    try {
      snapshot.modalStack = host.enrichers.modalDetector.getSnapshotModalContext();
    } catch (error) {
      if (host.verbose) {
        console.warn(`[ui-bridge] modalStack enricher threw:`, error);
      }
    }
  }
  if (host.enrichers.toastCapture) {
    try {
      snapshot.toasts = host.enrichers.toastCapture.getSnapshotToastContext();
    } catch (error) {
      if (host.verbose) {
        console.warn(`[ui-bridge] toasts enricher threw:`, error);
      }
    }
  }
  // Element pairs are needed by relationships + drag-drop trackers (web-only
  // pattern — they walk the DOM rooted at registered nodes). Build them lazily
  // so registries with neither enricher pay nothing.
  let elementPairs: Array<{ id: string; element: Element }> | null = null;
  const getElementPairs = (): Array<{ id: string; element: Element }> => {
    if (elementPairs === null) {
      // DOM pairs only: a geometry element has no node of its own, and its
      // host paired under every entity's id would read as N copies of the
      // canvas to the relationship and drag-drop detectors.
      elementPairs = domRowsOnly(host.registry.getAllElements()).map((e) => ({
        id: e.id,
        element: e.element,
      }));
    }
    return elementPairs;
  };
  if (host.enrichers.relationshipTracker) {
    try {
      snapshot.relationships =
        host.enrichers.relationshipTracker.getSnapshotRelationshipContext(getElementPairs());
    } catch (error) {
      if (host.verbose) {
        console.warn(`[ui-bridge] relationships enricher threw:`, error);
      }
    }
  }
  if (host.enrichers.dragDropDetector) {
    try {
      snapshot.dragDrop =
        host.enrichers.dragDropDetector.getSnapshotDragDropContext(getElementPairs());
    } catch (error) {
      if (host.verbose) {
        console.warn(`[ui-bridge] dragDrop enricher threw:`, error);
      }
    }
  }
  if (host.enrichers.undoTracker) {
    try {
      snapshot.undoRedo = host.enrichers.undoTracker.getSnapshotUndoContext();
    } catch (error) {
      if (host.verbose) {
        console.warn(`[ui-bridge] undoRedo enricher threw:`, error);
      }
    }
  }
  if (host.enrichers.shortcutTracker) {
    try {
      snapshot.shortcuts = host.enrichers.shortcutTracker.getSnapshotShortcutContext();
    } catch (error) {
      if (host.verbose) {
        console.warn(`[ui-bridge] shortcuts enricher threw:`, error);
      }
    }
  }

  // Custom enrichers — keys assign-merged onto the snapshot.
  if (host.snapshotExtras.size > 0) {
    const ctx = {
      elements: getElementPairs(),
      getActiveTab: options.getActiveTab,
      snapshotSoFar: snapshot,
    };
    for (const [name, fn] of host.snapshotExtras) {
      try {
        const extra = fn(ctx);
        if (extra && typeof extra === 'object') {
          Object.assign(snapshot, extra);
        }
      } catch (error) {
        if (host.verbose) {
          console.warn(`[ui-bridge] snapshot enricher "${name}" threw:`, error);
        }
      }
    }
  }

  // LAST, unconditionally: the identity fold. It has to run after the custom
  // enrichers so the id covers the element array as the caller will actually
  // see it. See `stampSnapshotIdentity`.
  stampSnapshotIdentity(host, snapshot);
}

/**
 * A registered row that can answer the identity fold's two state fields without
 * a full `getState()` (the registry sets it on every row with a DOM node).
 */
export interface WithIdentityState {
  __identityState?: () => { textContent?: unknown; ariaPressed?: unknown };
}

/**
 * The identity `createSnapshot()` would stamp now — same id, same signature,
 * and recorded as this registry's latest, as a snapshot's is — for a caller
 * that needs to attribute a reading and not the snapshot itself. It reads only
 * what the fold reads (`./snapshot-signature`), so it serializes no element.
 *
 * With a custom snapshot enricher registered it takes a real snapshot: an
 * enricher may rewrite `elements`, and the id covers what a caller would see.
 */
export function mintSnapshotIdentity(host: RegistrySnapshotHost): SnapshotIdentity {
  if (host.snapshotExtras.size > 0) {
    const { snapshotId, signature } = createSnapshot(host);
    return { snapshotId, signature };
  }
  const identity = computeSnapshotIdentity(
    host.registry.getAllElements().map((el) => ({
      id: el.id,
      category: el.category,
      state: (el as WithIdentityState).__identityState?.() ?? el.getState(),
      registeredAt: el.registeredAt,
    }))
  );
  host.recordSnapshotIdentity(identity);
  return identity;
}

/**
 * Create a snapshot of the current state
 */
export function createSnapshot(
  host: RegistrySnapshotHost,
  options: SnapshotBuildOptions = {}
): BridgeSnapshot {
  // DOM-scraped labels are copies taken at registration — re-derive them
  // before serializing or the snapshot ships a label that contradicts the
  // `ariaLabel`/`accessibleName` re-derived live in the same entry. See
  // `refreshScrapedText`.
  host.registry.refreshScrapedText();
  const takenAt = Date.now();
  const activeTab = resolveActiveTab(options.getActiveTab);
  const visibility = captureDocumentVisibility();
  const draft: UnstampedSnapshot = {
    timestamp: takenAt,
    snapshotTakenAtMs: takenAt,
    route: currentRoute(),
    ...(activeTab !== undefined ? { activeTab } : {}),
    ...(options.activeWindowLabel !== undefined
      ? { activeWindowLabel: options.activeWindowLabel }
      : {}),
    ...(visibility !== undefined ? { visibility } : {}),
    registration: buildRegistrationMetadata(host),
    elements: withVisibilityPass(() =>
      withSiblingIndexPass(() =>
        host.registry.getAllElements().map((el) => serializeRegisteredElement(el, options))
      )
    ),
    components: host.registry
      .getAllComponents()
      .map((comp) => serializeRegisteredComponent(comp, options)),
    workflows: host.registry.getAllWorkflows().map((wf) => ({
      id: wf.id,
      name: wf.name,
      description: wf.description,
      stepCount: wf.steps.length,
    })),
  };
  // `runEnrichers` stamps `snapshotId`/`signature` last — see
  // `stampSnapshotIdentity`. The cast is the one place the draft is widened.
  const snapshot = draft as BridgeSnapshot;
  runEnrichers(host, snapshot, { getActiveTab: options.getActiveTab });
  return snapshot;
}

/**
 * Create a snapshot asynchronously, processing elements in batches and
 * yielding between them so a page with many registered elements (200-500+)
 * does not block the main thread long enough to raise "Page Unresponsive".
 * Each batch is one visibility pass and one sibling-index pass, so a
 * parent's children are indexed once per batch rather than once per element.
 * Under jsdom, with layout mocked, the per-element sibling scans dominated
 * the cost of a wide parent; that measurement does not speak to what layout
 * reads cost in a browser. The memos are rebuilt per batch because the DOM
 * may change across a yield.
 */
export async function createSnapshotAsync(
  host: RegistrySnapshotHost,
  batchSize = 50,
  options: SnapshotBuildOptions = {}
): Promise<BridgeSnapshot> {
  // See `createSnapshot` — same freshness contract on the batched path.
  host.registry.refreshScrapedText();
  const allElements = host.registry.getAllElements();
  const elementSnapshots: BridgeSnapshot['elements'] = [];

  for (let i = 0; i < allElements.length; i += batchSize) {
    const batch = allElements.slice(i, i + batchSize);
    // One pass per batch: neither memo spans the yield below.
    withVisibilityPass(() =>
      withSiblingIndexPass(() => {
        for (const el of batch) {
          elementSnapshots.push(serializeRegisteredElement(el, options));
        }
      })
    );
    // Yield to main thread between batches to keep UI responsive
    if (i + batchSize < allElements.length) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  // Capture registration metadata AFTER the element loop so counts
  // reflect any (un)registrations that happened during yields — the map
  // is always authoritative.
  const takenAt = Date.now();
  const activeTab = resolveActiveTab(options.getActiveTab);
  const visibility = captureDocumentVisibility();
  const draft: UnstampedSnapshot = {
    timestamp: takenAt,
    snapshotTakenAtMs: takenAt,
    route: currentRoute(),
    ...(activeTab !== undefined ? { activeTab } : {}),
    ...(options.activeWindowLabel !== undefined
      ? { activeWindowLabel: options.activeWindowLabel }
      : {}),
    ...(visibility !== undefined ? { visibility } : {}),
    registration: buildRegistrationMetadata(host),
    elements: elementSnapshots,
    components: host.registry
      .getAllComponents()
      .map((comp) => serializeRegisteredComponent(comp, options)),
    workflows: host.registry.getAllWorkflows().map((wf) => ({
      id: wf.id,
      name: wf.name,
      description: wf.description,
      stepCount: wf.steps.length,
    })),
  };
  // `runEnrichers` stamps `snapshotId`/`signature` last — see
  // `stampSnapshotIdentity`. The cast is the one place the draft is widened.
  const snapshot = draft as BridgeSnapshot;
  runEnrichers(host, snapshot, { getActiveTab: options.getActiveTab });
  return snapshot;
}
