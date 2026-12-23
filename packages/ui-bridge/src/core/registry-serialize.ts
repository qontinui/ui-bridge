/**
 * Registry serialization — the one projection of a registered element or
 * component into its snapshot entry, plus the snapshot-time reads it shares
 * with `UIBridgeRegistry` (a fresh bbox, the document's visibility).
 *
 * Moved out of `./registry` (plan `2026-12-14-game-bridge-residue-followups`
 * Phase 11b) unchanged; `./registry` re-exports every name it exported before,
 * so `from './core/registry'` keeps resolving. This module imports nothing from
 * `./registry`.
 */

import type {
  RegisteredElement,
  RegisteredComponent,
  ElementState,
  BridgeSnapshot,
  ElementBbox,
} from './types';
import { createStableRef } from './stable-ref';
import {
  verdictOf,
  elementRedaction,
  scrubContentByVerdict,
  scrubMediaMetadata,
} from './redaction';
import {
  computeAriaLabel,
  resolveAccessibleName,
  computeVisibleText,
  registeredRowRole,
  type ResolvedAccessibleName,
} from './a11y';
import { serializeElementCustomActions } from './element-actions';
import {
  GEOMETRY_TAG_NAME,
  geometryBbox,
  geometryElementState,
  geometryEntityKindField,
  geometryName,
  isGeometryElement,
  readGeometry,
  type GeometryRegisteredElement,
} from './geometry-element';

/**
 * A geometry-backed element's state from one `reading` (see
 * `./geometry-element`), plus the action overlay `refreshElement` keeps on
 * every registration. Shared by `getState()` and the serializer so a row's
 * `state`, `bbox` and `visible` come from the SAME reading.
 *
 * The §4.6 provenance is stamped from the HOST: an entity drawn inside a
 * `data-bridge-redact` canvas is inside that boundary, and every DOM-less arm
 * (`verdictFromState`) recovers the verdict from this stamp — an unstamped
 * state reads as "not redacted" (see `elementRedaction`).
 */
export function geometryStateWithOverlay(
  el: GeometryRegisteredElement,
  reading: ReturnType<typeof readGeometry>
): ElementState {
  const state = geometryElementState(reading);
  const redaction = elementRedaction(el.element);
  if (redaction) state.redaction = redaction;
  const overlay = (el as { __stateOverridesRef?: { value: Partial<ElementState> | undefined } })
    .__stateOverridesRef?.value;
  return overlay ? ({ ...state, ...overlay } as ElementState) : state;
}

/**
 * Re-measure an element's bounding box at snapshot time. The cached
 * `el.bbox` maintained by the bbox tracker can go stale between
 * measurements: a `ResizeObserver` only fires for the element that
 * resized, so a sibling that merely *translates* (flex re-layout when a
 * neighbor grows/shrinks, tab reorder, …) keeps its old `x`/`width` in the
 * registry — which is how a `no_overlap` audit once saw three terminal
 * tabs report `w=260` (the CSS `max-width`) while their real flex-shrunk
 * pitch was ~214px (qontinui-runner#186). Snapshots are the trust boundary
 * for audits, so they must reflect the DOM *now*, not at last observation.
 *
 * Returns `null` when there is no fresh signal — element detached, no
 * `getBoundingClientRect` (non-DOM env), or a zero-size rect (hidden
 * element, or jsdom's stub rect in tests). Callers fall back to the cached
 * tracker value in that case, preserving the lazy-tracking contract that
 * off-screen elements retain their last-known bbox.
 */
export function measureFreshBbox(
  element: HTMLElement | SVGElement | undefined
): { bbox: ElementBbox; visible: true } | null {
  if (!element?.isConnected || typeof element.getBoundingClientRect !== 'function') {
    return null;
  }
  const rect = element.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return null;
  return {
    bbox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    visible: true,
  };
}

/**
 * Single source of truth for serializing a `RegisteredElement` to a snapshot
 * entry. Used by `createSnapshot`/`createSnapshotAsync` here AND by the
 * runner's `serializeElement` helper so the two paths cannot drift. When you
 * add a field to `RegisteredElement` that should appear in serialized form,
 * add it here only.
 *
 * Returns the snapshot-shape (no `element`). Wrappers that need additional
 * fields can spread and extend. `registeredAt`/`mounted` are emitted so the
 * wire shape is a strict superset of the canonical
 * `qontinui-types::ui_bridge::UIBridgeElement` (which requires both).
 *
 * @param options.componentBasePath  Prefix for `componentActionBasePath`. Defaults
 *   to `/control/component` (correct for the standalone ui-bridge server).
 *   The runner mounts routes under `/ui-bridge/...` so it should pass
 *   `/ui-bridge/control/component`.
 */
