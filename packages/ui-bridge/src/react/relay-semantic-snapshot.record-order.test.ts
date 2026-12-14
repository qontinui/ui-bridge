/**
 * The relay's `getSemanticSnapshot` command takes its control snapshot and
 * records it in the relay's `/ai/diff` door with no await in between (plan
 * `2026-12-13-game-bridge-followups-residue`, Phase 1). With an await there, a
 * relay command that records meanwhile is overtaken: the history's newest
 * snapshot then holds the OLDER page state, and that snapshot is the baseline
 * of the next `/ai/diff` read without `since`.
 *
 * Enters through `executeCommand`, the dispatcher a relay client runs every
 * forwarded command through. The other relay command records from a microtask
 * queued the moment the command takes its control snapshot: a microtask runs
 * at the command's next await, so it records before the command does only
 * when an await sits between the two.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SemanticDiffDoor } from '../ai/semantic-diff-door';
import type { SemanticDiff, SemanticSnapshot } from '../ai/types';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { __resetRelayForTest, executeCommand, type BridgeAccess } from './commandHandlers';

/** Every `/ai/diff` door the relay builds, so this test can record in one. */
const built = vi.hoisted((): SemanticDiffDoor[] => []);

vi.mock('../ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ai')>();
  return {
    ...actual,
    createSemanticDiffDoor: (...args: Parameters<typeof actual.createSemanticDiffDoor>) => {
      const door = actual.createSemanticDiffDoor(...args);
      built.push(door);
      return door;
    },
  };
});

const page: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** A `<button>` in the page, registered on the global registry as `id`. */
function addButton(id: string): void {
  const el = document.createElement('button');
  el.textContent = id;
  document.body.appendChild(el);
  getGlobalRegistry().registerElement(id, el, { type: 'button' });
}

/** The relay command a relay client sends for `GET /ai/diff` without `since`. */
async function relayDiff(): Promise<SemanticDiff | null> {
  return (await executeCommand('getSemanticDiff', {}, page)) as SemanticDiff | null;
}

/** The relay command a relay client sends for `GET /ai/snapshot`. */
async function relaySnapshot(): Promise<SemanticSnapshot> {
  return (await executeCommand('getSemanticSnapshot', {}, page)) as SemanticSnapshot;
}

function appearedIds(diff: SemanticDiff | null | undefined): string[] | undefined {
  return diff?.changes.appeared.map((e) => e.elementId);
}

beforeEach(() => {
  __resetRelayForTest();
  built.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  __resetRelayForTest();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('the relay getSemanticSnapshot command', () => {
  it('records its control snapshot before a relay command started meanwhile records a newer one', async () => {
    // Every clock read a millisecond after the one before, so no two snapshots
    // share an id: an id the command answered without recording its snapshot
    // names none the door holds.
    const now = Date.now.bind(Date);
    let reads = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + ++reads);
    addButton('first');
    // Builds the relay's door, which then holds one snapshot.
    expect(await relayDiff()).toBeNull();
    expect(built).toHaveLength(1);
    const door = built[0];
    const registry = getGlobalRegistry();
    const takeSnapshot = registry.createSnapshot.bind(registry);
    const interleaved: Array<SemanticDiff | null> = [];
    vi.spyOn(registry, 'createSnapshot').mockImplementationOnce(() => {
      const control = takeSnapshot();
      // Another relay command, at the first await after this read: the page
      // changes, and that command records it.
      queueMicrotask(() => {
        addButton('second');
        interleaved.push(door.diff());
      });
      return control;
    });

    const snap = await relaySnapshot();
    const next = await relayDiff();

    expect(snap).toMatchObject({ snapshotId: expect.stringMatching(/^snapshot-/) });
    expect(interleaved).toHaveLength(1);
    // The later command diffs from the snapshot this command recorded, so the
    // command recorded one, and before it.
    expect(interleaved[0]?.fromSnapshotId).toBe(snap.snapshotId);
    expect(appearedIds(interleaved[0])).toEqual(['second']);
    // The newest snapshot is the one the later command recorded, so the next
    // read diffs from the page that command saw and reports nothing new.
    expect(next?.fromSnapshotId).toBe(interleaved[0]?.toSnapshotId);
    expect(appearedIds(next)).toEqual([]);
  });
});
