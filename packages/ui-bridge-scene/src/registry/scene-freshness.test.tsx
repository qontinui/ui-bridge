/**
 * Plan 2026-12-06-game-bridge-followups-scene-adapter Phase 5 (F11, D10): the
 * freshness token and `ifToken`, the kernel-hash slot, and the scene digest in
 * the AI snapshot (`GET /ai/snapshot`) and its diff (`GET /ai/diff`).
 */
import { useLayoutEffect, useRef } from 'react';
import type { Mesh } from 'three';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  enableDevControls,
  type SemanticContribution,
  type SemanticDiff,
  type SemanticSnapshot,
} from '@qontinui/ui-bridge';
import {
  POSE_A,
  POSE_B,
  TenBoxes,
  createFixtureClock,
  type FixtureClock,
} from '../fixtures/ten-boxes';
import { enableSceneTimeControl } from '../dev/index';
import type { SceneTimeControl } from '../dev/types';
import { SceneBridge } from '../react/SceneBridge';
import { invoke, mount, type Mounted } from '../test-support/mount';
import { Box, Cam, CaptureRuntime } from '../test-support/scene-parts';
import type { SceneRegistrationIssue } from '../types';
import { registerSceneExtension, type SceneComponentAction } from './runtimes';
import { sceneContribution } from './scene-digest';
import { withFreshness } from './scene-freshness';
import type { SceneRuntime } from './scene-runtime';

let mounted: Mounted[] = [];
let control: SceneTimeControl | null = null;
const disposers: Array<() => void> = [];

beforeAll(() => {
  enableDevControls('explicit');
});

afterEach(async () => {
  for (const d of disposers.splice(0)) d();
  if (control?.enabled) control.dispose();
  control = null;
  for (const m of mounted) await m.renderer.unmount();
  mounted = [];
});

async function city(
  clock?: FixtureClock,
  runtime?: { current: SceneRuntime | null }
): Promise<Mounted> {
  const m = await mount((registry) => (
    <TenBoxes registry={registry} pose={POSE_A} clock={clock}>
      {runtime ? <CaptureRuntime into={runtime} /> : null}
    </TenBoxes>
  ));
  mounted.push(m);
  return m;
}

const token = (m: Mounted, sceneId = 'city') => m.scene(sceneId).provenance.token;

async function contribution(m: Mounted, name = 'scene:city'): Promise<SemanticContribution> {
  const response = (await m.handlers.getSemanticSnapshot()) as {
    success: boolean;
    data?: SemanticSnapshot;
  };
  expect(response.success).toBe(true);
  const c = response.data?.contributions?.[name];
  if (!c) throw new Error(`no contribution "${name}"`);
  return c;
}

describe('the freshness token', () => {
  it('is served as provenance.token and is unchanged across two snapshots of a frozen, idle scene', async () => {
    const clock = createFixtureClock(0);
    control = enableSceneTimeControl('city', clock);
    const m = await city(clock);
    await invoke(m, 'scene:city', 'time.freeze');
    const first = token(m);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    await m.renderer.advanceFrames(3, 1 / 60);
    expect(token(m)).toBe(first);
  });

  it('changes on camera.set', async () => {
    const m = await city();
    const before = token(m);
    await invoke(m, 'scene:city', 'camera.set', {
      position: POSE_B.position,
      target: POSE_B.target,
    });
    expect(token(m)).not.toBe(before);
  });

  it('changes on time.step', async () => {
    const clock = createFixtureClock(0);
    control = enableSceneTimeControl('city', clock);
    const m = await city(clock);
    await invoke(m, 'scene:city', 'time.freeze');
    const before = token(m);
    const answer = await invoke(m, 'scene:city', 'time.step', { n: 1 });
    expect(answer.success).toBe(true);
    expect(token(m)).not.toBe(before);
  });

  it('changes on a frame advance', async () => {
    const m = await city();
    const before = token(m);
    await m.renderer.advanceFrames(1, 1 / 60);
    expect(token(m)).not.toBe(before);
  });
});

