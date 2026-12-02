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
} from './effect-types';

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
 * Coverage = fraction of predicted element-criteria whose target id is within
 * the captured scope. Non-element predictions (nav, state, errors) and a
 * whole-page scope always count as fully covered. Empty prediction → 1.0.
 */
function computeCoverage(predicted: PredictedDelta, scope: ObservabilityScope): number {
  const elementCriteria = predictedCriteria(predicted);
  const totalFacts = predictedFactCount(predicted);
  if (totalFacts === 0) return 1;

  // Non-element facts (nav/state/errors) are always observable in their scope.
  const nonElementFacts = totalFacts - elementCriteria.length;
  let inScope = nonElementFacts;
  for (const c of elementCriteria) {
    if (criterionInScope(c, scope)) inScope += 1;
  }
  return inScope / totalFacts;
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
 * other reason — `clipped`, `hidden`, `off-screen`, `no-layout`, none —
 * returns `undefined`, as does an occluder no criterion names. `occludedBy`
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
// O ⊆ P — every observed change was predicted (nothing extra)
// ---------------------------------------------------------------------------

function observedSubsetOfPredicted(
  predicted: PredictedDelta,
  observed: ObservedDelta,
  absorbed: ReadonlyMap<ElementModification, OcclusionAbsorption>
): boolean {
  const appearCriteria = predicted.elementsAppear ?? [];
  const stateActivates = predicted.stateActivates ?? [];
  for (const change of observed.appeared) {
    const predictedByAppear = appearCriteria.some((c) => criteriaMatchesChange(c, change));
    const predictedByState = stateActivates.some((s) => idMatches(s, change.elementId));
    // An appeared error is covered iff the prediction allows errors (non-'none').
    const isError = change.semanticType?.includes('error') || change.type === 'alert';
    const predictedByError =
      isError && predicted.errorsAppear !== undefined && predicted.errorsAppear !== 'none';
    if (!predictedByAppear && !predictedByState && !predictedByError) return false;
  }

  const disappearCriteria = predicted.elementsDisappear ?? [];
  const stateDeactivates = predicted.stateDeactivates ?? [];
  for (const change of observed.disappeared) {
    const predictedByDisappear = disappearCriteria.some((c) => criteriaMatchesChange(c, change));
    const predictedByState = stateDeactivates.some((s) => idMatches(s, change.elementId));
    if (!predictedByDisappear && !predictedByState) return false;
  }

  for (const mod of observed.modified) {
    // Predicted explicitly, or a `visible` change a declared overlay absorbs.
    if (!modificationPredicted(predicted, mod) && !absorbed.has(mod)) return false;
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
  durationMs: number
): EffectVerification {
  const absorbed = absorbedOcclusions(predicted, observed, omegaPre, omegaPost);
  const predictedSubsetObserved = predictedSubsetOfObserved(predicted, observed);
  const observedSubsetPredicted = observedSubsetOfPredicted(predicted, observed, absorbed);
  const activeNegation = detectActiveNegation(predicted, observed, omegaPre);
  const coverage = computeCoverage(predicted, scope);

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
    cause,
    durationMs,
  };
  if (predicted.coveredBy !== undefined) {
    verification.occlusionAbsorbed = [...absorbed.values()];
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
 *   5. a change is owned when its id matches an owned id, or it satisfies a
 *      predicted criterion or an `incidental` criterion;
 *   6. a `'modified'` `visible` change is owned when a declared overlay
 *      absorbs it — the same D1 rule containment applies: the attribution the
 *      observer recorded from the element's not-visible side reads `occluded`
 *      by an occluder `predicted.coveredBy` names. Recorded per tick, so an
 *      element covered then uncovered inside one window is exact both times;
 *   7. anything else is foreign.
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
  pre: SemanticSnapshot
): boolean {
  if (obs.overflow) return true;
  const criteria = [...predictedCriteria(predicted), ...owned.incidental];
  for (const change of obs.changes) {
    if (change.kind === 'page') {
      if (predicted.navigationTo === undefined) return true;
      continue;
    }
    if (change.elementId === undefined) return true;
    if (preReflects(change, pre)) continue;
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
    return true;
  }
  return false;
}
