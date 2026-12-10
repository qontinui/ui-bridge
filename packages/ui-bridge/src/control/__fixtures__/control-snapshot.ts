/**
 * Test-only typed builder for {@link ControlSnapshot} (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2). Returns the full
 * declared type with no cast, so a fixture built here fails to compile when
 * the snapshot gains a required member.
 */

import type { ControlSnapshot } from '../types';

/** An empty snapshot (no elements, components, workflows or runs) at `timestamp` 0. */
export function makeControlSnapshot(overrides: Partial<ControlSnapshot> = {}): ControlSnapshot {
  return {
    timestamp: 0,
    elements: [],
    components: [],
    workflows: [],
    activeRuns: [],
    ...overrides,
  };
}
