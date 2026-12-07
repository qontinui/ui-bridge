/**
 * ARMING — plan 2026-12-01-ui-bridge-dom-seed-cost-grows-with-page-size.
 *
 * Enters where the injected runtime's population enters: `observeAndSeed`.
 * Seeding one `<tr>` of N cells was quadratic, because content discovery found
 * each cell's column with `Array.from(row.children).indexOf(cell)` — twice per
 * cell, once for its id and once for its `structuralContext`.
 * `cellColumnIndex` (react/content-discovery.ts) now reads
 * `HTMLTableCellElement.cellIndex`, which copies no child list. `cellIndex` is
 * itself an O(column) lookup per cell (jsdom: `tr.cells.indexOf(this)`; Blink
 * walks the previous siblings), with no allocation: so the sentinel pins the
 * absence of a per-cell copy of the row's child list made through `.children`,
 * not a linear seed.
 *
 * The sentinel counts operations, not time (plan
 * 2026-12-06-ui-bridge-remaining-wall-clock-test-bounds: the wall-clock ratio
 * it replaces goes red on a loaded box, and that red is not a code error). Over
 * N = 50 and 4N = 200 cells in one `<tr>`, it counts calls of the row's
 * child-list getter (`Element.prototype.children` with `this` the `<tr>`)
 * during one `observeAndSeed`, and requires the two counts to be EQUAL. Each
 * getter call is O(1) in jsdom (a cached live collection); the copy is the
 * `Array.from` around it. So equal counts are sufficient, not necessary, for
 * the absence of the copy: one O(1) `.children.length` read per cell would also
 * turn the count red. The seed takes no snapshot, so the per-pass sibling index
 * (plan 2026-12-01-ui-bridge-create-snapshot-cost-over-500-content-rows) adds
 * none.
 * Measured 2026-12-07 (jsdom 23.2, ui-bridge f6eea0bd):
 *   `cellIndex` (head)                                    N=50: 0    N=200: 0
 *   reverted: `Array.from(element.parentElement!.children)
 *     .indexOf(element)`                                  N=50: 100  N=200: 400
 *   reverted: `Array.from(element.closest('tr')!.children)
 *     .indexOf(element)`, equivalent in reads to the
 *     pre-ddd933c6 `Array.from(row.children)` with
 *     `row = element.closest('tr')`                       N=50: 100  N=200: 400
 * Reverted, each cell reads the row twice, so the count grows with N. Because
 * the head count is zero, each run also proves the seam is live: a read of the
 * row's child list made in the test is counted. The sentinel sees ONLY
 * lookups made through `.children`: a column found by a `previousElementSibling`
 * walk, `row.cells`, `querySelectorAll(':scope > td, :scope > th')` or
 * `childNodes` keeps both counts equal while the seed goes quadratic. A change
 * that routes the column lookup another way must move this sentinel to that
 * seam.
 *
 * The second and third tests pin what the fix must not change: the column a
 * cell's id and `structuralContext` carry, and -1 for a non-cell. Both pass
 * under the faithful revert (the second "reverted:" row above); the first
 * row's `parentElement` form also fails the third test, because a span's
 * `parentElement` is its `<td>`. The file imports only modules that exist
 * without the change, so with the hunk reverted the FIRST test fails on its
 * assertion (100 vs 400), never on an import.
 */

import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { generateContentId, inferContentMetadata } from '../react/content-discovery';
import { observeAndSeed } from './seed-registry';

// jsdom lays nothing out, and content discovery skips an element with no box.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    width: 100,
    height: 20,
    top: 0,
    left: 0,
    right: 100,
    bottom: 20,
    toJSON: () => ({}),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const row = (n: number) =>
  `<table><tr>${Array.from({ length: n }, (_, i) => `<td>Cell ${i}</td>`).join('')}</tr></table>`;

/** Fan-out of the sentinel's narrower row; the wider is 4N. */
const N = 50;

/**
 * How many times one `observeAndSeed` over a single row of `n` cells reads that
 * row's child list (the `Element.prototype.children` getter with `this` the
 * `<tr>`).
 */
function rowChildListReads(n: number): number {
  document.body.innerHTML = row(n);
  const tr = document.querySelector('tr')!;
  const cells = Array.from(tr.querySelectorAll('td'));
  const registry = new UIBridgeRegistry();
  const reads = vi.spyOn(Element.prototype, 'children', 'get');
  let stop: (() => void) | undefined;
  try {
    const readsOfRow = () => reads.mock.contexts.filter((self) => self === tr).length;
    stop = observeAndSeed(registry, document.body);
    const seeded = readsOfRow();
    // Not vacuous: this seam sees the read the pre-`cellIndex` lookup made per
    // cell (probed before anything else runs under the spy) ...
    expect(Array.from(tr.children).indexOf(cells[1])).toBe(1);
    expect(readsOfRow()).toBe(seeded + 1);
    // ... and the seed registered every cell, so each was discovered.
    for (const cell of cells) expect(registry.findByDOMElement(cell)).toBeDefined();
    return seeded;
  } finally {
    reads.mockRestore();
    stop?.();
  }
}

// A plain literal on the `it(` line, so tooling that names this test finds it.
it('seeding a row four times as wide reads its child list no more often', () => {
  const counts = [N, 4 * N].map((n) => rowChildListReads(n));
  process.stdout.write(
    `[content-seed-scaling] <tr> child-list reads: N=${N} ${counts[0]} | N=${4 * N} ${counts[1]}\n`
  );
  expect(counts[1]).toBe(counts[0]);
});

it('a cell id and structuralContext carry its column, at 0, 1 and 509', () => {
  document.body.innerHTML = row(510);
  const tds = document.querySelectorAll<HTMLElement>('td');
  expect(tds).toHaveLength(510);
  for (const col of [0, 1, 509]) {
    const cell = tds[col];
    expect(generateContentId(cell)).toBe(`cell-r0-c${col}-table`);
    expect(inferContentMetadata(cell).structuralContext).toBe(`table > row 0 > col ${col}`);
  }

  // The rows the seeder registers carry the same ids and context.
  const registry = new UIBridgeRegistry();
  const stop = observeAndSeed(registry, document.body);
  try {
    for (const col of [0, 1]) {
      const entry = registry.findByDOMElement(tds[col]);
      expect(entry?.id).toBe(`cell-r0-c${col}-table`);
      expect(entry?.contentMetadata?.structuralContext).toBe(`table > row 0 > col ${col}`);
    }
  } finally {
    stop();
  }
});

it('an element typed as a table cell that is not a <td>/<th> gets column -1', () => {
  document.body.innerHTML =
    '<table><tr><td><span data-content-role="table-cell">Inner</span></td></tr></table>';
  const span = document.querySelector<HTMLElement>('span')!;
  expect(generateContentId(span)).toBe('cell-r0-c-1-table');
});
