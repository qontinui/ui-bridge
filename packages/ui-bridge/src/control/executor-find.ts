/**
 * Action executor — find
 *
 * `find()` / `discover()`: the DOM scan, the registry pass, the four row
 * builders and the canonical filter. A scan refills the executor's
 * {@link DiscoveryIds}. Moved out of `DefaultActionExecutor` unchanged (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 11a).
 */

import { serializeElementCustomActions } from '../core/element-actions';
// The ONE `ElementState` reader — the same one behind every registry snapshot
// entry. This file used to carry a private copy whose `visible` was
// occlusion-blind and counted `opacity: 0` as visible, so an action response
// or a wait could contradict the snapshot taken a moment earlier (plan
// `2026-11-08-ui-bridge-element-state-has-two-readers-and-no-aria-busy`, D1).
// It reads the LIVE element, not the registry's action overlay: a wait must
// observe fields change, and the overlay freezes the ones an action wrote.
import { getElementState } from '../core/element-state';
import {
  GEOMETRY_TAG_NAME,
  geometryEntityKindField,
  geometryName,
  isGeometryElement,
  type GeometryRegisteredElement,
} from '../core/geometry-element';
import type { RegisteredElement } from '../core/types';
import { canonicalLabelFromName } from '../core/a11y';
import {
  INTERACTIVE_CORE_ROLES,
  INTERACTIVE_NON_ROLE_SELECTOR,
  queryByNonRoleOrRole,
} from '../core/interactive';
// Phase 1/2 of plan `2026-08-20-ui-bridge-snapshot-identity-and-selector-candidates`:
// the snapshot-identity fold — used here to PARSE a caller-cited id, to compare
// it against the registry's cheap live mount fold, and to stamp `find()`'s own
// payload so an off-process driver folding it can tell whether its comparison
// could see a remount at all.
import { computeSnapshotSignature } from '../core/snapshot-signature';
import { classString } from '../core/class-name';
import { verdictFromState, verdictOf, scrubContent, scrubMediaMetadata } from '../core/redaction';
import type { FindRequest, FindResponse, DiscoveredElement } from './types';
import {
  applyCanonicalFindFilter,
  rowFamiliesFor,
  type CanonicalFindContext,
} from '../core/find-filter';
import { projectElement } from '../core/element-projection';
import { mediaFactsOf } from '../core/media-observation';
// The ONE inferrer and verb table (plan
// `2026-11-09-an-elements-advertised-verbs-depend-on-which-path-found-it`).
import { inferActions, inferElementType } from '../core/element-kind';
import type { ExecutorContext } from './executor-context';

/**
 * What `find()`'s DOM scan matches when the caller passes no `selector`: the
 * elements a user can operate — {@link INTERACTIVE_NON_ROLE_SELECTOR} or an
 * explicit role in {@link INTERACTIVE_CORE_ROLES} (ARIA's token rule, any
 * case). Registry elements outside this set (content, media, a
 * `[data-ui-bridge-id]` div) join the candidate set separately.
 */
function executorScan(root: ParentNode): (HTMLElement | SVGElement)[] {
  return queryByNonRoleOrRole(
    root,
    INTERACTIVE_NON_ROLE_SELECTOR,
    INTERACTIVE_CORE_ROLES
  ) as HTMLElement[];
}

/** A `find()` row plus the node the canonical filter's DOM predicates read. */
type ExecutorFindCandidate = DiscoveredElement & {
  element: HTMLElement | SVGElement;
  /**
   * A geometry element's reader, carried so the canonical filter knows
   * `element` is only the host it is drawn in (no text, role, test id or
   * selector match is read off it). Stripped before the row is returned.
   */
  geometry?: RegisteredElement['geometry'];
};

/**
 * Find controllable elements.
 *
 * The CANDIDATE set is this arm's own: every element the DOM scan reaches
 * (`selector`, or the interactive selectors) under `root`, plus every
 * registry element the scan did not reach — content rows, media rows, and
 * registered interactive elements outside the selector list. Every FILTER
 * is the canonical one (`core/find-filter.ts`): the same predicates,
 * defaults and typed refusals as the server handler and both relay arms.
 *
 * Until plan 2026-10-13-image-generation-and-visual-judgment (Phase 5) this
 * method kept a private copy of every predicate, and they had drifted:
 * `includeHidden` defaulted to FALSE against its documented TRUE, `mediaOnly`
 * still returned every interactive row, and content and media rows needed
 * opt-in flags the other arms did not. Media rows are now IN unless the
 * caller passes `includeMedia: false` — the superset invariant.
 *
 * @throws {FindRefusalError} for a request the canonical filter refuses; it
 *   carries the typed `code` every error-to-response mapper reads.
 */
