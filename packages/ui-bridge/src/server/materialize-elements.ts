/**
 * The canonical row materializer: raw registry entries (and DOM-fallback scan
 * entries) to snapshot-format rows, with the registered row role and the §4.6
 * content scrub. Shared by the engine's handlers (`server/handlers.ts`, which
 * re-exports it) and the relay's command handlers (`react/commandHandlers.ts`).
 */

import type { ControlSnapshot } from '../control';
import type { CustomAction, ElementState, RegisteredElement } from '../core/types';
import {
  computeAriaLabel,
  computeAccessibleNameSafe,
  computeVisibleText,
  readTitleAttr,
  registeredRowRole,
} from '../core/a11y';
import { isDomElement } from '../core/dom-node';
import { withSiblingIndexPass } from '../core/sibling-index';
import { measureFreshBbox } from '../core/registry';
import {
  GEOMETRY_TAG_NAME,
  geometryBbox,
  geometryEntityKindField,
  geometryName,
  isGeometryElement,
} from '../core/geometry-element';
import {
  scrubContent,
  scrubContentByVerdict,
  scrubMediaMetadata,
  verdictOf,
  verdictFromState,
} from '../core/redaction';
import { isMediaObservation } from '../core/media-observation';
import { serializeElementCustomActions } from '../core/element-actions';
import { inferActions, inferElementType } from '../core/element-kind';
import { computeDomFallbackLabel } from './dom-fallback';

/**
 * Map raw registry elements to snapshot-format elements with computed state
 * (rect, visibility, text content, computed styles). Raw RegisteredElement
 * objects from registry.getAllElements() have a getState() method that must
 * be called to populate these fields — without this mapping, rects are null.
 */
