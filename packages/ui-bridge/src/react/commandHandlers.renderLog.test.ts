/**
 * The page's render log commands, with a render log running and without one —
 * plan 2026-12-24-ui-bridge-docs-use-members-that-do-not-exist-and-no-check-sees-it,
 * Phase 3.
 *
 * With the `renderLog` feature off, `getRenderLog` used to answer
 * `{ count: 0, entries: [] }`, and `clearRenderLog` / `captureSnapshot` a
 * success for work nobody did. Each now answers `RENDER_LOG_UNAVAILABLE`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from './commandHandlers';
import { bridgeAccessOver } from '../injected/bridge-access';
import { UIBridgeRegistry } from '../core/registry';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';
import {
  InMemoryRenderLogStorage,
  RenderLogManager,
  type RenderLogEntry,
  type RenderLogEntryType,
} from '../render-log';

const NO_LOG = 'RENDER_LOG_UNAVAILABLE: No render log is running in this page, so ';

const bridgeWithout: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

function entry(id: string, timestamp: number, type: RenderLogEntryType = 'custom'): RenderLogEntry {
  return { id, type, timestamp, data: {} };
}

const ENTRIES = [
  entry('a', 100),
  entry('b', 200, 'error'),
  entry('c', 300),
  entry('d', 400),
  entry('e', 500, 'error'),
];

const logs: RenderLogManager[] = [];

/** A page whose render log is running and holds exactly `entries`. */
async function bridgeWith(entries: RenderLogEntry[]) {
  const storage = new InMemoryRenderLogStorage();
  const renderLog = new RenderLogManager({ storage, captureChanges: false });
  logs.push(renderLog);
  renderLog.start();
  // Starting writes a first snapshot.
  await vi.waitFor(async () => expect(await storage.getEntries()).toHaveLength(1));
  await renderLog.clear();
  for (const e of entries) await storage.append(e);
  return { ...bridgeWithout, renderLog };
}

const ids = (answer: unknown) => (answer as { entries: RenderLogEntry[] }).entries.map((e) => e.id);

beforeEach(() => setBridgeGlobal({}));
afterEach(() => {
  for (const log of logs.splice(0)) log.stop();
  setBridgeGlobal(undefined);
  __resetRelayForTest();
});

describe('no render log in the page', () => {
  const ARMS = [
    ['getRenderLog', 'its entries are UNKNOWN (not none)'],
    ['clearRenderLog', 'it had nothing to clear'],
    ['captureSnapshot', 'no snapshot was captured'],
  ] as const;

  it.each([
    ['a page with the feature off', bridgeWithout],
    ['the injected runtime', bridgeAccessOver(new UIBridgeRegistry())],
    [
      // What `useCommandRelay` hands over: the hook answers an empty list with
      // the feature off, which must not be read as a log with no entries.
      'the hook without a log',
      { ...bridgeWithout, renderLog: undefined, getRenderLogEntries: async () => [] },
    ],
  ])('%s refuses all three commands', async (_name, bridge) => {
    for (const [action, consequence] of ARMS) {
      expect(await executeCommand(action, {}, bridge)).toMatchObject({
        success: false,
        error: NO_LOG + consequence,
        failureDetails: { errorCode: 'RENDER_LOG_UNAVAILABLE' },
      });
    }
  });

  it("reads the page global's log, and refuses to write to it", async () => {
    setBridgeGlobal({ renderLog: { getEntries: () => ENTRIES } });
    expect(ids(await executeCommand('getRenderLog', {}, bridgeWithout))).toHaveLength(5);
    for (const action of ['clearRenderLog', 'captureSnapshot']) {
      expect(await executeCommand(action, {}, bridgeWithout)).toMatchObject({ success: false });
    }
  });
});

describe('a render log in the page', () => {
  it('an empty log answers no entries, not a refusal', async () => {
    expect(await executeCommand('getRenderLog', {}, await bridgeWith([]))).toEqual({
      count: 0,
      entries: [],
    });
  });

  it.each([
    ['everything', {}, ['a', 'b', 'c', 'd', 'e']],
    ['type', { type: 'error' }, ['b', 'e']],
    ['since', { since: 300 }, ['c', 'd', 'e']],
    ['until', { until: 300 }, ['a', 'b', 'c']],
    ['the newest under limit', { limit: 2 }, ['d', 'e']],
    ['the newest of a window', { since: 200, until: 400, limit: 2 }, ['c', 'd']],
  ])('answers %s', async (_name, payload, expected) => {
    expect(ids(await executeCommand('getRenderLog', payload, await bridgeWith(ENTRIES)))).toEqual(
      expected
    );
  });

  it('a log that never started, or stopped with nothing in it, refuses', async () => {
    const stopped = await bridgeWith([]);
    stopped.renderLog.stop();
    for (const bridge of [{ ...bridgeWithout, renderLog: new RenderLogManager() }, stopped]) {
      expect(await executeCommand('getRenderLog', {}, bridge)).toMatchObject({
        success: false,
        failureDetails: { errorCode: 'RENDER_LOG_UNAVAILABLE' },
      });
    }
  });

  it('a stopped log still answers the entries it holds', async () => {
    const bridge = await bridgeWith(ENTRIES);
    bridge.renderLog.stop();
    expect(ids(await executeCommand('getRenderLog', { type: 'error' }, bridge))).toEqual([
      'b',
      'e',
    ]);
  });

  it('captures into the log, and clears it', async () => {
    const bridge = await bridgeWith([]);
    expect(await executeCommand('captureSnapshot', {}, bridge)).toMatchObject({ captured: true });
    const log = (await executeCommand('getRenderLog', {}, bridge)) as { entries: RenderLogEntry[] };
    expect(log.entries.map((e) => e.type)).toEqual(['snapshot']);
    expect(await executeCommand('clearRenderLog', {}, bridge)).toMatchObject({ success: true });
    expect(ids(await executeCommand('getRenderLog', {}, bridge))).toEqual([]);
  });
});
