/**
 * D3 Effect Calculus — Type Vocabulary
 *
 * A predict-then-verify subsystem for GUI actions. An action handler declares
 * an {@link EffectSignature} (what it predicts will change). Around execution
 * the engine captures a scoped pre-snapshot, runs the action, awaits a settle
 * window, captures a post-snapshot, computes the observed delta, and runs two
 * independent set-containments to produce one of five {@link EffectOutcome}s.
 *
 * This module is purely the type vocabulary — the load-bearing logic lives in
 * {@link ./effect-containment}. It is additive: it never changes existing
 * action behaviour.
 */

import type { IRElementCriteria } from '../react/ir-types';
import type { ElementState } from '../core/types';
import type { ErrorSeverity } from '../debug/error-severity';
import type { SemanticSnapshot, ElementChange, ElementModification } from '../ai/types';

// ---------------------------------------------------------------------------
// Outcome / classification enums
// ---------------------------------------------------------------------------

/**
 * The five terminal classifications of a predict-then-verify cycle.
 *
 * - `Confirmed`     — prediction exactly matched observation (P ⊆ O ∧ O ⊆ P).
 * - `Surprise`      — prediction held but extra unpredicted changes occurred, OR
 *                   it matched exactly but the cycle's cause is `mixed` or
 *                   `unknown`, so the match cannot be credited to the action.
 *                   `containment.observedSubsetPredicted` tells the two apart.
 * - `Failure`       — a predicted change simply did not happen (no active negation).
 * - `Contradiction` — a predicted change was met by its opposite (active negation).
 * - `Partial`       — part of what the verdict must read was unobservable (coverage < 1).
 */
export type EffectOutcome = 'Confirmed' | 'Surprise' | 'Failure' | 'Contradiction' | 'Partial';

/**
 * Reversibility classification of an action's effect (drives counterfactual
 * gating downstream — see {@link ../react/ir-types#IREffect}).
 */
export type ReversibilityKind = 'idempotent' | 'reversible' | 'one-way';

/**
 * Attribution of an observed delta to the action under test.
 *
 * - `causal`        — the change was caused by this action.
 * - `observational` — the change happened concurrently (not caused by us).
 * - `mixed`         — both causal and concurrent changes occurred in the window.
 * - `unknown`       — attribution could not be established: the action's
 *                     window expired (it outlived its un-anchored bound)
 *                     before its settle began, so concurrent observations
 *                     after the expiry were not attributed. Never reported as
 *                     a clean `causal`, and like `mixed` it downgrades a
 *                     `Confirmed` outcome to `Surprise`.
 */
export type EffectCause = 'causal' | 'observational' | 'mixed' | 'unknown';

// ---------------------------------------------------------------------------
// Predicted delta — what a signature predicts will change
// ---------------------------------------------------------------------------

/**
 * The declarative prediction an {@link EffectSignature} emits. Each field is a
 * set of criteria; an empty/omitted field predicts "no change of that kind".
 *
 * Element criteria reuse {@link IRElementCriteria} — the IR's canonical
 * element-matching shape — rather than a parallel type.
 */
