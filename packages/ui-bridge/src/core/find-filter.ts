/**
 * Canonical find/discover filter — THE single implementation of the
 * `FindRequest` filter surface.
 *
 * History: `POST /control/find` (and its deprecated `/control/discover`
 * alias) was filtered by FOUR divergent copies of this logic — the React
 * commandHandlers, the direct server handlers (`applyFindFilters`), the
 * relay handlers (`filterCachedElements`), and the discover re-implementation
 * — each with its own interactive type-set and visibility semantics. That
 * drift produced a real incident: `discover {interactive_only: false}`
 * returned 194 elements while `/control/snapshot` returned 211, silently
 * omitting 9 registered elements via a default-on visibility filter plus
 * type-set drift. All four call sites now delegate here; do NOT re-implement
 * any of these predicates at a call site.
 *
 * The FOURTH arm, `DefaultActionExecutor.find()`, delegates too (plan
 * 2026-10-13-image-generation-and-visual-judgment, Phase 5). Until then it kept
 * its own copy of every predicate, defaulted `includeHidden` to false, and was
 * the only arm that honoured the media options at all: the server handler and
 * the relay returned media rows (they are in the registry) but ignored every
 * media predicate, so `find {mediaOnly: true}` over the relay answered with the
 * whole page. So this module now owns the WHOLE `FindRequest` surface — the
 * content, media, scope (`root` / `selector`) and `limit` options included —
 * and the four arms differ only in their candidate set.
 *
 * Hard invariant this module restores:
 *   `find/discover {interactive_only: false}` (no other filters) returns a
 *   SUPERSET of the registry elements the snapshot returns — no filter is
 *   applied unless the caller explicitly asked for one. Content and media rows
 *   therefore stay IN unless the caller passes `includeContent: false` /
 *   `includeMedia: false`.
 *
 * Visibility semantics (DELIBERATE BREAKING CHANGE, 0.22.0):
 *   `include_hidden` now defaults to TRUE — hidden elements are INCLUDED
 *   unless the caller explicitly passes `include_hidden: false` (or camelCase
 *   `includeHidden: false`). Previously the React command path silently
 *   filtered hidden elements by default, which broke the superset invariant.
 *   When `include_hidden === false`, the row is kept or dropped by the ONE
 *   canonical visibility verdict (`core/element-state`), read from where
 *   the arm reports the row's `state`: a registry row's `getState().visible`
 *   (post-action overlay included), else the row's own `state.visible`, else
 *   `readElementVisibility` on its live node, else the top-level `visible`.
 *   So an occluded, off-screen (below the fold) or fully ancestor-clipped row
 *   is dropped — on every arm, the rows whose reported `state.visible` is
 *   `false` (the relay's cached rows: their cached `state.visible`, else the
 *   top-level `visible`) — and a partially covered one is kept. A row whose
 *   `state.visibilityReason` is `unmeasured` is kept too: its visibility was
 *   not measured, and the row carries that reason. (Before plan
 *   `2026-11-24-ui-bridge-find-visibility-and-fallback-label-read-the-canonical-verdicts`
 *   a live node was judged by `offsetParent !== null || position === 'fixed'`,
 *   a fifth algorithm that kept occluded and off-screen rows and a
 *   `display:none` element that is itself `position: fixed`.)
 *
 * A filter acts only on what it can evaluate. An EXCLUSION drops only rows it
 * can prove fail: an element with no visibility signal at all survives
 * `include_hidden: false` (unknown ≠ hidden). A SELECTION keeps only rows it
 * can prove match: an image whose effective resolution is unmeasured (not yet
 * loaded) is not returned by `oversizeThreshold` — and, so that "could not
 * look" never reads as "not there", every such row is REPORTED in the
 * response's `unevaluated` list with the option and the code. (Before this,
 * the executor passed a row lacking the field, so `srcPattern` returned every
 * SVG and `oversizeThreshold` every unloaded image.)
 *
 * Degrade loudly (`domain_spec/ui-bridge` behaviour 8). An option the
 * transport cannot evaluate AT ALL is never silently dropped: the filter
 * throws a {@link FindRefusalError} carrying a typed code, and each call site
 * answers it as a typed failure. That covers `root` / `selector` where the
 * rows carry no DOM node (a relay's cached snapshot), the media-fact
 * predicates over rows whose `mediaMetadata` is not an observation envelope (a
 * snapshot from an SDK build that predates it), a media question asked of a
 * registry that has nothing registered, and requests that contradict
 * themselves (`mediaOnly` with `interactiveOnly`, …), which no row can match.
 *
 * `properties` / `attributes` are not filters but a request-scoped projection
 * (`core/element-projection.ts`). They are VALIDATED here, so every arm refuses
 * a malformed list identically, and handed back on
 * `CanonicalFindContext.projection` for each call site to read off the rows it
 * returns.
 */

import type { UiBridgeErrorCode } from '../diagnostics';
import type { UnknownCode } from '../observation/observation';
import {
  isProjectionRequestError,
  parseProjectionRequest,
  type ElementProjectionRequest,
} from './element-projection';
import { isMediaObservation, mediaFactsOf, unmeasuredMediaDimension } from './media-observation';
import { hasNestedQuantifiers } from './param-schema';
import { requestedRole, roleAttrForMatching } from './aria-role';
import { registeredRowRole } from './a11y';
import { answersToNamedType, semanticRole } from './element-kind';
import { isVisibilityUnmeasured, readElementVisibility, withVisibilityPass } from './element-state';
import {
  REDACTED_VALUE,
  scrubContentByVerdict,
  scrubMediaMetadata,
  textExcludingBoundaries,
  verdictFromState,
  verdictOf,
} from './redaction';
import type { MediaFacts, MediaObservation } from './types';
import { isGeometryRow } from './geometry-element';

/**
 * Unified interactive type-set — the superset of every type-set the four
 * divergent copies used. An element passes the `interactive_only` predicate
 * when it is neither a content nor a media row AND (its type is in this set
 * OR it has at least one action).
 */
