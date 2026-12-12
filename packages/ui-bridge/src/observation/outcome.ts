/**
 * The three-state verdict and its fold — the TS twin of `qontinui-types`'
 * `outcome` module and `qontinui-vision-core`'s `fold_outcomes`.
 *
 * Every verification instrument answers one of three things: the check held
 * (`passed`), the check looked and it did not hold (`failed`), or the check
 * could not look (`unknown`, with an {@link UnknownCode} saying why). An
 * absence of evidence — no results, no registry, nothing measured — is
 * `unknown`, never `passed`.
 *
 * {@link foldOutcomes} rolls many verdicts into one with fixed precedence:
 * any `failed` → `failed`; else any `unknown` → `unknown`; else (one or more,
 * all `passed`) → `passed`; an EMPTY list → `unknown` with
 * `unknownCodes: ['no_results']`. The golden vectors in
 * `__vectors__/outcome-fold/` are vendored from the schemas repo, and the SDK,
 * both Rust copies and Spec CI all run them.
 */

import type { UnknownCode } from './observation';

/** The verdict of one check. `unknown` is NOT a pass. */
export type AssertionOutcome = 'passed' | 'failed' | 'unknown';

/** How many verdicts landed in each outcome. */
export interface OutcomeCounts {
  passed: number;
  failed: number;
  unknown: number;
}

/**
 * One verdict to fold: an outcome and, iff it is `unknown`, the code saying
 * why the check could not look. Every SDK assertion result has this shape.
 */
export interface Verdict {
  outcome: AssertionOutcome;
  code?: UnknownCode;
}

/** The fold of many verdicts (`FoldedOutcome` on the wire, camelCase). */
export interface FoldedOutcome {
  outcome: AssertionOutcome;
  outcomeCounts: OutcomeCounts;
  /**
   * The distinct codes of the `unknown` verdicts, in first-seen order —
   * reported even when a failure decides the outcome. `['no_results']` for an
   * empty input; `[]` when nothing was unknown.
   */
  unknownCodes: UnknownCode[];
}

function tally(verdicts: readonly Verdict[]): {
  outcomeCounts: OutcomeCounts;
  unknownCodes: UnknownCode[];
} {
  const outcomeCounts: OutcomeCounts = { passed: 0, failed: 0, unknown: 0 };
  const unknownCodes: UnknownCode[] = [];
  for (const verdict of verdicts) {
    outcomeCounts[verdict.outcome]++;
    if (verdict.outcome === 'unknown' && verdict.code && !unknownCodes.includes(verdict.code)) {
      unknownCodes.push(verdict.code);
    }
  }
  return { outcomeCounts, unknownCodes };
}

/**
 * Fold verdicts that must ALL hold (an `'all'` batch, a spec, a contract):
 * any `failed` → `failed`; else any `unknown` → `unknown`; else `passed`.
 * Empty → `unknown(no_results)`: nothing was checked, so nothing was shown to
 * hold.
 */
export function foldOutcomes(verdicts: readonly Verdict[]): FoldedOutcome {
  if (verdicts.length === 0) {
    return {
      outcome: 'unknown',
      outcomeCounts: { passed: 0, failed: 0, unknown: 0 },
      unknownCodes: ['no_results'],
    };
  }
  const { outcomeCounts, unknownCodes } = tally(verdicts);
  const outcome: AssertionOutcome =
    outcomeCounts.failed > 0 ? 'failed' : outcomeCounts.unknown > 0 ? 'unknown' : 'passed';
  return { outcome, outcomeCounts, unknownCodes };
}

/**
 * The dual, for verdicts of which ANY ONE holding is enough (a `mode: 'any'`
 * batch): any `passed` → `passed`; else any `unknown` → `unknown` (the check
 * that could not look might have been the one that held); else `failed`.
 * Empty → `unknown(no_results)`, as for {@link foldOutcomes}. Its vectors are
 * the SDK's own, in `__vectors__/outcome-fold-any/`.
 */
export function foldOutcomesAny(verdicts: readonly Verdict[]): FoldedOutcome {
  if (verdicts.length === 0) return foldOutcomes(verdicts);
  const { outcomeCounts, unknownCodes } = tally(verdicts);
  const outcome: AssertionOutcome =
    outcomeCounts.passed > 0 ? 'passed' : outcomeCounts.unknown > 0 ? 'unknown' : 'failed';
  return { outcome, outcomeCounts, unknownCodes };
}
