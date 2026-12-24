/**
 * The sampling contract of SB-C4, as numbers: rays through the centres of a
 * 5 x 5 grid of cells over the canvas-clipped rect, at most 256
 * triangle-centroid rays when no grid ray meets the entity, and half-up
 * rounding clamped to 1..99 for partial cover.
 */
export const GRID = 5;
export const CENTROID_CAP = 256;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function gridPoints(rect: Rect): [number, number][] {
  const out: [number, number][] = [];
  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      out.push([
        rect.x + ((i + 0.5) / GRID) * rect.width,
        rect.y + ((j + 0.5) / GRID) * rect.height,
      ]);
    }
  }
  return out;
}

export interface Occlusion {
  visibility: 'visible' | 'occluded' | 'unmeasured';
  /** `null` when no counted point is blocked (absent or 0: undefined in SB-C4). */
  occludedPct: number | null;
}

export function occlusionFromCounts(counted: number, blocked: number): Occlusion {
  if (counted === 0) return { visibility: 'unmeasured', occludedPct: null };
  if (blocked === 0) return { visibility: 'visible', occludedPct: null };
  if (blocked === counted) return { visibility: 'occluded', occludedPct: 100 };
  const pct = Math.floor((100 * blocked) / counted + 0.5);
  return { visibility: 'visible', occludedPct: Math.min(99, Math.max(1, pct)) };
}