export async function find(ctx: ExecutorContext, options?: FindRequest): Promise<FindResponse> {
  const startTime = performance.now();
  const criteria = options ?? {};

  // Category pre-pruning. Exact, never semantic: the canonical rule
  // (`rowFamiliesFor`, the same one the server's DOM fallback reads) names
  // the row families the filter can keep, and a family it cannot keep is not
  // BUILT — building a row costs a full element-state read. The canonical
  // filter still decides every row, and still refuses a request that
  // contradicts itself. A find by `entityKind` builds geometry rows only, but
  // the registered media rows a media fact must see.
  const families = rowFamiliesFor(criteria);
  const scanDom = families.dom;
  const candidates: ExecutorFindCandidate[] = [];
  const scanned = new Set<Element>();
  if (scanDom) {
    // Clear the discovery cache so IDs are re-generated deterministically
    // from the current DOM state and stale element references are dropped.
    // Only here, where the scan refills it: a find that skips the scan (by
    // kind, media or content) leaves every id an earlier find handed out in
    // the cache, resolvable while its node is connected and reported stale
    // once it is not.
    ctx.discoveryIds.forget();
    for (const el of scanFindCandidates(criteria.root, criteria.selector)) {
      const registered = ctx.registry.findByDOMElement(el);
      // Registered content / media elements are projected by their own
      // category's builder in the registry pass below.
      if (registered?.category === 'content' || registered?.category === 'media') continue;
      candidates.push(scannedFindRow(ctx, el, registered));
      scanned.add(el);
    }
  }
  for (const registered of ctx.registry.getAllElements()) {
    // A geometry element is never deduplicated against its scanned host
    // canvas (every entity of a scene shares it) and never reads its state
    // off it: its row comes from its registration and its reading.
    if (isGeometryElement(registered)) {
      const keep =
        registered.category === 'content'
          ? families.geometry.content
          : registered.category === 'media'
            ? families.geometry.media
            : families.geometry.dom;
      if (keep) candidates.push(geometryFindRow(registered));
      continue;
    }
    if (scanned.has(registered.element)) continue;
    if (registered.category === 'content') {
      if (families.content) candidates.push(contentFindRow(registered));
    } else if (registered.category === 'media') {
      if (families.media) candidates.push(mediaFindRow(registered));
    } else if (families.dom) {
      // Registered, but outside the selector list (a `[data-ui-bridge-id]`
      // div): the snapshot carries it, so find must too.
      candidates.push(scannedFindRow(ctx, registered.element, registered));
    }
  }

  const filterCtx: CanonicalFindContext = {
    transport: 'executor',
    registrySize: ctx.registry.getAllElements().length,
  };
  // The request-scoped projection (`properties` / `attributes`) is read off
  // each RETURNED row's live node before the node is dropped from the row.
  const elements: DiscoveredElement[] = applyCanonicalFindFilter(
    candidates,
    criteria,
    filterCtx
  ).map(({ element, geometry, ...row }) =>
    filterCtx.projection
      ? {
          ...row,
          // A geometry row has no node of its own: every requested name is
          // `unmeasured`, never read off the host it is drawn in.
          projection: projectElement(geometry ? null : element, filterCtx.projection),
        }
      : row
  );

  return {
    elements,
    total: elements.length,
    // The identity fold over exactly the array being returned. Off-process
    // drivers fold this payload themselves to answer "did that click change
    // anything?"; emitting the fold lets them compare instead of
    // re-implementing, and — the load-bearing part — lets them read
    // `mountEvidence` and find out whether their comparison could see a
    // remount at all. See `FindResponse.signature`.
    signature: computeSnapshotSignature(elements),
    durationMs: performance.now() - startTime,
    timestamp: Date.now(),
    // The rows a media-fact filter could not evaluate — out of `elements`,
    // and said so. See `FindResponse.unevaluated`.
    ...(filterCtx.unevaluated ? { unevaluated: filterCtx.unevaluated } : {}),
  };
}

