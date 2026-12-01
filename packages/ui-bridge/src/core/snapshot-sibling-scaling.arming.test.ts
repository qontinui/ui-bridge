/**
 * ARMING — plan 2026-12-01-ui-bridge-create-snapshot-cost-over-500-content-rows,
 * Step 3 (scaling sentinel).
 *
 * `createSnapshot` serializes every registered element, and each serialized
 * element locates itself among its siblings three times: the fingerprint's
 * repeat pattern (siblings by `tagName|class`), the identifier's XPath position
 * (by tag) and its `:nth-child` selector (by tag, then position) — the latter
 * two at every ancestor level. Scanning the whole sibling list once PER ELEMENT
 * made the snapshot quadratic in fan-out at any level: 500 `<td>` in one `<tr>`
 * took 8.3 s under jsdom, and 500 `<tr>` of one `<td>` each 4.2 s. The
 * pass-scoped sibling index (`withSiblingIndexPass`, core/sibling-index.ts)
 * indexes each parent once per snapshot.
 *
 * The sentinel times `createSnapshot` alone (registration is outside the timed
 * region) over N `<td>` siblings in one `<tr>`, registered directly so N can
 * exceed the seeder's 500-row cap. t(1000)/t(250), each the minimum of 3 runs,
 * is about 4 when the cost is linear and measured 50-54 with the index
 * disabled; the bound is 8. It imports only modules that exist without the
 * index, so with the index reverted it fails on the ratio, never on an import.
 *
 * `UIB_MEASURE_SNAPSHOT_SCALING=1` additionally prints the per-shape table the
 * plan's before/after numbers come from:
 *   UIB_MEASURE_SNAPSHOT_SCALING=1 npx vitest run src/core/snapshot-sibling-scaling.arming.test.ts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry } from './registry';

const MEASURE = process.env.UIB_MEASURE_SNAPSHOT_SCALING === '1';
const RUNS = 3;
const MAX_RATIO = 8;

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

/** Minimum over {@link RUNS} of `createSnapshot` alone, over N elements of `shape`. */
function snapshotMs(shape: Shape, n: number): number {
  document.body.innerHTML = '';
  const registry = new UIBridgeRegistry();
  shape(n).forEach((el, i) =>
    registry.registerElement(`row-${i}`, el, { category: 'content', label: `row ${i}` })
  );
  expect(registry.createSnapshot().elements).toHaveLength(n); // warm-up and sanity
  let best = Infinity;
  for (let r = 0; r < RUNS; r++) {
    const t0 = performance.now();
    registry.createSnapshot();
    best = Math.min(best, performance.now() - t0);
  }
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
 * The quadratic (RED) arm takes about a minute at N=1000, so the bound is wide
 * enough for a regression to report its ratio rather than a timeout.
 */
const SENTINEL_TIMEOUT_MS = 300_000;

/** The sentinel: t(1000)/t(250) over N <td> in one <tr> stays under MAX_RATIO. */
function sentinel(): void {
  const t250 = snapshotMs(tdsInOneRow, 250);
  const t1000 = snapshotMs(tdsInOneRow, 1000);
  const ratio = t1000 / t250;
  process.stdout.write(
    `[snapshot-sibling-scaling] t(250)=${t250.toFixed(1)}ms t(1000)=${t1000.toFixed(1)}ms ` +
      `ratio=${ratio.toFixed(2)}\n`
  );
  expect(ratio).toBeLessThan(MAX_RATIO);
}

// A plain literal on the `it(` line, so tooling that names this test finds it.
it('createSnapshot is linear in sibling fan-out', sentinel, SENTINEL_TIMEOUT_MS);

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
