/**
 * Type-level test for `BatchAssertionResult` (`ai/types.ts`). Typechecked by
 * `npm run typecheck` (tsconfig includes `.test-d.ts`; vitest does not run it)
 * — see `core/redaction.brand.test-d.ts` for the mechanism.
 *
 * A batch's verdict is three-state and folded (`observation/outcome.ts`):
 * `outcome`, `outcomeCounts` and `unknownCodes` are REQUIRED, so a batch built
 * outside the SDK (a fixture, a proxy that re-wraps one) must say what it
 * folded to, unknowns included. The two-state keys are gone: a boolean
 * `passed` and a `failedCount` that lumped "could not look" in with "looked
 * and it was wrong" cannot come back without failing this file.
 */

import type { AssertionResult, BatchAssertionResult } from './types';

/** Compiles only when `T` is exactly `true`. */
type Assert<T extends true> = T;

/** `true` when `K` is a required key of `T`. */
type IsRequired<T, K extends keyof T> = object extends Pick<T, K> ? false : true;

/** `true` when `K` is not a key of `T` at all. */
type IsAbsent<T, K extends PropertyKey> = K extends keyof T ? false : true;

type OutcomeRequired = Assert<IsRequired<BatchAssertionResult, 'outcome'>>;
type CountsRequired = Assert<IsRequired<BatchAssertionResult, 'outcomeCounts'>>;
type CodesRequired = Assert<IsRequired<BatchAssertionResult, 'unknownCodes'>>;
type BatchPassedGone = Assert<IsAbsent<BatchAssertionResult, 'passed'>>;
type PassedCountGone = Assert<IsAbsent<BatchAssertionResult, 'passedCount'>>;
type FailedCountGone = Assert<IsAbsent<BatchAssertionResult, 'failedCount'>>;
type UnmeasuredCountGone = Assert<IsAbsent<BatchAssertionResult, 'unmeasuredCount'>>;
type ResultOutcomeRequired = Assert<IsRequired<AssertionResult, 'outcome'>>;
type ResultPassedGone = Assert<IsAbsent<AssertionResult, 'passed'>>;
type ResultUnmeasuredGone = Assert<IsAbsent<AssertionResult, 'unmeasured'>>;

// The legacy `unmeasured` outcome is not a member of the one verdict type.
// @ts-expect-error — 'unmeasured' is not an AssertionOutcome
const legacyOutcome: AssertionResult['outcome'] = 'unmeasured';

// A result built outside the SDK compiles only when it states its fold.
const rewrapped: BatchAssertionResult = {
  outcome: 'unknown',
  results: [],
  outcomeCounts: { passed: 0, failed: 0, unknown: 0 },
  unknownCodes: ['no_results'],
  durationMs: 0,
  timestamp: 0,
};

export type {
  OutcomeRequired,
  CountsRequired,
  CodesRequired,
  BatchPassedGone,
  PassedCountGone,
  FailedCountGone,
  UnmeasuredCountGone,
  ResultOutcomeRequired,
  ResultPassedGone,
  ResultUnmeasuredGone,
};
void rewrapped;
void legacyOutcome;
