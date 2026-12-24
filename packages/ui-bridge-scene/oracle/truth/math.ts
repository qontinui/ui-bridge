/** Vectors and affine transforms, written for the oracle: no three.js. */
import type { Transform, Vec3 } from '../case/schema';

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const normalize = (a: Vec3): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]);
  if (n === 0) throw new Error('cannot normalize a zero vector');
  return [a[0] / n, a[1] / n, a[2] / n];
};

/** `p' = m p + t`, with `m` row-major. */
export interface Affine {
  m: number[];
  t: Vec3;
}

export const IDENTITY: Affine = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

export function applyLinear(m: number[], p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
    m[3] * p[0] + m[4] * p[1] + m[5] * p[2],
    m[6] * p[0] + m[7] * p[1] + m[8] * p[2],
  ];
}

export const apply = (a: Affine, p: Vec3): Vec3 => add(applyLinear(a.m, p), a.t);

function multiply(a: number[], b: number[]): number[] {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

export function compose(parent: Affine, child: Affine): Affine {
  return { m: multiply(parent.m, child.m), t: apply(parent, child.t) };
}

export function fromTransform({ position, rotation, scale: s }: Transform): Affine {
  const [x, y, z] = rotation.map((d) => (d * Math.PI) / 180);
  const rx = [1, 0, 0, 0, Math.cos(x), -Math.sin(x), 0, Math.sin(x), Math.cos(x)];
  const ry = [Math.cos(y), 0, Math.sin(y), 0, 1, 0, -Math.sin(y), 0, Math.cos(y)];
  const rz = [Math.cos(z), -Math.sin(z), 0, Math.sin(z), Math.cos(z), 0, 0, 0, 1];
  const r = multiply(multiply(rx, ry), rz);
  return { m: multiply(r, [s[0], 0, 0, 0, s[1], 0, 0, 0, s[2]]), t: [...position] };
}

/** `null` when the transform is singular. */
export function invert(a: Affine): Affine | null {
  const [a0, a1, a2, b0, b1, b2, c0, c1, c2] = a.m;
  const det = a0 * (b1 * c2 - b2 * c1) - a1 * (b0 * c2 - b2 * c0) + a2 * (b0 * c1 - b1 * c0);
  if (det === 0) return null;
  const m = [
    (b1 * c2 - b2 * c1) / det,
    (a2 * c1 - a1 * c2) / det,
    (a1 * b2 - a2 * b1) / det,
    (b2 * c0 - b0 * c2) / det,
    (a0 * c2 - a2 * c0) / det,
    (a2 * b0 - a0 * b2) / det,
    (b0 * c1 - b1 * c0) / det,
    (a1 * c0 - a0 * c1) / det,
    (a0 * b1 - a1 * b0) / det,
  ];
  return { m, t: scale(applyLinear(m, a.t), -1) };
}
