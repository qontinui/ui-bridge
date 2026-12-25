/**
 * ARMING — plan 2026-11-02-text-over-image-contrast-cannot-see-what-the-snapshot-left-out,
 * Phase 1.
 *
 * Enters where the injected runtime's population enters: `observeAndSeed`, with
 * the global registry the relay command dispatcher reads. The seeder registers at
 * most 500 content rows and, before this, said nothing about the rest: it stopped
 * at the cap, and a snapshot of a page past it looked like the whole page. Now
 * the pass counts every registrable element it had to refuse, and all three
 * `registration` emitters (the registry's own snapshot, the relay snapshot and
 * find) serve that count as `contentDropped`.
 *
 * It imports only modules that exist without the change, so with the production
 * hunks reverted it fails on its assertion, never on an import.
 */

import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry, type UIBridgeRegistry } from '../core/registry';
import type { SnapshotRegistrationMetadata } from '../core/types';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { observeAndSeed } from './seed-registry';
import { waitForScan } from '../react/__tests__/scan-wait';

let stop: (() => void) | undefined;

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

type Registration = SnapshotRegistrationMetadata;

// jsdom lays nothing out, and content discovery skips an element with no box.
beforeEach(() => {
  resetGlobalRegistry();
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
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  resetGlobalRegistry();
});

function contentRows(registry: UIBridgeRegistry) {
  return registry.getAllElements().filter((e) => e.category === 'content');
}

function seed(html: string): UIBridgeRegistry {
  document.body.innerHTML = html;
  const registry = getGlobalRegistry();
  stop = observeAndSeed(registry, document.body);
  return registry;
}

/** The `registration` block from all three emitters, in a fixed order. */
async function registrations(registry: UIBridgeRegistry): Promise<Registration[]> {
  const own = registry.createSnapshot().registration;
  const relay = (
    (await executeCommand('getControlSnapshot', {}, emptyBridge)) as {
      registration: Registration;
    }
  ).registration;
  const find = (
    (await executeCommand('find', { include_hidden: true }, emptyBridge)) as {
      registration: Registration;
    }
  ).registration;
  return [own, relay, find];
}

const cells = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => `<td id="c${from + i}">Cell ${from + i}</td>`).join('');

it('a page under the cap states that nothing was dropped, on every emitter', async () => {
  // Pending first, so a 0 below is a pass that measured, not an empty default.
  getGlobalRegistry().beginContentCount('injected-seed');
  const registry = seed('<h1>Hero heading</h1><p>Body text</p>');
  expect(contentRows(registry)).toHaveLength(2);
  for (const r of await registrations(registry)) expect(r.contentDropped).toBe(0);
});

it('every emitter serves the union of what the sources refused, less rows since given', async () => {
  document.body.innerHTML = '<p id="a">A</p><p id="b">B</p><p id="c">C</p>';
  const [a, b, c] = ['a', 'b', 'c'].map((id) => document.getElementById(id)!);
  const registry = getGlobalRegistry();
  registry.reportContentDropped('injected-seed', [a, b]);
  registry.reportContentDropped('useAutoRegister:1', [b, c]);
  // b was refused by both sources: one element, counted once.
  for (const r of await registrations(registry)) expect(r.contentDropped).toBe(3);
  // A report replaces that source's set.
  registry.reportContentDropped('useAutoRegister:1', []);
  for (const r of await registrations(registry)) expect(r.contentDropped).toBe(2);
  // A row some other source gave the element, and an element that left the
  // page, both leave the count.
  registry.registerElement('row-a', a);
  b.remove();
  for (const r of await registrations(registry)) expect(r.contentDropped).toBe(0);
});

it('the field is ABSENT while a source has not measured, on every emitter', async () => {
  const registry = getGlobalRegistry();
  registry.beginContentCount('useAutoRegister:1');
  for (const r of await registrations(registry)) expect('contentDropped' in r).toBe(false);
  registry.reportContentDropped('useAutoRegister:1', []);
  for (const r of await registrations(registry)) expect(r.contentDropped).toBe(0);
  // A full teardown makes every known source pending again: UNKNOWN, not 0.
  registry.clear();
  for (const r of await registrations(registry)) expect('contentDropped' in r).toBe(false);
  // A source withdrawn entirely no longer holds the count UNKNOWN.
  registry.endContentCount('useAutoRegister:1');
  for (const r of await registrations(registry)) expect(r.contentDropped).toBe(0);
});

it('a stopped seeder withdraws what it refused', () => {
  document.body.innerHTML = '<p id="a">A</p>';
  const registry = getGlobalRegistry();
  stop = observeAndSeed(registry, document.body);
  registry.reportContentDropped('injected-seed', [document.getElementById('a')!]);
  registry.unregisterElement(registry.getAllElements()[0].id);
  expect(registry.getContentDropped()).toBe(1);
  stop();
  stop = undefined;
  expect(registry.getContentDropped()).toBe(0);
});

// Seeding one row of 510 cells is linear since content discovery reads a cell's
// column from `cellIndex` (plan 2026-12-01-ui-bridge-dom-seed-cost-grows-with-page-size),
// and snapshotting it since siblings are indexed once per snapshot pass (plan
// 2026-12-01-ui-bridge-create-snapshot-cost-over-500-content-rows), so this test and
// the re-seed test below run under the package default timeout.
it('at the cap, the snapshot states exactly how many rows were refused, and no text', () => {
  // 510 cells and a heading are 511 registrable elements against a cap of 500.
  const registry = seed(`<table><tr>${cells(510)}</tr></table><h1>Hero heading</h1>`);
  expect(contentRows(registry)).toHaveLength(500);
  const registration = registry.createSnapshot().registration;
  expect(registration.contentDropped).toBe(11);
  // The count is a number; what the refused cells say reaches no field.
  expect(JSON.stringify(registration)).not.toMatch(/cell-509|Cell 509/i);
});

it('a re-seed replaces its count, and a refused row that gets a row leaves it', async () => {
  const registry = seed(`<table><tr>${cells(510)}</tr></table>`);
  expect(registry.getContentDropped()).toBe(10);

  // A mutation that changes nothing registrable: the next pass counts the same
  // ten again. The count does not move, so wait for the pass's report.
  const report = vi.spyOn(registry, 'reportContentDropped');
  document.body.setAttribute('class', 'rescan');
  await waitForScan(() => expect(report).toHaveBeenCalled());
  expect(registry.getContentDropped()).toBe(10);

  // Free four rows: four refused cells take them, and leave the count.
  const refused = Array.from(document.querySelectorAll<HTMLElement>('td')).filter(
    (el) => registry.findByDOMElement(el) === undefined
  );
  expect(refused).toHaveLength(10);
  for (const id of ['c0', 'c1', 'c2', 'c3']) document.getElementById(id)!.remove();
  await waitForScan(() => expect(registry.getContentDropped()).toBe(6));
  expect(contentRows(registry)).toHaveLength(500);
  expect(refused.filter((el) => registry.findByDOMElement(el) !== undefined)).toHaveLength(4);

  // A refused cell that leaves the page leaves the count too, and the next
  // pass keeps it out. The count drops at once, so wait for that pass's report.
  report.mockClear();
  refused.filter((el) => registry.findByDOMElement(el) === undefined)[0].remove();
  await waitForScan(() => expect(report).toHaveBeenCalled());
  expect(registry.getContentDropped()).toBe(5);
});