export const INTERACTIVE_ELEMENT_TYPES: ReadonlySet<string> = new Set([
  'button',
  'input',
  'select',
  'textarea',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'slider',
  'menuitem',
]);

/**
 * Structural shape the canonical filter reads. Deliberately loose — it covers
 * every element shape that flows through find/discover:
 *
 *  - registry `RegisteredElement` (live DOM node on `.element`),
 *  - serialized snapshot elements (`state`, `kind`, top-level `visible`),
 *  - DOM-fallback `DiscoveredElement` entries,
 *  - the executor's candidate rows (a `DiscoveredElement` plus its node).
 *
 * All fields optional so every shape flows through without per-call casts.
 */
export interface FindFilterableElement {
  id?: string;
  type?: string;
  kind?: string;
  category?: string;
  role?: string;
  /**
   * A geometry row's domain kind: raw on a `RegisteredElement` (scrubbed here
   * by its host's verdict before it is compared), already scrubbed on a
   * serialized row.
   */
  entityKind?: string;
  label?: string;
  accessibleName?: string;
  textContent?: string;
  testId?: string;
  actions?: readonly string[];
  visible?: boolean;
  state?: {
    textContent?: string;
    visible?: boolean;
    visibilityReason?: string;
    redaction?: { content?: true; value?: true };
  };
  identifiers?: { testId?: string };
  /**
   * Live DOM node when available (RegisteredElement / DiscoveredElement). For
   * a geometry-backed registry row (one carrying {@link geometry}) this is the
   * HOST node the element is drawn inside, shared by every entity there.
   */
  element?: unknown;
  /**
   * Present on a geometry-backed `RegisteredElement` (a 3D entity drawn in a
   * canvas). Such a row has no node of its own, so no text, role, test id or
   * selector match is read off its `element`; only `root` containment is,
   * because an entity drawn in a host lies wherever its host lies.
   */
  geometry?: unknown;
  /**
   * The registry's live state read (a `RegisteredElement`), overlay included.
   * When present, its `visible` is what the arm reports and what
   * `include_hidden: false` reads.
   */
  getState?: () => { visible?: boolean; visibilityReason?: string } | undefined;
  /** Content metadata — `contentRole` is what the `contentRole` option reads. */
  contentMetadata?: { contentRole?: string };
  /**
   * The row's media observation (a {@link MediaObservation} on every current
   * producer; anything else is a build that predates the envelope).
   */
  mediaMetadata?: unknown;
  /**
   * Re-capture the media observation NOW. A registry media element carries
   * one so a predicate reads a broken / loaded transition as of this find,
   * not as of registration.
   */
  refreshMediaMetadata?: () => unknown;
}

/**
 * The filter criteria surface — every `FindRequest` filter. Accepts BOTH the
 * camelCase (`FindRequest`) and snake_case (wire payload) spellings of the
 * two historical flags. A `null` on any key is read as ABSENT: the runner
 * forwards unspecified `Option<T>` fields as explicit nulls.
 */
export interface CanonicalFindCriteria {
  /** Only keep interactive elements (see {@link INTERACTIVE_ELEMENT_TYPES}). */
  interactiveOnly?: boolean | null;
  /** snake_case alias for {@link CanonicalFindCriteria.interactiveOnly}. */
  interactive_only?: boolean | null;
  /**
   * Defaults to TRUE: hidden elements are included unless the caller
   * explicitly passes `false`. See the module doc for the breaking-change
   * rationale (superset invariant vs. snapshot).
   */
  includeHidden?: boolean | null;
  /** snake_case alias for {@link CanonicalFindCriteria.includeHidden}. */
  include_hidden?: boolean | null;
  /** Legacy single-type filter (alias for `element_type`). */
  type?: string | null;
  /** Filter by element type (single type). Takes precedence over `type`. */
  element_type?: string | null;
  /** Filter by element types (any-of). */
  types?: readonly string[] | null;
  /** Substring match (case-insensitive) on label/text/accessibleName/id. */
  text?: string | null;
  /** Exact match (case-insensitive, trimmed) on label/text/accessibleName. */
  exact_text?: string | null;
  /**
   * Role equality, case-insensitive: the row's semantic role
   * (`semanticRole(registeredRowRole(el, hint), type)`) or the role the row
   * reports (`registeredRowRole`). A raw type name such as `input` does not
   * match unless the kind implies that role or the row reports it (a row
   * registered with an unrecognised role hint `input` reports, and so matches,
   * `input`).
   */
  role?: string | null;
  /** Label substring match, case-insensitive. */
  label?: string | null;
  /** Exact `data-testid` match. */
  testId?: string | null;
  /** Keep only rows inside the element this CSS selector resolves to (needs a live DOM). */
  root?: string | null;
  /** Keep only rows whose element matches this CSS selector (needs a live DOM). */
  selector?: string | null;
  /** Cap on returned rows, applied after filtering. `0` / absent = no cap. */
  limit?: number | null;
  /** Content rows stay in unless this is explicitly `false`. */
  includeContent?: boolean | null;
  /** Keep only content rows. */
  contentOnly?: boolean | null;
  /** Keep only content rows whose `contentMetadata.contentRole` equals this. */
  contentRole?: string | null;
  /**
   * Keep only rows whose `entityKind` equals this exactly (case-sensitive). A
   * row without one (every DOM row) never matches, nor does a row whose kind
   * its §4.6 verdict redacts, so a find cannot confirm a redacted kind.
   */
  entityKind?: string | null;
  /** Media rows stay in unless this is explicitly `false`. */
  includeMedia?: boolean | null;
  /** Keep only media rows. */
  mediaOnly?: boolean | null;
  /** Keep only media rows of this `mediaType` (`image`, `video`, `svg`, …). */
  mediaType?: string | null;
  /** Keep only media rows whose `loadingState` is `error`. */
  brokenOnly?: boolean | null;
  /** Keep only media rows with no alt text that are not decorative. */
  missingAltOnly?: boolean | null;
  /**
   * Keep only media rows whose `src` matches this regex (a substring match
   * when the pattern is over 200 chars, nests quantifiers, or is not a valid
   * regex — the ReDoS guard). Evaluated against the §4.6-SCRUBBED src, so a
   * pattern cannot probe a URL inside a redaction boundary.
   */
  srcPattern?: string | null;
  /**
   * Keep only media rows whose `effectiveResolution` (DPR- and
   * object-fit-aware) is at least this. A row whose effective resolution is
   * UNMEASURED is not returned but reported in `unevaluated`; one where it
   * does not apply (an SVG, a broken image) simply does not match.
   */
  oversizeThreshold?: number | null;
  /**
   * NOT a filter: a request-scoped style projection. Each returned row carries
   * the computed value of every named CSS property (standard, camel-cased, or
   * custom `--name`; `var()` resolved) in `projection.properties`. Validated
   * here, so every arm refuses a malformed list the same way
   * (`UB-VALIDATION-ERROR`); read by `core/element-projection.ts`. Needs a
   * live DOM: a transport whose rows carry none refuses it, typed.
   */
  properties?: readonly string[] | null;
  /**
   * NOT a filter: a request-scoped attribute projection over the allow-list
   * (`lang`, `dir`, `id`, `role`, `title`, `alt`, `href`, `aria-*`), answered
   * in `projection.attributes`. Any other name is refused. See `properties`.
   */
  attributes?: readonly string[] | null;
}

