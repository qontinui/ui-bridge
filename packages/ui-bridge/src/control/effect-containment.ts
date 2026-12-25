/**
 * D3 Effect Calculus — Containment Logic (the load-bearing pure core)
 *
 * A single pure function, {@link computeVerification}, that takes a predicted
 * delta and an observed delta and classifies the cycle into one of five
 * {@link EffectOutcome}s via two independent set-containments. No DOM access,
 * fully unit-testable.
 *
 * The two containments:
 *   - P ⊆ O (`predictedSubsetObserved`): every predicted change is present in
 *     the observed delta.
 *   - O ⊆ P (`observedSubsetPredicted`): every observed change was predicted
 *     (nothing extra appeared).
 *
 * See the plan §3.4 (outcome table) and §6.3 (active-negation edge case).
 */

import type { IRElementCriteria } from '../react/ir-types';
import { impliedAriaRole } from '../core/element-kind';
import { requestedRole, roleAttrForMatching } from '../core/aria-role';
import type { SemanticSnapshot, ElementChange, ElementModification } from '../ai/types';
import type { ConcurrentChange, ConcurrentObservations } from './action-window-registry';
import type {
  PredictedDelta,
  ObservedDelta,
  ObservabilityScope,
  EffectCause,
  EffectOutcome,
  EffectVerification,
  OcclusionAbsorption,
  MayChangeAbsorption,
  MayChangeEntry,
  MayChangeKind,
  UnobservableChange,
} from './effect-types';
import { isVisibilityUnmeasured } from '../core/element-state';
import { unmeasuredSideOf } from '../ai/semantic-diff';

// ---------------------------------------------------------------------------
// Element-id matching (supports exact OR glob, since `reveals` uses globs)
// ---------------------------------------------------------------------------

/**
 * Compile a `reveals`-style id pattern (exact id or `prefix-*` glob) into a
 * matcher. Globs use `*` (any run) and `?` (single char); all other regex
 * metacharacters are escaped.
 */
function idMatches(pattern: string, candidate: string): boolean {
  if (pattern === candidate) return true;
  if (!pattern.includes('*') && !pattern.includes('?')) return false;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexSource = '^' + escaped.replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
  return new RegExp(regexSource).test(candidate);
}

/**
 * Does an {@link IRElementCriteria} match an {@link ElementChange}? Every
 * present criterion must hold (conjunction). Matches by id (exact or glob),
 * role/type, and text (exact + contains, case-insensitive on the description).
 */
function criteriaMatchesChange(criteria: IRElementCriteria, change: ElementChange): boolean {
  if (criteria.id !== undefined && !idMatches(criteria.id, change.elementId)) {
    return false;
  }
  // `role` is read by the one role-query rule (`requestedRole` in
  // `core/aria-role`): the first recognised token, else the ASCII-folded
  // value, and a blank request names no role, so it constrains nothing. It is
  // matched against the change's `type`/`semanticType` (the diff does not
  // surface ARIA role on appeared/disappeared changes), folded the same way,
  // and against the ARIA role the folded type implies: a predicted `textbox`
  // is a native <input> as much as an ARIA one.
  const role = requestedRole(criteria.role);
  if (role !== null) {
    const type = roleAttrForMatching(change.type) ?? '';
    const semanticType = roleAttrForMatching(change.semanticType) ?? '';
    if (type !== role && semanticType !== role && impliedAriaRole(type) !== role) return false;
  }
  if (criteria.text !== undefined) {
    if ((change.description ?? '') !== criteria.text) return false;
  }
  if (criteria.textContains !== undefined) {
    const desc = (change.description ?? '').toLowerCase();
    if (!desc.includes(criteria.textContains.toLowerCase())) return false;
  }
  if (criteria.ariaLabel !== undefined) {
    const desc = (change.description ?? '').toLowerCase();
    if (!desc.includes(criteria.ariaLabel.toLowerCase())) return false;
  }
  return true;
}

/** Does any change in the list satisfy the criterion? */
function someChangeMatches(criteria: IRElementCriteria, changes: ElementChange[]): boolean {
  return changes.some((c) => criteriaMatchesChange(criteria, c));
}

/**
 * Does an {@link IRElementCriteria} match an {@link ElementModification}? Used
 * for `elementsModify` predictions. Matches by id (exact or glob) and by the
 * modified `property` against the expected partial-state keys.
 */