export function serializeRegisteredElement(
  el: RegisteredElement,
  options: { componentBasePath?: string } = {}
): BridgeSnapshot['elements'][number] {
  const componentBasePath = options.componentBasePath ?? '/control/component';
  // High-level `kind` — mirrors `category` for the "interactive" / "content"
  // split so snapshot filters (?interactiveOnly=true) don't have to branch
  // on the richer `category` enum. Media elements keep `kind` undefined;
  // clients that care specifically about media filter on `category`.
  const kind: 'interactive' | 'content' | undefined =
    el.category === 'content'
      ? 'content'
      : el.category === 'interactive'
        ? 'interactive'
        : undefined;
  // Surface the developer-stamped `data-ui-bridge-id` attribute as a
  // dedicated `uiBridgeId` field. For stamped elements the registry id
  // already equals this value (see useAutoRegister.ts:819 — existingStamp
  // wins). Echoing it as a named field saves consumers from having to
  // know that `id` IS the bridge id, and lets them filter snapshots to
  // "manually stamped" entries without DOM queries.
  // A geometry-backed element (`./geometry-element`) has no node of its own:
  // `el.element` is the host canvas every entity of its scene shares. Its
  // identity comes from its registration and its state, bbox and visibility
  // from ONE read of its reader, so none of the node reads below runs for it.
  // Two reads are still the host's: the §4.6 verdict (an entity drawn inside a
  // redacted canvas is inside that boundary) and the liveness that gates
  // `stableRef` (an entity drawn in a detached canvas is gone with it).
  const geometry = isGeometryElement(el) ? el : undefined;
  const geometryReading = geometry ? readGeometry(geometry) : null;
  const uiBridgeId = geometry
    ? el.id
    : typeof el.element?.getAttribute === 'function'
      ? (el.element.getAttribute('data-ui-bridge-id') ?? undefined)
      : undefined;
  // Structural-accessibility view (Stream-A A.5). Populated from the live
  // DOM node so Spec-Check's matcher reads these directly without rederiving.
  // The role: `registeredRowRole` (`./a11y`) — its docstring states the order.
  // A geometry element has no node, so only its registered role hint counts.
  const ariaRole = registeredRowRole(geometry ? null : el.element, el.role);
  // §4.6: these a11y projections re-derive content STRAIGHT from the raw DOM
  // (they do not read the already-scrubbed `state`), so they must scrub here
  // too or a `data-bridge-redact` subtree's secret ships on every snapshot.
  // CONTENT axis — a bare password keeps its label; a boundary redacts it.
  const serializeVerdict = verdictOf(el.element);
  const ariaLabel = geometry
    ? undefined
    : scrubContentByVerdict(computeAriaLabel(el.element), serializeVerdict);
  // A geometry element's name is its registered label (else its id): a
  // developer affordance, so its rung is `derived`, never screen-reader
  // evidence read off the host canvas.
  const resolvedName: ResolvedAccessibleName = geometry
    ? { name: geometryName(el), source: 'derived' }
    : resolveAccessibleName(el.element);
  const accessibleName = scrubContentByVerdict(resolvedName.name, serializeVerdict);
  const visibleText = geometry
    ? undefined
    : scrubContentByVerdict(computeVisibleText(el.element), serializeVerdict);
  // Snapshot-time bbox refresh — see `measureFreshBbox`. Falls back to the
  // tracker's cached value when there's no fresh signal.
  const freshBbox = geometry ? undefined : measureFreshBbox(el.element);
  // A geometry element's state, bbox and visibility all come from the same
  // reading. A `null` rect (an entity off camera) gives no `bbox` — never the
  // host's rect and never a cached one (`geometryBbox`).
  const geometryState = geometry ? geometryStateWithOverlay(geometry, geometryReading) : undefined;
  return {
    id: el.id,
    ...(uiBridgeId !== undefined ? { uiBridgeId } : {}),
    type: el.type,
    tagName: geometry ? GEOMETRY_TAG_NAME : el.element.tagName.toLowerCase(),
    // §4.6: `el.label` is SCRAPED from the DOM on auto-registered elements
    // (`useAutoRegister.getAccessibleLabel`), so route it through the CONTENT
    // scrub keyed on this element's verdict — redacted inside a boundary,
    // passthrough (incl. a bare password field's label) outside one. F7 stops
    // the scrape at the source too; this is the defense-in-depth emission gate.
    label: scrubContentByVerdict(el.label, serializeVerdict),
    identifier: el.getIdentifier(),
    state: geometryState ?? el.getState(),
    // Lifecycle fields — required by the canonical UIBridgeElement shape
    // consumed by qontinui-spec-check's strict parse.
    registeredAt: el.registeredAt,
    mounted: el.mounted,
    actions: el.actions,
    customActions: serializeElementCustomActions(el.customActions),
    category: el.category,
    kind,
    // §4.6: a geometry row's domain kind is developer-set but content-bearing
    // (plan 2026-12-06 D12): scrubbed by the host's verdict, as `label` is.
    ...geometryEntityKindField(el, serializeVerdict),
    // §4.6: `el.content` is scraped `textContent` on auto-registered content
    // elements — CONTENT-scrub it (redacted inside a boundary, passthrough out).
    content: scrubContentByVerdict(el.content, serializeVerdict),
    role: ariaRole,
    ariaLabel,
    accessibleName,
    nameSource: resolvedName.source,
    text: visibleText,
    contentMetadata: el.contentMetadata,
    // §4.6: a media element inside a boundary can carry the rendered secret in
    // its src/srcset/altText/poster (a `data:` QR code, a token-bearing URL) —
    // scrub those, keep structural fields for oversize/lazy-load audits.
    mediaMetadata: scrubMediaMetadata(el.mediaMetadata, serializeVerdict),
    ownedByComponent: el.ownedByComponent,
    componentActionBasePath: el.ownedByComponent
      ? `${componentBasePath}/${el.ownedByComponent}`
      : undefined,
    // Bbox/visibility: re-measured from the live DOM at snapshot time when
    // possible (audits need *current* geometry — qontinui-runner#186), with
    // the tracker-maintained cache as fallback for detached/hidden elements.
    // Runners use this to dispatch clicks via DOM coords without VLM grounding.
    bbox: geometryState ? geometryBbox(geometryState) : (freshBbox?.bbox ?? el.bbox),
    // `visible` is the bounding-box hint on every row, a geometry row included:
    // its reader's verdict is `state.visible`.
    visible: geometryState
      ? geometryState.rect.width > 0 && geometryState.rect.height > 0
      : (freshBbox?.visible ?? el.visible),
    // `'hook'` for explicit useUIElement registrations, `'auto'` for
    // DOM-walker entries from useAutoRegister. Snapshot consumers that care
    // about developer-instrumented vs. scanner-discovered elements filter here.
    origin: el.origin,
    // Structured disambiguation metadata (all optional). Passthrough of the
    // four hints the consumer set on `useUIElement` so NL queries can rank
    // candidates without VLM grounding. Absent fields keep today's behavior.
    variant: el.variant,
    position: el.position,
    color: el.color,
    contextPath: el.contextPath,
    // Emitted only while the node is connected. A geometry row's ref is built
    // from its id (`createStableRef`), but its `element` is the host it is drawn
    // in, so it too is emitted only while that host is connected.
    stableRef: el.element?.isConnected
      ? (() => {
          const ref = createStableRef(el);
          return {
            id: ref.id,
            fingerprint: ref.fingerprint,
            semanticPath: ref.semanticPath,
            stableId: ref.stableId,
          };
        })()
      : undefined,
    // Route captured at registration time. Mirrored on the snapshot element
    // so consumers can cross-check `registration.byRoute` against individual
    // entries without a second call.
    route: el.route,
    // Window the element is registered under — undefined for default-window
    // elements (drops out of JSON, keeping single-window snapshots
    // byte-identical) and the real webview label for multi-window hosts.
    windowLabel: el.windowLabel,
    // Phase 3.2: ids/globs this control reveals. Echoed verbatim so clients
    // can answer "which control unhides element X" without grepping source.
    reveals: el.reveals,
  };
}