export interface PredictedDelta {
  /** Elements predicted to appear. */
  elementsAppear?: IRElementCriteria[];
  /** Elements predicted to disappear. */
  elementsDisappear?: IRElementCriteria[];
  /** Elements predicted to be modified, with the expected partial state. */
  elementsModify?: { criteria: IRElementCriteria; expect: Partial<ElementState> }[];
  /** A navigation predicted to a target route (exact string or RegExp). */
  navigationTo?: string | RegExp;
  /**
   * Error prediction. `'none'` asserts no error of any severity appears;
   * `{ severityAtMost }` asserts at most the given severity.
   */
  errorsAppear?: 'none' | { severityAtMost: ErrorSeverity };
  /** Named app states predicted to activate (e.g. modal/route/flag ids). */
  stateActivates?: string[];
  /** Named app states predicted to deactivate. */
  stateDeactivates?: string[];
  /**
   * Overlays this action opens or closes, named by registry id (exact or glob,
   * e.g. `[{ id: 'menu.*' }]`). Which elements an overlay covers depends on
   * its box, which does not exist until it opens, so no prediction written
   * from the pre-snapshot can list them. `coveredBy` lets the prediction say
   * "whatever this overlay turns out to cover" and the verifier resolve it
   * from the occlusion sweep's own verdict.
   *
   * It absorbs ONLY a `visible` modification, and only when:
   *   - `true → false` and the POST state reads `visibilityReason: 'occluded'`
   *     with `occludedBy` matching a criterion's `id` (covered), or
   *   - `false → true` and the PRE state read the same (uncovered).
   * Any other property change on the element still needs its own prediction;
   * `clipped`, `hidden` and every other reason never match; a DOM-descriptor
   * occluder (`div.menu`, an unregistered overlay) never matches, so register
   * the overlay with a `data-ui-bridge-id`. Only the criterion's `id` is read.
   *
   * It asserts nothing must change (P ⊆ O is untouched) — the overlay's own
   * appearance stays an `elementsAppear` / `elementsModify` prediction. Every
   * absorbed change is reported in {@link EffectVerification.occlusionAbsorbed}.
   */
  coveredBy?: IRElementCriteria[];
  /**
   * Regions this action MAY change. A permission, never an assertion:
   *   - O ⊆ P: an observed appear / disappear / modification that matches an
   *     entry (criteria AND kind AND, for modify, property) counts as predicted;
   *   - P ⊆ O: contributes nothing — a region that does not change is fine;
   *   - active negation and coverage: not read;
   *   - it never absorbs a navigation (`navigationTo` governs that) and never
   *     an error (`errorsAppear` governs that; an appeared error element still
   *     counts toward `observed.errorsAppeared`).
   * A change an explicit assertion already covers is "predicted", not
   * absorbed. Every absorbed change is listed in
   * {@link EffectVerification.mayChangeAbsorbed}. An entry with empty
   * `criteria` (`{}`) permits any element; an entry with `kinds: []` or
   * `properties: []` permits nothing (the authoring lint reports it).
   */
  mayChange?: MayChangeEntry[];
}

/** A tracked property a `mayChange` entry can name (the diff's default tracked set). */
export type MayChangeProperty =
  | 'visible'
  | 'enabled'
  | 'focused'
  | 'checked'
  | 'value'
  | 'textContent';

/** The kind of observed change a `mayChange` entry permits. */
export type MayChangeKind = 'appear' | 'disappear' | 'modify';

/**
 * One region a prediction permits to change without asserting that it does.
 */
export interface MayChangeEntry {
  /**
   * Which elements. Matched with the same rules as `elementsAppear` (id
   * exact/glob, role, text, textContains, ariaLabel). `{}` matches any element.
   */
  criteria: IRElementCriteria;
  /** Which kinds of change are permitted. Omitted = all three. An empty array permits nothing. */
  kinds?: MayChangeKind[];
  /**
   * For `modify` only: which properties may change. Omitted = any tracked
   * property. An empty array permits nothing.
   */
  properties?: MayChangeProperty[];
}

// ---------------------------------------------------------------------------
// Observability scope
// ---------------------------------------------------------------------------

/**
 * Constrains which part of the page a signature observes. Omitting
 * {@link elementIds} means whole-page observation.
 */
export interface ObservabilityScope {
  /** Element ids / globs this signature constrains; omit = whole page. */
  elementIds?: string[];
  /**
   * When true, reuse the previous step's post-snapshot as this pre-snapshot
   * (hot-loop optimisation, plan §6.4). The verifier may honour this; the
   * containment logic does not read it.
   */
  unchangedFromPrevious?: boolean;
}

// ---------------------------------------------------------------------------
// Action parameter bag
// ---------------------------------------------------------------------------

/**
 * The minimal action-parameter shape handlers receive. `ActionRequest` in
 * `core/types` carries no top-level `elementId`, so this small bag is defined
 * here rather than reused.
 */
