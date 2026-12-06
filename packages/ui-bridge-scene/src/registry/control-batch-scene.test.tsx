/**
 * The core control batch drives a scene (plan
 * 2026-12-06-scene-actions-have-no-batch-step-mcp-tool-or-runner-door, Phase 1).
 *
 * Before the `componentAction` step, a scene's component actions (`time.freeze`,
 * `camera.set`, `time.step`) ran one request at a time, and the only batch,
 * `POST /control/batch-execute`, ran element actions, waits and snapshots. A
 * caller that wanted "freeze, move the camera, step three frames, then read the
 * scene" paid four round trips with the world free to move between them.
 *
 * One `controlBatch` request, one response, each step the body of `POST
 * /control/component/:id/action/:actionId` with the two ids beside it, so the
 * scene's own refusals (`time_not_frozen`) arrive as the batch's codes. The same
 * four tests run over both servers of the batch:
 *
 *   - the in-process handlers (`createHandlers(...).controlBatch`), as
 *     `journey.l0.test.tsx` drives them;
 *   - the page's own dispatcher, `window.__uiBridgeInjected.execute`, which the
 *     relay and the runner's exec mode reach. It is the built IIFE a driver
 *     injects (`dist/injected/bundle.global.js`, with its own copy of core), so
 *     the scene is registered on the registry that bundle installed, as an app's
 *     scene is on a page the bundle is injected into.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { enableDevControls, getGlobalRegistry } from '@qontinui/ui-bridge';
import type { ControlBatchRequest, ControlBatchResponse } from '@qontinui/ui-bridge/server';
import { enableSceneTimeControl } from '../dev';
import type { SceneTimeControl } from '../dev/types';
import { POSE_A, POSE_B, TenBoxes, createFixtureClock } from '../fixtures/ten-boxes';
import { mount, type Mounted } from '../test-support/mount';
import type { SceneEntry } from '../types';
import { missingOutputMessage } from '../../../../test-support/build-if-stale.mjs';

let mounted: Mounted | null = null;
let control: SceneTimeControl | null = null;

beforeAll(() => {
  // The time control is a write-class surface: dev-controls must be on before it
  // registers anything. The opt-in lasts for the life of the realm.
  enableDevControls('explicit');
});

afterEach(async () => {
  if (control?.enabled) control.dispose();
  control = null;
  await mounted?.renderer.unmount();
  mounted = null;
});

/** The slice of the injected runtime's api these tests use. */
interface InjectedRuntime {
  ready: boolean;
  execute(action: string, payload?: unknown): Promise<unknown>;
}

/**
 * The IIFE a driver injects: core's own build, which this suite's global setup keeps
 * fresh (`build-if-stale`). Read by path, as the headless package's tests read
 * their dist, so the file read is the one that setup built.
 */
const INJECTED_BUNDLE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../ui-bridge/dist/injected/bundle.global.js'
);

/**
 * The page's runtime, from the IIFE a driver injects. Booting it once per realm
 * is what injecting it twice does: the second load finds the first.
 */
function injectedRuntime(): InjectedRuntime {
  const page = window as unknown as { __uiBridgeInjected?: InjectedRuntime };
  if (!page.__uiBridgeInjected) {
    // A bundle that was not built says so, and what builds it, rather than ENOENT.
    expect(existsSync(INJECTED_BUNDLE), missingOutputMessage(INJECTED_BUNDLE)).toBe(true);
    runInThisContext(readFileSync(INJECTED_BUNDLE, 'utf8'), { filename: INJECTED_BUNDLE });
  }
  const runtime = page.__uiBridgeInjected;
  if (!runtime?.ready) throw new Error('the injected runtime did not boot');
  return runtime;
}

/** A server of the batch: where the scene is mounted, and how a request reaches it. */
interface Transport {
  /** The scene `city`, mounted on this server's registry with the time control attached. */
  mountCity(): Promise<Mounted>;
  /** One request, one response: the batch body, whichever envelope carried it. */
  send(m: Mounted, request: ControlBatchRequest): Promise<ControlBatchResponse>;
}

async function mountCity(registry?: Mounted['registry']): Promise<Mounted> {
  const clock = createFixtureClock(0);
  control = enableSceneTimeControl('city', clock);
  mounted = await mount(
    (r) => <TenBoxes registry={r} pose={POSE_A} clock={clock} />,
    registry ? { registry } : {}
  );
  return mounted;
}

const TRANSPORTS: Array<[string, Transport]> = [
  [
    'in-process handlers',
    {
      mountCity: () => mountCity(),
      send: async (m, request) => {
        const envelope = await m.handlers.controlBatch(request);
        const batch = envelope.data as ControlBatchResponse;
        // The envelope is the batch's verdict and code, the batch body under `data`.
        expect([envelope.success, envelope.code]).toEqual([batch.success, batch.code]);
        return batch;
      },
    },
  ],
  [
    'injected page runtime',
    {
      mountCity: async () => {
        injectedRuntime();
        return mountCity(getGlobalRegistry());
      },
      send: async (_m, request) =>
        (await injectedRuntime().execute('controlBatch', request)) as ControlBatchResponse,
    },
  ],
];

/** One step: the body of the component-action route, with the two ids beside it. */
function step(actionId: string, fields: Record<string, unknown> = {}) {
  return { type: 'componentAction' as const, componentId: 'scene:city', actionId, ...fields };
}

