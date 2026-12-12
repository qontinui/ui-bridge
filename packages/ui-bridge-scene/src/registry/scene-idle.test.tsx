/**
 * The scene settles through the idle detector — plan
 * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 4 (D9).
 *
 * The scene registers `scene:<sceneId>` on its registry, so the handlers'
 * composite detector (the one `GET /control/idle-status` and the executor's
 * `waitAfter` read) waits for it. A loop that renders by itself is driven by
 * hand here (`runningScene`): R3F's test renderer runs `frameloop: 'never'`,
 * and a real `requestAnimationFrame` loop would render frames the test does
 * not control.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene } from 'three';
import { UIBridgeRegistry, createActionExecutor, enableDevControls } from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge/server/handlers';
import { POSE_A, TenBoxes, createFixtureClock } from '../fixtures/ten-boxes';
import { useSceneBusy } from '../react/useSceneBusy';
import { enableSceneTimeControl } from '../dev/index';
import type { SceneTimeControl } from '../dev/types';
import { mount, type Mounted } from '../test-support/mount';
import { SceneRuntime, type Frameloop } from './scene-runtime';
import { SCENE_FRAME_CEILING_MS, SCENE_QUIET_MS, type SceneIdleStatus } from './scene-idle';

type Envelope = { success: boolean; data?: unknown; error?: string };
type Composite = {
  idle: boolean;
  idleScore: number;
  signals: Record<string, { idle: boolean; weight: number; status: unknown }>;
};

let control: SceneTimeControl | null = null;
let mounted: Mounted | null = null;
const runtimes: SceneRuntime[] = [];

beforeAll(() => {
  enableDevControls('explicit');
});

afterEach(async () => {
  vi.useRealTimers();
  for (const r of runtimes.splice(0)) r.unmount();
  if (control?.enabled) control.dispose();
  control = null;
  await mounted?.renderer.unmount();
  mounted = null;
});

/**
 * A mounted scene over a hand-driven loop: `frameloop` starts `always`, and a
 * frame renders only when the test calls `renderFrame`. The handlers over its
 * registry carry the composite detector the idle routes and `waitAfter` read.
 */
function runningScene(options: { timeControl?: boolean } = {}) {
  if (options.timeControl) control = enableSceneTimeControl('city', createFixtureClock(0));
  const registry = new UIBridgeRegistry();
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 4 / 3, 0.1, 100);
  const canvas = document.createElement('canvas');
  let mode: Frameloop = 'always';
  let elapsed = 0;
  const invalidations = { count: 0 };
  const runtime: SceneRuntime = new SceneRuntime({
    sceneId: 'city',
    registry,
    host: canvas,
    world: () => undefined,
    view: () => ({
      scene,
      camera,
      size: { width: 800, height: 600 },
      dpr: 1,
      gl: {},
      controls: null,
      canvas,
    }),
    loop: {
      frameloop: () => mode,
      setFrameloop: (f) => {
        mode = f;
      },
      advance: (t) => {
        elapsed = t;
        runtime.onFrame();
      },
      elapsed: () => elapsed,
      invalidate: () => {
        invalidations.count++;
      },
    },
  });
  runtime.mount();
  runtimes.push(runtime);
  const handlers = createHandlers(registry, createActionExecutor(registry));
  return {
    registry,
    scene,
    runtime,
    handlers,
    invalidations,
    /** One frame of the loop, as R3F's would run it while it renders by itself. */
    renderFrame: () => runtime.onFrame(),
    async invoke(actionId: string, body?: Record<string, unknown>) {
      const response = (await handlers.invokeComponentAction('scene:city', actionId, body)) as {
        success: boolean;
        data?: { success: boolean; error?: string };
      };
      expect(response.success).toBe(true);
      expect(response.data?.success, response.data?.error).toBe(true);
      return response.data;
    },
    async composite(): Promise<Composite> {
      const response = (await handlers.getIdleStatus()) as Envelope;
      expect(response.success).toBe(true);
      return response.data as Composite;
    },
    async signal(): Promise<SceneIdleStatus> {
      const response = (await handlers.getIdleSignalStatus('scene:city')) as Envelope;
      expect(response.success, response.error).toBe(true);
      return response.data as SceneIdleStatus;
    },
  };
}