/**
 * The DOM scan's candidates: `selector` (else the interactive selectors)
 * under `root` (else the body). An unresolvable or malformed `root` /
 * `selector` yields none here — the canonical filter refuses it, typed —
 * so the scan only has to not throw.
 */
function scanFindCandidates(
  root?: string | null,
  selector?: string | null
): (HTMLElement | SVGElement)[] {
  try {
    const scanRoot = (root ? document.querySelector(root) : null) ?? document.body;
    return selector
      ? Array.from(scanRoot.querySelectorAll<HTMLElement>(selector))
      : executorScan(scanRoot);
  } catch {
    return [];
  }
}

/** A DOM-scanned (or registered interactive) element's find row. */
function scannedFindRow(
  ctx: ExecutorContext,
  el: HTMLElement | SVGElement,
  registered: RegisteredElement | undefined
): ExecutorFindCandidate {
  const id = registered?.id || ctx.discoveryIds.getElementId(el);
  const type = registered?.type || inferElementType(el);

  // Cache unregistered elements so executeAction can resolve them later
  if (!registered) ctx.discoveryIds.remember(id, el);

  // ONE element-state read per row: `accessibleName` and an unregistered
  // node's `label` are both taken from it, so the accname algorithm runs
  // once per row and the row's three names (`label`, `accessibleName`,
  // `state.accessibleName`) agree, except where the label rule differs by
  // design: a registered node keeps its registry label, a name over
  // `LABEL_MAX_CODE_POINTS` is capped in `label` only, and a nameless
  // content-redacted node's `label` is the sentinel while its name is absent.
  const state = getElementState(el);

  return {
    element: el,
    id,
    type,
    // `label`: a registered node keeps the label its registry owns (and
    // refreshes); an unregistered node's is the canonical accessible name
    // through `canonicalLabelFromName` — the same rule as the DOM-fallback
    // row's, so both arms answer `find({ label | text })` alike.
    // §4.6: a content-redacted node reads `REDACTED_VALUE` (a hidden name,
    // never an absence); the sentinel matches no secret, so the filter
    // oracle stays closed. `scrubContent` still applies on the CONTENT axis
    // regardless of dev-set vs scraped origin (one field can't
    // discriminate, and a dev who wraps a subtree intends it hidden); it is
    // idempotent on the sentinel. A bare password field keeps its label.
    label: scrubContent(
      registered?.label ??
        (canonicalLabelFromName(state.accessibleName, verdictFromState(state)) || undefined),
      el
    ),
    tagName: el.tagName.toLowerCase(),
    // Echo: the attribute as captured (raw); `core/find-filter` applies
    // ARIA's token rule when it filters on it.
    role: el.getAttribute('role') || undefined,
    // Already scrubbed by the element's verdict inside `getElementState`.
    accessibleName: state.accessibleName,
    actions: registered?.actions || inferActions(type, el),
    // The element's APP-DEFINED actions, kept in their own field rather
    // than merged into `actions` — the canonical split. Without this a
    // discover consumer reads `actions: []` off a pane that in fact
    // dispatches five custom actions and concludes it supports nothing;
    // `POST /element/<id>/action` was executing them the whole time.
    // Absent for a DOM-scanned node: it has no registration to carry
    // them.
    //
    // Routed through the ONE canonical projection rather than spelled
    // inline: the wire shape widened from bare names to
    // `SerializedElementAction` objects on 2026-09-11, and every inline
    // copy of `Object.keys(...)` became a silent divergence the moment it
    // did. Calling the helper is what keeps this producer correct across
    // the NEXT such change.
    customActions: serializeElementCustomActions(registered?.customActions),
    state,
    registered: !!registered,
    // WHICH MOUNT this element belongs to — the only field that makes a
    // same-shape remount visible to anything folding this payload. Copied
    // off the registry record, and deliberately left ABSENT for a
    // DOM-scanned node: it has no registration time, and synthesizing one
    // would churn the generation fold on every call. See
    // `DiscoveredElement.registeredAt`.
    registeredAt: registered?.registeredAt,
    category: registered?.category || 'interactive',
    className: classString(el) || undefined,
    classes: el.classList?.length > 0 ? Array.from(el.classList) : undefined,
    contentMetadata: registered?.contentMetadata,
  };
}

