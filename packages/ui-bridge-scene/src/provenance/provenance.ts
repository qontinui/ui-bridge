/**
 * Provenance: what a scene reading was measured against — the renderer, the
 * camera, the frame, and the app's world clock. A value that cannot be read is
 * `null` with a reason, never a default.
 */
import { Quaternion, Vector3, type Camera, type Matrix4, type Object3D } from 'three';
import { round, isPerspective } from '../geometry/scene-graph';
import type { SceneCameraProvenance, SceneProvenance, SceneWorldClock } from '../types';

const UNMASKED_RENDERER_WEBGL = 0x9246;

interface WebGLLike {
  getExtension(name: string): { UNMASKED_RENDERER_WEBGL?: number } | null;
  getParameter(id: number): unknown;
}

interface RendererLike {
  isWebGPURenderer?: boolean;
  getContext?: () => unknown;
  backend?: {
    isWebGLBackend?: boolean;
    gl?: unknown;
    device?: { adapterInfo?: Record<string, unknown> };
    adapter?: { info?: Record<string, unknown> };
  };
}

export type RendererIdentity = Pick<SceneProvenance, 'renderer' | 'rendererReason' | 'backend'>;

/**
 * The identity each renderer was last read under, once it could be read. It
 * answers only for a renderer whose fresh read names nothing: a WebGL context
 * that is lost answers `null` to every query, and the renderer it named is
 * still the one that drew the scene, so provenance keeps naming it, and it is
 * the readback that refuses to read a lost context (`readback_unavailable`),
 * never the identity that goes blank. A fresh read that names a renderer
 * always wins, so a context restored on another adapter (a GPU switch, a
 * driver reset to a software renderer) names the new one.
 */
const identities = new WeakMap<object, RendererIdentity>();

function webglRenderer(context: unknown): RendererIdentity {
  const ctx = context as WebGLLike | null | undefined;
  if (!ctx || typeof ctx.getExtension !== 'function') {
    return { renderer: null, rendererReason: 'no-webgl-context', backend: 'webgl2' };
  }
  try {
    const ext = ctx.getExtension('WEBGL_debug_renderer_info');
    if (!ext) {
      return {
        renderer: null,
        rendererReason: 'webgl-debug-renderer-info-unavailable',
        backend: 'webgl2',
      };
    }
    const value = ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL ?? UNMASKED_RENDERER_WEBGL);
    if (typeof value === 'string' && value.length > 0)
      return { renderer: value, backend: 'webgl2' };
    return { renderer: null, rendererReason: 'webgl-renderer-unreadable', backend: 'webgl2' };
  } catch {
    return { renderer: null, rendererReason: 'webgl-context-threw', backend: 'webgl2' };
  }
}

/**
 * The WebGPU adapter's identity, spelled as spike S1 recorded it (and as the
 * smoke lanes' `render-lane.json` pins it):
 * `WebGPU: vendor=…; architecture=…; device=…; description=…`.
 */
function webgpuRenderer(info: Record<string, unknown> | undefined): RendererIdentity {
  const [vendor, architecture, device, description] = [
    'vendor',
    'architecture',
    'device',
    'description',
  ].map((k) => (typeof info?.[k] === 'string' ? (info[k] as string) : ''));
  if (!vendor && !architecture && !device && !description) {
    return { renderer: null, rendererReason: 'webgpu-adapter-info-unavailable', backend: 'webgpu' };
  }
  return {
    renderer: `WebGPU: vendor=${vendor}; architecture=${architecture}; device=${device}; description=${description}`,
    backend: 'webgpu',
  };
}

function readIdentity(renderer: RendererLike): RendererIdentity {
  if (renderer.isWebGPURenderer) {
    // A WebGPURenderer that fell back to its WebGL2 backend is a WebGL2
    // renderer, and says so: the backend is part of the identity.
    if (renderer.backend?.isWebGLBackend) return webglRenderer(renderer.backend.gl);
    return webgpuRenderer(renderer.backend?.device?.adapterInfo ?? renderer.backend?.adapter?.info);
  }
  if (typeof renderer.getContext === 'function') return webglRenderer(renderer.getContext());
  return { renderer: null, rendererReason: 'unrecognised-renderer', backend: 'none' };
}