/** Waits out the quiet window in wall time. */
const quietWindow = () => new Promise((resolve) => setTimeout(resolve, SCENE_QUIET_MS + 50));

const CAMERA_MOVE = { position: [0, 5, 10], target: [0, 0, 0] };

describe('the scene idle signal', () => {
  it('after camera.set on a running scene, the composite reads busy until the next frame renders', async () => {
    const s = runningScene();
    expect((await s.composite()).idle).toBe(true);

    await s.invoke('camera.set', CAMERA_MOVE);

    const busy = await s.composite();
    expect(busy.idle).toBe(false);
    expect(busy.signals['scene:city']).toMatchObject({ idle: false, weight: 0.8 });
    expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });
    expect(s.invalidations.count).toBeGreaterThan(0);

    s.renderFrame();

    expect((await s.composite()).idle).toBe(true);
    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
  });

  it('after camera.frame on a running scene, the composite reads busy until the next frame renders', async () => {
    const s = runningScene();
    s.runtime.registerEntity({
      id: 'tower',
      kind: 'building',
      label: 'Tower',
      object: new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()),
    });
    await quietWindow();
    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });

    await s.invoke('camera.frame', { entityId: 'tower' });

    expect((await s.composite()).idle).toBe(false);
    expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });
    s.renderFrame();
    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
  });

  it('after camera.frame on a frozen scene, the signal stays idle', async () => {
    const s = runningScene({ timeControl: true });
    s.runtime.registerEntity({
      id: 'tower',
      kind: 'building',
      label: 'Tower',
      object: new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()),
    });
    await quietWindow();
    await s.invoke('time.freeze');

    await s.invoke('camera.frame', { entityId: 'tower' });

    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
  });

  it('an unrendered pending frame holds while the page is visible, and expires once it is hidden', async () => {
    const s = runningScene();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      vi.useFakeTimers();
      await s.invoke('camera.set', CAMERA_MOVE);
      expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });

      // A slow frame on a visible page: still busy, however long (D9).
      vi.advanceTimersByTime(SCENE_FRAME_CEILING_MS * 5);
      expect(await s.signal()).toMatchObject({
        idle: false,
        pendingFrame: true,
        pendingFrameExpired: false,
      });

      // The tab goes to the background: the next check expires the mark.
      visibility.mockReturnValue('hidden');
      vi.advanceTimersByTime(SCENE_FRAME_CEILING_MS);
      expect(await s.signal()).toMatchObject({
        idle: true,
        pendingFrame: false,
        pendingFrameExpired: true,
      });

      // The next frame that does render clears the record of the expiry.
      s.renderFrame();
      expect(await s.signal()).toMatchObject({ pendingFrameExpired: false });
    } finally {
      visibility.mockRestore();
    }
  });

  it('a mount whose idle signal is refused leaves the scene unmounted, so it can mount later', async () => {
    const s = runningScene();
    // Another producer already holds the name the scene would register.
    const unregisterForeign = s.registry.registerIdleSignal({
      name: 'scene:harbour',
      weight: 0.1,
      isIdle: () => true,
      getStatus: () => ({ idle: true, timestamp: 0 }),
      waitForIdle: async () => ({ idle: true, timestamp: 0 }),
      onTransition: () => () => undefined,
      install: () => undefined,
      destroy: () => undefined,
    });
    const harbour = new SceneRuntime({
      sceneId: 'harbour',
      registry: s.registry,
      host: document.createElement('canvas'),
      world: () => undefined,
      // Read at mount since scene health (Phase 9) installs its GPU watch there.
      view: () => ({
        scene: new Scene(),
        camera: new PerspectiveCamera(),
        size: { width: 800, height: 600 },
        dpr: 1,
        gl: {},
        controls: null,
        canvas: document.createElement('canvas'),
      }),
      loop: {
        frameloop: () => 'never',
        setFrameloop: () => undefined,
        advance: () => undefined,
        elapsed: () => 0,
        invalidate: () => undefined,
      },
    });
    expect(() => harbour.mount()).toThrow(/already registered/);
    expect(s.registry.getComponent('scene:harbour')).toBeUndefined();

    unregisterForeign();
    harbour.mount();
    runtimes.push(harbour);
    expect(s.registry.getComponent('scene:harbour')).toBeDefined();
    expect(s.registry.getIdleSignals().map((x) => x.name)).toEqual(['scene:city', 'scene:harbour']);
    expect(await s.signal()).toMatchObject({ idle: true });
  });

  it('after camera.set on a frozen scene, the signal stays idle', async () => {
    const s = runningScene({ timeControl: true });
    await s.invoke('time.freeze');

    await s.invoke('camera.set', CAMERA_MOVE);

    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    expect((await s.composite()).idle).toBe(true);
  });

  it('a freeze while a frame is pending drops the mark: the frozen scene reads idle', async () => {
    const s = runningScene({ timeControl: true });
    await s.invoke('camera.set', CAMERA_MOVE);
    expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });

    await s.invoke('time.freeze');

    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    expect((await s.composite()).idle).toBe(true);
  });

  it('a pending frame whose loop the app stops is dropped at the next check, on a visible page', async () => {
    const s = runningScene();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      vi.useFakeTimers();
      await s.invoke('camera.set', CAMERA_MOVE);
      // The app itself sets R3F's frameloop to never, outside the time control.
      s.runtime.loop.setFrameloop('never');
      expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });

      vi.advanceTimersByTime(SCENE_FRAME_CEILING_MS);

      expect(await s.signal()).toMatchObject({
        idle: true,
        pendingFrame: false,
        pendingFrameExpired: false,
      });
    } finally {
      visibility.mockRestore();
    }
  });

  it('an entity action returning a non-native thenable marks the frame when it settles', async () => {
    const s = runningScene();
    let settle: (value: unknown) => void = () => undefined;
    const thenable = {
      then(onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
        return new Promise((resolve) => {
          settle = resolve;
        }).then(onFulfilled, onRejected);
      },
    };
    s.runtime.registerEntity({
      id: 'plot-2',
      kind: 'plot',
      label: 'Plot 2',
      object: new Mesh(),
      actions: [
        {
          id: 'slow',
          effect: 'write',
          paramSchema: { type: 'object', properties: {}, additionalProperties: false },
          handler: () => thenable,
        },
      ],
    });
    await quietWindow();

    const pending = s.handlers.executeElementAction('scene:city:plot-2', {
      action: 'slow',
      params: {},
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });

    settle({ done: true });
    await pending;
    expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });
  });

  it('time.resume reads busy until the first frame after it renders', async () => {
    const s = runningScene({ timeControl: true });
    await s.invoke('time.freeze');
    await s.invoke('time.resume');

    expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });
    s.renderFrame();
    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
  });

  it('an entity action on a running scene reads busy until the next frame renders', async () => {
    const s = runningScene();
    s.runtime.registerEntity({
      id: 'plot-0',
      kind: 'plot',
      label: 'Plot 0',
      object: new Mesh(),
      actions: [
        {
          id: 'build',
          effect: 'write',
          paramSchema: { type: 'object', properties: {}, additionalProperties: false },
          handler: () => ({ built: true }),
        },
      ],
    });
    await quietWindow();
    expect(await s.signal()).toMatchObject({ idle: true });

    const answer = (await s.handlers.executeElementAction('scene:city:plot-0', {
      action: 'build',
      params: {},
    })) as Envelope;
    expect(answer.success).toBe(true);

    expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });
    s.renderFrame();
    expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
  });

  describe("an entity action's waitAfter on the scene signal (the whole path, through the executor)", () => {
    const entityWithAction = (s: ReturnType<typeof runningScene>) =>
      s.runtime.registerEntity({
        id: 'plot-3',
        kind: 'plot',
        label: 'Plot 3',
        object: new Mesh(),
        actions: [
          {
            id: 'build',
            effect: 'write',
            paramSchema: { type: 'object', properties: {}, additionalProperties: false },
            handler: () => ({ built: true }),
          },
        ],
      });
    const buildAndWait = (s: ReturnType<typeof runningScene>) => {
      const state = { answered: false };
      const answer = (
        s.handlers.executeElementAction('scene:city:plot-3', {
          action: 'build',
          params: {},
          waitAfter: 'scene:city',
          waitAfterMinStable: 0,
          waitAfterTimeout: 5000,
        }) as Promise<Envelope>
      ).then((response) => {
        state.answered = true;
        return response;
      });
      return { state, answer };
    };

    it('on a running scene, answers only after the frame that follows the action renders', async () => {
      const s = runningScene();
      entityWithAction(s);
      await quietWindow();
      expect(await s.signal()).toMatchObject({ idle: true });

      const { state, answer } = buildAndWait(s);

      // The pending frame the action marked holds the answer back while the
      // wait polls the signal (every 50 ms).
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(state.answered).toBe(false);
      expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });

      s.renderFrame();
      const response = await answer;
      expect(response.success).toBe(true);
      const data = response.data as { success: boolean; idleWaitMs?: number };
      expect(data.success).toBe(true);
      // `idleWaitMs` is set only when the executor ran the wait, and here the
      // wait itself spanned the hold (200 ms, less the action's own time
      // before the wait began: the bound leaves room for a slow box).
      expect(data.idleWaitMs).toBeGreaterThanOrEqual(50);
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    });

    it('on a frozen scene, answers without waiting for a frame that will not come', async () => {
      const s = runningScene({ timeControl: true });
      await s.invoke('time.freeze');
      entityWithAction(s);
      await quietWindow();

      const { answer } = buildAndWait(s);
      const response = await answer;

      const data = response.data as { success: boolean; idleWaitMs?: number };
      expect(data.success).toBe(true);
      // The executor ran the wait (`idleWaitMs` is set only then), and it ended
      // well inside the pending-frame check (`SCENE_FRAME_CEILING_MS`): a mark
      // on a frozen scene would hold it until that check drops the mark.
      expect(data.idleWaitMs).toBeDefined();
      expect(data.idleWaitMs).toBeLessThan(SCENE_FRAME_CEILING_MS / 2);
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    });
  });

  describe("a pointer verb's waitAfter on the scene signal (plan 2026-12-06-game-bridge-followups-scene-adapter Phase 1)", () => {
    /**
     * A unit box at `z` in front of the camera (which looks down -z from the
     * origin), registered as `id`: a measurable entity the reader can find a
     * point on. A second, wider box nearer the camera hides it entirely.
     */
    const boxEntity = (s: ReturnType<typeof runningScene>, id: string, z: number, size = 1) => {
      const mesh = new Mesh(new BoxGeometry(size, size, size), new MeshBasicMaterial());
      mesh.position.set(0, 0, z);
      s.scene.add(mesh);
      mesh.updateMatrixWorld(true);
      s.runtime.registerEntity({ id, kind: 'plot', label: id, object: mesh });
      return mesh;
    };
    const clickAndWait = (s: ReturnType<typeof runningScene>, id: string) => {
      const state = { answered: false };
      const answer = (
        s.handlers.executeElementAction(`scene:city:${id}`, {
          action: 'click',
          waitAfter: 'scene:city',
          waitAfterMinStable: 0,
          waitAfterTimeout: 5000,
        }) as Promise<Envelope>
      ).then((response) => {
        state.answered = true;
        return response;
      });
      return { state, answer };
    };

    it('on a running scene, a click marks a pending frame and answers only after the next frame', async () => {
      const s = runningScene();
      boxEntity(s, 'plot-3', -5);
      await quietWindow();
      expect(await s.signal()).toMatchObject({ idle: true });

      const { state, answer } = clickAndWait(s, 'plot-3');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(state.answered).toBe(false);
      expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });

      s.renderFrame();
      const response = await answer;
      const data = response.data as { success: boolean; idleWaitMs?: number; error?: string };
      expect(data.success, data.error).toBe(true);
      expect(data.idleWaitMs).toBeGreaterThanOrEqual(50);
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    });

    it('on a frozen scene, a click answers without waiting for a frame that will not come', async () => {
      const s = runningScene({ timeControl: true });
      await s.invoke('time.freeze');
      boxEntity(s, 'plot-3', -5);
      await quietWindow();

      const response = await clickAndWait(s, 'plot-3').answer;
      const data = response.data as { success: boolean; idleWaitMs?: number; error?: string };
      expect(data.success, data.error).toBe(true);
      expect(data.idleWaitMs).toBeDefined();
      expect(data.idleWaitMs).toBeLessThan(SCENE_FRAME_CEILING_MS / 2);
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    });

    it('a refused click (entity_occluded) marks nothing: the signal stays idle', async () => {
      const s = runningScene();
      boxEntity(s, 'plot-7', -5);
      boxEntity(s, 'occluder-wall', -3, 4);
      await quietWindow();
      expect(await s.signal()).toMatchObject({ idle: true });

      const response = (await s.handlers.executeElementAction('scene:city:plot-7', {
        action: 'click',
      })) as Envelope;
      const data = response.data as { success: boolean; code?: string };
      expect([data.success, data.code]).toEqual([false, 'entity_occluded']);
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    });

    it('a waitFor clickable on an entity asks its reader and marks nothing: the signal stays idle', async () => {
      const s = runningScene();
      boxEntity(s, 'plot-3', -5);
      await quietWindow();
      expect(await s.signal()).toMatchObject({ idle: true });
      const invalidated = s.invalidations.count;

      const response = (await s.handlers.waitForElementByCondition({
        selector: { id: 'scene:city:plot-3' },
        condition: 'clickable',
        timeout_ms: 500,
      })) as Envelope;
      expect((response.data as { matched?: boolean } | undefined)?.matched).toBe(true);
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
      expect(s.invalidations.count).toBe(invalidated);
    });

    it("a pointer verb's waitOptions wait keeps asking its reader while it waits and marks nothing until the verb dispatches", async () => {
      const s = runningScene();
      boxEntity(s, 'plot-7', -5);
      const wall = boxEntity(s, 'occluder-wall', -3, 4);
      await quietWindow();
      expect(await s.signal()).toMatchObject({ idle: true });
      const invalidated = s.invalidations.count;
      const reader = vi.spyOn(s.runtime, 'pointerTarget');

      // The wall covers plot-7, so the reader answers no point and the wait
      // keeps polling.
      const state = { answered: false };
      const answer = (
        s.handlers.executeElementAction('scene:city:plot-7', {
          action: 'click',
          waitOptions: { visible: true, timeout: 5000, interval: 10 },
        }) as Promise<Envelope>
      ).then((response) => {
        state.answered = true;
        return response;
      });
      // Wait for the polls rather than a fixed time: on a loaded host the
      // wait's own timer can run late.
      await vi.waitFor(() => expect(reader.mock.calls.length).toBeGreaterThan(2), {
        timeout: 5000,
        interval: 10,
      });

      expect(state.answered).toBe(false);
      // Each poll asked the reader about this verb on this entity: a read.
      expect(reader.mock.calls.every((call) => call[0] === 'plot-7' && call[1] === 'click')).toBe(
        true
      );
      // The polls marked nothing: no pending frame, no invalidated frame.
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
      expect(s.invalidations.count).toBe(invalidated);

      // The wall moves aside, the reader answers a point, and the verb
      // dispatches: the marks this call makes (one before each event group).
      wall.position.set(100, 0, -3);
      wall.updateMatrixWorld(true);
      const response = await answer;
      const data = response.data as { success: boolean; error?: string };
      expect(data.success, data.error).toBe(true);
      expect(await s.signal()).toMatchObject({ idle: false, pendingFrame: true });
      s.renderFrame();
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    });

    it("hoverClick's waitAfter answers only after a frame that follows the click, though the hover's settle rendered one", async () => {
      const s = runningScene();
      boxEntity(s, 'plot-3', -5);
      await quietWindow();
      // The loop renders on the page's animation frames, as R3F's does: the
      // frame the hover's settle waits for renders the scene.
      const log: string[] = [];
      const realRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
        setTimeout(() => {
          log.push('frame');
          s.renderFrame();
          cb(performance.now());
        }, 5) as unknown as number;
      const mark = s.runtime.markPendingFrame.bind(s.runtime);
      s.runtime.markPendingFrame = () => {
        log.push('mark');
        mark();
      };
      const canvas = s.runtime.host;
      canvas.addEventListener('pointerover', () => log.push('hover'));
      canvas.addEventListener('click', () => log.push('click'));
      try {
        const response = (await s.handlers.executeElementAction('scene:city:plot-3', {
          action: 'hoverClick',
          waitAfter: 'scene:city',
          waitAfterMinStable: 0,
          waitAfterTimeout: 5000,
        })) as Envelope;
        log.push('answer');
        const data = response.data as { success: boolean; error?: string };
        expect(data.success, data.error).toBe(true);
        // A frame rendered between the hover and the click (the settle's) ...
        const hover = log.indexOf('hover');
        const click = log.indexOf('click');
        expect(log.slice(hover, click)).toContain('frame');
        // ... and the scene was marked again after it, right before the click,
        expect(log.slice(log.lastIndexOf('frame', click), click)).toContain('mark');
        // so the answer came only after a frame that followed the click.
        expect(log.slice(click, log.indexOf('answer'))).toContain('frame');
      } finally {
        globalThis.requestAnimationFrame = realRaf;
      }
    });

    it("a held click's waitAfter answers only after a frame that follows the release, though the hold rendered frames", async () => {
      const s = runningScene();
      boxEntity(s, 'plot-3', -5);
      await quietWindow();
      // The loop renders on the page's animation frames, and the 50 ms hold
      // spans several of them (one every 5 ms here).
      const log: string[] = [];
      const realRaf = globalThis.requestAnimationFrame;
      const ticker = setInterval(() => {
        log.push('frame');
        s.renderFrame();
      }, 5);
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 5) as unknown as number;
      const mark = s.runtime.markPendingFrame.bind(s.runtime);
      s.runtime.markPendingFrame = () => {
        log.push('mark');
        mark();
      };
      const canvas = s.runtime.host;
      canvas.addEventListener('pointerdown', () => log.push('press'));
      canvas.addEventListener('click', () => log.push('click'));
      try {
        const response = (await s.handlers.executeElementAction('scene:city:plot-3', {
          action: 'click',
          params: { holdDuration: 50 },
          waitAfter: 'scene:city',
          waitAfterMinStable: 0,
          waitAfterTimeout: 5000,
        })) as Envelope;
        log.push('answer');
        const data = response.data as { success: boolean; error?: string };
        expect(data.success, data.error).toBe(true);
        const press = log.indexOf('press');
        const click = log.indexOf('click');
        // Frames rendered during the hold ...
        expect(log.slice(press, click)).toContain('frame');
        // ... and the scene was marked again after the last of them, before the release,
        expect(log.slice(log.lastIndexOf('frame', click), click)).toContain('mark');
        // so the answer came only after a frame that followed the click.
        expect(log.slice(click, log.indexOf('answer'))).toContain('frame');
      } finally {
        clearInterval(ticker);
        globalThis.requestAnimationFrame = realRaf;
      }
    });

    it('the pointerTarget read action marks nothing: the signal stays idle', async () => {
      const s = runningScene();
      boxEntity(s, 'plot-3', -5);
      await quietWindow();
      expect(await s.signal()).toMatchObject({ idle: true });

      const data = (await s.invoke('pointerTarget', { entityId: 'plot-3' })) as {
        result?: { sample?: string };
      };
      expect(data?.result?.sample).toBe('centre');
      expect(await s.signal()).toMatchObject({ idle: true, pendingFrame: false });
    });
  });

  it('an entity action that throws or rejects still marks a pending frame', async () => {
    const s = runningScene();
    s.runtime.registerEntity({
      id: 'plot-1',
      kind: 'plot',
      label: 'Plot 1',
      object: new Mesh(),
      actions: [
        {
          id: 'fail',
          effect: 'write',
          paramSchema: { type: 'object', properties: {}, additionalProperties: false },
          handler: () => {
            throw new Error('half moved');
          },
        },
        {
          id: 'reject',
          effect: 'write',
          paramSchema: { type: 'object', properties: {}, additionalProperties: false },
          handler: async () => {
            throw new Error('half moved later');
          },
        },
      ],
    });
    await quietWindow();
    for (const action of ['fail', 'reject']) {
      expect(await s.signal()).toMatchObject({ idle: true });
      const answer = (await s.handlers.executeElementAction('scene:city:plot-1', {
        action,
        params: {},
      })) as { data?: { success?: boolean } };
      expect(answer.data?.success).toBe(false);
      expect(await s.signal(), action).toMatchObject({ idle: false, pendingFrame: true });
      s.renderFrame();
    }
  });

  it('unmounting a scene with entities announces no busy transition', async () => {
    const s = runningScene();
    s.runtime.registerEntity({ id: 'a', kind: 'box', label: 'A', object: new Mesh() });
    await quietWindow();
    const signal = s.registry.getIdleSignals()[0];
    const transitions: boolean[] = [];
    signal?.onTransition((idle) => transitions.push(idle));

    s.runtime.unmount();

    expect(transitions).toEqual([]);
    expect(s.registry.getIdleSignals()).toEqual([]);
  });

  for (const frozen of [false, true]) {
    it(`a registration reads busy for the quiet window, then idle (${frozen ? 'frozen' : 'running'} scene)`, async () => {
      const s = runningScene({ timeControl: frozen });
      if (frozen) await s.invoke('time.freeze');
      const transitions: boolean[] = [];
      s.registry.getIdleSignals()[0]?.onTransition((idle) => transitions.push(idle));
      vi.useFakeTimers();

      s.runtime.registerEntity({ id: 'a', kind: 'box', label: 'A', object: new Mesh() });

      expect(await s.signal()).toMatchObject({ idle: false, entitySetSettled: false });
      vi.advanceTimersByTime(SCENE_QUIET_MS - 1);
      expect(await s.signal()).toMatchObject({ idle: false, entitySetSettled: false });
      vi.advanceTimersByTime(1);
      expect(await s.signal()).toMatchObject({ idle: true, entitySetSettled: true });
      expect(transitions).toEqual([false, true]);

      // An unregistration is a registration change too.
      s.runtime.unregisterEntity('a');
      expect(await s.signal()).toMatchObject({ idle: false, entitySetSettled: false });
      vi.advanceTimersByTime(SCENE_QUIET_MS);
      expect(await s.signal()).toMatchObject({ idle: true, entitySetSettled: true });
    });
  }

  it('a cleanup that removes nothing, its id held under another owner, leaves the signal idle', async () => {
    const s = runningScene();
    const object = new Mesh();
    const [o1, o2] = [{}, {}];
    // A cleanup as the package's registering hooks run theirs: it removes the
    // id only while the id is held under the owner it registered with.
    const cleanup = (owner: object) => {
      if (s.runtime.entityHeldBy('a', owner)) s.runtime.unregisterEntity('a');
    };
    vi.useFakeTimers();
    s.runtime.registerEntity({ id: 'a', kind: 'box', label: 'A', object, owner: o1 });
    s.runtime.registerEntity({ id: 'a', kind: 'box', label: 'A', object, owner: o2 });
    vi.advanceTimersByTime(SCENE_QUIET_MS);
    expect(await s.signal()).toMatchObject({ idle: true, entitySetSettled: true });
    const transitions: boolean[] = [];
    s.registry.getIdleSignals()[0]?.onTransition((idle) => transitions.push(idle));

    // The replaced registration's cleanup: `a` is held under `o2` now.
    cleanup(o1);
    expect(s.runtime.hasEntity('a')).toBe(true);
    expect(await s.signal()).toMatchObject({ idle: true, entitySetSettled: true });
    expect(transitions).toEqual([]);

    // The cleanup of the registration `a` holds does remove it.
    cleanup(o2);
    expect(s.runtime.hasEntity('a')).toBe(false);
    expect(await s.signal()).toMatchObject({ idle: false, entitySetSettled: false });
    expect(transitions).toEqual([false]);
  });
});