/**
 * Single source of truth for serializing a `RegisteredComponent` to a
 * snapshot entry — used by `createSnapshot`/`createSnapshotAsync` and the
 * relay's `getControlSnapshot` handler so the three paths cannot drift.
 *
 * `actions` is emitted as `{ id, label?, description? }` objects (the
 * canonical `ComponentActionInfo` shape) rather than bare id strings, and
 * `registeredAt`/`mounted` are included — both required by the canonical
 * `qontinui-types::ui_bridge::UIBridgeComponent` consumed by
 * qontinui-spec-check's strict parse.
 *
 * Phase 4 added `effect` to this projection — see the inline note at the map.
 * It is the one added field BOTH projections carry, because the snapshot is
 * the surface an autonomous walk reads.
 *
 * This projection drops the action's `handler` and `paramSchema`. Only the
 * `handler` drop generalizes: it is a function, so `JSON.stringify` would
 * strip it from any response. `paramSchema` is **not** runtime-only — the
 * `/control/components` and `/control/component/:id` handlers spread the whole
 * action and do emit it (`server/handlers.ts`
 * `annotateComponentWithInvocationPaths`; see `SerializedComponentAction`),
 * and qontinui-runner reads it off the wire. It is omitted *here* only to keep
 * the snapshot entry byte-identical to the canonical `UIBridgeComponent`. The
 * comment this replaces claimed `paramSchema` "never reaches the wire", which
 * was false.
 */