/** Which transport ran the filter — named in every refusal. */
export type FindTransport = 'executor' | 'server' | 'relay' | 'relay-cache' | 'direct';

/** A typed refusal: the find was NOT performed as asked, and why. */
export interface FindRefusal {
  /** Canonical diagnostic code, ready for `APIResponse.code`. */
  code: UiBridgeErrorCode;
  /** The observation vocabulary's reason, when the refusal is a could-not-look. */
  unknownCode?: UnknownCode;
  /** The request options the refusal is about. */
  options: string[];
  transport: FindTransport;
  detail: string;
}

/** Thrown by {@link applyCanonicalFindFilter} instead of answering a find it cannot honour. */
export class FindRefusalError extends Error {
  readonly refusal: FindRefusal;

  constructor(refusal: FindRefusal) {
    super(refusal.detail);
    this.name = 'FindRefusalError';
    this.refusal = refusal;
  }

  /** The canonical diagnostic code — the field error-to-response mappers read. */
  get code(): UiBridgeErrorCode {
    return this.refusal.code;
  }
}

/** Is `err` a {@link FindRefusalError}? Realm- and bundle-safe (checks the name, not the prototype). */
export function isFindRefusalError(err: unknown): err is FindRefusalError {
  return (
    err instanceof Error &&
    err.name === 'FindRefusalError' &&
    typeof (err as { refusal?: unknown }).refusal === 'object'
  );
}

/** A row a media-fact filter could not evaluate — left out of the result, and said so. */
export interface FindUnevaluated {
  /** The row's id. */
  id: string;
  /** The filter option that could not be evaluated for it. */
  option: string;
  /** Why: the code its observation recorded for the missing fact. */
  code: UnknownCode;
}

/** What the call site knows about where its rows came from. */
export interface CanonicalFindContext {
  /** Named in refusals. Defaults to `'direct'`. */
  transport?: FindTransport;
  /**
   * `false` when the rows are serialized JSON with no DOM behind them (a
   * relay's cached snapshot): `root` / `selector` are then refused, typed,
   * instead of being guessed at. Omitted = decide per row.
   */
  liveDom?: boolean;
  /**
   * How many elements the registry behind this answer holds. Zero means no
   * discovery producer has registered anything, so a media question cannot be
   * answered from it (`producer_not_run`) rather than answered "none".
   * Omitted = not known (no check).
   */
  registrySize?: number;
  /**
   * OUTPUT. Set by the filter when the request carried a media-fact filter
   * (`mediaType`, `brokenOnly`, `missingAltOnly`, `srcPattern`,
   * `oversizeThreshold`): the rows it could not evaluate, which it left out.
   * `[]` = every row was evaluated. Cleared at the start of every call and set
   * only when the call completes, so it is `undefined` after a call without a
   * media-fact filter or a refused call. Call sites copy it onto the response
   * as `unevaluated`.
   */
  unevaluated?: FindUnevaluated[];
  /**
   * OUTPUT. Set by the filter when the request asked for a projection
   * (`properties` / `attributes`): the validated names to read. Call sites read
   * each RETURNED row through `projectElement(<the row's node>, projection)`
   * and attach the answer as the row's `projection`. Cleared at the start of
   * every call and set only when the call completes, so it is `undefined`
   * after a call without a projection or a refused call.
   */
  projection?: ElementProjectionRequest;
  /**
   * OUTPUT. Set by the filter when `include_hidden: false` judged a row by its
   * `getState()` (a registry row): the state object each such row was read as,
   * keyed by the row. A call site building the returned row reads its `state`
   * from here ({@link reportedState}) instead of calling `getState()` again,
   * so each kept row's state is read ONCE and the value that decided its
   * visibility is the value it reports. Cleared at the start of every call and
   * set only when the call completes, so a reused context never carries an
   * earlier call's reads, and a refused call leaves it `undefined`.
   */
  stateReads?: WeakMap<object, unknown>;
}

/**
 * The `state` a call site should report for a row the filter returned: the
 * `getState()` read the filter already made for it (see
 * {@link CanonicalFindContext.stateReads}), else `undefined` — the call site
 * then reads the row's state its usual way.
 */
export function reportedState(ctx: CanonicalFindContext, row: object): unknown {
  return ctx.stateReads?.get(row);
}

/**
 * Resolve the live DOM node for an element, when one is attached. A geometry
 * row has none: its `element` is a shared host whose text and visibility are
 * not the entity's.
 */
function domNode(el: FindFilterableElement): HTMLElement | undefined {
  if (isGeometryRow(el)) return undefined;
  const node = el.element;
  if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
    return node;
  }
  return undefined;
}

/**
 * The live node as a generic `Element` — an SVG media element is not an
 * `HTMLElement`, but its attributes, `matches` and containment still answer.
 */
function liveElement(el: FindFilterableElement): Element | undefined {
  const node = el.element;
  if (typeof Element !== 'undefined' && node instanceof Element) return node;
  return undefined;
}

