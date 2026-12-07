/**
 * The boundary index composes a wide parent's text in one pass over its
 * children. Before the per-frame cursor (afa026ba), every revisit of a parent
 * rescanned its children from the first: a parent of 1k rows each holding a
 * redacted cell took ~5 s; with the cursor, ~0.08 s (re-measured 2026-12-07,
 * jsdom 23.2, on a loaded Linux box).
 *
 * The test counts operations, not time (plan
 * 2026-12-06-ui-bridge-remaining-wall-clock-test-bounds: a wall-clock bound
 * goes red on a loaded box, and that red is not a code error). Over N = 50 and
 * 4N = 200 rows, it counts calls of the parent's child-list getter
 * (`Element.prototype.children` with `this` the `<section>`) during one indexed
 * `textOutsideBoundaries`, and requires the two counts to be EQUAL: the cursor
 * snapshots a frame's children once (`open` in `indexedTextOutsideBoundaries`).
 * Each getter call is O(1) in jsdom (a cached live collection); the scan is
 * the `Array.from` copy and the walk over it. So equal counts rule out a
 * per-revisit re-snapshot through `.children` (the pre-afa026ba regression);
 * they are not necessary for a linear composition, and they do not prove one
 * (see below).
 * Measured 2026-12-07 (jsdom 23.2, ui-bridge f6eea0bd):
 *   per-frame cursor (head)                              N=50: 1    N=200: 1
 *   every revisit re-snapshots the children and scans
 *     from the first, the pre-afa026ba rescan            N=50: 52   N=200: 202
 *   the scan loop reads `top.el.children` on every step  N=50: 102  N=200: 402
 * The third row is a LINEAR change (each read is O(1)) that the count still
 * rejects: a red there means a read moved, not that the composition went
 * quadratic. The second row is the regression this test exists for.
 * The test sees ONLY scans made through `.children`: a rescan of one cached
 * child array, or a `childNodes` / `nextElementSibling` walk, keeps both counts
 * equal while the composition goes quadratic. A change that routes the scan
 * another way must move this test to that seam.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { REDACTED_VALUE, textOutsideBoundaries, withBoundaryIndex } from './redaction';

/** Width of the smaller parent; the larger is 4N. */
const N = 50;

afterEach(() => {
  document.body.innerHTML = '';
});

/**
 * Compose the indexed boundary text of a `<section>` of `rows` rows, each
 * holding a redacted cell, and count the reads of the section's child list.
 */
function composeWideParent(rows: number): number {
  const parent = document.createElement('section');
  for (let r = 0; r < rows; r++) {
    const row = document.createElement('div');
    row.innerHTML = `<span>v${r}</span><p data-bridge-redact="true">SECRET-${r}</p>`;
    parent.appendChild(row);
  }
  document.body.appendChild(parent);

  const reads = vi.spyOn(Element.prototype, 'children', 'get');
  let text: string | null;
  let count: number;
  try {
    text = withBoundaryIndex(document.body, () => textOutsideBoundaries(parent));
    count = reads.mock.contexts.filter((self) => self === parent).length;
  } finally {
    reads.mockRestore();
  }

  expect(text).toBe(Array.from({ length: rows }, (_, r) => `v${r}${REDACTED_VALUE}`).join(''));
  expect(text).not.toContain('SECRET');
  document.body.innerHTML = '';
  return count;
}

describe('indexed boundary text over a wide parent', () => {
  it('is correct and reads the parent child list a fixed number of times', () => {
    const counts = [N, 4 * N].map((rows) => composeWideParent(rows));
    process.stdout.write(
      `[redaction-wide-parent] <section> child-list reads: N=${N} ${counts[0]} | N=${4 * N} ${counts[1]}\n`
    );
    // Not vacuous: the composition does read the parent's child list here.
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(counts[0]);
  });
});
