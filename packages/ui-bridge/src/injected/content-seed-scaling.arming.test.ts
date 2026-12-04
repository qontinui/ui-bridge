/**
 * ARMING — plan 2026-12-01-ui-bridge-dom-seed-cost-grows-with-page-size.
 *
 * Enters where the injected runtime's population enters: `observeAndSeed`.
 * Seeding one `<tr>` of N cells was quadratic, because content discovery found
 * each cell's column with `Array.from(row.children).indexOf(cell)` — twice per
 * cell, once for its id and once for its `structuralContext`. Measured under
 * jsdom at vet (plan 2026-12-01-ui-bridge-dom-seed-cost-grows-with-page-size):
 * 197 / 805 / 5397 / 20351 ms at N = 100 / 250 / 500 / 1000. With `cellIndex`
 * it is linear: 145 / 348 / 628 / 1072 ms.
 *
 * The first test pins the growth: a row eight times as wide must cost well
 * under sixteen times as much. Measured in this harness, 250 -> 2000 cells:
 * about 6x with `cellIndex`, about 30x with `indexOf` (a 4x spread separated
 * them by too little: 3.5x against 8.9x). The second pins what the fix must not
 * change: the column a cell's id and `structuralContext` carry.
 *
 * It imports only modules that exist without the change, so with the production
 * hunk reverted it fails on its assertion, never on an import.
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

/** Wall time of one synchronous seed of a single row of `n` cells. */
function seedMs(n: number): number {
  document.body.innerHTML = row(n);
  const registry = new UIBridgeRegistry();
  const start = performance.now();
  const stop = observeAndSeed(registry, document.body);
  const elapsed = performance.now() - start;
  stop();
  return elapsed;
}

/**
 * The fastest of `runs` seeds: the uncontended cost. Vitest runs files in
 * parallel workers, and a minimum is not pulled up by contention that hits only
 * some of the runs, as a median of few samples can be.
 */
function minSeedMs(n: number, runs = 3): number {
  return Math.min(...Array.from({ length: runs }, () => seedMs(n)));
}

// The bound is generous for the linear path (under ten seconds) and lets the
// quadratic one (about a minute) reach its assertion rather than time out.
it('seeding a row eight times as wide costs well under sixteen times as much', () => {
  minSeedMs(100); // warm the code paths so the first timed run is not the JIT's
  const narrow = minSeedMs(250);
  const wide = minSeedMs(2000);
  const ratio = wide / narrow;
  console.info(
    `content seed scaling: t(250)=${narrow.toFixed(0)}ms t(2000)=${wide.toFixed(0)}ms ratio=${ratio.toFixed(2)}`
  );
  expect(ratio).toBeLessThan(16);
}, 180_000);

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
