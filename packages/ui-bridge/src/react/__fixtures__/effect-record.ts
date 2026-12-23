/**
 * Test-only typed `EffectRecordEntry` builder (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`).
 *
 * A test that only cares about an entry's `action` and `timestamp` used to
 * write `{ action, timestamp } as EffectRecordEntry`, a partial fake missing
 * the outcome, cause and verification every reader of the store may touch.
 * This returns a complete entry — a `Confirmed`, `causal` record whose
 * verification predicted and observed nothing — with `overrides` on top.
 */

import type { EffectRecordEntry } from '../../control/effect-store';
import type { EffectVerification } from '../../control/effect-types';

/** A verification that predicted nothing and observed nothing, fully contained. */
export function makeEffectVerification(
  overrides: Partial<EffectVerification> = {}
): EffectVerification {
  return {
    outcome: 'Confirmed',
    predicted: {},
    observed: { appeared: [], disappeared: [], modified: [], errorsAppeared: 0 },
    containment: {
      predictedSubsetObserved: true,
      observedSubsetPredicted: true,
      activeNegation: false,
      coverage: 1,
    },
    unobservable: [],
    cause: 'causal',
    durationMs: 0,
    ...overrides,
  };
}

/** A complete `EffectRecordEntry` for `action` at `timestamp`, with `overrides` on top. */
export function makeEffectRecordEntry(
  overrides: Partial<EffectRecordEntry> = {}
): EffectRecordEntry {
  return {
    action: 'click',
    outcome: 'Confirmed',
    cause: 'causal',
    verification: makeEffectVerification(),
    timestamp: 0,
    ...overrides,
  };
}