/**
 * The renderer's identity: the unmasked WebGL renderer string, or the WebGPU
 * adapter's info, with its backend. Read afresh every time; the identity last
 * read answers only when the fresh read names nothing (see `identities`).
 */
export function rendererIdentity(gl: unknown): RendererIdentity {
  const renderer = gl as RendererLike | null | undefined;
  if (!renderer || typeof renderer !== 'object') {
    return { renderer: null, rendererReason: 'no-renderer', backend: 'none' };
  }
  const read = readIdentity(renderer);
  if (read.renderer !== null) {
    identities.set(renderer, read);
    return read;
  }
  return identities.get(renderer) ?? read;
}

function vec(v: { x: number; y: number; z: number }): [number, number, number] {
  return [round(v.x, 6), round(v.y, 6), round(v.z, 6)];
}

function quat(q: Quaternion): [number, number, number, number] {
  return [round(q.x, 6), round(q.y, 6), round(q.z, 6), round(q.w, 6)];
}

/** The camera's world pose and projection parameters. */
export function cameraProvenance(camera: Camera): SceneCameraProvenance {
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  camera.matrixWorld.decompose(position, quaternion, scale);
  const c = camera as Camera & { near?: number; far?: number; zoom?: number; fov?: number };
  const out: SceneCameraProvenance = {
    type: camera.type,
    position: vec(position),
    quaternion: quat(quaternion),
    near: round(c.near ?? 0, 6),
    far: round(c.far ?? 0, 6),
    zoom: round(c.zoom ?? 1, 6),
  };
  if (isPerspective(camera) && typeof c.fov === 'number') out.fov = round(c.fov, 6);
  return out;
}

/**
 * The determinant of the 3x3 part of `m`, computed as three.js's
 * `Matrix4.determinantAffine` computes it, term for term, so it is exactly 0
 * where that is, and `decompose` answers [1, 1, 1] and the identity. It is
 * read from `elements` because an entity may come from a second copy of
 * three (`geometry/scene-graph.ts`), whose `Matrix4` may have no
 * `determinantAffine`.
 */
function affineDeterminant(m: Matrix4): number {
  const e = m.elements;
  return (
    e[0] * (e[5] * e[10] - e[9] * e[6]) -
    e[4] * (e[1] * e[10] - e[9] * e[2]) +
    e[8] * (e[1] * e[6] - e[5] * e[2])
  );
}

/** Whether the 3x3 part of `m` has a column of exact zeros. */
function hasZeroColumn(m: Matrix4): boolean {
  const e = m.elements;
  return (
    (e[0] === 0 && e[1] === 0 && e[2] === 0) ||
    (e[4] === 0 && e[5] === 0 && e[6] === 0) ||
    (e[8] === 0 && e[9] === 0 && e[10] === 0)
  );
}

/**
 * Whether `object`, or an ancestor, is scaled to 0 on some axis: whether its
 * world matrix, or that of an ancestor it is derived from, has a column of
 * zeros. three.js composes a scale of 0 as a column of exact zeros, and they
 * stay exact in the world matrix of the object so scaled. Below it, the turns
 * and stretches around the squash leave rounding noise in their place, of a
 * size no tolerance bounds, so they are looked for where they are exact. The
 * walk stops at an object whose world matrix the app sets itself, since its
 * ancestors' do not feed it: one whose `matrixWorldAutoUpdate` holds any
 * value but true, `undefined` among them, since three.js 0.187, the version
 * this package is built and tested against, derives a world matrix only
 * where it is true. It walks past an object with no such property, as from a
 * second copy of three that predates it, since that copy derives every world
 * matrix. An older second copy whose `updateMatrixWorld(true)` derives a
 * world matrix whatever its flag is read as this one is: the walk stops at
 * its flag, though the world matrix there is derived, and an object below it
 * under a squash is served as `decompose` reads it.
 */
