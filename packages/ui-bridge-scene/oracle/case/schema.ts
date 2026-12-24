/**
 * The `scene-oracle/case@1` format: a WORLD, never an answer. A case says what
 * exists (camera, entities, scenery, groups), what happens (steps) and which
 * checks to run. Every expected value is recomputed by `oracle/truth/` on each
 * run (plan 2026-12-07 D11).
 */
export const CASE_SCHEMA = 'scene-oracle/case@1';

export type Vec3 = [number, number, number];

export interface Transform {
  position: Vec3;
  /** Euler degrees, applied as three.js order XYZ: R = Rx * Ry * Rz. */
  rotation: Vec3;
  scale: Vec3;
}

export type Geometry =
  | { type: 'box'; size: Vec3 }
  | { type: 'plane'; size: [number, number] }
  | { type: 'mesh'; vertices: Vec3[]; indices: [number, number, number][] };

/** Where a surface sits and how rays treat it. */
export interface Surface {
  transform: Transform;
  geometry: Geometry;
  color: string;
  /** `false` hides the object (three.js `visible`). */
  visible?: boolean;
  /** `false` marks it `userData.occludes = false`; absent means it occludes. */
  occludes?: false;
  /** Material opacity below 1 makes it translucent; absent means opaque. */
  opacity?: number;
  /** Id of the unregistered group it sits under. */
  parent?: string;
}

export interface Group {
  id: string;
  transform: Transform;
  visible?: boolean;
  occludes?: false;
  parent?: string;
}

export type StateValue = string | number | boolean | null;

export interface EntityState {
  enabled?: boolean;
  values?: Record<string, StateValue>;
}

/** What the APP does when the action runs: the declared effect, from the world's side. */
export type EffectRule =
  | { type: 'none' }
  | { type: 'setValue'; key: string; value: StateValue }
  | { type: 'setEnabled'; value: boolean }
  | { type: 'move'; by: Vec3 };

export interface ActionSpec {
  id: string;
  effect: 'read' | 'write' | 'destructive';
  rule: EffectRule;
}

export interface EntitySpec extends Surface {
  id: string;
  kind: string;
  label: string;
  gpuDriven?: boolean;
  state?: EntityState;
  actions?: ActionSpec[];
}

export interface ScenerySpec extends Surface {
  /** Unique: blockers pool by served name. */
  name: string;
}

export type CameraSpec =
  | {
      type: 'perspective';
      position: Vec3;
      target: Vec3;
      fov: number;
      near: number;
      far: number;
    }
  | {
      type: 'orthographic';
      position: Vec3;
      target: Vec3;
      /** Half the frustum height in world units; the half width follows the canvas aspect. */
      halfHeight: number;
      near: number;
      far: number;
    };

export interface CanvasSpec {
  width: number;
  height: number;
  dpr: number;
  /** The canvas's offset in the viewport, CSS px. */
  left: number;
  top: number;
}

export type Step =
  | { op: 'snapshot' }
  | { op: 'pick'; x: number; y: number }
  | { op: 'entityAction'; entity: string; action: string; params: Record<string, unknown> }
  | { op: 'camera.set'; position: Vec3; target: Vec3; fov?: number }
  | { op: 'camera.frame'; entity: string };

export const CHECKS = [
  'census',
  'state',
  'bounds',
  'visibility',
  'occludedPct',
  'occludedBy',
  'pick',
  'camera.set',
  'camera.frame',
  'action',
] as const;
export type CheckName = (typeof CHECKS)[number];

export interface OracleCase {
  schema: typeof CASE_SCHEMA;
  family: string;
  id: string;
  seed?: string;
  sceneId: string;
  canvas: CanvasSpec;
  camera: CameraSpec;
  clock: { tick: number; rule: 'static' };
  groups: Group[];
  entities: EntitySpec[];
  scenery: ScenerySpec[];
  steps: Step[];
  checks: CheckName[];
  /** Entity ids whose per-entity checks are judged; absent means every entity. */
  focus?: string[];
  /** What this case was generated to stress. */
  hazards: string[];
}

function fail(path: string, message: string): never {
  throw new Error(`invalid case at ${path}: ${message}`);
}

function num(v: unknown, path: string): void {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, 'expected a finite number');
}

function vec3(v: unknown, path: string): void {
  if (!Array.isArray(v) || v.length !== 3) fail(path, 'expected [x, y, z]');
  v.forEach((n, i) => num(n, `${path}[${i}]`));
}

function transform(t: unknown, path: string): void {
  const x = t as Transform | undefined;
  if (!x) fail(path, 'missing transform');
  vec3(x.position, `${path}.position`);
  vec3(x.rotation, `${path}.rotation`);
  vec3(x.scale, `${path}.scale`);
}

