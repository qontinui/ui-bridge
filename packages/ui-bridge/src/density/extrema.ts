/**
 * The largest and smallest of a list of numbers, by a loop.
 *
 * `Math.max(...xs)` / `Math.min(...xs)` pass every element as an argument, and
 * an engine's argument-list ceiling (about 10^5 on V8) turns a long list into a
 * `RangeError`. A capture's item count is bounded only by the page, so every
 * extremum over items, leaves, rects or groups in the density core goes
 * through these two.
 *
 * They answer what `Math.max(...xs)` / `Math.min(...xs)` answer: `-Infinity`
 * and `Infinity` over an empty list, and `NaN` when any element is `NaN`, so a
 * bad value stays visible instead of being skipped.
 *
 * Plan: 2026-12-03-ui-bridge-density-release-1-followups-to-zero (Phase 2).
 */

/** The largest value; `-Infinity` for an empty list, `NaN` when any value is. */
export function maxOf(values: Iterable<number>): number {
  let out = -Infinity;
  for (const v of values) {
    if (Number.isNaN(v)) return NaN;
    if (v > out) out = v;
  }
  return out;
}

/** The smallest value; `Infinity` for an empty list, `NaN` when any value is. */
export function minOf(values: Iterable<number>): number {
  let out = Infinity;
  for (const v of values) {
    if (Number.isNaN(v)) return NaN;
    if (v < out) out = v;
  }
  return out;
}