function criteriaMatchesModification(
  criteria: IRElementCriteria,
  expectKeys: string[],
  mod: ElementModification
): boolean {
  if (criteria.id !== undefined && !idMatches(criteria.id, mod.elementId)) {
    return false;
  }
  if (criteria.textContains !== undefined) {
    const desc = (mod.description ?? '').toLowerCase();
    if (!desc.includes(criteria.textContains.toLowerCase())) return false;
  }
  // If the prediction names specific properties (e.g. `value`, `focused`),
  // require the observed modification to touch one of them.
  if (expectKeys.length > 0 && !expectKeys.includes(mod.property)) {
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Snapshot membership (for the §6.3 active-negation edge case)
// ---------------------------------------------------------------------------

/** Was a predicted-appear criterion's target already present in the pre-snapshot? */
function targetPresentInPre(criteria: IRElementCriteria, omegaPre: SemanticSnapshot): boolean {
  if (criteria.id === undefined) return false;
  return omegaPre.elements.some((el) => idMatches(criteria.id as string, el.id));
}

// ---------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------

/**
 * Collect every element-id criterion the prediction constrains (appear,
 * disappear, modify). Criteria without an `id` contribute to the criteria
 * count but are always considered in-scope (they cannot fall outside the
 * id-scoped capture).
 */
function predictedCriteria(predicted: PredictedDelta): IRElementCriteria[] {
  const out: IRElementCriteria[] = [];
  for (const c of predicted.elementsAppear ?? []) out.push(c);
  for (const c of predicted.elementsDisappear ?? []) out.push(c);
  for (const m of predicted.elementsModify ?? []) out.push(m.criteria);
  return out;
}

/** Total count of distinct predicted facts (used as the coverage denominator). */
function predictedFactCount(predicted: PredictedDelta): number {
  let n = 0;
  n += (predicted.elementsAppear ?? []).length;
  n += (predicted.elementsDisappear ?? []).length;
  n += (predicted.elementsModify ?? []).length;
  n += (predicted.stateActivates ?? []).length;
  n += (predicted.stateDeactivates ?? []).length;
  if (predicted.navigationTo !== undefined) n += 1;
  if (predicted.errorsAppear !== undefined) n += 1;
  return n;
}

/**
 * Is a predicted element-criterion within the captured observation scope? A
 * whole-page scope (no `elementIds`) covers everything. An id-scoped capture
 * covers a criterion iff the criterion's id matches one of the scope globs.
 * Criteria without an id are always in scope (state/nav-style predictions).
 */
function criterionInScope(criteria: IRElementCriteria, scope: ObservabilityScope): boolean {
  if (!scope.elementIds || scope.elementIds.length === 0) return true;
  if (criteria.id === undefined) return true;
  return scope.elementIds.some(
    (s) => idMatches(s, criteria.id as string) || idMatches(criteria.id as string, s)
  );
}

/**
 * Did a visibility nothing measured leave unread something a whole-page verdict
 * must read? An unobservable change that is only listed (one `mayChange`
 * permits) did not. A scope miss is the other cause of a `Partial`: see
 * {@link predictsOutsideScope}.
 */
export function unmeasuredLeavesUnread(
  predicted: PredictedDelta,
  observed: ObservedDelta,
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot
): boolean {
  const { measured, unobservable: seen } = partitionByMeasurement(observed);
  const unobservable = [...seen, ...unseenChanges(predicted, omegaPre, omegaPost)];
  const unpredicted = countUnpredictedUnobservable(
    predicted,
    unobservable,
    [],
    omegaPre,
    omegaPost
  );
  // A whole-page scope misses nothing, so only an unmeasured visibility can lower this.
  return (
    computeCoverage(predicted, {}, measured, unobservable, unpredicted, (mod) =>
      projectModification(mod, omegaPre, omegaPost)
    ) < 1
  );
}

/** Does the prediction name an element outside the captured scope? */
export function predictsOutsideScope(
  predicted: PredictedDelta,
  scope: ObservabilityScope
): boolean {
  return predictedCriteria(predicted).some((c) => !criterionInScope(c, scope));
}

/**
 * Coverage = observable facts / facts. The facts are the predicted ones plus
 * `unpredictedUnobservable`, one per unobservable change the verdict would
 * otherwise have had to judge. A predicted fact is observable when its target
 * id is within the captured scope and it was not left with an unobservable
 * change as its only observation. Navigation, errors and a whole-page scope
 * are always observable. No facts at all → 1.0.
 */
function computeCoverage(
  predicted: PredictedDelta,
  scope: ObservabilityScope,
  measured: ObservedDelta,
  unobservable: readonly ElementModification[],
  unpredictedUnobservable: number,
  elementOf: (mod: ElementModification) => ElementChange | undefined
): number {
  const totalFacts = predictedFactCount(predicted) + unpredictedUnobservable;
  if (totalFacts === 0) return 1;

  let unobserved = unpredictedUnobservable;
  for (const c of [...(predicted.elementsAppear ?? []), ...(predicted.elementsDisappear ?? [])]) {
    if (!criterionInScope(c, scope)) unobserved += 1;
  }
  for (const m of predicted.elementsModify ?? []) {
    const expectKeys = Object.keys(m.expect ?? {});
    const matches = (mod: ElementModification) =>
      criteriaMatchesModification(m.criteria, expectKeys, mod);
    if (
      !criterionInScope(m.criteria, scope) ||
      (unobservable.some((mod) => mayRealiseModify(m, mod, elementOf(mod))) &&
        !measured.modified.some(matches))
    ) {
      unobserved += 1;
    }
  }
  const stateUnobserved = (
    state: string,
    active: boolean,
    satisfied: (state: string, observed: ObservedDelta) => boolean
  ) =>
    unobservable.some((m) => idMatches(state, m.elementId) && couldHaveTurned(m, active)) &&
    !satisfied(state, measured);
  for (const state of predicted.stateActivates ?? []) {
    if (stateUnobserved(state, true, stateActivatedInObserved)) unobserved += 1;
  }
  for (const state of predicted.stateDeactivates ?? []) {
    if (stateUnobserved(state, false, stateDeactivatedInObserved)) unobserved += 1;
  }
  return (totalFacts - unobserved) / totalFacts;
}

// ---------------------------------------------------------------------------
// Unobservable `visible` changes — a side nothing measured
// ---------------------------------------------------------------------------

/** An observation split into the changes that were measured and those that were not. */
interface ObservabilityPartition {
  /** The observation without its unobservable modifications. */
  measured: ObservedDelta;
  /** The `visible` modifications carrying an `unmeasured` side, in observation order. */
  unobservable: ElementModification[];
}

function partitionByMeasurement(observed: ObservedDelta): ObservabilityPartition {
  const unobservable = observed.modified.filter((m) => m.unmeasured !== undefined);
  if (unobservable.length === 0) return { measured: observed, unobservable };
  return {
    measured: {
      ...observed,
      modified: observed.modified.filter((m) => m.unmeasured === undefined),
    },
    unobservable,
  };
}

/**
 * Could this `visible` change have ended at `to`? A measured side is what it
 * says; an unmeasured one could be either.
 */
function couldHaveTurned(mod: ElementModification, to: boolean): boolean {
  const preUnknown = mod.unmeasured === 'pre' || mod.unmeasured === 'both';
  const postUnknown = mod.unmeasured === 'post' || mod.unmeasured === 'both';
  return (preUnknown || mod.from === String(!to)) && (postUnknown || mod.to === String(to));
}

/** Does `prediction` name the element behind this unobservable change? */
function modifyNames(
  prediction: NonNullable<PredictedDelta['elementsModify']>[number],
  mod: ElementModification,
  element: ElementChange | undefined
): boolean {
  const keys = Object.keys(prediction.expect ?? {});
  if (!criteriaMatchesModification(prediction.criteria, keys, mod)) return false;
  // `criteriaMatchesModification` reads `id` and `textContains` only.
  return element === undefined || criteriaMatchesChange(prediction.criteria, element);
}

/**
 * Could this unobservable change be the one `prediction` names? The measured
 * side must allow the predicted direction: an element measured hidden at the
 * end was not shown, whatever its start.
 */
function mayRealiseModify(
  prediction: NonNullable<PredictedDelta['elementsModify']>[number],
  mod: ElementModification,
  element: ElementChange | undefined
): boolean {
  if (!modifyNames(prediction, mod, element)) return false;
  const visible = prediction.expect?.visible;
  return typeof visible !== 'boolean' || couldHaveTurned(mod, visible);
}

/** Does any prediction name the element behind this unobservable change? */
function namedByPrediction(
  predicted: PredictedDelta,
  mod: ElementModification,
  element: ElementChange | undefined
): boolean {
  return (
    (predicted.elementsModify ?? []).some((m) => modifyNames(m, mod, element)) ||
    [...(predicted.stateActivates ?? []), ...(predicted.stateDeactivates ?? [])].some((state) =>
      idMatches(state, mod.elementId)
    )
  );
}

/**
 * The `visible` changes the diff could not show. An unmeasured row carries
 * `visible: false`, so an element that reads not visible on both sides with a
 * side unmeasured yields no modification, although it may have been shown or
 * hidden. Each is returned as the modification it would have been. An element
 * measured on NEITHER side is returned only when a prediction names it: it was
 * as unknown before the action as after, so it is no sign of a change.
 */
function unseenChanges(
  predicted: PredictedDelta,
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot
): ElementModification[] {
  const before = elementIndex(omegaPre);
  return omegaPost.elements.flatMap((after) => {
    const pre = before.get(after.id);
    if (pre === undefined || pre.state.visible !== after.state.visible) return [];
    const marker = unmeasuredSideOf(pre, after);
    if (marker.unmeasured === undefined) return [];
    const mod: ElementModification = {
      elementId: after.id,
      description: after.description,
      property: 'visible',
      from: String(pre.state.visible),
      to: String(after.state.visible),
      significant: true,
      ...marker,
    };
    if (marker.unmeasured !== 'both') return [mod];
    const element = projectModification(mod, omegaPre, omegaPost);
    return namedByPrediction(predicted, mod, element) ? [mod] : [];
  });
}

/** The `unobservable` report: one entry per unobservable modification. */
function reportUnobservable(mods: readonly ElementModification[]): UnobservableChange[] {
  return mods.flatMap((m) =>
    m.unmeasured === undefined
      ? []
      : [{ elementId: m.elementId, property: 'visible' as const, side: m.unmeasured }]
  );
}

/**
 * How many unobservable changes the verdict would have had to judge: those no
 * prediction covers, `mayChange` does not permit, and the scope does not
 * exclude. An error that may have surfaced is never permitted and never scoped
 * away, as in O ⊆ P.
 */
function countUnpredictedUnobservable(
  predicted: PredictedDelta,
  mods: readonly ElementModification[],
  scopeIds: readonly string[],
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot
): number {
  return mods.filter((mod) => {
    const projected = projectModification(mod, omegaPre, omegaPost);
    // The prediction that names it judges it.
    if (namedByPrediction(predicted, mod, projected)) return false;
    if (surfacesError(mod, projected)) return true;
    if (
      projected !== undefined &&
      mayChangeEntryFor(predicted.mayChange ?? [], projected, 'modify', mod.property) >= 0
    ) {
      return false;
    }
    return scopeIds.length === 0 || idInScope(mod.elementId, scopeIds);
  }).length;
}

// ---------------------------------------------------------------------------
// P ⊆ O — every predicted change present in observed
// ---------------------------------------------------------------------------

function predictedSubsetOfObserved(predicted: PredictedDelta, observed: ObservedDelta): boolean {
  for (const c of predicted.elementsAppear ?? []) {
    if (!someChangeMatches(c, observed.appeared)) return false;
  }
  for (const c of predicted.elementsDisappear ?? []) {
    if (!someChangeMatches(c, observed.disappeared)) return false;
  }
  for (const m of predicted.elementsModify ?? []) {
    const expectKeys = Object.keys(m.expect ?? {});
    if (
      !observed.modified.some((mod) => criteriaMatchesModification(m.criteria, expectKeys, mod))
    ) {
      return false;
    }
  }
  if (predicted.navigationTo !== undefined) {
    if (!navigationSatisfied(predicted.navigationTo, observed.navigatedTo)) return false;
  }
  if (predicted.errorsAppear !== undefined) {
    if (predicted.errorsAppear === 'none') {
      if (observed.errorsAppeared !== 0) return false;
    }
    // `{ severityAtMost }`: the observed delta does not carry per-error
    // severity, so we treat any appeared error as satisfying a non-'none'
    // bound (the bound is a ceiling, not a requirement that errors appear).
  }
  // state activations/deactivations: a state activates iff an element keyed by
  // that state id appeared (or modified to active); deactivates iff disappeared.
  for (const state of predicted.stateActivates ?? []) {
    if (!stateActivatedInObserved(state, observed)) return false;
  }
  for (const state of predicted.stateDeactivates ?? []) {
    if (!stateDeactivatedInObserved(state, observed)) return false;
  }
  return true;
}

function navigationSatisfied(target: string | RegExp, navigatedTo: string | undefined): boolean {
  if (navigatedTo === undefined) return false;
  if (typeof target === 'string') return navigatedTo === target;
  return target.test(navigatedTo);
}

/** A named state "activates" when an element identified by it appears. */
function stateActivatedInObserved(state: string, observed: ObservedDelta): boolean {
  return (
    observed.appeared.some((c) => idMatches(state, c.elementId)) ||
    observed.modified.some((m) => idMatches(state, m.elementId))
  );
}

/** A named state "deactivates" when an element identified by it disappears. */
function stateDeactivatedInObserved(state: string, observed: ObservedDelta): boolean {
  return (
    observed.disappeared.some((c) => idMatches(state, c.elementId)) ||
    observed.modified.some((m) => idMatches(state, m.elementId))
  );
}

// ---------------------------------------------------------------------------
// Declared-overlay occlusion (`PredictedDelta.coveredBy`, plan D1)
// ---------------------------------------------------------------------------

/**
 * The registered occluder a `coveredBy` criterion names, when the element's
 * attribution on its NOT-visible side reads `visibilityReason: 'occluded'`
 * and its `occludedBy` matches a criterion's `id` (exact or glob). Every
 * other reason — `clipped`, `hidden`, `off-screen`, `no-layout`,
 * `unmeasured`, none — returns `undefined`, as does an occluder no criterion names. `occludedBy`
 * is a registry id only when the occluder (or an ancestor) carries
 * `data-ui-bridge-id`; an unregistered overlay is a DOM descriptor
 * (`div.menu`), which a criterion naming registry ids does not match, so it
 * reads `Surprise`, never a silent pass. Only the criterion's `id` is read.
 */
function declaredOccluder(
  visibilityReason: string | undefined,
  occludedBy: string | undefined,
  coveredBy: readonly IRElementCriteria[] | undefined
): string | undefined {
  if (coveredBy === undefined || coveredBy.length === 0) return undefined;
  if (visibilityReason !== 'occluded' || occludedBy === undefined) return undefined;
  const named = coveredBy.some((c) => c.id !== undefined && idMatches(c.id, occludedBy));
  return named ? occludedBy : undefined;
}

/**
 * Does `coveredBy` absorb this observed modification? Only a `visible`
 * change qualifies (D1):
 *   - `true → false` (covered): read the element's POST state;
 *   - `false → true` (uncovered): read its PRE state.
 * The state is looked up by element id in the corresponding snapshot. Any
 * other property, direction or missing state is not absorbed.
 */
const ELEMENT_INDEX = new WeakMap<
  SemanticSnapshot,
  Map<string, SemanticSnapshot['elements'][number]>
>();

/** id -> element for one snapshot, built once per snapshot so absorbing M changes costs O(M + N). */
function elementIndex(
  snapshot: SemanticSnapshot
): Map<string, SemanticSnapshot['elements'][number]> {
  let index = ELEMENT_INDEX.get(snapshot);
  if (index === undefined) {
    index = new Map();
    for (const el of snapshot.elements) if (!index.has(el.id)) index.set(el.id, el);
    ELEMENT_INDEX.set(snapshot, index);
  }
  return index;
}

function occlusionAbsorption(
  mod: ElementModification,
  coveredBy: readonly IRElementCriteria[] | undefined,
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot
): OcclusionAbsorption | undefined {
  if (mod.property !== 'visible') return undefined;
  let direction: OcclusionAbsorption['direction'];
  let hiddenSide: SemanticSnapshot;
  if (mod.from === 'true' && mod.to === 'false') {
    direction = 'covered';
    hiddenSide = omegaPost;
  } else if (mod.from === 'false' && mod.to === 'true') {
    direction = 'uncovered';
    hiddenSide = omegaPre;
  } else {
    return undefined;
  }
  const state = elementIndex(hiddenSide).get(mod.elementId)?.state;
  const by = declaredOccluder(state?.visibilityReason, state?.occludedBy, coveredBy);
  return by === undefined ? undefined : { elementId: mod.elementId, by, direction };
}

/** Is a modification covered by an `elementsModify` prediction or a state (de)activation? */
function modificationPredicted(predicted: PredictedDelta, mod: ElementModification): boolean {
  const covered = (predicted.elementsModify ?? []).some((m) =>
    criteriaMatchesModification(m.criteria, Object.keys(m.expect ?? {}), mod)
  );
  // A modification can also realise a predicted state (de)activation.
  const coveredByState =
    (predicted.stateActivates ?? []).some((s) => idMatches(s, mod.elementId)) ||
    (predicted.stateDeactivates ?? []).some((s) => idMatches(s, mod.elementId));
  return covered || coveredByState;
}

/**
 * The observed modifications `coveredBy` absorbs, in observation order. A
 * modification an explicit prediction already covers is not listed — it was
 * predicted, not absorbed.
 */
function absorbedOcclusions(
  predicted: PredictedDelta,
  observed: ObservedDelta,
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot
): Map<ElementModification, OcclusionAbsorption> {
  const out = new Map<ElementModification, OcclusionAbsorption>();
  if (predicted.coveredBy === undefined) return out;
  for (const mod of observed.modified) {
    if (modificationPredicted(predicted, mod)) continue;
    const absorption = occlusionAbsorption(mod, predicted.coveredBy, omegaPre, omegaPost);
    if (absorption !== undefined) out.set(mod, absorption);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Explicit coverage of an appear / disappear (shared by O ⊆ P and absorption)
// ---------------------------------------------------------------------------

/** The error-like heuristic the verifier counts `errorsAppeared` by. */
function isErrorLike(change: ElementChange): boolean {
  return change.semanticType?.includes('error') === true || change.type === 'alert';
}

/**
 * Does a modification of an error-like element SURFACE an error — the element
 * becomes visible (or may have, when a side was not measured), or its text changes to something non-empty? Clearing an
 * error (hidden, text emptied) and any other property change do not.
 */
function surfacesError(mod: ElementModification, element: ElementChange | undefined): boolean {
  if (element === undefined || !isErrorLike(element)) return false;
  if (mod.property === 'visible') return couldHaveTurned(mod, true);
  if (mod.property === 'textContent') {
    // The diff formats an absent value as the string 'undefined' / 'null'
    // (`formatValue`), and empty text is read as absent, so those are empty.
    const to = mod.to.trim();
    return to.length > 0 && to !== 'undefined' && to !== 'null';
  }
  return false;
}

/**
 * Is an appeared change covered by an explicit prediction: an `elementsAppear`
 * criterion, a `stateActivates` id, or — for an error-like element — an
 * `errorsAppear` bound that allows errors (non-`'none'`)?
 */
function appearPredicted(predicted: PredictedDelta, change: ElementChange): boolean {
  if ((predicted.elementsAppear ?? []).some((c) => criteriaMatchesChange(c, change))) return true;
  if ((predicted.stateActivates ?? []).some((s) => idMatches(s, change.elementId))) return true;
  return (
    isErrorLike(change) && predicted.errorsAppear !== undefined && predicted.errorsAppear !== 'none'
  );
}

/** Is a disappeared change covered by `elementsDisappear` or a `stateDeactivates` id? */
function disappearPredicted(predicted: PredictedDelta, change: ElementChange): boolean {
  if ((predicted.elementsDisappear ?? []).some((c) => criteriaMatchesChange(c, change))) {
    return true;
  }
  return (predicted.stateDeactivates ?? []).some((s) => idMatches(s, change.elementId));
}

// ---------------------------------------------------------------------------
// `PredictedDelta.mayChange` — a permission, never an assertion (plan D1-D4)
// ---------------------------------------------------------------------------

/**
 * Is a `mayChange` entry well-formed? `kinds: []` and `properties: []` permit
 * nothing, and `properties` beside `kinds` that exclude `'modify'` is
 * contradictory. A malformed entry absorbs NOTHING (fails toward `Surprise`),
 * never "everything"; the authoring lint names it.
 */
export function mayChangeEntryProblem(entry: MayChangeEntry): string | undefined {
  if (entry.kinds !== undefined && entry.kinds.length === 0) {
    return 'kinds is empty, so the entry permits nothing';
  }
  if (entry.properties !== undefined && entry.properties.length === 0) {
    return 'properties is empty, so the entry permits nothing';
  }
  if (
    entry.properties !== undefined &&
    entry.kinds !== undefined &&
    !entry.kinds.includes('modify')
  ) {
    return "properties is given but kinds excludes 'modify', which is the only kind properties narrow";
  }
  return undefined;
}

/** JSON with object keys sorted at every depth (nested `attributes` included). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const body = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',');
  return `{${body}}`;
}

/**
 * Stable structural key for a `mayChange` entry: its criteria (key order
 * ignored), its kinds and its properties (each sorted; an omitted list and an
 * empty one stay distinct, since they mean "all" and "none"). Shared by
 * composition dedupe and the declared-vs-inferred comparison so the two can
 * never disagree about which entries are the same.
 */
export function mayChangeKey(entry: MayChangeEntry): string {
  const criteria = stableStringify(entry.criteria);
  const list = (v: readonly string[] | undefined): string =>
    v === undefined ? '*' : JSON.stringify([...v].sort());
  return `${criteria}|${list(entry.kinds)}|${list(entry.properties)}`;
}

/** Does a well-formed entry permit this kind (and, for `modify`, this property)? */
function entryPermits(entry: MayChangeEntry, kind: MayChangeKind, property?: string): boolean {
  if (mayChangeEntryProblem(entry) !== undefined) return false;
  if (entry.kinds !== undefined && !entry.kinds.includes(kind)) return false;
  if (kind === 'modify' && entry.properties !== undefined) {
    if (property === undefined) return false;
    if (!(entry.properties as readonly string[]).includes(property)) return false;
  }
  return true;
}

/** Index of the first `mayChange` entry that permits this change, or -1. */
function mayChangeEntryFor(
  entries: readonly MayChangeEntry[],
  change: ElementChange,
  kind: MayChangeKind,
  property?: string
): number {
  return entries.findIndex(
    (e) => entryPermits(e, kind, property) && criteriaMatchesChange(e.criteria, change)
  );
}

/**
 * Project a modification onto an {@link ElementChange} so the FULL criteria
 * (role included) can be tested: `type` / `semanticType` from the element in
 * `omegaPost` (falling back to `omegaPre`), `description` from the
 * modification — the same shape the diff's appeared projection builds. An
 * element in neither snapshot cannot be checked and yields `undefined`.
 */
function projectModification(
  mod: ElementModification,
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot
): ElementChange | undefined {
  const el =
    elementIndex(omegaPost).get(mod.elementId) ?? elementIndex(omegaPre).get(mod.elementId);
  if (el === undefined) return undefined;
  return {
    elementId: mod.elementId,
    description: mod.description,
    type: el.type,
    semanticType: el.semanticType,
  };
}

/** The observed changes `mayChange` absorbed: identity set for O ⊆ P, ordered list for the report. */
interface MayChangeAbsorbed {
  changes: Set<ElementChange | ElementModification>;
  list: MayChangeAbsorption[];
}

/**
 * The observed changes {@link PredictedDelta.mayChange} absorbs, in
 * observation order (appeared, disappeared, modified). A change an explicit
 * prediction (or a `coveredBy` absorption) already covers is predicted, not
 * absorbed, and is not listed. An error-like appear is never absorbed —
 * errors are `errorsAppear`'s alone.
 */
function absorbedMayChanges(
  predicted: PredictedDelta,
  observed: ObservedDelta,
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot,
  occlusions: ReadonlyMap<ElementModification, OcclusionAbsorption>
): MayChangeAbsorbed {
  const out: MayChangeAbsorbed = { changes: new Set(), list: [] };
  const entries = predicted.mayChange;
  if (entries === undefined || entries.length === 0) return out;
  for (const change of observed.appeared) {
    if (isErrorLike(change) || appearPredicted(predicted, change)) continue;
    const entry = mayChangeEntryFor(entries, change, 'appear');
    if (entry < 0) continue;
    out.changes.add(change);
    out.list.push({ elementId: change.elementId, kind: 'appear', entry });
  }
  for (const change of observed.disappeared) {
    if (disappearPredicted(predicted, change)) continue;
    const entry = mayChangeEntryFor(entries, change, 'disappear');
    if (entry < 0) continue;
    out.changes.add(change);
    out.list.push({ elementId: change.elementId, kind: 'disappear', entry });
  }
  for (const mod of observed.modified) {
    if (modificationPredicted(predicted, mod) || occlusions.has(mod)) continue;
    const projected = projectModification(mod, omegaPre, omegaPost);
    // An error surfacing on an already-mounted error element (an alert region's
    // text filled in, a hidden banner shown) is an error, never a permitted
    // change. Clearing one (hidden, emptied) may be permitted.
    if (projected === undefined || surfacesError(mod, projected)) continue;
    const entry = mayChangeEntryFor(entries, projected, 'modify', mod.property);
    if (entry < 0) continue;
    out.changes.add(mod);
    out.list.push({ elementId: mod.elementId, kind: 'modify', property: mod.property, entry });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Scope — which observed element changes O ⊆ P reads (plan D5)
// ---------------------------------------------------------------------------

/** Does an element id fall inside a scope that names `elementIds`? */
function idInScope(elementId: string, elementIds: readonly string[]): boolean {
  return elementIds.some((s) => idMatches(s, elementId) || idMatches(elementId, s));
}

/** The observed element changes O ⊆ P reads, and the ones it does not. */
interface ScopePartition {
  inScope: ObservedDelta;
  outOfScope: NonNullable<EffectVerification['outOfScope']>;
}

/**
 * Split the observation by the signature's scope. With no `elementIds` (or an
 * empty list) everything is in scope. Otherwise a change is dropped from O ⊆ P
 * iff (i) its id matches no scope id/glob AND (ii) O ⊆ P would otherwise
 * refuse it — none of that loop's own disjuncts holds. So scope only ever
 * removes UNPREDICTED changes; it never hides one P ⊆ O or absorption needs.
 * `navigatedTo` and `errorsAppeared` are page-level and never filtered, and an
 * error surfacing (an appeared error element, or one shown or given text) is
 * never dropped either: errors are page-wide facts.
 */
function partitionByScope(
  predicted: PredictedDelta,
  observed: ObservedDelta,
  scope: ObservabilityScope,
  occlusions: ReadonlyMap<ElementModification, OcclusionAbsorption>,
  mayChange: MayChangeAbsorbed,
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot
): ScopePartition | undefined {
  const elementIds = scope.elementIds;
  if (elementIds === undefined || elementIds.length === 0) return undefined;
  const outOfScope: ScopePartition['outOfScope'] = { appeared: [], disappeared: [], modified: [] };
  const appeared = observed.appeared.filter((c) => {
    if (
      isErrorLike(c) ||
      idInScope(c.elementId, elementIds) ||
      appearCovered(predicted, c, mayChange)
    ) {
      return true;
    }
    outOfScope.appeared.push(c);
    return false;
  });
  const disappeared = observed.disappeared.filter((c) => {
    if (idInScope(c.elementId, elementIds) || disappearCovered(predicted, c, mayChange)) {
      return true;
    }
    outOfScope.disappeared.push(c);
    return false;
  });
  const modified = observed.modified.filter((m) => {
    const projected = projectModification(m, omegaPre, omegaPost);
    if (
      surfacesError(m, projected) ||
      idInScope(m.elementId, elementIds) ||
      modificationCovered(predicted, m, occlusions, mayChange)
    ) {
      return true;
    }
    outOfScope.modified.push(m);
    return false;
  });
  return { inScope: { ...observed, appeared, disappeared, modified }, outOfScope };
}

// ---------------------------------------------------------------------------
// O ⊆ P — every observed change was predicted (nothing extra)
// ---------------------------------------------------------------------------

/** O ⊆ P's appear disjuncts: an explicit prediction or a `mayChange` absorption. */
function appearCovered(
  predicted: PredictedDelta,
  change: ElementChange,
  mayChange: MayChangeAbsorbed
): boolean {
  return appearPredicted(predicted, change) || mayChange.changes.has(change);
}

/** O ⊆ P's disappear disjuncts: an explicit prediction or a `mayChange` absorption. */
function disappearCovered(
  predicted: PredictedDelta,
  change: ElementChange,
  mayChange: MayChangeAbsorbed
): boolean {
  return disappearPredicted(predicted, change) || mayChange.changes.has(change);
}

/** O ⊆ P's modify disjuncts: explicit, a declared-overlay absorption, or a `mayChange` absorption. */
function modificationCovered(
  predicted: PredictedDelta,
  mod: ElementModification,
  occlusions: ReadonlyMap<ElementModification, OcclusionAbsorption>,
  mayChange: MayChangeAbsorbed
): boolean {
  return modificationPredicted(predicted, mod) || occlusions.has(mod) || mayChange.changes.has(mod);
}

function observedSubsetOfPredicted(
  predicted: PredictedDelta,
  observed: ObservedDelta,
  occlusions: ReadonlyMap<ElementModification, OcclusionAbsorption>,
  mayChange: MayChangeAbsorbed
): boolean {
  for (const change of observed.appeared) {
    if (!appearCovered(predicted, change, mayChange)) return false;
  }
  for (const change of observed.disappeared) {
    if (!disappearCovered(predicted, change, mayChange)) return false;
  }
  for (const mod of observed.modified) {
    if (!modificationCovered(predicted, mod, occlusions, mayChange)) return false;
  }

  if (observed.navigatedTo !== undefined) {
    if (predicted.navigationTo === undefined) return false;
    if (!navigationSatisfied(predicted.navigationTo, observed.navigatedTo)) return false;
  }

  if (observed.errorsAppeared > 0) {
    // Errors are extra unless the prediction explicitly allows them.
    if (predicted.errorsAppear === undefined || predicted.errorsAppear === 'none') return false;
  }

  return true;
}

// ---------------------------------------------------------------------------
// Active negation (plan §6.3)
// ---------------------------------------------------------------------------

/**
 * A predicted change was met by its OPPOSITE:
 *   - a predicted appearance whose target instead DISAPPEARED, or
 *   - a predicted disappearance whose target instead APPEARED.
 *
 * §6.3 edge case: if the predicted-appear element was ALREADY present in the
 * pre-snapshot, an empty/absent observed delta is SIMPLE ABSENCE → Failure,
 * NOT active negation. So an appear-prediction only counts as active negation
 * when the pre-snapshot shows the element was ABSENT (in the opposite state)
 * and the observed delta shows it moved the wrong way (it disappeared).
 */
function detectActiveNegation(
  predicted: PredictedDelta,
  observed: ObservedDelta,
  omegaPre: SemanticSnapshot
): boolean {
  for (const c of predicted.elementsAppear ?? []) {
    // Predicted to appear, but observed it disappear → wrong direction.
    if (someChangeMatches(c, observed.disappeared)) {
      // Only active negation if it was ABSENT pre (so "appear" was a real
      // expectation). If it was already present, this is handled as absence.
      if (!targetPresentInPre(c, omegaPre)) {
        return true;
      }
      // It was present pre and disappeared: it moved the wrong way from a
      // present state — still a contradiction of "it should appear/persist".
      return true;
    }
  }
  for (const c of predicted.elementsDisappear ?? []) {
    // Predicted to disappear, but observed it appear → wrong direction.
    if (someChangeMatches(c, observed.appeared)) {
      return true;
    }
  }
  for (const state of predicted.stateActivates ?? []) {
    if (observed.disappeared.some((ch) => idMatches(state, ch.elementId))) return true;
  }
  for (const state of predicted.stateDeactivates ?? []) {
    if (observed.appeared.some((ch) => idMatches(state, ch.elementId))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Options for {@link computeVerification}. */
export interface ComputeVerificationOptions {
  /**
   * Narrow O ⊆ P to the signature's `scope.elementIds` (default `true`, plan
   * D5). Workflow composition passes `false` (D5b): its scope is the union of
   * the executed steps' scopes, which a signature-less step never contributes
   * to, so narrowing would hide exactly the drift the composition check
   * exists to catch. With `false`, `outOfScope` is absent.
   */
  narrowToScope?: boolean;
}

/**
 * Classify a predict-then-verify cycle. Pure: no DOM, no side effects.
 *
 * Outcome table (plan §3.4):
 *   - coverage < 1 → `Partial` (OVERRIDES everything else).
 *   - else P⊆O ∧ O⊆P → `Confirmed`.
 *   - else P⊆O ∧ ¬O⊆P → `Surprise`.
 *   - else ¬P⊆O ∧ activeNegation → `Contradiction`.
 *   - else (¬P⊆O ∧ ¬activeNegation) → `Failure`.
 *
 * Declared-overlay occlusion: `omegaPost` is read only to resolve
 * {@link PredictedDelta.coveredBy} — a `visible` `true → false` modification
 * whose POST state reads `occluded` by a named overlay (and `false → true`
 * from the PRE state) counts as predicted for O ⊆ P and is listed in
 * `occlusionAbsorbed`. `observed` must be the UNCAPPED diff
 * (`computeDiff(..., { maxModifications: Infinity })`): a modification the
 * diff dropped is invisible to O ⊆ P.
 *
 * `mayChange` (plan D1-D4): an observed element change matching a
 * well-formed {@link PredictedDelta.mayChange} entry counts as predicted for
 * O ⊆ P and is listed in `mayChangeAbsorbed`. It never satisfies P ⊆ O, never
 * absorbs a navigation or an error-like appear, and is not read by active
 * negation. Coverage reads it for unobservable changes only.
 *
 * Unobservable changes: a `visible` modification with an unmeasured side may
 * not have happened. It satisfies no prediction, is no surprise, and is listed
 * in `unobservable`, as is one the diff could not show because the element reads
 * not visible on both sides ({@link unseenChanges}). When it leaves a predicted fact unread, or
 * is one O ⊆ P would have had to judge, it lowers coverage and the cycle reads
 * `Partial`, whatever the measured changes say: `containment` still holds what
 * they said. One that `mayChange` permits or that lies out of scope does not.
 *
 * Scope (plan D5): when `scope.elementIds` is non-empty, O ⊆ P reads only the
 * observed element changes whose id falls inside the scope or that some
 * prediction covers; the rest are listed in `outOfScope`. P ⊆ O, active
 * negation and absorption read the full observation; navigation and errors are
 * page-level and never narrowed. `options.narrowToScope: false` opts out (D5b).
 *
 * Attribution downgrade: if `cause` is `'mixed'` or `'unknown'` and the
 * outcome would be `Confirmed`, it is downgraded to `Surprise`. `'mixed'`: a
 * concurrent observational change happened alongside the causal one.
 * `'unknown'`: the action's window expired before the settle, so a later
 * concurrent change could not have been seen and a clean confirmation cannot
 * be claimed. Consumers that read `outcome` alone (the runner's effect_check
 * step) must not see `Confirmed` for a cycle whose attribution is not
 * established.
 */
export function computeVerification(
  predicted: PredictedDelta,
  observed: ObservedDelta,
  omegaPre: SemanticSnapshot,
  omegaPost: SemanticSnapshot,
  scope: ObservabilityScope,
  cause: EffectCause,
  durationMs: number,
  options: ComputeVerificationOptions = {}
): EffectVerification {
  const { measured, unobservable: seen } = partitionByMeasurement(observed);
  const unobservable = [...seen, ...unseenChanges(predicted, omegaPre, omegaPost)];
  const absorbed = absorbedOcclusions(predicted, measured, omegaPre, omegaPost);
  const mayChange = absorbedMayChanges(predicted, measured, omegaPre, omegaPost, absorbed);
  const partition =
    options.narrowToScope === false
      ? undefined
      : partitionByScope(predicted, measured, scope, absorbed, mayChange, omegaPre, omegaPost);
  const predictedSubsetObserved = predictedSubsetOfObserved(predicted, measured);
  const observedSubsetPredicted = observedSubsetOfPredicted(
    predicted,
    partition?.inScope ?? measured,
    absorbed,
    mayChange
  );
  const activeNegation = detectActiveNegation(predicted, measured, omegaPre);
  const coverage = computeCoverage(
    predicted,
    scope,
    measured,
    unobservable,
    countUnpredictedUnobservable(
      predicted,
      unobservable,
      options.narrowToScope === false ? [] : (scope.elementIds ?? []),
      omegaPre,
      omegaPost
    ),
    (mod) => projectModification(mod, omegaPre, omegaPost)
  );

  let outcome: EffectOutcome;
  if (coverage < 1) {
    outcome = 'Partial';
  } else if (predictedSubsetObserved && observedSubsetPredicted) {
    outcome = 'Confirmed';
  } else if (predictedSubsetObserved && !observedSubsetPredicted) {
    outcome = 'Surprise';
  } else if (!predictedSubsetObserved && activeNegation) {
    outcome = 'Contradiction';
  } else {
    outcome = 'Failure';
  }

  // Attribution downgrade: a concurrent observational change ('mixed') or an
  // attribution that could not be established ('unknown') both rule out a
  // clean confirmation.
  if ((cause === 'mixed' || cause === 'unknown') && outcome === 'Confirmed') {
    outcome = 'Surprise';
  }

  const verification: EffectVerification = {
    outcome,
    predicted,
    observed,
    containment: {
      predictedSubsetObserved,
      observedSubsetPredicted,
      activeNegation,
      coverage,
    },
    unobservable: reportUnobservable(unobservable),
    cause,
    durationMs,
  };
  if (predicted.coveredBy !== undefined) {
    verification.occlusionAbsorbed = [...absorbed.values()];
  }
  if (predicted.mayChange !== undefined) {
    verification.mayChangeAbsorbed = mayChange.list;
  }
  if (partition !== undefined) {
    verification.outOfScope = partition.outOfScope;
  }
  return verification;
}

// ---------------------------------------------------------------------------
// Concurrent attribution — is a recorded background change the action's own?
// ---------------------------------------------------------------------------

/**
 * The elements an action owns for concurrent attribution: ids (exact or glob)
 * it may change itself — the acting element, a component's id and registered
 * element ids — and its declared {@link ./effect-types#EffectSignature}
 * `incidental` UI criteria (progress, spinner, busy state).
 */
export interface OwnedElements {
  elementIds: readonly string[];
  incidental: readonly IRElementCriteria[];
}

/** The `mayChange` kind (and modify property) a recorded concurrent change maps to (plan D3). */
function concurrentMayChangeKind(
  change: ConcurrentChange
): { kind: MayChangeKind; property?: string } | undefined {
  switch (change.kind) {
    case 'appeared':
      return { kind: 'appear' };
    case 'disappeared':
      return { kind: 'disappear' };
    case 'modified':
      return { kind: 'modify', property: change.property };
    case 'content':
      return { kind: 'modify', property: 'textContent' };
    default:
      return undefined;
  }
}

/** Does `pre` already reflect this change (the observer diffed across the window start)? */
function preReflects(change: ConcurrentChange, pre: SemanticSnapshot): boolean {
  if (change.elementId === undefined) return false;
  const id = change.elementId;
  const inPre = pre.elements.some((el) => el.id === id);
  if (change.kind === 'appeared') return inPre;
  if (change.kind === 'disappeared') return !inPre;
  return false;
}

/**
 * Decide whether a window's recorded concurrent observations include a change
 * the action did NOT cause. Returns `true` when a foreign change exists (the
 * verifier then reports `'mixed'`), `false` when every recorded change is the
 * action's own (or nothing was recorded).
 *
 * Rules, in order — each failing toward the honest `'mixed'`:
 *   1. an overflowed change list is foreign (what was dropped is unknown);
 *   2. a non-`page` change naming no element is foreign (unattributable);
 *   3. a `page` (URL) change is owned only when the prediction carries
 *      `navigationTo`;
 *   4. a change `pre` already reflects is dropped — the observer diffs tick to
 *      tick, so a tick inside the window can report a change made before the
 *      action started. Only `appeared` / `disappeared` can be checked against
 *      `pre`; a pre-window `modified` / `content` change first seen by a tick
 *      inside the window reads foreign (fails toward `mixed`, never `causal`);
 *      A `visible` change whose not-visible side reads `unmeasured` is
 *      dropped too: it may not have happened, so it is no evidence;
 *   5. a change is owned when its id matches an owned id, or it satisfies a
 *      predicted criterion or an `incidental` criterion;
 *   6. a `'modified'` `visible` change is owned when a declared overlay
 *      absorbs it — the same D1 rule containment applies: the attribution the
 *      observer recorded from the element's not-visible side reads `occluded`
 *      by an occluder `predicted.coveredBy` names. Recorded per tick, so an
 *      element covered then uncovered inside one window is exact both times;
 *   7. an error-like APPEARED change (type `alert`, or a semantic type
 *      containing `error`) that no rule above owns is foreign: errors are
 *      never permitted by `mayChange` and never skipped by scope;
 *   8. a change is owned when a well-formed `predicted.mayChange` entry
 *      permits it: `appeared` → `appear`, `disappeared` → `disappear`,
 *      `modified` → `modify` with the recorded property, `content` → `modify`
 *      with property `textContent`. A recorded `modified` / `content` change
 *      carries no `type`, so an entry constraining `role` never owns one
 *      (fails toward `mixed`);
 *   9. a change whose element id falls outside a scope that names
 *      `elementIds` is skipped, not foreign (plan D5) — O ⊆ P does not read
 *      it either. A whole-page scope (the default) skips nothing;
 *  10. anything else is foreign.
 *
 * Deliberately NOT owned: ids in the post-vs-pre net delta. A transient
 * spinner is in neither snapshot, and a persistent concurrent change already
 * breaks O ⊆ P, so excluding the net delta would only relabel a real
 * concurrent change as `'causal'`.
 */
export function attributeConcurrentChanges(
  obs: ConcurrentObservations,
  predicted: PredictedDelta,
  owned: OwnedElements,
  pre: SemanticSnapshot,
  scope: ObservabilityScope = {}
): boolean {
  if (obs.overflow) return true;
  const mayChange = predicted.mayChange ?? [];
  const scopeIds = scope.elementIds ?? [];
  const criteria = [...predictedCriteria(predicted), ...owned.incidental];
  for (const change of obs.changes) {
    if (change.kind === 'page') {
      if (predicted.navigationTo === undefined) return true;
      continue;
    }
    if (change.elementId === undefined) return true;
    if (preReflects(change, pre)) continue;
    if (
      change.kind === 'modified' &&
      change.property === 'visible' &&
      isVisibilityUnmeasured(change)
    ) {
      continue;
    }
    const id = change.elementId;
    if (owned.elementIds.some((pattern) => idMatches(pattern, id))) continue;
    if (
      change.kind === 'modified' &&
      change.property === 'visible' &&
      declaredOccluder(change.visibilityReason, change.occludedBy, predicted.coveredBy) !==
        undefined
    ) {
      continue;
    }
    const asChange: ElementChange = {
      elementId: id,
      description: change.description ?? '',
      type: change.type ?? '',
      semanticType: change.semanticType,
    };
    if (criteria.some((c) => criteriaMatchesChange(c, asChange))) continue;
    // Errors are never permitted and never scoped away: an error-like element
    // APPEARING inside the window (a transient error toast) stays foreign. A
    // disappearing one is an error clearing, which may be permitted. A
    // recorded `modified` / `content` change carries no type, so an error
    // surfacing on an already-mounted alert region is not caught here; the
    // post-snapshot catches it when it persists.
    if (change.kind === 'appeared' && isErrorLike(asChange)) return true;
    const kind = concurrentMayChangeKind(change);
    if (
      kind !== undefined &&
      mayChangeEntryFor(mayChange, asChange, kind.kind, kind.property) >= 0
    ) {
      continue;
    }
    if (scopeIds.length > 0 && !idInScope(id, scopeIds)) continue;
    return true;
  }
  return false;
}