/** Holds the nearest scene busy while `active`. */
function Busy({ active, reason }: { active: boolean; reason: string }) {
  useSceneBusy(active, reason);
  return null;
}

async function mountedComposite(m: Mounted): Promise<Composite> {
  const response = (await m.handlers.getIdleStatus()) as Envelope;
  expect(response.success).toBe(true);
  return response.data as Composite;
}

describe('useSceneBusy and the scene lifecycle', () => {
  it('useSceneBusy(true) makes the composite not idle while its idle score clears minIdleScore', async () => {
    mounted = await mount((registry) => (
      <TenBoxes registry={registry} pose={POSE_A}>
        <Busy active reason="loading terrain" />
      </TenBoxes>
    ));
    await quietWindow();

    const status = await mountedComposite(mounted);
    // network 0.9, dom 0.8, loading indicators 0.7 and form mutation 0.5 are
    // idle; the scene's 0.8 is busy: 2.9 / 3.7 = 0.784, above the default
    // minIdleScore of 0.7, yet the composite is not idle, because a busy
    // signal of weight 0.8 is critical.
    expect(status.idleScore).toBeCloseTo(2.9 / 3.7, 5);
    expect(status.idleScore).toBeGreaterThanOrEqual(0.7);
    expect(status.idle).toBe(false);
    expect(status.signals['scene:city']?.status).toMatchObject({
      idle: false,
      pendingFrame: false,
      entitySetSettled: true,
      holders: [{ reason: 'loading terrain' }],
    });

    await mounted.renderer.update(
      <TenBoxes registry={mounted.registry} pose={POSE_A}>
        <Busy active={false} reason="loading terrain" />
      </TenBoxes>
    );
    const released = await mountedComposite(mounted);
    expect(released.idle).toBe(true);
    expect(released.signals['scene:city']?.status).toMatchObject({ holders: [] });
  });

  it('changing the reason while busy never lets the signal read idle in between', async () => {
    mounted = await mount((registry) => (
      <TenBoxes registry={registry} pose={POSE_A}>
        <Busy active reason="loading terrain" />
      </TenBoxes>
    ));
    await quietWindow();
    const signal = mounted.registry.getIdleSignals()[0];
    const transitions: boolean[] = [];
    signal?.onTransition((idle) => transitions.push(idle));

    await mounted.renderer.update(
      <TenBoxes registry={mounted.registry} pose={POSE_A}>
        <Busy active reason="tweening camera" />
      </TenBoxes>
    );

    expect(transitions).toEqual([]);
    const status = await mountedComposite(mounted);
    expect(status.signals['scene:city']?.status).toMatchObject({
      idle: false,
      holders: [{ reason: 'tweening camera' }],
    });
  });

  it('a wait in flight when the scene unmounts ends at once, saying the signal is gone', async () => {
    const s = runningScene();
    await s.invoke('camera.set', CAMERA_MOVE);
    const signal = s.registry.getIdleSignals().find((x) => x.name === 'scene:city');
    expect(signal).toBeDefined();
    const started = Date.now();
    const wait = signal!.waitForIdle({ timeout: 5000 });
    const settled = wait.then(
      () => 'resolved',
      (error: Error) => error.message
    );

    s.runtime.unmount();

    expect(await settled).toMatch(/scene:city was disposed/);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('unmount removes the signal from the registry and the idle routes', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    expect(mounted.registry.getIdleSignals().map((s) => s.name)).toEqual(['scene:city']);
    expect(Object.keys((await mountedComposite(mounted)).signals)).toContain('scene:city');

    await mounted.renderer.unmount();

    expect(mounted.registry.getIdleSignals()).toEqual([]);
    expect(Object.keys((await mountedComposite(mounted)).signals)).not.toContain('scene:city');
    const one = (await mounted.handlers.getIdleSignalStatus('scene:city')) as Envelope;
    expect(one.success).toBe(false);
    mounted = null;
  });
});
