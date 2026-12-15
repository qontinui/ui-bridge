/**
 * `GET /ai/snapshot` records once and `GET /ai/diff` answers capped lists with
 * totals, on both of this package's handler sets (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 5).
 *
 * Each `/ai/snapshot` converts each element once (it used to build the capped
 * view and the door's record separately), reads each contributor once, and
 * answers a copy that shares no object with the record.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ControlSnapshot } from '@qontinui/ui-bridge/control';
import { SemanticSnapshotManager, type SemanticContribution } from '@qontinui/ui-bridge/ai';
import { createAIHandlers, createHandlers, type RegistryLike } from './handlers';
import { fakeRegistryLike, makeControlSnapshot } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import { makeElementRow, makeElementState, scrubbedText } from './__fixtures__/element-rows';

/** A control snapshot of `count` buttons `el-1`…`el-<count>`. */
function page(count: number): ControlSnapshot {
  return makeControlSnapshot({
    timestamp: Date.now(),
    elements: Array.from({ length: count }, (_, i) =>
      makeElementRow(`el-${i + 1}`, {
        label: scrubbedText(`Item ${i + 1}`),
        state: makeElementState({ textContent: scrubbedText(`Item ${i + 1}`) }),
      })
    ),
  });
}

function contribution(digest: string): SemanticContribution {
  return { summary: `scene at ${digest}`, digest, facts: { digest } };
}

const SETS = [
  ['createHandlers', createHandlers],
  ['createAIHandlers', createAIHandlers],
] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /ai/snapshot records once on both handler sets', () => {
  for (const [name, create] of SETS) {
    it(`${name}: each element is converted once and each contributor read once`, async () => {
      let reads = 0;
      const registry: RegistryLike = fakeRegistryLike({
        createSnapshot: () => page(4),
        getSemanticContributions: () => {
          reads++;
          return { 'scene:main': contribution('d1') };
        },
      });
      const handlers = create(registry, makeActionExecutorLike());
      const builds = vi.spyOn(SemanticSnapshotManager.prototype, 'createSnapshot');

      const snap = await handlers.getSemanticSnapshot!();

      const converted = builds.mock.calls.reduce((n, [control]) => n + control.elements.length, 0);
      expect(builds).toHaveBeenCalledTimes(1);
      expect(converted).toBe(4);
      expect(reads).toBe(1);
      expect(snap.data!.elementsTotal).toBe(4);
    });

    it(`${name}: editing the answer does not change the next since diff`, async () => {
      const registry = fakeRegistryLike({
        createSnapshot: () => page(2),
        getSemanticContributions: () => ({ 'scene:main': contribution('d1') }),
      });
      const handlers = create(registry, makeActionExecutorLike());

      const snap = (await handlers.getSemanticSnapshot!()).data!;
      for (const el of snap.elements) {
        el.state.textContent = scrubbedText('edited');
        el.state.visible = false;
      }
      snap.contributions!['scene:main'].digest = 'edited';

      const diff = (await handlers.getSemanticDiff!({ since: snap.snapshotId })).data!;

      expect(diff.fromSnapshotId).toBe(snap.snapshotId);
      expect(diff.modifiedTotal).toBe(0);
      expect(diff.appearedTotal).toBe(0);
      expect(diff.contributionChanges).toBeUndefined();
    });

    it(`${name}: a first diff past the cap answers capped lists with totals`, async () => {
      let count = 0;
      const handlers = create(
        fakeRegistryLike({ createSnapshot: () => page(count) }),
        makeActionExecutorLike()
      );
      await handlers.getSemanticSnapshot!();
      count = 30;

      const diff = (await handlers.getSemanticDiff!()).data!;

      expect(diff.changes.appeared).toHaveLength(20);
      expect(diff.appearedTotal).toBe(30);
      expect(diff.appearedTruncated).toBe(true);
    });
  }
});
