/**
 * The largest and smallest of a list of numbers, by a loop.
 *
 * `Math.max(...xs)` / `Math.min(...xs)` pass every element as an argument, and
 * an engine's argument-list ceiling (about 10^5 on V8) turns a long list into a
 * `RangeError`. A capture's item count is bounded only by the page, so every
 * extremum over items, leaves, rects or groups in the density core goes
 * through these two.
 *
 * Over an empty list they answer what `Math.max()` / `Math.min()` answer:
 * `-Infinity` and `Infinity`. A `NaN` element is skipped (no comparison with it
 * is true); the core's values are finite before they get here.
 *
 * Plan: 2026-12-03-ui-bridge-density-release-1-followups-to-zero (Phase 2).
 */

/** The largest value; `-Infinity` for an empty list. */
export function maxOf(values: Iterable<number>): number {
  let out = -Infinity;
  for (const v of values) if (v > out) out = v;
  return out;
}

/** The smallest value; `Infinity` for an empty list. */
export function minOf(values: Iterable<number>): number {
  let out = Infinity;
  for (const v of values) if (v < out) out = v;
  return out;
}