/**
 * The row's OWN live node: {@link liveElement}, except a geometry row, whose
 * `element` is a host it shares — its attributes, role and selector match are
 * the host's, never the entity's. Containment in `root` still reads
 * {@link liveElement}: an entity drawn in a host lies wherever the host lies.
 */
function ownElement(el: FindFilterableElement): Element | undefined {
  return isGeometryRow(el) ? undefined : liveElement(el);
}

/** Best-available text content across the element shapes. */
function elementText(el: FindFilterableElement): string {
  if (el.state?.textContent != null) return el.state.textContent;
  const { textContent: rowText } = el;
  if (rowText != null) return rowText;
  // §4.6: a live-DOM row carries no scrubbed text, and a text predicate over
  // raw `textContent` is an oracle for a boundary's content — match against the
  // boundary-excluded read instead.
  const node = domNode(el);
  return (node ? textExcludingBoundaries(node) : null) ?? '';
}

/**
 * Visibility check used ONLY when the caller explicitly passed
 * `include_hidden: false`. It reads the ONE canonical verdict
 * (`core/element-state`), taken from the SAME place the arm reports the row's
 * `state` from, so the filter and the returned `state.visible` agree (plan
 * `2026-11-24-ui-bridge-find-visibility-and-fallback-label-read-the-canonical-verdicts`, D1).
 * In order:
 *  1. `getState().visible`, when the row has a `getState` (a registry
 *     `RegisteredElement`). The registry arms report exactly that read as the
 *     row's `state` (`materializeElements` reports the filter's own read via
 *     `stateOf`, else `getState?.() ?? state`; the React arm passes the same
 *     read to `elementToFindResult`, else `getState()`), and it carries the
 *     post-action overlay (`refreshElement`), so a live-node read would
 *     disagree with the reported row after a mutation action;
 *  2. the row's own boolean `state.visible` — fallback rows, executor rows
 *     and serialized snapshot rows already carry the canonical verdict, so it
 *     is read, not recomputed (and no second hit-test runs);
 *  3. a live node and neither of the above — `readElementVisibility(node)`;
 *  4. the top-level `visible`;
 *  5. no signal at all — kept (unknown ≠ hidden).
 * An occluded, off-screen or fully ancestor-clipped row is therefore dropped,
 * and a partially covered one kept, exactly as its reported `state.visible`
 * says. The exception is a state that reads `unmeasured`: its `visible: false`
 * is UNKNOWN, so whichever read carries it (1, 2 or 3) keeps the row.
 */
function isConsideredVisible(
  el: FindFilterableElement,
  stateReads: WeakMap<object, unknown>
): boolean {
  if (typeof el.getState === 'function') {
    let reported: boolean | undefined;
    try {
      const state = el.getState();
      // Kept for the call site, so the returned row reports this very read.
      if (state !== undefined) stateReads.set(el, state);
      reported = isVisibilityUnmeasured(state) ? true : state?.visible;
    } catch {
      reported = undefined;
    }
    if (typeof reported === 'boolean') return reported;
  }
  if (isVisibilityUnmeasured(el.state)) return true;
  const own = el.state?.visible;
  if (typeof own === 'boolean') return own;
  const dom = domNode(el);
  if (dom) {
    const read = readElementVisibility(dom);
    return read.visible || isVisibilityUnmeasured(read);
  }
  return el.visible !== false;
}

function isContentRow(el: FindFilterableElement): boolean {
  return el.kind === 'content' || el.category === 'content';
}

/**
 * The `entityKind` a row would be served with, so the filter matches exactly
 * what a reader sees (plan 2026-12-06 D12). A live registry row carries the
 * raw kind and is scrubbed by its host's verdict; a serialized row was
 * scrubbed when it was built. A redacted kind is `undefined` here: it matches
 * no filter, the sentinel included.
 */
function emittedEntityKind(el: FindFilterableElement): string | undefined {
  if (el.entityKind === undefined) return undefined;
  const live = liveElement(el);
  const verdict = live ? verdictOf(live as HTMLElement) : verdictFromState(el.state ?? {});
  const kind = scrubContentByVerdict(el.entityKind, verdict);
  return kind === REDACTED_VALUE ? undefined : kind;
}

function isMediaRow(el: FindFilterableElement): boolean {
  return el.category === 'media';
}

/** `null` and `undefined` both mean "the caller did not ask". */
function given<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

/** The criteria with every `null` read as absent, and the aliases resolved. */
interface ResolvedCriteria {
  interactiveOnly: boolean;
  includeHidden: boolean;
  typeFilter?: string;
  types?: readonly string[];
  textLc?: string;
  exactTextLc?: string;
  roleLc?: string;
  labelLc?: string;
  testId?: string;
  root?: string;
  selector?: string;
  limit?: number;
  includeContent: boolean;
  contentOnly: boolean;
  contentRole?: string;
  entityKind?: string;
  includeMedia: boolean;
  mediaOnly: boolean;
  mediaType?: string;
  brokenOnly: boolean;
  missingAltOnly: boolean;
  srcPattern?: string;
  oversizeThreshold?: number;
  projection?: ElementProjectionRequest;
}

function refuse(
  ctx: CanonicalFindContext,
  code: UiBridgeErrorCode,
  options: string[],
  detail: string,
  unknownCode?: UnknownCode
): never {
  throw new FindRefusalError({
    code,
    ...(unknownCode ? { unknownCode } : {}),
    options,
    transport: ctx.transport ?? 'direct',
    detail,
  });
}

function invalid(ctx: CanonicalFindContext, option: string, detail: string): never {
  return refuse(ctx, 'UB-VALIDATION-ERROR', [option], `find option \`${option}\` ${detail}`);
}

function readString(
  ctx: CanonicalFindContext,
  criteria: Record<string, unknown>,
  key: string
): string | undefined {
  const v = criteria[key];
  if (!given(v)) return undefined;
  if (typeof v !== 'string') invalid(ctx, key, `must be a string, got ${typeof v}`);
  return v;
}

