/**
 * The camera from the world's own declaration: a look-at basis with +y up and a
 * standard perspective or orthographic projection into viewport CSS px.
 */
import type { CameraSpec, CanvasSpec, Vec3 } from '../case/schema';
import { add, cross, dot, normalize, scale, sub } from './math';

export interface Camera {
  spec: CameraSpec;
  canvas: CanvasSpec;
  eye: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  /** Perspective: half height at depth 1. Orthographic: half height. */
  halfH: number;
  halfW: number;
}

export function camera(spec: CameraSpec, canvas: CanvasSpec): Camera {
  const forward = normalize(sub(spec.target, spec.position));
  const right = normalize(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const halfH =
    spec.type === 'perspective' ? Math.tan((spec.fov * Math.PI) / 360) : spec.halfHeight;
  return {
    spec,
    canvas,
    eye: spec.position,
    forward,
    right,
    up,
    halfH,
    halfW: (halfH * canvas.width) / canvas.height,
  };
}

/** View coordinates: x right, y up, d depth along the view direction. */
export function toView(cam: Camera, p: Vec3): Vec3 {
  const r = sub(p, cam.eye);
  return [dot(r, cam.right), dot(r, cam.up), dot(r, cam.forward)];
}

/** Screen point of a view-space point with positive depth (perspective) or any depth (ortho). */
export function viewToScreen(cam: Camera, v: Vec3): [number, number] {
  const k = cam.spec.type === 'perspective' ? v[2] : 1;
  const nx = v[0] / (k * cam.halfW);
  const ny = v[1] / (k * cam.halfH);
  const { left, top, width, height } = cam.canvas;
  return [left + ((nx + 1) / 2) * width, top + ((1 - ny) / 2) * height];
}

export const project = (cam: Camera, p: Vec3): [number, number] =>
  viewToScreen(cam, toView(cam, p));

/** The ray through a screen point. Its parameter `t` IS the view depth. */
export function ray(cam: Camera, sx: number, sy: number): { origin: Vec3; dir: Vec3 } {
  const { left, top, width, height } = cam.canvas;
  const nx = ((sx - left) / width) * 2 - 1;
  const ny = 1 - ((sy - top) / height) * 2;
  const offset = add(scale(cam.right, nx * cam.halfW), scale(cam.up, ny * cam.halfH));
  if (cam.spec.type === 'perspective') return { origin: cam.eye, dir: add(cam.forward, offset) };
  return { origin: add(cam.eye, offset), dir: cam.forward };
}
