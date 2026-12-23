/**
 * The scene summary names the entities nothing measured, so "1 of 2 visible"
 * is not read as "1 hidden". Plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 2.
 */
import { describe, expect, it } from 'vitest';
import type { SceneEntityEntry, SceneEntry, SceneVisibility } from '../types';
import { sceneContribution } from './scene-digest';

function summaryOver(...visibilities: SceneVisibility[]): string {
  const entities = visibilities.map(
    (visibility, i): SceneEntityEntry => ({
      id: `e${i}`,
      elementId: `scene.e${i}`,
      kind: 'plot',
      label: `E${i}`,
      transform: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
      projectedBounds: null,
      visibility,
      domOcclusion: 'not-measured',
      visibilityMethod: 'none',
      registration: 'declared',
    })
  );
  const entry: SceneEntry = {
    sceneId: 'city',
    provenance: {
      renderer: null,
      backend: 'none',
      frame: 1,
      camera: {
        type: 'PerspectiveCamera',
        position: [0, 0, 5],
        quaternion: [0, 0, 0, 1],
        near: 0.1,
        far: 100,
        zoom: 1,
      },
      worldTick: null,
      sunPosition: null,
      token: 't',
      kernelHash: null,
      frozen: false,
      sceneTime: 0,
      capturedAt: 0,
    },
    viewport: { width: 100, height: 100, dpr: 1 },
    capabilities: { readback: false, timeControl: false },
    health: { gpu: 'ok', drawn: { agreement: 'unknown' } },
    entities,
    registrationIssues: [],
  };
  return sceneContribution(entry).summary;
}

describe('the scene summary and unmeasured entities', () => {
  it('17: names how many entities were not measured, only when some were not', () => {
    expect(summaryOver('visible', 'unmeasured')).toMatch(/; 1 unmeasured$/);
    expect(summaryOver('visible', 'visible')).not.toContain('unmeasured');
  });
});
