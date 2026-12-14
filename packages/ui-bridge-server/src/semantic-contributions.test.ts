/**
 * `GET /ai/snapshot` and `GET /ai/diff` carry the registry's semantic
 * contributions (core 0.81.0, `registerSemanticContributor`).
 *
 * Plan `2026-12-06-game-bridge-followups-scene-adapter` Phase 5, review A1:
 * this package built its own `SemanticSnapshotManager` with no
 * `contributionSource`, so a host serving the AI routes through it got neither
 * the contribution nor its change in a diff.
 */

import { describe, expect, it } from 'vitest';
import type { SemanticContribution } from '@qontinui/ui-bridge/ai';
import {
  createAIHandlers,
  createHandlers,
  type ActionExecutorLike,
  type RegistryLike,
} from './handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';

function registry(read: () => Record<string, SemanticContribution> | undefined): RegistryLike {
  return fakeRegistryLike({ findElements: () => [], getSemanticContributions: read });
}

const executor: ActionExecutorLike = makeActionExecutorLike();

function contribution(digest: string, camera: string): SemanticContribution {
  return { summary: `scene at ${camera}`, digest, facts: { camera, entities: 3 } };
}

describe('the server handlers carry semantic contributions', () => {
  it('createHandlers: getSemanticSnapshot carries the contribution by its name', async () => {
    const handlers = createHandlers(
      registry(() => ({ 'scene:main': contribution('d1', 'a') })),
      executor
    );
    const res = await handlers.getSemanticSnapshot!();
    expect(res.success).toBe(true);
    expect(res.data!.contributions).toEqual({ 'scene:main': contribution('d1', 'a') });
  });

  it('createAIHandlers: getSemanticSnapshot carries it too', async () => {
    const handlers = createAIHandlers(
      registry(() => ({ 'scene:main': contribution('d1', 'a') })),
      executor
    );
    const res = await handlers.getSemanticSnapshot();
    expect(res.data!.contributions).toEqual({ 'scene:main': contribution('d1', 'a') });
  });

  it('getSemanticDiff reports a changed digest, naming the changed fact', async () => {
    let current = contribution('d1', 'a');
    const handlers = createHandlers(
      registry(() => ({ 'scene:main': current })),
      executor
    );
    await handlers.getSemanticDiff!();
    current = contribution('d2', 'b');
    const res = await handlers.getSemanticDiff!();
    const changes = res.data!.contributionChanges!;
    expect(changes).toHaveLength(1);
    expect(changes[0].name).toBe('scene:main');
    expect(changes[0].changedFacts).toEqual(['camera']);
  });

  it('both handler sets: getSemanticSnapshot reads each contributor once, and since=<its snapshotId> diffs from the contributions it answered', async () => {
    for (const [name, create] of [
      ['createHandlers', createHandlers],
      ['createAIHandlers', createAIHandlers],
    ] as const) {
      // A new digest on every read: a second read to record the snapshot (or
      // none) would leave a since=<the answered id> diffing from contributions
      // the caller was never given.
      let reads = 0;
      const handlers = create(
        registry(() => ({ 'scene:main': contribution(`d${++reads}`, 'a') })),
        executor
      );

      const snap = await handlers.getSemanticSnapshot!();
      const res = await handlers.getSemanticDiff!({ since: snap.data!.snapshotId });

      expect(snap.data!.contributions, name).toEqual({ 'scene:main': contribution('d1', 'a') });
      expect(res.data!.fromSnapshotId, name).toBe(snap.data!.snapshotId);
      expect(res.data!.contributionChanges, name).toEqual([
        {
          name: 'scene:main',
          before: contribution('d1', 'a'),
          after: contribution('d2', 'a'),
          changedFacts: [],
        },
      ]);
      expect(reads, name).toBe(2);
    }
  });

  it('a registry without getSemanticContributions contributes nothing', async () => {
    const r = registry(() => undefined);
    delete r.getSemanticContributions;
    const handlers = createHandlers(r, executor);
    const res = await handlers.getSemanticSnapshot!();
    expect(res.success).toBe(true);
    expect(res.data!.contributions).toBeUndefined();
  });
});