function readBool(
  ctx: CanonicalFindContext,
  criteria: Record<string, unknown>,
  key: string
): boolean | undefined {
  const v = criteria[key];
  if (!given(v)) return undefined;
  if (typeof v !== 'boolean') invalid(ctx, key, `must be a boolean, got ${typeof v}`);
  return v;
}

function resolveCriteria(raw: CanonicalFindCriteria, ctx: CanonicalFindContext): ResolvedCriteria {
  const c = raw as Record<string, unknown>;
  const typesRaw = c.types;
  if (given(typesRaw) && !Array.isArray(typesRaw)) {
    invalid(ctx, 'types', 'must be an array of strings');
  }
  const limitRaw = c.limit;
  let limit: number | undefined;
  if (given(limitRaw)) {
    if (typeof limitRaw !== 'number' || !Number.isFinite(limitRaw) || limitRaw < 0) {
      invalid(ctx, 'limit', `must be a non-negative number, got ${String(limitRaw)}`);
    }
    // 0 has always meant "no cap" (the executor's own truthiness check).
    limit = limitRaw > 0 ? Math.floor(limitRaw) : undefined;
  }
  const thresholdRaw = c.oversizeThreshold;
  let oversizeThreshold: number | undefined;
  if (given(thresholdRaw)) {
    if (typeof thresholdRaw !== 'number' || !Number.isFinite(thresholdRaw) || thresholdRaw <= 0) {
      invalid(ctx, 'oversizeThreshold', `must be a positive number, got ${String(thresholdRaw)}`);
    }
    oversizeThreshold = thresholdRaw;
  }
  const text = readString(ctx, c, 'text');
  const exactText = readString(ctx, c, 'exact_text');
  const role = readString(ctx, c, 'role');
  const label = readString(ctx, c, 'label');
  const srcPattern = readString(ctx, c, 'srcPattern');
  let projection: ElementProjectionRequest | undefined;
  try {
    projection = parseProjectionRequest(c, 'body');
  } catch (err) {
    if (!isProjectionRequestError(err)) throw err;
    refuse(ctx, 'UB-VALIDATION-ERROR', [err.option], `find ${err.message}`);
  }
  return {
    interactiveOnly:
      readBool(ctx, c, 'interactive_only') ?? readBool(ctx, c, 'interactiveOnly') ?? false,
    // BREAKING (0.22.0): default TRUE — only an explicit `false` filters.
    includeHidden: readBool(ctx, c, 'include_hidden') ?? readBool(ctx, c, 'includeHidden') ?? true,
    typeFilter: readString(ctx, c, 'element_type') ?? readString(ctx, c, 'type'),
    types: given(typesRaw) ? (typesRaw as readonly string[]) : undefined,
    textLc: text?.toLowerCase(),
    exactTextLc: exactText?.toLowerCase(),
    roleLc: requestedRole(role) ?? undefined,
    labelLc: label?.toLowerCase(),
    testId: readString(ctx, c, 'testId'),
    root: readString(ctx, c, 'root') || undefined,
    selector: readString(ctx, c, 'selector') || undefined,
    limit,
    includeContent: readBool(ctx, c, 'includeContent') ?? true,
    contentOnly: readBool(ctx, c, 'contentOnly') ?? false,
    contentRole: readString(ctx, c, 'contentRole'),
    entityKind: readString(ctx, c, 'entityKind'),
    includeMedia: readBool(ctx, c, 'includeMedia') ?? true,
    mediaOnly: readBool(ctx, c, 'mediaOnly') ?? false,
    mediaType: readString(ctx, c, 'mediaType'),
    brokenOnly: readBool(ctx, c, 'brokenOnly') ?? false,
    missingAltOnly: readBool(ctx, c, 'missingAltOnly') ?? false,
    srcPattern: srcPattern || undefined,
    oversizeThreshold,
    projection,
  };
}

/** The media-FACT predicates set on this request (each needs a row's observation). */
function factPredicates(r: ResolvedCriteria): string[] {
  const set: string[] = [];
  if (r.mediaType !== undefined) set.push('mediaType');
  if (r.brokenOnly) set.push('brokenOnly');
  if (r.missingAltOnly) set.push('missingAltOnly');
  if (r.srcPattern !== undefined) set.push('srcPattern');
  if (r.oversizeThreshold !== undefined) set.push('oversizeThreshold');
  return set;
}

/**
 * Refuse a request no row could ever satisfy. Answering it with `[]` would
 * read as "the page has none" when the request itself is the defect.
 */
