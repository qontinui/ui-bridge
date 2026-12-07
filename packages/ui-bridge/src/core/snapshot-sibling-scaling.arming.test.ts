/**
 * ARMING — plan 2026-12-01-ui-bridge-create-snapshot-cost-over-500-content-rows,
 * Step 3 (scaling sentinel).
 *
 * `createSnapshot` serializes every registered element, and each serialized
 * element locates itself among its siblings three times: the fingerprint's
 * repeat pattern (siblings by tag and class string), the identifier's XPath position
 * (by tag) and its `:nth-child` selector (by tag, then position) — the latter
 * two at every ancestor level. Scanning the whole sibling list once PER ELEMENT
 * made the snapshot quadratic in fan-out at any level: 500 `<td>` in one `<tr>`
 * took 8.3 s under jsdom, and 500 `<tr>` of one `<td>` each 4.2 s. The
 * pass-scoped sibling index (`withSiblingIndexPass`, core/sibling-index.ts)
 * indexes each parent once per snapshot.
 *
 * The sentinel counts operations, not time (plan
 * 2026-12-06-ui-bridge-wall-clock-tests-fail-under-machine-load: its
 * t(1000)/t(250) < 8 wall-clock ratio read 10.86 on a saturated box). Over
 * N = 50 and 4N = 200 `<td>` in one `<tr>`, registered directly, it counts
 * the reads of the `<tr>`'s child list (`Element.prototype.children` with
 * `this` the `<tr>`) during one `createSnapshot`, registration excluded, and
 * requires the two counts to be EQUAL. Every sibling lookup at c4d413bb
 * reaches the list through that getter, with the index and before it, so the
 * count is exact and no load can move it. The sentinel guards ONLY lookups made
 * through `.children`: a per-element rescan of one cached child list, or a
 * `nextElementSibling` / `childNodes` walk, keeps both counts equal while the
 * snapshot goes quadratic. A change that routes sibling lookups another way
 * must move this sentinel to that seam. Measured 2026-12-06 (jsdom 23.2, ui-bridge c4d413bb):
 *   index on (head)                                    N=50: 3    N=200: 3
 *   index disabled (`withSiblingIndexPass` a no-op)    N=50: 200  N=200: 800
 *   index disabled (no pass around createSnapshot's    N=50: 200  N=200: 800
 *   serialization)
 * With the index on, the three families (position, by tag, by tag and class)
 * each scan the row once; disabled, each element scans it four times. The test
 * imports only modules that exist without the index, so with the index
 * reverted it fails on the count, never on an import.
 *
 * `UIB_MEASURE_SNAPSHOT_SCALING=1` additionally prints the per-shape timing
 * table the 2026-12-01 plan's before/after numbers come from. It is a
 * measurement, never an assertion:
 *   UIB_MEASURE_SNAPSHOT_SCALING=1 npx vitest run src/core/snapshot-sibling-scaling.arming.test.ts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry } from './registry';

const MEASURE = process.env.UIB_MEASURE_SNAPSHOT_SCALING === '1';
/** Minimum over this many runs, in the opt-in measurement table only. */
const RUNS = 3;
/** Fan-out of the sentinel's smaller fixture; the larger is 4N. */
const N = 50;

/** One fixture shape: build N registrable elements, return them in order. */
type Shape = (n: number) => HTMLElement[];

/** N `<td>` in one `<tr>` — the content-seed arming shape. */
const tdsInOneRow: Shape = (n) => {
  const table = document.createElement('table');
  const tbody = table.appendChild(document.createElement('tbody'));
  const tr = tbody.appendChild(document.createElement('tr'));
  document.body.appendChild(table);
  return Array.from({ length: n }, (_, i) => {
    const td = tr.appendChild(document.createElement('td'));
    td.textContent = `cell ${i}`;
    return td;
  });
};

/** N `<p>` siblings directly under `<body>`. */
const parasUnderBody: Shape = (n) =>
  Array.from({ length: n }, (_, i) => {
    const p = document.body.appendChild(document.createElement('p'));
    p.textContent = `paragraph ${i}`;
    return p;
  });

