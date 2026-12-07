/**
 * Provenance: what a scene reading was measured against — the renderer, the
 * camera, the frame, and the app's world clock. A value that cannot be read is
 * `null` with a reason, never a default.
 */
import { Quaternion, Vector3, type Camera } from 'three';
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

/** The world transform of an object, rounded to 1e-6. */
export function worldTransform(object: {
  matrixWorld: { decompose(p: Vector3, q: Quaternion, s: Vector3): unknown };
}): {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
} {
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  object.matrixWorld.decompose(position, quaternion, scale);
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
