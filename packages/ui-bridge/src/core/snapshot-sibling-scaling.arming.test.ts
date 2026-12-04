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
 * The sentinel times `createSnapshot` alone (registration is outside the timed
 * region) over N `<td>` siblings in one `<tr>`, registered directly so N can
 * exceed the seeder's 500-row cap. t(1000)/t(250), each the minimum of up to
 * 3 interleaved runs, is about 4 when the cost is linear and measured 50-54
 * with the index disabled; the bound is 8. It imports only modules that exist without the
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
 * Stop sampling once one N=1000 snapshot has taken this long. The linear arm's
 * N=1000 snapshot measured 0.25-1.5 s, the slowest being the first, un-warmed
 * one under a loaded full-suite run (whose ratio alone, 19, would have failed
 * the bound: so a cold first sample must get the later runs to recover, and the
 * stop is on elapsed time, not ratio). The quadratic arm's takes about a minute,
 * so it is already decisively over the bound after one sample.
 */
const STOP_AFTER_MS = 15_000;

/**
 * A quadratic (RED) arm runs ONE N=1000 snapshot (about 70 s on a loaded box)
 * before {@link STOP_AFTER_MS} ends it, plus a few seconds at N=250; the bound
 * leaves room for that to report its ratio rather than time out.
 */
const SENTINEL_TIMEOUT_MS = 300_000;

/**
 * The sentinel: t(1000)/t(250) over N <td> in one <tr> stays under MAX_RATIO.
 * Only the N=250 registry is warmed up and checked by a snapshot; the two
 * sizes are then timed interleaved (250, 1000, 250, 1000, ...) and each keeps
 * its minimum, so a burst of contention on the box lands on both sizes rather
 * than inflating only one of them.
 */
function sentinel(): void {
  document.body.innerHTML = '';
  const small = registryOver(tdsInOneRow, 250);
  const large = registryOver(tdsInOneRow, 1000);
  expect(small.createSnapshot().elements).toHaveLength(250); // warm-up and sanity
  let t250 = Infinity;
  let t1000 = Infinity;
  let runs = 0;
  while (runs < RUNS) {
    runs++;
    t250 = Math.min(t250, snapshotOnce(small));
    t1000 = Math.min(t1000, snapshotOnce(large));
    if (t1000 > STOP_AFTER_MS) break;
  }
  const ratio = t1000 / t250;
  process.stdout.write(
    `[snapshot-sibling-scaling] t(250)=${t250.toFixed(1)}ms t(1000)=${t1000.toFixed(1)}ms ` +
      `ratio=${ratio.toFixed(2)} runs=${runs}\n`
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