function squashedOnSomeAxis(object: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (hasZeroColumn(o.matrixWorld)) return true;
    if (!('matrixWorldAutoUpdate' in o)) continue;
    if (o.matrixWorldAutoUpdate !== true) return false;
  }
  return false;
}

/**
 * The world transform of an object, rounded to 1e-6: its world matrix as
 * three.js's `decompose` reads it, except for an object whose world matrix's
 * determinant computes to exactly 0, or which is scaled to 0 on some axis or
 * under an ancestor that is (`squashedOnSomeAxis`). That object is served
 * with the identity rotation and its world matrix's column lengths, the
 * length in the world of each of its local axes, as the scale, so a squash or
 * a pop to zero shows in it. For its matrix `decompose` answers [1, 1, 1] and
 * the identity when the determinant computes to exactly 0, and otherwise a
 * sheared reading whose quaternion is not of unit length.
 *
 * Any other world matrix is served as `decompose` reads it. That includes one
 * made singular some other way, such as by hand, whose determinant computes
 * to noise, and one under an ancestor scaled close to 0, but not to 0, on
 * some axis, with a turn below that scale that tilts the axis: its reading
 * carries rounding noise grown by the inverse of that scale, which reaches
 * the 1e-6 grid from a scale of about 1e-11. An object's own axis scaled
 * close to 0, and turns about that axis, add none, down to a scale of about
 * 1e-158. The lengths served for a squash carry rounding noise too, which
 * reaches that grid beyond a size or a stretch of about 1e9. Below about
 * 1e-158 the length of a column loses precision, so a column that short,
 * when not served as the identity, serves a rotation that drifts, more as it
 * shrinks, and one that is not finite (null in JSON) from about 2e-162. A
 * matrix holding NaN or Infinity, or an entry above about 1e154 in
 * magnitude, can serve values that are not finite too, and wrong values
 * beside them.
 */
export function worldTransform(object: Object3D): {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
} {
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  const m = object.matrixWorld;
  m.decompose(position, quaternion, scale);
  if (affineDeterminant(m) === 0 || squashedOnSomeAxis(object)) {
    quaternion.identity();
    scale.setFromMatrixScale(m);
  }
  return { position: vec(position), quaternion: quat(quaternion), scale: vec(scale) };
}

/** The world clock's reading, or `null`s with the reason. */
export function worldClockReading(
  world: SceneWorldClock | undefined
): Pick<SceneProvenance, 'worldTick' | 'sunPosition' | 'worldClockReason'> {
  if (!world) return { worldTick: null, sunPosition: null, worldClockReason: 'no-world-clock' };
  try {
    const tick = world.tick();
    const sun = world.sunPosition();
    if (
      typeof tick === 'number' &&
      Number.isFinite(tick) &&
      Array.isArray(sun) &&
      sun.length === 3 &&
      sun.every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      return { worldTick: tick, sunPosition: [sun[0], sun[1], sun[2]] };
    }
  } catch {
    // Falls through to the unreadable answer.
  }
  return { worldTick: null, sunPosition: null, worldClockReason: 'world-clock-unreadable' };
}

/** The world clock's kernel state hash, or `null` with the reason. */
export function kernelHashReading(
  world: SceneWorldClock | undefined
): Pick<SceneProvenance, 'kernelHash' | 'kernelHashReason'> {
  if (!world || typeof world.stateHash !== 'function') {
    return { kernelHash: null, kernelHashReason: 'no-kernel-hash' };
  }
  try {
    const hash = world.stateHash();
    if (hash === null) return { kernelHash: null, kernelHashReason: 'no-kernel-hash' };
    if (typeof hash === 'string') return { kernelHash: hash };
  } catch {
    // Falls through to the unreadable answer.
  }
  return { kernelHash: null, kernelHashReason: 'kernel-hash-unreadable' };
}