describe('ifToken', () => {
  it('camera.set with a stale ifToken is refused scene_token_stale and the camera does not move', async () => {
    const m = await city();
    const stale = token(m);
    await m.renderer.advanceFrames(1, 1 / 60);
    const current = token(m);
    const cameraBefore = m.scene().provenance.camera;

    const answer = await invoke(m, 'scene:city', 'camera.set', {
      position: POSE_B.position,
      target: POSE_B.target,
      ifToken: stale,
    });

    expect([answer.success, answer.code]).toEqual([false, 'scene_token_stale']);
    expect(answer.failureDetails?.context).toMatchObject({ expected: stale, current });
    expect(m.scene().provenance.camera).toEqual(cameraBefore);
  });

  it('camera.set with the current ifToken proceeds', async () => {
    const m = await city();
    const cameraBefore = m.scene().provenance.camera;

    const answer = await invoke(m, 'scene:city', 'camera.set', {
      position: POSE_B.position,
      target: POSE_B.target,
      ifToken: token(m),
    });

    expect(answer.success).toBe(true);
    expect(m.scene().provenance.camera).not.toEqual(cameraBefore);
  });

  it('with no ifToken nothing is checked, however far the scene moved', async () => {
    const m = await city();
    await m.renderer.advanceFrames(5, 1 / 60);
    const answer = await invoke(m, 'scene:city', 'camera.set', {
      position: POSE_B.position,
      target: POSE_B.target,
    });
    expect(answer.success).toBe(true);
  });

  it('an ifToken that is not a string is refused invalid_params', async () => {
    const m = await city();
    const answer = await invoke(m, 'scene:city', 'pick', { x: 1, y: 1, ifToken: 7 });
    expect([answer.success, answer.code]).toEqual([false, 'invalid_params']);
  });

  it('wraps every scene component action exactly once, built-in, dev time control and extension', async () => {
    const clock = createFixtureClock(0);
    control = enableSceneTimeControl('city', clock);
    const extensionHandler = vi.fn(() => 'ran');
    disposers.push(
      registerSceneExtension('city', 'probe', () => ({
        actions: [
          {
            id: 'probe.read',
            effect: 'read',
            paramSchema: { type: 'object', properties: {}, additionalProperties: false },
            handler: extensionHandler,
          },
        ],
      }))
    );
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await city(clock, runtime);
    await invoke(m, 'scene:city', 'time.freeze');

    const actions = m.registry.getComponent('scene:city')?.actions ?? [];
    expect(actions.map((a) => a.id)).toEqual([
      'pick',
      'camera.set',
      'readback',
      'expect',
      'camera.frame',
      'pointerTarget',
      'time.freeze',
      'time.step',
      'time.setWorldTime',
      'time.resume',
      'probe.read',
    ]);
    const stale = 'ffffffffffffffff';
    for (const action of actions) {
      const props = (action.paramSchema as { properties?: Record<string, unknown> }).properties;
      expect(props?.ifToken, action.id).toMatchObject({ type: 'string' });
      // Refused before the action's own parameter checks: the token is
      // checked before its handler runs.
      const answer = await invoke(m, 'scene:city', action.id, { ifToken: stale });
      expect([action.id, answer.code]).toEqual([action.id, 'scene_token_stale']);
    }
    expect(extensionHandler).not.toHaveBeenCalled();
    // Still frozen: the refused resume did not run.
    expect(m.scene().provenance.frozen).toBe(true);

    // Exactly once: a matching token is computed once per call, and the
    // handler sees the params without it.
    const spy = vi.spyOn(runtime.current as SceneRuntime, 'token');
    const answer = await invoke(m, 'scene:city', 'probe.read', { ifToken: token(m) });
    expect(answer.success).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(extensionHandler).toHaveBeenCalledTimes(1);
    expect((extensionHandler.mock.calls[0] as unknown[])[0]).toEqual({});
  });
});

