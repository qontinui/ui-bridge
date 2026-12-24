/** sfc32 seeded from a SHA-256 of the seed string: 32-bit integer arithmetic only. */
import { createHash } from 'node:crypto';

export interface Rng {
  /** A uint32. */
  next(): number;
  /** An integer in [lo, hi]. */
  int(lo: number, hi: number): number;
  /** A multiple of 1/64 in [lo, hi]. */
  grid(lo: number, hi: number): number;
  /** True with probability `num / den`. */
  chance(num: number, den: number): boolean;
  pick<T>(items: readonly T[]): T;
  hex(): string;
}

export function rng(seed: string): Rng {
  const h = createHash('sha256').update(seed).digest();
  let a = h.readUInt32LE(0);
  let b = h.readUInt32LE(4);
  let c = h.readUInt32LE(8);
  let d = h.readUInt32LE(12);
  const next = (): number => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = (b ^ (b >>> 9)) >>> 0;
    b = (c + (c << 3)) >>> 0;
    c = ((((c << 21) | (c >>> 11)) >>> 0) + t) >>> 0;
    return t;
  };
  for (let i = 0; i < 12; i++) next();
  // Rejection sampling keeps the range uniform without floating point.
  const below = (n: number): number => {
    const limit = 0x100000000 - (0x100000000 % n);
    let v = next();
    while (v >= limit) v = next();
    return v % n;
  };
  const self: Rng = {
    next,
    int: (lo, hi) => lo + below(hi - lo + 1),
    grid: (lo, hi) => self.int(Math.ceil(lo * 64), Math.floor(hi * 64)) / 64,
    chance: (num, den) => below(den) < num,
    pick: (items) => items[below(items.length)],
    hex: () => next().toString(16).padStart(8, '0'),
  };
  return self;
}