export function serializeRegisteredComponent(
  comp: RegisteredComponent,
  options: { componentBasePath?: string } = {}
): BridgeSnapshot['components'][number] {
  const componentBasePath = options.componentBasePath ?? '/control/component';
  return {
    id: comp.id,
    name: comp.name,
    description: comp.description,
    actions: comp.actions.map((a) => ({
      id: a.id,
      label: a.label,
      description: a.description,
      // Phase 4 (plan 2026-08-20-ui-bridge-action-declaration-shape): the
      // safety annotation IS projected here, unlike `paramSchema`. The
      // snapshot is what an autonomous walker reads, and excluding
      // destructive actions from an automatic walk is this annotation's only
      // job — omitting it here would make a `'destructive'` declaration
      // invisible on the surface that matters most, i.e. fail open.
      // `undefined` when nothing was declared, and `JSON.stringify` drops
      // undefined keys, so an un-annotated app's snapshot is byte-identical
      // to before.
      effect: a.effect,
      // Phase 5's `signature` is DELIBERATELY absent here, and this omission
      // is load-bearing rather than an oversight of the closed-field-list
      // kind the comment above warns about. A signature holds a closure
      // (`predicts`), so naming it would put an unserializable value in the
      // snapshot object: `JSON.stringify` drops it, but an in-process
      // consumer reading the snapshot would see a function it has no contract
      // for, and structured-clone transports (postMessage, a worker) would
      // THROW on it. The wire fact a signature produces is the verification
      // outcome on `ComponentActionResponse.effectVerification`, not the
      // signature itself. Pinned by `core/component-action-signature.phase5.test.ts`.
    })),
    // Tell the caller exactly how to invoke any action on this component
    // without having to grep docs or guess the route shape.
    actionInvocationPath: `${componentBasePath}/${comp.id}/action/{actionId}`,
    elementIds: comp.elementIds,
    registeredAt: comp.registeredAt,
    mounted: comp.mounted,
    // Phase 3.1: discoverability scope. Pass through verbatim — undefined
    // is the documented default ("route").
    scope: comp.scope,
  };
}

/**
 * Capture `document.hidden` / `document.visibilityState` for the snapshot
 * meta block. Components that gate work on visibility (WS subscriptions,
 * polling loops, idle observers) silently no-op when hidden — surfacing
 * this here lets headless test runners detect the gating without an
 * extra round-trip. Returns undefined in non-DOM environments.
 */
export function captureDocumentVisibility():
  | { hidden: boolean; state: 'visible' | 'hidden' | 'prerender' | 'unloaded' }
  | undefined {
  if (typeof document === 'undefined') return undefined;
  const rawState = (document.visibilityState ?? 'visible') as
    | 'visible'
    | 'hidden'
    | 'prerender'
    | 'unloaded';
  return {
    hidden: document.hidden === true,
    state: rawState,
  };
}