function geometry(g: unknown, path: string): void {
  const x = g as Geometry | undefined;
  if (!x) fail(path, 'missing geometry');
  if (x.type === 'box') return vec3(x.size, `${path}.size`);
  if (x.type === 'plane') {
    if (!Array.isArray(x.size) || x.size.length !== 2) fail(path, 'plane size is [w, h]');
    x.size.forEach((n, i) => num(n, `${path}.size[${i}]`));
    return;
  }
  if (x.type !== 'mesh') fail(path, 'unknown geometry type');
  x.vertices.forEach((v, i) => vec3(v, `${path}.vertices[${i}]`));
  x.indices.forEach((tri, i) => {
    if (tri.length !== 3 || tri.some((n) => !Number.isInteger(n) || !x.vertices[n])) {
      fail(`${path}.indices[${i}]`, 'a triangle is three vertex indices');
    }
  });
}

/** Throws naming the first defect; returns the case otherwise. */
export function validateCase(value: unknown): OracleCase {
  const c = value as OracleCase;
  if (!c || typeof c !== 'object') fail('$', 'not an object');
  if (c.schema !== CASE_SCHEMA) fail('$.schema', `expected ${CASE_SCHEMA}`);
  for (const k of ['family', 'id', 'sceneId'] as const) {
    if (typeof c[k] !== 'string' || c[k] === '') fail(`$.${k}`, 'expected a string');
  }
  for (const k of ['width', 'height', 'dpr', 'left', 'top'] as const) {
    num(c.canvas?.[k], `$.canvas.${k}`);
  }
  const cam = c.camera;
  if (cam?.type !== 'perspective' && cam?.type !== 'orthographic') fail('$.camera', 'bad type');
  vec3(cam.position, '$.camera.position');
  vec3(cam.target, '$.camera.target');
  num(cam.near, '$.camera.near');
  num(cam.far, '$.camera.far');
  num(cam.type === 'perspective' ? cam.fov : cam.halfHeight, '$.camera.extent');
  for (const k of ['groups', 'entities', 'scenery', 'steps', 'checks', 'hazards'] as const) {
    if (!Array.isArray(c[k])) fail(`$.${k}`, 'expected an array');
  }
  const groupIds = new Set(c.groups.map((g) => g.id));
  const parentOk = (p: string | undefined, path: string) => {
    if (p !== undefined && !groupIds.has(p)) fail(path, `unknown parent ${p}`);
  };
  c.groups.forEach((g, i) => {
    transform(g.transform, `$.groups[${i}].transform`);
    parentOk(g.parent, `$.groups[${i}].parent`);
  });
  const names = new Set<string>();
  const unique = (name: string, path: string) => {
    if (!name || names.has(name)) fail(path, `duplicate or empty name "${name}"`);
    names.add(name);
  };
  c.entities.forEach((e, i) => {
    const path = `$.entities[${i}]`;
    unique(e.id, `${path}.id`);
    transform(e.transform, `${path}.transform`);
    geometry(e.geometry, `${path}.geometry`);
    parentOk(e.parent, `${path}.parent`);
  });
  c.scenery.forEach((s, i) => {
    const path = `$.scenery[${i}]`;
    unique(s.name, `${path}.name`);
    transform(s.transform, `${path}.transform`);
    geometry(s.geometry, `${path}.geometry`);
    parentOk(s.parent, `${path}.parent`);
  });
  const ids = new Set(c.entities.map((e) => e.id));
  c.steps.forEach((s, i) => {
    const path = `$.steps[${i}]`;
    if (s.op === 'entityAction' || s.op === 'camera.frame') {
      if (!ids.has(s.entity)) fail(path, `unknown entity ${s.entity}`);
    } else if (s.op === 'camera.set') {
      vec3(s.position, `${path}.position`);
      vec3(s.target, `${path}.target`);
    } else if (s.op === 'pick') {
      num(s.x, `${path}.x`);
      num(s.y, `${path}.y`);
    } else if (s.op !== 'snapshot') fail(path, 'unknown op');
  });
  if (c.checks.length === 0) fail('$.checks', 'a case that checks nothing');
  c.checks.forEach((k, i) => {
    if (!CHECKS.includes(k)) fail(`$.checks[${i}]`, `unknown check ${k}`);
  });
  if (c.focus !== undefined) {
    if (!Array.isArray(c.focus) || c.focus.length === 0) fail('$.focus', 'names no entity');
    c.focus.forEach((id, i) => {
      if (!ids.has(id)) fail(`$.focus[${i}]`, `unknown entity ${id}`);
    });
  }
  return c;
}
