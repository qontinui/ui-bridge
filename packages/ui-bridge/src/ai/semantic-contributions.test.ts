/**
 * Semantic contributors (plan 2026-12-06-game-bridge-followups-scene-adapter
 * Phase 5, D10): a producer the element list cannot describe (a 3D scene)
 * registers a contributor on the registry, `GET /ai/snapshot` carries its
 * answer under `contributions`, and `GET /ai/diff` reports
 * `contributionChanges` when its digest changes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { UIBridgeRegistry, getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createAIHandlers, createHandlers } from '../server/handlers';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { computeDiff, describeDiff, hasSignificantChanges } from './semantic-diff';
import { SemanticSnapshotManager } from './semantic-snapshot';
import type { SemanticContribution, SemanticSnapshot } from './types';
import { ChangeTracker, type ChangeTrackerDeps } from './change-tracker';
import type { ControlSnapshot } from '../control/types';

type Envelope<T> = { success: boolean; data?: T; error?: string };

function contribution(
  digest: string,
  facts: SemanticContribution['facts'] = {}
): SemanticContribution {
  return { summary: `scene at ${digest}`, digest, facts };
}

function snapshotWith(contributions?: Record<string, SemanticContribution>): SemanticSnapshot {
  const snap = new SemanticSnapshotManager({
    contributionSource: () => contributions,
  }).createSnapshot({
    timestamp: 0,
    elements: [],
    components: [],
    workflows: [],
    activeRuns: [],
  } as unknown as Parameters<SemanticSnapshotManager['createSnapshot']>[0]);
  return snap;
}

afterEach(() => {
  resetGlobalRegistry();
});

describe('registerSemanticContributor and GET /ai/snapshot', () => {
  it('a registered contributor appears in contributions, keyed by its name', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    registry.registerSemanticContributor('scene:city', () =>
      contribution('d1', { visible: 3, frozen: true })
    );

    const response = (await handlers.getSemanticSnapshot()) as Envelope<SemanticSnapshot>;

    expect(response.success).toBe(true);
    expect(response.data?.contributions).toEqual({
      'scene:city': contribution('d1', { visible: 3, frozen: true }),
    });
  });

  it('with no contributor the contributions key is absent', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));

    const response = (await handlers.getSemanticSnapshot()) as Envelope<SemanticSnapshot>;

    expect(response.success).toBe(true);
    expect(response.data).not.toHaveProperty('contributions');
  });

  it('createAIHandlers carries contributions too', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createAIHandlers(registry, createActionExecutor(registry));
    registry.registerSemanticContributor('scene:city', () => contribution('d1'));

    const response = (await handlers.getSemanticSnapshot()) as Envelope<SemanticSnapshot>;

    expect(Object.keys(response.data?.contributions ?? {})).toEqual(['scene:city']);
  });

  it('the relay transport reads the global registry contributors', async () => {
    getGlobalRegistry().registerSemanticContributor('scene:city', () => contribution('d1'));
    const bridge: BridgeAccess = {
      elements: [],
      getElement: () => undefined,
      components: [],
      workflows: [],
    };

    const snap = (await executeCommand('getSemanticSnapshot', {}, bridge)) as SemanticSnapshot;

    expect(Object.keys(snap.contributions ?? {})).toEqual(['scene:city']);
  });

  it('a contributor that throws or answers null is left out; the others stay', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    registry.registerSemanticContributor('broken', () => {
      throw new Error('boom');
    });
    registry.registerSemanticContributor('silent', () => null);
    registry.registerSemanticContributor('scene:city', () => contribution('d1'));

    const response = (await handlers.getSemanticSnapshot()) as Envelope<SemanticSnapshot>;

    expect(Object.keys(response.data?.contributions ?? {})).toEqual(['scene:city']);
  });

  it('the disposer removes its own registration only', () => {
    const registry = new UIBridgeRegistry();
    const first = registry.registerSemanticContributor('scene:city', () => contribution('a'));
    registry.registerSemanticContributor('scene:city', () => contribution('b'));

    first();

    expect(registry.getSemanticContributions()).toEqual({ 'scene:city': contribution('b') });
  });
});

describe('contributionChanges in the semantic diff', () => {
  it('reports no change when the digests are equal, whatever the facts', () => {
    const diff = computeDiff(
      snapshotWith({ 'scene:city': contribution('same', { tick: 1 }) }),
      snapshotWith({ 'scene:city': contribution('same', { tick: 2 }) })
    );

    expect(diff).not.toHaveProperty('contributionChanges');
    expect(hasSignificantChanges(diff)).toBe(false);
  });

  it('reports a change, naming the changed facts, when a digest differs', () => {
    const before = contribution('d1', { tick: 1, frozen: true, camera: 'a' });
    const after = contribution('d2', { tick: 2, frozen: true, occluded: 1 });

    const diff = computeDiff(
      snapshotWith({ 'scene:city': before }),
      snapshotWith({ 'scene:city': after })
    );

    expect(diff.contributionChanges).toEqual([
      { name: 'scene:city', before, after, changedFacts: ['camera', 'occluded', 'tick'] },
    ]);
    expect(diff.summary).toContain('scene:city');
    expect(describeDiff(diff)).toContain('scene:city changed');
  });

  it('a contributor that appears or disappears is a change', () => {
    const c = contribution('d1', { tick: 1 });
    const appeared = computeDiff(snapshotWith(undefined), snapshotWith({ 'scene:city': c }));
    const gone = computeDiff(snapshotWith({ 'scene:city': c }), snapshotWith(undefined));

    expect(appeared.contributionChanges).toEqual([
      { name: 'scene:city', before: null, after: c, changedFacts: ['tick'] },
    ]);
    expect(gone.contributionChanges).toEqual([
      { name: 'scene:city', before: c, after: null, changedFacts: ['tick'] },
    ]);
  });

  it('hasSignificantChanges is true for a contribution change alone', () => {
    const diff = computeDiff(
      snapshotWith({ 'scene:city': contribution('d1') }),
      snapshotWith({ 'scene:city': contribution('d2') })
    );

    expect(diff.changes.appeared).toEqual([]);
    expect(diff.changes.modified).toEqual([]);
    expect(hasSignificantChanges(diff)).toBe(true);
  });

  it('GET /ai/diff reports the change between two reads', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    let digest = 'd1';
    registry.registerSemanticContributor('scene:city', () => contribution(digest));

    await handlers.getSemanticDiff();
    const unchanged = (await handlers.getSemanticDiff()) as Envelope<{
      contributionChanges?: unknown[];
    }>;
    digest = 'd2';
    const changed = (await handlers.getSemanticDiff()) as Envelope<{
      contributionChanges?: Array<{ name: string }>;
    }>;

    expect(unchanged.data).not.toHaveProperty('contributionChanges');
    expect(changed.data?.contributionChanges?.map((c) => c.name)).toEqual(['scene:city']);
  });
});

describe('contribution changes do not hold an action unsettled', () => {
  it('hasSignificantChanges ignores them when asked to, and counts them by default', () => {
    const diff = computeDiff(
      snapshotWith({ 'scene:city': contribution('d1') }),
      snapshotWith({ 'scene:city': contribution('d2') })
    );
    expect(hasSignificantChanges(diff)).toBe(true);
    expect(hasSignificantChanges(diff, { contributions: false })).toBe(false);
  });

  it('executeWithDiff settles while a contributor changes its digest on every snapshot', async () => {
    // A running scene: its digest carries the world tick, so it moves on
    // every read, while no element changes.
    let tick = 0;
    const tracker = new ChangeTracker({
      snapshotManager: {
        createSnapshot: () => snapshotWith({ 'scene:city': contribution(`tick-${tick++}`) }),
      } as unknown as SemanticSnapshotManager,
      idleDetector: null,
      createControlSnapshot: () => ({}) as ControlSnapshot,
      executeElementAction: async () => ({ success: true }),
      executeNLAction: async () => ({ success: true }),
      refreshElements: () => undefined,
    } as unknown as ChangeTrackerDeps);
    const result = await tracker.executeWithDiff({
      elementAction: { elementId: 'save', action: 'click' },
      settleMinStable: 20,
      timelineInterval: 5,
      settleTimeout: 1000,
    });
    expect(tick).toBeGreaterThan(3);
    expect(result.settleTimedOut).toBeFalsy();
    expect(result.timeline!.summary.settleMs.status).toBe('measured');
  });
});
