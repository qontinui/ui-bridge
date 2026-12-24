/** The register is pinned: the plan's values, and the digest over them. */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../case/canonical';
import tolerances from '../tolerances.json';

/** Plan 2026-12-07, "The tolerance register". */
const REGISTER = {
  'bounds.edge': 0.011,
  'bounds.rounding_tie_band': 0.002,
  'vis.replica_pct': 0,
  'vis.sample_edge_tie': 0.001,
  'vis.depth_tie_rel': 1e-9,
  'pick.interior_margin': 1.0,
  'camera.pose_abs': 1e-6,
  'camera.frame_slack': 0.5,
  'time.tick': 0,
  'family.unknown_rate_max': 0.05,
  'family.unknown_rate_promotion_max': 0.02,
  'family.coverage_floor': 0.9,
  'repro.iterations': 30,
  'vis.fidelity_median': 'provisional',
  'vis.fidelity_p99': 'provisional',
  'drawn.idpass_vs_exact': 'provisional',
};

describe('tolerances', () => {
  it('holds the register values', () => {
    expect(tolerances.register).toEqual(REGISTER);
  });

  it('carries their digest', () => {
    const digest = createHash('sha256').update(canonicalJson(tolerances.register)).digest('hex');
    expect(tolerances.digest).toBe(digest);
  });
});
