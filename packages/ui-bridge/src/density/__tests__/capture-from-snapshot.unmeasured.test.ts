// @vitest-environment node
/**
 * `visibilityReason: 'unmeasured'` in a density capture (plan
 * `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1).
 *
 * The reason says no measurement reached the element (a geometry-backed
 * element whose reader returned none): its visibility is UNKNOWN. The capture
 * records it as a visibility miss, exactly as a `visible: false` with no
 * reason, and never folds it into `no-layout` or `hidden`, which say the
 * element is not rendered.
 */
import { describe, expect, it } from 'vitest';
import { captureDensityFromSnapshot } from '../capture-from-snapshot';
import { DENSITY_TEST_PRODUCER, densityTestSnapshot } from './fixtures/snapshot-builder';

describe('density capture: an unmeasured element', () => {
  it('is null visibility, counted under coverage as input_missing', () => {
    const obs = captureDensityFromSnapshot(
      densityTestSnapshot({
        elements: [{ id: 'app.entity', visible: false, visibilityReason: 'unmeasured' }],
      }),
      { producer: DENSITY_TEST_PRODUCER, evaluatedAt: '2026-12-05T10:00:00.000Z' }
    );
    if (obs.status !== 'measured') throw new Error(obs.status);
    expect(obs.value.items[0]?.visibility).toBeNull();
    expect(obs.provenance.coverage).toEqual({
      considered: 1,
      measured: 0,
      unmeasured: [{ dimension: 'visibility', count: 1, code: 'input_missing' }],
    });
  });
});