/** N `<tr>`, one `<td>` each — fan-out 1, the linear control. */
const oneTdPerRow: Shape = (n) => {
  const table = document.createElement('table');
  const tbody = table.appendChild(document.createElement('tbody'));
  document.body.appendChild(table);
  return Array.from({ length: n }, (_, i) => {
    const td = tbody
      .appendChild(document.createElement('tr'))
      .appendChild(document.createElement('td'));
    td.textContent = `cell ${i}`;
    return td;
  });
};

/** A registry over N fresh elements of `shape`, appended to the document. */
function registryOver(shape: Shape, n: number): UIBridgeRegistry {
  const registry = new UIBridgeRegistry();
  shape(n).forEach((el, i) =>
    registry.registerElement(`row-${i}`, el, { category: 'content', label: `row ${i}` })
  );
  expect(registry.getAllElements()).toHaveLength(n);
  return registry;
}

/** Wall-clock milliseconds of one `createSnapshot` over `registry`. */
function snapshotOnce(registry: UIBridgeRegistry): number {
  const t0 = performance.now();
  registry.createSnapshot();
  return performance.now() - t0;
}

/** Minimum over {@link RUNS} of `createSnapshot` alone, over N elements of `shape`. */
function snapshotMs(shape: Shape, n: number): number {
  document.body.innerHTML = '';
  const registry = registryOver(shape, n);
  expect(registry.createSnapshot().elements).toHaveLength(n); // warm-up and sanity
  let best = Infinity;
  for (let r = 0; r < RUNS; r++) best = Math.min(best, snapshotOnce(registry));
  return best;
}

// jsdom lays nothing out; give every element the same box the arming tests use.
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

/**
 * How many times one `createSnapshot` reads `parent.children` (the
 * `Element.prototype.children` getter) with `this === parent`. Every sibling
 * lookup in the snapshot path reaches the list through that getter: the
 * index's three families (`core/sibling-index.ts`), and before the index
 * `computeRepeatPattern`, `generateXPath` and `generateCSSSelector` directly.
 */
function childListReads(registry: UIBridgeRegistry, parent: Element, n: number): number {
  const reads = vi.spyOn(Element.prototype, 'children', 'get');
  try {
    // Not vacuous: every element was serialized.
    expect(registry.createSnapshot().elements).toHaveLength(n);
    return reads.mock.contexts.filter((self) => self === parent).length;
  } finally {
    reads.mockRestore();
  }
}

/** The one `<tr>` a {@link tdsInOneRow} registry's cells share. */
function sharedRow(registry: UIBridgeRegistry): Element {
  const rows = new Set(registry.getAllElements().map((el) => el.element.parentElement));
  expect(rows.size).toBe(1);
  return [...rows][0] as Element;
}

/**
 * The sentinel: over N and 4N `<td>` in one `<tr>`, one `createSnapshot`
 * reads the row's child list the same number of times. Linear cost means a
 * constant number of scans per parent; a scan per element makes the count
 * grow with N, and with it the snapshot quadratic.
 */
function sentinel(): void {
  const counts = [N, 4 * N].map((n) => {
    document.body.innerHTML = '';
    const registry = registryOver(tdsInOneRow, n);
    return childListReads(registry, sharedRow(registry), n);
  });
  process.stdout.write(
    `[snapshot-sibling-scaling] <tr> child-list reads: N=${N} ${counts[0]} | N=${4 * N} ${counts[1]}\n`
  );
  // Not vacuous: the count is taken at a seam the snapshot does read.
  expect(counts[0]).toBeGreaterThan(0);
  expect(counts[1]).toBe(counts[0]);
}

// A plain literal on the `it(` line, so tooling that names this test finds it.
it('createSnapshot is linear in sibling fan-out', sentinel);

describe.skipIf(!MEASURE)('createSnapshot cost by shape (measurement only)', () => {
  const shapes: Array<[string, Shape]> = [
    ['N <p> siblings under <body>', parasUnderBody],
    ['N <td> in one <tr>', tdsInOneRow],
    ['N <tr>, one <td> each', oneTdPerRow],
  ];
  for (const [name, shape] of shapes) {
    it(
      name,
      () => {
        const cells = [100, 250, 500, 1000].map(
          (n) => `N=${n} ${snapshotMs(shape, n).toFixed(0)}ms`
        );
        process.stdout.write(`[snapshot-sibling-scaling] ${name}: ${cells.join(' | ')}\n`);
      },
      600_000
    );
  }
});