export function materializeElements(
  rawElements: unknown[],
  /**
   * A state already read for a row (the find filter's `getState()` read, see
   * `reportedState`), so the row is not read twice. `undefined` = read it here.
   */
  stateOf?: (raw: unknown) => unknown
): ControlSnapshot['elements'] {
  // One timestamp per materialization pass: synthesized `registeredAt`
  // values must be identical across the batch (and not churn per element)
  // so snapshot diffing doesn't see spurious per-element deltas.
  const materializedAt = Date.now();
  return withSiblingIndexPass(() =>
    rawElements.map((raw) => {
      const el = raw as {
        id: string;
        type?: string;
        label?: string;
        actions?: unknown[];
        // Narrowed from `Record<string, unknown>` on 2026-09-11: the projection
        // now reads each entry's `label`/`description`/`effect` rather than only
        // its key, so the cast has to admit those fields. `Partial<CustomAction>`
        // rather than `CustomAction` because a DOM-fallback scan entry carries no
        // handler.
        customActions?: Record<string, Partial<CustomAction> | undefined>;
        category?: string;
        contentMetadata?: unknown;
        mediaMetadata?: unknown;
        element: HTMLElement;
        /** The registration hint (`RegisteredElement.role`); absent on a DOM-fallback entry. */
        role?: string;
        getState?: () => unknown;
        // Registry entries expose `getState()`; DOM-fallback scan entries carry
        // an already-built `state` object instead (`DOMFallbackElement`). Both
        // are accepted below — reading only `getState()` silently dropped the
        // whole `state` block on the DOM-fallback path, which is what made the
        // `?withDisabledOnly` predicate unmatchable there.
        state?: unknown;
        getIdentifier?: () => unknown;
        bbox?: { x: number; y: number; width: number; height: number };
        visible?: boolean;
        registeredAt?: number;
        mounted?: boolean;
      };
      // A geometry-backed element (`core/geometry-element`) has no node of its
      // own: `el.element` is the host canvas every entity of its scene shares.
      // The same rules as `serializeRegisteredElement`: only the §4.6 verdict
      // is read off the host (an entity drawn in a redacted canvas is inside
      // that boundary); tag, role and name come from the registration, there is
      // no title, aria-label or text, and bbox/visibility come from the row's
      // own state — never `measureFreshBbox(canvas)`.
      const geometry = isGeometryElement(raw as RegisteredElement)
        ? (raw as RegisteredElement)
        : undefined;
      // Capture title from the live DOM element for explicit attribute-level
      // filtering (Tier 1.2). `ariaLabel`, `accessibleName`, `text`, and
      // `role` come from the canonical a11y helpers so this fallback path
      // emits the same Stream-A A.5 wire fields as the primary serializer.
      // §4.6: this materializer re-derives the a11y fields STRAIGHT from the raw
      // DOM (it does NOT read the already-scrubbed `state`), so it must scrub them
      // too — this is the ref-BEARING half of the fix; the ref-LESS DOM-fallback
      // half is scrubbed upstream in `scanDOMForInteractiveElementsWithRefs` (F5).
      // Only a live element is passed to the choke point — a malformed entry
      // (`{}`, `null`) yields `undefined` without a verdict probe (which would
      // throw on a non-node). CONTENT axis; `role` is structural (not scrubbed).
      // `isDomElement`, not `instanceof`: an element from another realm (an
      // iframe's document) fails the current realm's `instanceof` although it is
      // live, and an `<svg>` row is no `HTMLElement` — both used to lose their
      // live role, name and text here.
      const hostNode = isDomElement(el.element) ? el.element : undefined;
      // The row's OWN node: none for a geometry row (its host is shared).
      const liveNode = geometry ? undefined : hostNode;
      const rowVerdict = hostNode
        ? verdictOf(hostNode as HTMLElement)
        : verdictFromState((el.state ?? {}) as Pick<ElementState, 'redaction'>);
      const titleAttr = scrubContent(
        (liveNode ? readTitleAttr(liveNode) : null) ?? undefined,
        liveNode
      );
      // The registered row role (`registeredRowRole`, `core/a11y`): an explicit
      // recognised role, then the tag's implicit W3C role, then the registration
      // hint, then an unrecognised computed role, then the raw hint — the same
      // value `serializeRegisteredElement` reports for this element. There is no
      // kind fallback: a role-less element registered with no hint reports none.
      const ariaRole = registeredRowRole(liveNode, el.role);
      const ariaLabel = scrubContent(liveNode ? computeAriaLabel(liveNode) : undefined, liveNode);
      // `computeAccessibleNameSafe` is boundary-safe (§4.6): a name read from a
      // subtree, label or labelledby target holding a redaction boundary carries
      // the sentinel in its place; `scrubContent` then applies the row's own verdict.
      const accessibleName = geometry
        ? scrubContentByVerdict(geometryName(geometry), rowVerdict)
        : scrubContent(liveNode ? computeAccessibleNameSafe(liveNode) : undefined, liveNode);
      const visibleText = scrubContent(
        liveNode ? computeVisibleText(liveNode) : undefined,
        liveNode
      );
      // Snapshot-time bbox refresh, same contract as the primary serializer
      // (`serializeRegisteredElement`) — cached tracker bboxes go stale on
      // translation-only moves (qontinui-runner#186). Cache is the fallback.
      const freshBbox = geometry ? null : measureFreshBbox(el.element);
      // `getState()` first: on a registry media element it re-captures the
      // observation, so the top-level `mediaMetadata` read below is as fresh.
      const state = (stateOf?.(raw) as typeof el.state | undefined) ?? el.getState?.() ?? el.state;
      const geometryState = geometry ? (state as ElementState | undefined) : undefined;
      return {
        id: el.id,
        type: el.type,
        tagName: geometry ? GEOMETRY_TAG_NAME : el.element?.tagName?.toLowerCase?.(),
        // §4.6: an auto-registered label is scraped (a media label IS its alt
        // text or file name) — scrub it like every other projection does.
        label: scrubContentByVerdict(el.label, rowVerdict),
        role: ariaRole,
        ariaLabel,
        accessibleName,
        text: visibleText,
        title: titleAttr || undefined,
        identifier: el.getIdentifier?.(),
        state,
        // Canonical lifecycle fields (UIBridgeElement requires both). Registry
        // entries carry real values; DOM-fallback scans synthesize them —
        // materialization time for `registeredAt`, and `mounted: true` since a
        // DOM-scanned element is by definition attached.
        registeredAt: el.registeredAt ?? materializedAt,
        mounted: el.mounted ?? true,
        actions: el.actions,
        customActions: serializeElementCustomActions(el.customActions),
        category: el.category,
        // A geometry row's domain kind, scrubbed by the host's verdict as
        // `label` is (plan 2026-12-06 D12).
        ...(geometry ? geometryEntityKindField(geometry, rowVerdict) : {}),
        contentMetadata: el.contentMetadata,
        // §4.6: a redacted media element's src/srcset/altText/poster ARE the
        // rendered secret — scrub via the choke point (structural fields survive).
        // Only an observation envelope can be scrubbed field by field; anything
        // else is not shipped.
        mediaMetadata: isMediaObservation(el.mediaMetadata)
          ? scrubMediaMetadata(el.mediaMetadata, rowVerdict)
          : undefined,
        // Bbox/visibility: fresh DOM measurement when available (see above),
        // else the tracker-maintained cache for SDK-registered elements;
        // absent entirely for detached DOM-fallback scans.
        bbox: geometry
          ? geometryState && geometryBbox(geometryState)
          : (freshBbox?.bbox ?? el.bbox),
        // A geometry row's `visible` is the same bounding-box hint, not its
        // reader's verdict (`state.visible`).
        visible: geometry
          ? !!geometryState && geometryState.rect.width > 0 && geometryState.rect.height > 0
          : (freshBbox?.visible ?? el.visible),
      };
    })
  ) as ControlSnapshot['elements'];
}

/**
 * The row a DOM-selector wait reports for an element no registry entry
 * matched (a third-party widget, a portal): built by
 * {@link materializeElements} from a DOM-fallback entry, so it carries the
 * registered row role and the §4.6 scrub like every other row. Its `label` is
 * the DOM-fallback label (`computeDomFallbackLabel`); its `id` is the node's
 * html `id`, else `dom-<selector>`.
 */
export function materializeSelectorMatch(
  domEl: HTMLElement,
  selector: string
): Record<string, unknown> {
  const type = inferElementType(domEl);
  const [row] = materializeElements([
    {
      id: domEl.id || `dom-${selector}`,
      type,
      label: computeDomFallbackLabel(domEl),
      actions: inferActions(type, domEl),
      element: domEl,
    },
  ]);
  return row as unknown as Record<string, unknown>;
}
