/**
 * The hand anchors: the ten-boxes world at both poses and the half-panel rig,
 * declared as cases. The literals are the world's (positions, sizes, poses),
 * not the bridge's answers.
 */
import { CASE_SCHEMA, type EntitySpec, type OracleCase, type ScenerySpec } from '../case/schema';
import type { Vec3 } from '../case/schema';

const at = (position: Vec3, rotation: Vec3 = [0, 0, 0]) => ({
  position,
  rotation,
  scale: [1, 1, 1] as Vec3,
});

const PLOT_COLORS = [
  '#e6194b',
  '#3cb44b',
  '#ffe119',
  '#4363d8',
  '#f58231',
  '#911eb4',
  '#46f0f0',
  '#f032e6',
  '#bcf60c',
  '#fabebe',
];

function tenBoxes(id: string, position: Vec3, target: Vec3, fov: number): OracleCase {
  const plots: EntitySpec[] = PLOT_COLORS.map((color, i) => ({
    id: `plot-${i}`,
    kind: 'plot',
    label: `Plot ${i}`,
    transform: at([2 * i, 0.5, 0]),
    geometry: { type: 'box', size: [1, 1, 1] },
    color,
  }));
  const wall: EntitySpec = {
    id: 'occluder-wall',
    kind: 'wall',
    label: 'Occluder wall',
    transform: at([12.1, 1.5, 3]),
    geometry: { type: 'box', size: [1.6, 3, 0.2] },
    color: '#808080',
  };
  const ground: ScenerySpec = {
    name: 'ground',
    transform: at([9, -0.01, 0], [-90, 0, 0]),
    geometry: { type: 'plane', size: [60, 60] },
    color: '#2f4f2f',
  };
  return {
    schema: CASE_SCHEMA,
    family: 'basic',
    id,
    sceneId: 'city',
    canvas: { width: 1280, height: 800, dpr: 1, left: 0, top: 0 },
    camera: { type: 'perspective', position, target, fov, near: 0.1, far: 100 },
    clock: { tick: 0, rule: 'static' },
    groups: [],
    entities: [wall, ...plots],
    scenery: [ground],
    steps: [{ op: 'snapshot' }],
    checks: ['census', 'state', 'bounds', 'visibility', 'occludedPct', 'occludedBy'],
    hazards: ['anchor'],
  };
}

export const tenBoxesPoseA = (): OracleCase =>
  tenBoxes('ten-boxes-pose-a', [6, 3, 12], [6, 0.5, 0], 45);
export const tenBoxesPoseB = (): OracleCase =>
  tenBoxes('ten-boxes-pose-b', [14, 3, 8], [14, 0.5, 0], 50);

/** A 2x2x2 box at the origin behind a panel whose right edge covers two grid columns. */
export function halfPanel(): OracleCase {
  return {
    schema: CASE_SCHEMA,
    family: 'basic',
    id: 'half-panel',
    sceneId: 'city',
    canvas: { width: 800, height: 800, dpr: 1, left: 0, top: 0 },
    camera: {
      type: 'perspective',
      position: [0, 0, 6],
      target: [0, 0, 0],
      fov: 90,
      near: 0.1,
      far: 100,
    },
    clock: { tick: 0, rule: 'static' },
    groups: [],
    entities: [
      {
        id: 'box',
        kind: 'box',
        label: 'Box',
        transform: at([0, 0, 0]),
        geometry: { type: 'box', size: [2, 2, 2] },
        color: '#e6194b',
      },
    ],
    scenery: [
      {
        name: 'half-panel',
        transform: at([-1.1, 0, 3]),
        geometry: { type: 'box', size: [2, 4, 0.1] },
        color: '#808080',
      },
    ],
    steps: [{ op: 'snapshot' }],
    checks: ['census', 'bounds', 'visibility', 'occludedPct', 'occludedBy'],
    hazards: ['anchor'],
  };
}