export interface ActionParams {
  /** The action name (e.g. `click`, `navigate`, `type`). */
  action: string;
  /** The target element id, when the action targets an element. */
  elementId?: string;
  /** Free-form parameter bag (text, value, url, state, …). */
  params?: Record<string, unknown>;
  /**
   * The originating action request id (Phase 2). Threads through to the
   * settle-window registry so concurrent background observations can be
   * attributed to this specific action window. When omitted, the verifier
   * synthesizes a transient id.
   */
  requestId?: string;
}

// ---------------------------------------------------------------------------
// Effect signature — what a handler declares
// ---------------------------------------------------------------------------

/**
 * The name of an {@link EffectSignature}.
 *
 * Signatures were anonymous closures until Phase 5 of plan
 * `2026-09-04-effect-calculus-joins-the-component-action-registry`: nothing
 * downstream could say *which* signature produced a prediction, so a predict
 * route could not name one and a disagreement between the declared and the
 * inferred arm could not be attributed. It is a plain string rather than an
 * opaque brand because both defaults are already-meaningful identifiers a
 * human reads (`"<componentId>.<actionId>"` for a declared component-action
 * signature; the inference table's own `keyFor(action, targetFingerprint)` for
 * an inferred one), and a brand would force every consumer through a cast to
 * print one.
 */
export type EffectSignatureId = string;

/**
 * A hand-authored (Phase 1) declaration of an action's predicted effect.
 */
export interface EffectSignature {
  /**
   * Stable name for this signature (Phase 5).
   *
   * Optional because a hand-written signature literal need not name itself —
   * the resolver stamps the default when it hands the signature out:
   * `` `${componentId}.${actionId}` `` for a signature declared on a
   * {@link ../core/types#ComponentAction}, and the inferred table's
   * `keyFor(action, targetFingerprint)` for one synthesized from recording
   * history. An author-supplied `id` is never overwritten.
   *
   * `undefined` here means "nobody named this signature" and is left
   * `undefined` — never defaulted to a fabricated name, for the same reason
   * `ComponentAction.effect` is left absent when nothing was declared.
   */
  id?: EffectSignatureId;
  /** Produces the predicted delta from the params and the pre-snapshot. */
  predicts: (params: ActionParams, omegaPre: SemanticSnapshot) => PredictedDelta;
  /** Which part of the page this signature observes. */
  scope: ObservabilityScope;
  /** Settle window override (ms). When omitted, the per-action band is used. */
  settleMs?: number;
  /** Reversibility classification of the effect. */
  reversibility: ReversibilityKind;
  /** `'declared'` for hand-authored (Phase 1); `'inferred'` for Phase 4. */
  provenance?: 'declared' | 'inferred';
  /** For inferred signatures: mean measured confidence across kept consequences, 0..1. */
  confidence?: number;
  /**
   * This action's own transient UI (progress, spinner, busy state). A
   * concurrent background observation that touches an element matching one of
   * these criteria is attributed to the action, not counted as foreign
   * activity. It is excluded from concurrent attribution ONLY — never from
   * O ⊆ P, so a declared spinner left behind after the settle is still an
   * unpredicted change.
   */
  incidental?: IRElementCriteria[];
}

// ---------------------------------------------------------------------------
// Observed delta — what actually changed
// ---------------------------------------------------------------------------

/**
 * The observed delta, distilled from a {@link ../ai/types#SemanticDiff}.
 */
export interface ObservedDelta {
  /** Elements that appeared. */
  appeared: ElementChange[];
  /** Elements that disappeared. */
  disappeared: ElementChange[];
  /** Elements that were modified. */
  modified: ElementModification[];
  /** The route navigated to, if navigation occurred. */
  navigatedTo?: string;
  /** Count of error-like elements that appeared. */
  errorsAppeared: number;
}

// ---------------------------------------------------------------------------
// Verification result
// ---------------------------------------------------------------------------

/**
 * The full result of a predict-then-verify cycle. Attached to
 * `ActionResponse.effectVerification` when a signature resolved.
 */