/**
 * A geometry element's find row: identity from its registration, state from
 * its reading. Only the §4.6 verdict is its host's — an entity drawn inside
 * a redacted canvas is inside that boundary.
 */
function geometryFindRow(el: GeometryRegisteredElement): ExecutorFindCandidate {
  const state = el.getState();
  return {
    element: el.element,
    geometry: el.geometry,
    id: el.id,
    type: el.type,
    label: scrubContent(el.label, el.element),
    tagName: GEOMETRY_TAG_NAME,
    role: el.role,
    accessibleName: scrubContent(geometryName(el), el.element),
    actions: el.actions,
    customActions: serializeElementCustomActions(el.customActions),
    state,
    registered: true,
    registeredAt: el.registeredAt,
    category: el.category,
    ...geometryEntityKindField(el, verdictOf(el.element)),
    contentMetadata: el.contentMetadata,
  };
}

/** A registered content element's find row. */
function contentFindRow(el: RegisteredElement): ExecutorFindCandidate {
  const state = el.getState();
  // Content elements: scrub the label ONCE against the live node
  // (auto-registered content labels can be DOM-derived; a boundary
  // redacts them) and reuse it for `accessibleName`.
  const scrubbedContentLabel = scrubContent(el.label, el.element);
  return {
    element: el.element,
    id: el.id,
    type: el.type,
    label: scrubbedContentLabel,
    tagName: el.element.tagName.toLowerCase(),
    // Echo: the attribute as captured (raw); see the scanned row.
    role: el.element.getAttribute('role') || undefined,
    accessibleName: scrubbedContentLabel ?? state.textContent,
    // Outside the verb table (`core/element-kind`): a `ContentType` is not an `ElementType`.
    actions: [],
    // A content element carries no BUILT-IN actions, but a consumer may
    // still have declared custom ones on it, and `executeAction`
    // dispatches those. Same canonical projection as the interactive
    // row and as `serializeRegisteredElement`, which emits this for
    // every category.
    customActions: serializeElementCustomActions(el.customActions),
    state,
    registered: true,
    // See the scanned row — mount identity, always real here because a
    // content element only reaches this builder via the registry.
    registeredAt: el.registeredAt,
    category: 'content',
    className: classString(el.element) || undefined,
    classes: el.element.classList?.length > 0 ? Array.from(el.element.classList) : undefined,
    contentMetadata: el.contentMetadata,
  };
}

/** A registered media element's find row. */
function mediaFindRow(el: RegisteredElement): ExecutorFindCandidate {
  // `getState()` re-captures the observation first (the registry's media
  // override), so the top-level copy below is as fresh as `state`'s.
  const state = el.getState();
  const facts = mediaFactsOf(el.mediaMetadata);
  return {
    element: el.element,
    id: el.id,
    type: el.type,
    label: scrubContent(el.label, el.element),
    tagName: el.element.tagName.toLowerCase(),
    // Echo: the attribute as captured (raw); see the scanned row.
    role: el.element.getAttribute('role') || undefined,
    // altText is CONTENT — a redacted <img>'s alt describes the secret;
    // its src/srcset/poster ARE the rendered secret (scrubbed below).
    accessibleName: scrubContent(el.label || facts?.altText, el.element),
    // The verbs its registration read from the table — a canvas takes
    // `sendKeys` — and, as on every row, its declared custom actions.
    actions: el.actions,
    customActions: serializeElementCustomActions(el.customActions),
    state,
    registered: true,
    // See the scanned row — mount identity, always real here because a
    // media element only reaches this builder via the registry.
    registeredAt: el.registeredAt,
    category: 'media',
    className: classString(el.element) || undefined,
    classes: el.element.classList?.length > 0 ? Array.from(el.element.classList) : undefined,
    mediaMetadata: scrubMediaMetadata(el.mediaMetadata, verdictOf(el.element)),
  };
}

/**
 * Discover controllable elements
 * @deprecated Use find() instead
 */
export async function discover(ctx: ExecutorContext, options?: FindRequest): Promise<FindResponse> {
  return find(ctx, options);
}
