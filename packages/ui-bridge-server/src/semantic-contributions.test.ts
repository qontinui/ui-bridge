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

function registry(read: () => Record<string, SemanticContribution> | undefined): RegistryLike {
  return {
    getAllElements: () => [],
    getElement: () => undefined,
    getAllComponents: () => [],
    getComponent: () => undefined,
    findElements: () => [],
    createSnapshot: () =>
      ({ elements: [], components: [], workflows: [], timestamp: 0 }) as unknown as ReturnType<
        RegistryLike['createSnapshot']
      >,
    getSemanticContributions: read,
  } as unknown as RegistryLike;
}

const executor: ActionExecutorLike = {
  executeAction: async () => ({ success: true }) as never,
  executeComponentAction: async () => ({ success: true }),
};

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

  it('a registry without getSemanticContributions contributes nothing', async () => {
    const r = registry(() => undefined) as unknown as Record<string, unknown>;
    delete r.getSemanticContributions;
    const handlers = createHandlers(r as unknown as RegistryLike, executor);
    const res = await handlers.getSemanticSnapshot!();
    expect(res.success).toBe(true);
    expect(res.data!.contributions).toBeUndefined();
  });
});