describe('withFreshness', () => {
  it('returns an already-wrapped action as it is, so a second wrap adds no second check', () => {
    const handler = vi.fn(() => 'ran');
    const action: SceneComponentAction = {
      id: 'probe.read',
      effect: 'read',
      paramSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler,
    };
    const current = vi.fn(() => 'aaaaaaaaaaaaaaaa');
    const once = withFreshness(action, current);
    expect(once).not.toBe(action);
    expect(withFreshness(once, current)).toBe(once);
    expect(withFreshness(once, () => 'other')).toBe(once);

    // A double wrap would strip ifToken in the outer layer and check nothing
    // in the inner one; the guard means a stale token is still refused.
    const twice = withFreshness(withFreshness(action, current), current);
    expect(() => twice.handler({ ifToken: 'ffffffffffffffff' }, {})).toThrow(
      /scene moved since token/
    );
    expect(current).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('the kernel-hash slot', () => {
  it('is null with no-kernel-hash when the clock has no stateHash', async () => {
    const m = await city(createFixtureClock(0));
    const p = m.scene().provenance;
    expect([p.kernelHash, p.kernelHashReason]).toEqual([null, 'no-kernel-hash']);
  });

  it("equals the clock's stateHash when it has one", async () => {
    const clock: FixtureClock = { ...createFixtureClock(0), stateHash: () => 'kernel-42' };
    const m = await city(clock);
    const p = m.scene().provenance;
    expect(p.kernelHash).toBe('kernel-42');
    expect(p).not.toHaveProperty('kernelHashReason');
  });
});

/** An unregistered blocker in front of the target, shown on demand. */
function Blocker({ into }: { into: { current: Mesh | null } }) {
  const ref = useRef<Mesh>(null);
  useLayoutEffect(() => {
    into.current = ref.current;
  }, [into]);
  return (
    <mesh ref={ref} name="blocker" position={[0, 0, 3]} visible={false}>
      <boxGeometry args={[4, 4, 0.2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

describe('the scene digest', () => {
  it('changes when an entity becomes occluded, and stays the same when nothing changed', async () => {
    const blocker: { current: Mesh | null } = { current: null };
    const m = await mount((registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="room" registry={registry}>
          <Box id="target" />
          <Blocker into={blocker} />
        </SceneBridge>
      </>
    ));
    mounted.push(m);

    const first = await contribution(m, 'scene:room');
    const again = await contribution(m, 'scene:room');
    expect(again.digest).toBe(first.digest);
    expect(first.facts).toMatchObject({ entities: 1, visible: 1, occluded: 0 });

    (blocker.current as Mesh).visible = true;
    const occluded = await contribution(m, 'scene:room');
    expect(occluded.digest).not.toBe(first.digest);
    expect(occluded.facts).toMatchObject({ visible: 0, occluded: 1 });
  });

  it('GET /ai/diff reports the scene when the camera moves, and nothing when it does not', async () => {
    const m = await city();
    await m.handlers.getSemanticDiff();
    const still = (await m.handlers.getSemanticDiff()) as { data?: SemanticDiff };
    expect(still.data).not.toHaveProperty('contributionChanges');

    await invoke(m, 'scene:city', 'camera.set', {
      position: POSE_B.position,
      target: POSE_B.target,
    });
    const moved = (await m.handlers.getSemanticDiff()) as { data?: SemanticDiff };
    const change = moved.data?.contributionChanges?.[0];
    expect(change?.name).toBe('scene:city');
    expect(change?.changedFacts).toContain('camera');
  });

  it('summarises visible and total entities per kind, the camera, the tick and frozen', async () => {
    const m = await city(createFixtureClock(0));
    const c = await contribution(m);
    expect(c.summary).toMatch(/^Scene city: 8 of 11 entities visible \(plot 7\/10, wall 1\/1\); /);
    expect(c.summary).toContain('PerspectiveCamera at [');
    expect(c.summary).toContain('tick 0');
    expect(c.facts).toMatchObject({ sceneId: 'city', entities: 11, frozen: false, worldTick: 0 });
  });

  it('gives an issue-free scene no registration clause, registrationIssues 0 and no issue: fact', async () => {
    const m = await city();
    expect(m.scene().registrationIssues).toEqual([]);
    const c = await contribution(m);
    expect(c.summary).not.toContain('registration issue');
    expect(c.facts.registrationIssues).toBe(0);
    expect(Object.keys(c.facts).filter((k) => k.startsWith('issue:'))).toEqual([]);
  });

  it('GET /ai/diff names the registration-issue facts that move when two entities come to hold one object, and when one lets go', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await city(undefined, runtime);
    const scene = runtime.current as SceneRuntime;
    const plot3 = scene.entityInfo('plot-3');
    if (!plot3) throw new Error('no entity plot-3');
    const change = async () => {
      const diff = (await m.handlers.getSemanticDiff()) as { data?: SemanticDiff | null };
      return diff.data?.contributionChanges?.find((c) => c.name === 'scene:city');
    };
    const issueFacts = ['registrationIssues', 'issue:shared_object'];
    await change();

    // A second declared entity on plot-3's mesh, registered as useSceneEntity does.
    // Each diff reads before the snapshot beside it: a GET /ai/snapshot is a
    // snapshot the next GET /ai/diff starts from.
    scene.registerEntity({ id: 'twin', kind: 'plot', label: 'Twin', object: plot3.object });
    expect((await change())?.changedFacts).toEqual(expect.arrayContaining(issueFacts));
    const shared = await contribution(m);
    expect(shared.facts).toMatchObject({ registrationIssues: 1, 'issue:shared_object': 1 });

    scene.unregisterEntity('twin');
    expect((await change())?.changedFacts).toEqual(expect.arrayContaining(issueFacts));
    const alone = await contribution(m);
    expect(alone.facts.registrationIssues).toBe(0);
    expect(Object.keys(alone.facts).filter((k) => k.startsWith('issue:'))).toEqual([]);
  });

  it('digests the same registration issues alike: listed in any order, with their ids or keys in any order, and with an optional field undefined or absent', async () => {
    const m = await city();
    const entry = m.scene();
    const refusal: SceneRegistrationIssue = {
      code: 'duplicate_entity_id',
      id: 'plot-1',
      path: 'plot-1-copy',
    };
    const shared: SceneRegistrationIssue = { code: 'shared_object', ids: ['plot-2', 'twin'] };
    const digest = (registrationIssues: SceneRegistrationIssue[]) =>
      sceneContribution({ ...entry, registrationIssues }).digest;
    expect(digest([shared, refusal])).toBe(digest([refusal, shared]));
    // Two refusals with one code, as a re-walk re-files them, in either order.
    const again: SceneRegistrationIssue = {
      code: 'duplicate_entity_id',
      id: 'plot-4',
      path: 'plot-4-copy',
    };
    expect(digest([again, refusal, shared])).toBe(digest([shared, refusal, again]));
    // A shared_object issue's ids in either order.
    const reversed: SceneRegistrationIssue = { code: 'shared_object', ids: ['twin', 'plot-2'] };
    expect(digest([reversed])).toBe(digest([shared]));
    // An issue's keys in another order.
    expect(digest([{ path: 'plot-1-copy', id: 'plot-1', code: 'duplicate_entity_id' }])).toBe(
      digest([refusal])
    );
    // An optional field set to undefined, as when it is absent.
    expect(
      digest([{ code: 'duplicate_entity_id', id: 'plot-1', path: 'plot-1-copy', count: undefined }])
    ).toBe(digest([refusal]));
    // The control: the same entry without its issues.
    expect(digest([refusal, shared])).not.toBe(digest([]));
  });

  it('counts the registration issues per entry in the facts and the summary, between its disabled and camera clauses: two of one code count 2, a cap counts 1', async () => {
    const m = await city();
    const entry = m.scene();
    const c = sceneContribution({
      ...entry,
      // One entity disabled, so the summary carries the clause the issues follow.
      entities: entry.entities.map((e, i) =>
        i === 0 ? { ...e, state: { enabled: false, values: {} } } : e
      ),
      registrationIssues: [
        { code: 'duplicate_entity_id', id: 'plot-1', path: 'plot-1-copy' },
        { code: 'entity_cap_exceeded', count: 5 },
        { code: 'duplicate_entity_id', id: 'plot-4', path: 'plot-4-copy' },
        { code: 'shared_object', ids: ['plot-2', 'twin'] },
      ],
    });
    expect(c.facts).toMatchObject({
      registrationIssues: 4,
      'issue:duplicate_entity_id': 2,
      'issue:entity_cap_exceeded': 1,
      'issue:shared_object': 1,
    });
    expect(c.summary).toContain(
      '; 1 disabled; 4 registration issues (duplicate_entity_id 2, entity_cap_exceeded 1, shared_object 1); PerspectiveCamera at ['
    );
  });

  it('moves the digest when an issue changes: a cap count, a refused id or path, a shared id', async () => {
    const m = await city();
    const entry = m.scene();
    const digest = (registrationIssues: SceneRegistrationIssue[]) =>
      sceneContribution({ ...entry, registrationIssues }).digest;
    const refusal = (id: string, path: string): SceneRegistrationIssue => ({
      code: 'duplicate_entity_id',
      id,
      path,
    });
    const cap = (count: number): SceneRegistrationIssue => ({ code: 'entity_cap_exceeded', count });
    expect(digest([cap(2)])).not.toBe(digest([cap(3)]));
    expect(digest([refusal('plot-1', 'plot-1-copy')])).not.toBe(
      digest([refusal('plot-2', 'plot-1-copy')])
    );
    expect(digest([refusal('plot-1', 'plot-1-copy')])).not.toBe(
      digest([refusal('plot-1', 'plot-1-twin')])
    );
    expect(digest([{ code: 'shared_object', ids: ['plot-2', 'twin'] }])).not.toBe(
      digest([{ code: 'shared_object', ids: ['plot-3', 'twin'] }])
    );
  });

  it("keeps a redacting host's labels and kinds out of the contribution", async () => {
    const host = document.createElement('div');
    host.setAttribute('data-bridge-redact', 'true');
    const m = await mount((registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="vault" registry={registry} host={host}>
          <Box id="secret" />
        </SceneBridge>
      </>
    ));
    mounted.push(m);

    const c = await contribution(m, 'scene:vault');
    const text = JSON.stringify(c);
    expect(text).not.toContain('Box secret');
    expect(text).not.toMatch(/\bbox\b/);
    expect(c.summary).toContain('[REDACTED]');
  });

  it('names the kinds of a host that does not redact (control)', async () => {
    const m = await mount((registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="open" registry={registry}>
          <Box id="secret" />
        </SceneBridge>
      </>
    ));
    mounted.push(m);

    const c = await contribution(m, 'scene:open');
    expect(c.facts).toHaveProperty('kind:box');
    expect(c.summary).not.toContain('[REDACTED]');
  });

  it('reads the scene once per semantic snapshot: the digest reuses the enricher entry', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await city(undefined, runtime);
    const spy = vi.spyOn(runtime.current as SceneRuntime, 'entry');
    await contribution(m);
    expect(spy).toHaveBeenCalledTimes(1);

    // A camera move in the same tick drops the reading: the digest is fresh.
    spy.mockClear();
    const before = (await contribution(m)).digest;
    await invoke(m, 'scene:city', 'camera.set', {
      position: POSE_B.position,
      target: POSE_B.target,
    });
    expect((await contribution(m)).digest).not.toBe(before);
  });

  it('leaves the semantic snapshot when the scene unmounts', async () => {
    const m = await city();
    await contribution(m);
    await m.renderer.unmount();
    mounted = mounted.filter((x) => x !== m);
    const response = (await m.handlers.getSemanticSnapshot()) as { data?: SemanticSnapshot };
    expect(response.data).not.toHaveProperty('contributions');
  });
});