function refuseContradictions(r: ResolvedCriteria, ctx: CanonicalFindContext): void {
  const media = [...(r.mediaOnly ? ['mediaOnly'] : []), ...factPredicates(r)];
  const content = [
    ...(r.contentOnly ? ['contentOnly'] : []),
    ...(r.contentRole !== undefined ? ['contentRole'] : []),
  ];
  const contradiction = (options: string[], why: string) =>
    refuse(
      ctx,
      'UB-VALIDATION-ERROR',
      options,
      `find options ${options.map((o) => `\`${o}\``).join(' + ')} contradict each other: ${why}`
    );
  if (!r.includeMedia && media.length > 0) {
    contradiction(
      ['includeMedia', ...media],
      'they select media rows that includeMedia:false excludes'
    );
  }
  if (!r.includeContent && content.length > 0) {
    contradiction(
      ['includeContent', ...content],
      'they select content rows that includeContent:false excludes'
    );
  }
  if (content.length > 0 && media.length > 0) {
    contradiction([...content, ...media], 'a content row is never a media row');
  }
  if (r.interactiveOnly && (media.length > 0 || content.length > 0)) {
    contradiction(
      ['interactiveOnly', ...content, ...media],
      'content and media rows never pass the interactive predicate'
    );
  }
}

/** Evaluate `pattern` against `haystack` behind the ReDoS guard. */
function srcMatches(pattern: string, haystack: string): boolean {
  if (pattern.length > 200 || hasNestedQuantifiers(pattern)) {
    return haystack.includes(pattern);
  }
  try {
    return new RegExp(pattern).test(haystack);
  } catch {
    // Not a valid regex — read it as a literal substring, as before.
    return haystack.includes(pattern);
  }
}

/**
 * Evaluate the media-fact predicates against a row's observation, read
 * through the §4.6 scrub for that row's verdict (so `srcPattern` sees
 * `[REDACTED]` inside a boundary, exactly as a client would).
 *
 * Three-valued per predicate: matched, missed, or COULD NOT TELL. A single
 * miss decides the row (it fails whatever the rest says); otherwise every
 * could-not-tell is returned with its code, and the row stays out.
 */
function mediaFactsVerdict(
  r: ResolvedCriteria,
  obs: MediaObservation,
  el: FindFilterableElement
): { miss: boolean; unknown: Array<{ option: string; code: UnknownCode }> } {
  const live = domNode(el) ?? liveElement(el);
  const verdict = live ? verdictOf(live as HTMLElement) : verdictFromState(el.state ?? {});
  const scrubbed = scrubMediaMetadata(obs, verdict);
  const facts: MediaFacts | undefined = mediaFactsOf(scrubbed);
  const options = factPredicates(r);
  if (!facts) {
    // The capture itself failed (or answered `absent`): no predicate can be
    // decided, for the reason the observation gives.
    const code: UnknownCode =
      scrubbed?.status === 'unknown' ? scrubbed.unknown.code : 'input_missing';
    return { miss: false, unknown: options.map((option) => ({ option, code })) };
  }

  let miss = false;
  const unknown: Array<{ option: string; code: UnknownCode }> = [];
  const decide = (option: string, outcome: boolean | UnknownCode) => {
    if (outcome === false) miss = true;
    else if (outcome !== true) unknown.push({ option, code: outcome });
  };
  // A fact the observation lists as unmeasured cannot be decided; one it does
  // not list does not apply to this media type, so the row cannot match.
  const codeIfUnmeasured = (
    dimension: 'loadingState' | 'effectiveResolution'
  ): UnknownCode | false => (scrubbed && unmeasuredMediaDimension(scrubbed, dimension)) || false;

  if (r.mediaType !== undefined) decide('mediaType', facts.mediaType === r.mediaType);
  if (r.brokenOnly) {
    decide(
      'brokenOnly',
      facts.loadingState !== undefined
        ? facts.loadingState === 'error'
        : codeIfUnmeasured('loadingState')
    );
  }
  if (r.missingAltOnly) {
    // A decorative image intentionally has no alt.
    decide('missingAltOnly', facts.altText === undefined && !facts.isDecorative);
  }
  if (r.srcPattern !== undefined) {
    // No src (an inline SVG, a canvas) is not a URL to match.
    decide('srcPattern', facts.src !== undefined && srcMatches(r.srcPattern, facts.src));
  }
  if (r.oversizeThreshold !== undefined) {
    decide(
      'oversizeThreshold',
      facts.effectiveResolution !== undefined
        ? facts.effectiveResolution >= r.oversizeThreshold
        : codeIfUnmeasured('effectiveResolution')
    );
  }
  return { miss, unknown: miss ? [] : unknown };
}

/**
 * The families of candidate row a find may keep, by category. Each flag is
 * `false` only when the canonical filter would discard every row of that
 * family, so a call site may skip BUILDING those rows (a DOM row costs a full
 * element-state read) without changing the answer.
 */
export interface FindRowCategories {
  /** A row with no `content` / `media` category: an interactive or plain row. */
  dom: boolean;
  /** A row with category (or kind) `content`. */
  content: boolean;
  /** A row with category `media`. */
  media: boolean;
}

/**
 * {@link FindRowCategories} for every row that is not a geometry registration
 * (the DOM scan's rows, the server's DOM-fallback rows, and registered
 * content, media and interactive rows), plus `geometry`: the same question for
 * a geometry registration's row, by its own category.
 */
export interface FindRowFamilies extends FindRowCategories {
  geometry: FindRowCategories;
}

const EVERY_FAMILY: FindRowCategories = { dom: true, content: true, media: true };
const NO_FAMILY: FindRowCategories = { dom: false, content: false, media: false };

/**
 * Which row families the canonical filter can keep for `criteria` — the ONE
 * find-row rule every door's pruning reads, so no door builds a row the
 * filter must discard and no door skips a row another door would keep.
 *
 * Computed from the filter's own reading of the request (`resolveCriteria`),
 * never re-derived: `null` is absent, the aliases resolve, and `srcPattern`
 * reads `''` as absent (the filter applies no source predicate for it), while
 * `mediaType`, `contentRole` and `entityKind` read `''` as a value, as
 * `readString` returns it.
 *
 * - A media-scoped request (`mediaOnly`, or any media fact) keeps media rows
 *   only; a content-scoped one (`contentOnly`, `contentRole`) content rows
 *   only. `interactiveOnly`, `includeContent: false` and `includeMedia: false`
 *   drop their families.
 * - A request naming an `entityKind` keeps geometry rows only: only a
 *   geometry registration carries a kind. One exception: a media fact still
 *   needs every non-geometry media row, because the filter refuses a media row
 *   whose fact it cannot evaluate, kept or not, and skipping it could turn
 *   that refusal into an empty answer.
 *
 * Never a refusal. A request the filter's reading refuses keeps NO family:
 * the filter refuses it before reading any row, so building one (and, on the
 * executor, clearing the discovery cache for a scan) would be wasted and would
 * change what a later action on an earlier id answers. No request (or `{}`)
 * keeps every family.
 */
export function rowFamiliesFor(criteria?: CanonicalFindCriteria | null): FindRowFamilies {
  if (!criteria) return { ...EVERY_FAMILY, geometry: { ...EVERY_FAMILY } };
  let r: ResolvedCriteria;
  try {
    r = resolveCriteria(criteria, {});
  } catch (err) {
    if (!isFindRefusalError(err)) throw err;
    return { ...NO_FAMILY, geometry: { ...NO_FAMILY } };
  }
  const mediaFact = factPredicates(r).length > 0;
  const mediaScoped = r.mediaOnly || mediaFact;
  const contentScoped = r.contentOnly || r.contentRole !== undefined;
  const byCategory: FindRowCategories = {
    dom: !mediaScoped && !contentScoped,
    content: !r.interactiveOnly && !mediaScoped && r.includeContent,
    media: !r.interactiveOnly && !contentScoped && r.includeMedia,
  };
  const geometryOnly = r.entityKind !== undefined;
  return {
    dom: byCategory.dom && !geometryOnly,
    content: byCategory.content && !geometryOnly,
    media: byCategory.media && (!geometryOnly || mediaFact),
    geometry: byCategory,
  };
}

/**
 * Apply the canonical find/discover filter. Pure with respect to its inputs
 * (returns a new array, never mutates) apart from asking a registry media row
 * to re-capture its observation. `criteria` may be undefined/empty, in which
 * case the input is returned unfiltered (the superset invariant).
 *
 * @throws {FindRefusalError} when the request cannot be honoured over these
 *   rows — see the module doc. Call sites answer it as a typed failure.
 */
export function applyCanonicalFindFilter<T extends FindFilterableElement>(
  elements: readonly T[],
  criteria?: CanonicalFindCriteria | null,
  ctx: CanonicalFindContext = {}
): T[] {
  // One visibility pass over the whole synchronous filter: ancestor opacity is
  // read once per element however many rows share it.
  return withVisibilityPass(() => filterCanonical(elements, criteria, ctx));
}

function filterCanonical<T extends FindFilterableElement>(
  elements: readonly T[],
  criteria: CanonicalFindCriteria | null | undefined,
  ctx: CanonicalFindContext
): T[] {
  // Every OUTPUT field is cleared before anything can refuse and set only once
  // the call has completed, so a reused context (refused calls included)
  // never carries an earlier call's values.
  ctx.stateReads = undefined;
  ctx.unevaluated = undefined;
  ctx.projection = undefined;
  if (!criteria) return [...elements];

  const r = resolveCriteria(criteria, ctx);
  refuseContradictions(r, ctx);

  const facts = factPredicates(r);
  const mediaScoped = r.mediaOnly || facts.length > 0;
  if (mediaScoped && ctx.registrySize === 0) {
    refuse(
      ctx,
      'UB-OBS-PRODUCER-NOT-RUN',
      [...(r.mediaOnly ? ['mediaOnly'] : []), ...facts],
      `the ${ctx.transport ?? 'direct'} transport cannot answer a media question: nothing is registered, ` +
        'so media discovery has not run (is AutoRegisterProvider mounted?) — an empty answer would read as "no media"',
      'producer_not_run'
    );
  }

  // Scope options need a live DOM: resolve them once, refusing typed when the
  // transport has none or the selector is unusable.
  let rootEl: Element | undefined;
  const scopeOptions = [...(r.root ? ['root'] : []), ...(r.selector ? ['selector'] : [])];
  if (scopeOptions.length > 0) {
    const noDom = () =>
      refuse(
        ctx,
        'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD',
        scopeOptions,
        `the ${ctx.transport ?? 'direct'} transport cannot evaluate ${scopeOptions
          .map((o) => `\`${o}\``)
          .join(' / ')}: its rows carry no DOM node`,
        'capability_unavailable_in_build'
      );
    if (
      ctx.liveDom === false ||
      typeof document === 'undefined' ||
      elements.some((el) => !liveElement(el))
    ) {
      noDom();
    }
    if (r.root) {
      try {
        rootEl = document.querySelector(r.root) ?? undefined;
      } catch {
        invalid(ctx, 'root', `is not a valid CSS selector: ${r.root}`);
      }
      if (!rootEl) {
        refuse(ctx, 'UB-ELEM-NOT-FOUND', ['root'], `find root \`${r.root}\` matched no element`);
      }
    }
    if (r.selector) {
      try {
        document.createDocumentFragment().querySelector(r.selector);
      } catch {
        invalid(ctx, 'selector', `is not a valid CSS selector: ${r.selector}`);
      }
    }
  }

  // A projection reads each returned row's live node. Rows that are serialized
  // JSON (a relay's cached snapshot) have none, so the request is refused,
  // typed, as `root` / `selector` are — never answered with rows that silently
  // lack the values asked for. A single row without a node (a DOM-less
  // registry double) answers its names as unmeasured instead.
  if (r.projection) {
    const projectionOptions = [
      ...(r.projection.properties ? ['properties'] : []),
      ...(r.projection.attributes ? ['attributes'] : []),
    ];
    if (ctx.liveDom === false || typeof document === 'undefined') {
      refuse(
        ctx,
        'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD',
        projectionOptions,
        `the ${ctx.transport ?? 'direct'} transport cannot read ${projectionOptions
          .map((o) => `\`${o}\``)
          .join(' / ')}: its rows carry no DOM node`,
        'capability_unavailable_in_build'
      );
    }
  }

  // Media-fact predicates read a row's observation envelope. A media row
  // carrying anything else came from a build that predates the envelope: this
  // transport cannot evaluate the predicate, so it must not guess.
  const factObservations = new Map<T, MediaObservation>();
  const unevaluated: FindUnevaluated[] = [];
  // The registry rows' `getState()` reads the visibility arm makes, handed to
  // the call site so a kept row's state is not read a second time.
  const stateReads = new WeakMap<object, unknown>();
  if (facts.length > 0) {
    for (const el of elements) {
      if (!isMediaRow(el)) continue;
      const obs = el.refreshMediaMetadata ? el.refreshMediaMetadata() : el.mediaMetadata;
      if (!isMediaObservation(obs)) {
        refuse(
          ctx,
          'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD',
          facts,
          `the ${ctx.transport ?? 'direct'} transport cannot evaluate ${facts
            .map((o) => `\`${o}\``)
            .join(
              ' / '
            )}: media row \`${el.id ?? '?'}\` carries no media observation (an SDK build that predates it)`,
          'capability_unavailable_in_build'
        );
      }
      factObservations.set(el, obs);
    }
  }

  const keeps = (el: T): boolean => {
    const content = isContentRow(el);
    const media = isMediaRow(el);

    if (!r.includeContent && content) return false;
    if (!r.includeMedia && media) return false;
    if (r.contentOnly && !content) return false;
    if (r.contentRole !== undefined) {
      if (!content || el.contentMetadata?.contentRole !== r.contentRole) return false;
    }
    if (r.mediaOnly && !media) return false;
    if (facts.length > 0 && !media) return false;
    if (r.entityKind !== undefined && emittedEntityKind(el) !== r.entityKind) return false;

    if (r.interactiveOnly) {
      // Semantic content entries (cards/badges/pills opted in via
      // `data-ui-bridge-content`) are never interactive, even if they
      // inherited actions. Nor are media rows: they advertise the verbs every
      // element takes (`core/element-kind` — a canvas takes `sendKeys`), so
      // "has an action" no longer tells them apart, and an image is not a
      // control. Excluded by the same classification the refusal above and the
      // executor's own media arm use.
      if (content || media) return false;
      const isInteractive =
        (el.type !== undefined && INTERACTIVE_ELEMENT_TYPES.has(el.type)) ||
        (el.actions !== undefined && el.actions.length > 0);
      if (!isInteractive) return false;
    }

    // A type the caller names answers for its whole family: `input` also finds
    // an ARIA textbox, `select` a combobox or listbox (`core/element-kind`).
    if (r.typeFilter && !answersToNamedType(el.type, r.typeFilter)) return false;
    if (r.types && r.types.length > 0) {
      if (!r.types.some((named) => answersToNamedType(el.type, named))) return false;
    }

    if (r.roleLc !== undefined) {
      // First arm, the row rule `UIBridgeRegistry.searchElements` and semantic
      // search match on: `semanticRole` of the registered row role
      // (`registeredRowRole` — W3C first, the registration hint only after the
      // tag's implicit role), against the requested role read by the one
      // role-query rule (`requestedRole`). So `role="x-custom Button"` answers
      // `button`, a role-less row answers by the role its kind implies (a
      // `<div>` registered type `button` is a button), and a hint never
      // overrides a tag's implicit role: an `<a href>` registered with role
      // `button` is a `link`, the role its rows report. A row with no live node
      // (a relay's cached snapshot row) reads its captured `role` the same way.
      // find ADDS a second arm the other two surfaces do not have, because
      // find/discover rows report the raw `registeredRowRole` while
      // `searchElements` and semantic search report the `semanticRole` value:
      // the role the row REPORTS (e.g. an unrecognised `x-h` hint on a
      // type-`button` row) also matches, so a reported role finds its own
      // element again when passed back as a query. This arm can only add
      // matches for unrecognised roles: a recognised token yields the same
      // value on both arms.
      // A geometry row's `element` is a shared host: its role comes from the
      // registration alone (`ownElement` is undefined for it).
      const reported = registeredRowRole(ownElement(el), el.role);
      if (
        semanticRole(reported, el.type) !== r.roleLc &&
        roleAttrForMatching(reported) !== r.roleLc
      ) {
        return false;
      }
    }

    if (r.labelLc !== undefined) {
      if (!(el.label ?? '').toLowerCase().includes(r.labelLc)) return false;
    }

    if (r.textLc !== undefined) {
      const label = (el.label ?? '').toLowerCase();
      const text = elementText(el).toLowerCase();
      const accessibleName = (el.accessibleName ?? '').toLowerCase();
      const id = (el.id ?? '').toLowerCase();
      if (
        !label.includes(r.textLc) &&
        !text.includes(r.textLc) &&
        !accessibleName.includes(r.textLc) &&
        !id.includes(r.textLc)
      ) {
        return false;
      }
    }

    if (r.exactTextLc !== undefined) {
      const label = (el.label ?? '').toLowerCase();
      const text = elementText(el).trim().toLowerCase();
      const accessibleName = (el.accessibleName ?? '').toLowerCase();
      if (label !== r.exactTextLc && text !== r.exactTextLc && accessibleName !== r.exactTextLc) {
        return false;
      }
    }

    if (r.testId !== undefined) {
      const elTestId =
        el.testId ??
        el.identifiers?.testId ??
        ownElement(el)?.getAttribute('data-testid') ??
        undefined;
      if (elTestId !== r.testId) return false;
    }

    if (rootEl && !rootEl.contains(liveElement(el) ?? null)) return false;
    if (r.selector && !ownElement(el)?.matches(r.selector)) return false;

    // Visibility goes after every cheap predicate: on a live node with no
    // `state.visible` it is the canonical verdict, a multi-point hit-test, so a
    // row a type / role / label / text / testId / scope predicate rejects must
    // never pay for it. Before the media facts, so a hidden row is dropped,
    // not reported as `unevaluated`. The predicates are independent, so the
    // order changes cost, not the result.
    if (r.includeHidden === false && !isConsideredVisible(el, stateReads)) return false;

    // The media-fact predicates go LAST: a row is reported as unevaluated only
    // when every decidable predicate already let it through.
    if (facts.length > 0) {
      const obs = factObservations.get(el);
      if (!obs) return false;
      const outcome = mediaFactsVerdict(r, obs, el);
      if (outcome.miss) return false;
      if (outcome.unknown.length > 0) {
        // Could not tell: not returned, but never silently gone either.
        for (const u of outcome.unknown) unevaluated.push({ id: el.id ?? '?', ...u });
        return false;
      }
    }

    return true;
  };

  // `limit` stops the walk once it is met, so the rows after it pay for no
  // predicate (the visibility arm's state read above all). Not when a
  // media-fact filter is active: every row it cannot evaluate must still be
  // reported in `unevaluated`, so that walk runs to the end and is cut after.
  const stopEarly = r.limit !== undefined && facts.length === 0;
  const filtered: T[] = [];
  for (const el of elements) {
    if (stopEarly && filtered.length >= (r.limit as number)) break;
    if (keeps(el)) filtered.push(el);
  }

  // The call completed: publish its outputs (see the reset at the top).
  if (r.projection) ctx.projection = r.projection;
  if (facts.length > 0) ctx.unevaluated = unevaluated;
  if (r.includeHidden === false) ctx.stateReads = stateReads;
  return r.limit !== undefined ? filtered.slice(0, r.limit) : filtered;
}