const POSE_B_PARAMS = {
  position: [...POSE_B.position],
  target: [...POSE_B.target],
  fov: POSE_B.fov,
};

/** The scene `city` out of a snapshot step's data. */
function cityOf(snapshot: unknown): SceneEntry {
  const scenes = (snapshot as { scenes?: SceneEntry[] }).scenes ?? [];
  const found = scenes.find((s) => s.sceneId === 'city');
  if (!found) throw new Error('the snapshot step carried no scene "city"');
  return found;
}

describe.each(TRANSPORTS)('control batch · componentAction steps over a scene · %s', (_name, t) => {
  it('freezes, moves the camera, steps three frames and reads the scene, in one response', async () => {
    const m = await t.mountCity();
    await m.renderer.advanceFrames(2, 1 / 60);
    expect(m.scene().provenance.frame).toBe(2);
    // From pose A, the wall hides plot-7.
    expect(m.scene().entities.find((e) => e.id === 'plot-7')?.visibility).toBe('occluded');

    const batch = await t.send(m, {
      actions: [
        step('time.freeze', { label: 'hold the world' }),
        step('camera.set', { params: POSE_B_PARAMS }),
        step('time.step', { params: { n: 3 } }),
        { type: 'snapshot', label: 'read back' },
      ],
    });

    // One response whose verdict is the batch's, carrying four results in order.
    expect(batch).toMatchObject({
      success: true,
      total: 4,
      completed: 4,
      succeededCount: 4,
      failedCount: 0,
      skippedCount: 0,
    });
    expect(batch.results.map((r) => [r.index, r.type, r.label, r.success])).toEqual([
      [0, 'componentAction', 'hold the world', true],
      [1, 'componentAction', undefined, true],
      [2, 'componentAction', undefined, true],
      [3, 'snapshot', 'read back', true],
    ]);

    // A step's data is the action's own answer, the scene's state included.
    expect((batch.results[0].data as { result: unknown }).result).toMatchObject({ frozen: true });
    expect((batch.results[2].data as { result: unknown }).result).toEqual({
      frozen: true,
      frame: 5,
      worldTick: 5,
      sunPosition: [5, 50, -5],
    });

    // The snapshot step read the world AFTER the three steps before it: the
    // frame advanced by exactly the stepped count, and the camera is pose B.
    const scene = cityOf(batch.results[3].data);
    expect([scene.provenance.frame, scene.provenance.worldTick]).toEqual([5, 5]);
    expect(scene.provenance.camera.position).toEqual([14, 3, 8]);
    expect(scene.provenance.camera.fov).toBe(50);
    const plot7 = scene.entities.find((e) => e.id === 'plot-7');
    expect([plot7?.visibility, plot7?.occludedBy]).toEqual(['visible', undefined]);

    // And the live scene agrees with what the batch reported.
    expect(m.scene().provenance.frame).toBe(5);
  });

  it('stops at time.step before time.freeze, with the scene time_not_frozen refusal as its code', async () => {
    const m = await t.mountCity();
    const batch = await t.send(m, {
      actions: [step('time.step', { params: { n: 3 } }), { type: 'snapshot' }],
    });

    expect(batch).toMatchObject({
      success: false,
      code: 'time_not_frozen',
      total: 2,
      completed: 1,
      succeededCount: 0,
      failedCount: 1,
      skippedCount: 1,
    });
    // The refusal is the step's own answer, not a rewording of it.
    expect(batch.results).toHaveLength(1);
    expect(batch.results[0]).toMatchObject({
      index: 0,
      type: 'componentAction',
      success: false,
      code: 'time_not_frozen',
      error: 'freeze the scene before stepping it',
      data: { success: false, code: 'time_not_frozen' },
    });
    // Nothing moved: the snapshot step never ran, and neither did the frames.
    expect(m.scene().provenance.frame).toBe(0);
  });

  it('runs on past a refusal under stop_on_error: false, and the refusal still fails the batch', async () => {
    const m = await t.mountCity();
    const batch = await t.send(m, {
      actions: [
        step('time.step', { params: { n: 2 } }),
        step('time.freeze'),
        step('time.step', { params: { n: 2 } }),
        { type: 'snapshot' },
      ],
      stop_on_error: false,
    });

    expect(batch.success).toBe(false);
    expect(batch.code).toBe('time_not_frozen');
    expect(batch.results.map((r) => [r.type, r.success, r.code])).toEqual([
      ['componentAction', false, 'time_not_frozen'],
      ['componentAction', true, undefined],
      ['componentAction', true, undefined],
      ['snapshot', true, undefined],
    ]);
    expect(batch).toMatchObject({
      completed: 4,
      succeededCount: 3,
      failedCount: 1,
      skippedCount: 0,
    });
    expect(cityOf(batch.results[3].data).provenance.frame).toBe(2);
  });

  it("carries the scene's own parameter refusal as the step's code", async () => {
    const m = await t.mountCity();
    const batch = await t.send(m, {
      actions: [step('time.freeze'), step('time.step', { params: { n: 0 } }), { type: 'snapshot' }],
    });

    expect(batch.success).toBe(false);
    expect(batch.code).toBe('invalid_params');
    expect(batch.results.map((r) => [r.type, r.success, r.code])).toEqual([
      ['componentAction', true, undefined],
      ['componentAction', false, 'invalid_params'],
    ]);
    expect(batch).toMatchObject({ completed: 2, skippedCount: 1 });
  });
});