export interface EffectVerification {
  /** The terminal classification. */
  outcome: EffectOutcome;
  /** The prediction that was evaluated. */
  predicted: PredictedDelta;
  /**
   * The observation that was evaluated — the FULL observation, including the
   * changes O ⊆ P did not read because they fall outside the signature's
   * scope (those are listed again in {@link EffectVerification.outOfScope}).
   */
  observed: ObservedDelta;
  /** The two independent containment results plus coverage. */
  containment: {
    /** P ⊆ O — every predicted change is present in observed. */
    predictedSubsetObserved: boolean;
    /** O ⊆ P — every observed change was predicted (nothing extra). */
    observedSubsetPredicted: boolean;
    /** A predicted change was met by its opposite (see plan §6.3). */
    activeNegation: boolean;
    /**
     * Fraction of the facts the verdict reads that were observable, 0..1. The
     * facts are the predicted ones, plus one for each {@link
     * EffectVerification.unobservable} change that no prediction covers, that
     * `mayChange` does not permit and that lies in scope.
     */
    coverage: number;
  };
  /**
   * Every observed `visible` change with a side nothing measured
   * (`visibilityReason: 'unmeasured'`), in observation order, then those the
   * diff could not show because the element reads not visible on both sides (an
   * element measured on neither side only when a prediction names it). Whether it happened is UNKNOWN, so it satisfies no
   * prediction and is no surprise: it lowers `coverage` instead, unless
   * `mayChange` permits it or it is out of scope. Always present.
   */
  unobservable: UnobservableChange[];
  /**
   * Every observed `visible` change that {@link PredictedDelta.coveredBy}
   * absorbed, in observation order: `elementId` was covered (`true → false`)
   * or uncovered (`false → true`) by the registered occluder `by`. Present
   * (possibly empty) whenever the prediction carried `coveredBy`, absent
   * otherwise. Absorbed changes are a reported class, never silently dropped.
   */
  occlusionAbsorbed?: OcclusionAbsorption[];
  /**
   * Every observed change {@link PredictedDelta.mayChange} absorbed, in
   * observation order (appeared, then disappeared, then modified). Present
   * (possibly empty) whenever the prediction carried `mayChange`; absent
   * otherwise.
   */
  mayChangeAbsorbed?: MayChangeAbsorption[];
  /**
   * The observed element changes O ⊆ P did NOT read because they fall outside
   * the signature's `scope.elementIds` and match no prediction. Present
   * (possibly empty) whenever the scope names `elementIds` and the verdict was
   * narrowed to it; absent for a whole-page scope. `observed` stays the FULL
   * observation.
   */
  outOfScope?: {
    appeared: ElementChange[];
    disappeared: ElementChange[];
    modified: ElementModification[];
  };
  /** Attribution of the observed delta to this action. */
  cause: EffectCause;
  /** Wall-clock duration of the verify cycle, ms. */
  durationMs: number;
}

/** One observed change whose measurement is missing on one side or both. */
export interface UnobservableChange {
  /** The element whose visibility could not be read. */
  elementId: string;
  /** Only `visible` can be unmeasured. */
  property: 'visible';
  /** The side that was not measured. */
  side: 'pre' | 'post' | 'both';
}

/** One `visible` change absorbed by {@link PredictedDelta.coveredBy}. */
export interface OcclusionAbsorption {
  /** The element whose visibility changed. */
  elementId: string;
  /** The registered occluder id (`occludedBy`) that covered it. */
  by: string;
  /** `covered`: `true → false`; `uncovered`: `false → true`. */
  direction: 'covered' | 'uncovered';
}

/** One observed change that {@link PredictedDelta.mayChange} absorbed. */
export interface MayChangeAbsorption {
  /** The element that changed. */
  elementId: string;
  /** The kind of change absorbed. */
  kind: MayChangeKind;
  /** The modified property. Present when `kind === 'modify'`. */
  property?: string;
  /** Index into `predicted.mayChange` of the first entry that matched. */
  entry: number;
}
