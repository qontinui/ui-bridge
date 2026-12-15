/**
 * @vitest-environment jsdom
 */

/**
 * A recording reports how many times its point resolver threw (plan
 * 2026-12-13-game-bridge-followups-residue, Phase 4).
 *
 * The registry's counter (`getPointResolverErrorCount`) holds every
 * interceptor's throws on that registry within one module copy of core, and
 * passive capture runs one beside a recording session. So the session reports
 * its OWN interceptor's throws: `pointResolverErrors` on `stop()`'s result, and
 * on `getStatus()` while the session is active (absent otherwise). The
 * `recording:*` answers send both whole.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { UIBridgeWSHandler, type WebSocketLike } from '../server/websocket-handler';
import { InteractionInterceptor } from './interaction-interceptor';
import { getPassiveCaptureStatuses, startPassiveCapture } from './passive-capture';
import { getPointResolverErrorCount } from './pointer-attribution';
import { RecordingSessionManager } from './session-manager';
import type { RecordingSessionResult, RecordingStatus } from './types';

/** A canvas at (10, 20), 800 x 600, registered as `scene-host`, drawing `scene:city:plot-3`. */
function scene(registry: UIBridgeRegistry): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => new DOMRect(10, 20, 800, 600);
  document.body.append(canvas);
  registry.registerElement('scene-host', canvas);
  registry.registerElement('scene:city:plot-3', canvas, {
    geometry: () => ({
      rect: { x: 100, y: 50, width: 40, height: 30 },
      visible: true,
      inViewport: true,
    }),
  });
  return canvas;
}

/**
 * A resolver that throws for a click left of x = 125 and names the entity
 * otherwise: the same answer however many interceptors ask it about one click.
 */
const resolver = (clientX: number): string => {
  if (clientX < 125) throw new Error('resolver exploded');
  return 'scene:city:plot-3';
};

const THROWS = 120;
const RESOLVES = 130;

const clickAt = (el: HTMLElement, clientX: number) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY: 70 }));

/**
 * A second interceptor on the same registry, value-blind as passive capture's
 * is. It leaves out passive capture's `acceptEvent`, which an interceptor
 * consults only after it has asked the resolver, so the throws it adds are the
 * same.
 */
function passiveCaptureLike(registry: UIBridgeRegistry): InteractionInterceptor {
  const interceptor = new InteractionInterceptor(registry, () => {}, { captureValues: false });
  interceptor.start();
  return interceptor;
}

describe('RecordingSessionManager — pointResolverErrors', () => {
  let registry: UIBridgeRegistry;
  let canvas: HTMLCanvasElement;
  let others: InteractionInterceptor[];

  beforeEach(() => {
    vi.useFakeTimers();
    registry = new UIBridgeRegistry();
    canvas = scene(registry);
    registry.registerPointResolver(canvas, resolver);
    others = [];
  });

  afterEach(() => {
    for (const other of others) other.stop();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('counts the throws of two of three clicks: 2 on the status mid-session and 2 on the result', async () => {
    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(canvas, THROWS);
    clickAt(canvas, RESOLVES);
    clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);

    expect(session.getStatus().pointResolverErrors).toBe(2);
    const result = session.stop();
    expect(result.pointResolverErrors).toBe(2);
    expect(result.interactions.map((i) => i.targetElementId)).toEqual([
      'scene-host',
      'scene:city:plot-3',
      'scene-host',
    ]);
  });

  it("counts only its own interceptor's throws when another interceptor shares the registry", async () => {
    others.push(passiveCaptureLike(registry));
    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(canvas, THROWS);
    clickAt(canvas, RESOLVES);
    clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);

    expect(session.getStatus().pointResolverErrors).toBe(2);
    expect(session.stop().pointResolverErrors).toBe(2);
    // The registry counted both interceptors' throws.
    expect(getPointResolverErrorCount(registry)).toBe(4);
  });

  it('does not count a throw from before start(), by another interceptor on the registry', async () => {
    const earlier = passiveCaptureLike(registry);
    clickAt(canvas, THROWS);
    earlier.stop();
    expect(getPointResolverErrorCount(registry)).toBe(1);

    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(canvas, RESOLVES);
    await vi.advanceTimersByTimeAsync(1000);

    expect(session.getStatus().pointResolverErrors).toBe(0);
    expect(session.stop().pointResolverErrors).toBe(0);
  });

  it("does not count an earlier session's throws: a second session reports only its own", async () => {
    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(canvas, THROWS);
    clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.stop().pointResolverErrors).toBe(2);

    session.start();
    clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.stop().pointResolverErrors).toBe(1);
  });

  it('control: a session whose resolver never throws reports 0', async () => {
    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(canvas, RESOLVES);
    clickAt(canvas, RESOLVES);
    await vi.advanceTimersByTimeAsync(1000);

    expect(session.getStatus().pointResolverErrors).toBe(0);
    expect(session.stop().pointResolverErrors).toBe(0);
  });

  it('carries no pointResolverErrors key on the status before start() and after stop()', async () => {
    const session = new RecordingSessionManager(registry);
    expect('pointResolverErrors' in session.getStatus()).toBe(false);

    session.start();
    clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);
    session.stop();
    expect('pointResolverErrors' in session.getStatus()).toBe(false);
  });

  it('keeps the count when stop() throws after stopping the interceptor: the status and a retried stop() report it, not 0', async () => {
    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);

    // stop()'s final capture is its first registry read after the interceptor
    // has stopped, so failing that one read fails stop() at that point.
    const capture = vi.spyOn(registry, 'getAllElements').mockImplementationOnce(() => {
      throw new Error('final capture failed');
    });
    expect(() => session.stop()).toThrow('final capture failed');
    capture.mockRestore();

    expect(session.getStatus().active).toBe(true);
    // The interceptor stopped before the capture threw, so this click is not
    // counted. Had the capture thrown first, the interceptor would count it.
    clickAt(canvas, THROWS);
    expect(session.getStatus().pointResolverErrors).toBe(1);
    expect(session.stop().pointResolverErrors).toBe(1);
  });
});

/**
 * A wrapper at (5, 6), 900 x 700, carrying the geometry row
 * `scene:wrapped:plot-3`, and holding two canvases at (10, 20), 800 x 600, that
 * carry no row of their own: the shape a scene mounted on a wrapper host has.
 * A click dispatched on the wrapper (where the SDK's pointer verbs land) asks
 * every resolver inside it whose host holds the point, latest registered first.
 */
function wrappedScene(registry: UIBridgeRegistry): {
  wrapper: HTMLDivElement;
  canvases: HTMLCanvasElement[];
} {
  const wrapper = document.createElement('div');
  wrapper.getBoundingClientRect = () => new DOMRect(5, 6, 900, 700);
  document.body.append(wrapper);
  const canvases = [0, 1].map(() => {
    const canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () => new DOMRect(10, 20, 800, 600);
    wrapper.append(canvas);
    return canvas;
  });
  registry.registerElement('scene:wrapped:plot-3', wrapper, {
    geometry: () => ({
      rect: { x: 100, y: 50, width: 40, height: 30 },
      visible: true,
      inViewport: true,
    }),
  });
  return { wrapper, canvases };
}

const explode = (): string => {
  throw new Error('resolver exploded');
};

describe('RecordingSessionManager — pointResolverErrors counts throws, not clicks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('counts a throw on a click that a later resolver still records against a geometry row', async () => {
    const registry = new UIBridgeRegistry();
    const { wrapper, canvases } = wrappedScene(registry);
    // Latest registered is asked first: the throwing resolver, then the naming one.
    registry.registerPointResolver(canvases[0], () => 'scene:wrapped:plot-3');
    registry.registerPointResolver(canvases[1], explode);
    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(wrapper, RESOLVES);
    await vi.advanceTimersByTimeAsync(1000);

    const result = session.stop();
    expect(result.pointResolverErrors).toBe(1);
    expect(result.interactions.map((i) => i.targetElementId)).toEqual(['scene:wrapped:plot-3']);
  });

  it('counts two throws for one click whose two resolvers both throw, which records nothing when no DOM row holds the target', async () => {
    const registry = new UIBridgeRegistry();
    const { wrapper, canvases } = wrappedScene(registry);
    registry.registerPointResolver(canvases[0], explode);
    registry.registerPointResolver(canvases[1], explode);
    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(wrapper, RESOLVES);
    await vi.advanceTimersByTimeAsync(1000);

    const result = session.stop();
    expect(result.pointResolverErrors).toBe(2);
    expect(result.interactions).toEqual([]);
  });
});

/** A WebSocket stand-in that keeps every frame the handler sends. */
function fakeWs(): WebSocketLike & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    readyState: 1,
    send(data: string) {
      sent.push(data);
    },
    close() {},
    onmessage: null,
    onclose: null,
    onerror: null,
  };
}

describe('UIBridgeWSHandler — the recording answers carry pointResolverErrors', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  /** Send one request frame and return the payload of the `response` frame answering it. */
  async function ask<T>(
    ws: WebSocketLike & { sent: string[] },
    id: string,
    type: string
  ): Promise<{ success: boolean; data?: T }> {
    const before = ws.sent.length;
    ws.onmessage!({ data: JSON.stringify({ id, type, timestamp: Date.now() }) });
    await vi.advanceTimersByTimeAsync(0);
    const reply = ws.sent
      .slice(before)
      .map((raw) => JSON.parse(raw))
      .find((m) => m.type === 'response' && m.requestId === id);
    expect(reply, `no response to ${type}`).toBeDefined();
    return reply.payload;
  }

  it('answers start with 0, status with the count so far, stop with the count, and a later status with no key', async () => {
    vi.useFakeTimers();
    const registry = new UIBridgeRegistry();
    const canvas = scene(registry);
    registry.registerPointResolver(canvas, resolver);
    const handler = new UIBridgeWSHandler({}, { log: () => {}, recording: { registry } });
    const ws = fakeWs();
    handler.handleConnection(ws);

    const started = await ask<RecordingStatus>(ws, 'r1', 'recording:start');
    expect(started.data?.pointResolverErrors).toBe(0);

    clickAt(canvas, THROWS);
    clickAt(canvas, RESOLVES);
    await vi.advanceTimersByTimeAsync(1000);
    const status = await ask<RecordingStatus>(ws, 'r2', 'recording:status');
    expect(status.data?.pointResolverErrors).toBe(1);

    clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);
    const stopped = await ask<RecordingSessionResult>(ws, 'r3', 'recording:stop');
    expect(stopped.success).toBe(true);
    expect(stopped.data?.pointResolverErrors).toBe(2);

    const after = await ask<RecordingStatus>(ws, 'r4', 'recording:status');
    expect(after.data?.active).toBe(false);
    expect(after.data && 'pointResolverErrors' in after.data).toBe(false);
  });

  it('answers recording:status with no pointResolverErrors when recording is not configured', async () => {
    vi.useFakeTimers();
    const handler = new UIBridgeWSHandler({}, { log: () => {} });
    const ws = fakeWs();
    handler.handleConnection(ws);

    const status = await ask<RecordingStatus>(ws, 's1', 'recording:status');
    expect(status.data).toEqual({
      active: false,
      duration: 0,
      interactionCount: 0,
      captureCount: 0,
    });
  });
});

/**
 * Each throw is counted once, at the throw, and named by its constructor, never
 * its message; the registry-wide count is one count across module copies; and
 * passive capture reports its own mount's throws (plan
 * 2026-12-14-game-bridge-residue-followups, Phase 8).
 */
describe('pointResolverErrors — counted once per throw, named, one registry count', () => {
  let registry: UIBridgeRegistry;
  let canvas: HTMLCanvasElement;

  beforeEach(() => {
    vi.useFakeTimers();
    registry = new UIBridgeRegistry();
    canvas = scene(registry);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('counts a resolver that dispatches a nested click once per throw', async () => {
    let nesting = false;
    registry.registerPointResolver(canvas, () => {
      if (!nesting) {
        nesting = true;
        clickAt(canvas, THROWS);
        nesting = false;
      }
      throw new Error('resolver exploded');
    });
    const session = new RecordingSessionManager(registry);
    session.start();
    clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);

    // Two throws: the outer click's and the nested click's.
    expect(session.getStatus().pointResolverErrors).toBe(2);
    expect(session.stop().pointResolverErrors).toBe(2);
    expect(getPointResolverErrorCount(registry)).toBe(2);
  });

  it("names each throw by its constructor and never carries the error's message", async () => {
    class SceneMissError extends Error {}
    const throws: unknown[] = [
      new TypeError('s3cret-page-text'),
      new SceneMissError('s3cret-page-text'),
      new TypeError('s3cret-page-text'),
      's3cret-page-text',
    ];
    registry.registerPointResolver(canvas, () => {
      throw throws.shift();
    });
    const handler = new UIBridgeWSHandler({}, { log: () => {}, recording: { registry } });
    const ws = fakeWs();
    handler.handleConnection(ws);
    ws.onmessage!({ data: JSON.stringify({ id: 'a', type: 'recording:start', timestamp: 1 }) });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 4; i++) clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);
    ws.onmessage!({ data: JSON.stringify({ id: 'b', type: 'recording:status', timestamp: 2 }) });
    ws.onmessage!({ data: JSON.stringify({ id: 'c', type: 'recording:stop', timestamp: 3 }) });
    await vi.advanceTimersByTimeAsync(0);

    const replies = ws.sent.map((raw) => JSON.parse(raw)).filter((m) => m.type === 'response');
    const status = replies.find((m) => m.requestId === 'b').payload.data as RecordingStatus;
    const stopped = replies.find((m) => m.requestId === 'c').payload.data as RecordingSessionResult;
    const byName = { TypeError: 2, SceneMissError: 1, string: 1 };
    expect(status.pointResolverErrorsByName).toEqual(byName);
    expect(stopped.pointResolverErrorsByName).toEqual(byName);
    expect(stopped.pointResolverErrors).toBe(4);
    expect(ws.sent.join('\n')).not.toContain('s3cret');
  });

  it("keeps 16 names and counts every further name under 'other'", async () => {
    const classes = Array.from({ length: 18 }, (_, i) => {
      const C = class extends Error {};
      Object.defineProperty(C, 'name', { value: `Miss${i}` });
      return C;
    });
    let next = 0;
    registry.registerPointResolver(canvas, () => {
      throw new classes[next++]();
    });
    const session = new RecordingSessionManager(registry);
    session.start();
    for (let i = 0; i < 18; i++) clickAt(canvas, THROWS);
    await vi.advanceTimersByTimeAsync(1000);

    const byName = session.stop().pointResolverErrorsByName;
    expect(Object.keys(byName)).toHaveLength(17);
    expect(byName.other).toBe(2);
    expect(Object.values(byName).reduce((a, b) => a + b, 0)).toBe(18);
  });

  it('reads one registry count from two module copies of pointer-attribution', async () => {
    vi.resetModules();
    const first = await import('./pointer-attribution');
    vi.resetModules();
    const second = await import('./pointer-attribution');
    expect(second.getPointResolverErrorCount).not.toBe(first.getPointResolverErrorCount);

    registry.registerPointResolver(canvas, () => {
      throw new Error('resolver exploded');
    });
    const viaFirst = (e: Event) => first.resolvePointerTarget(e, registry);
    const viaSecond = (e: Event) => second.resolvePointerTarget(e, registry);
    canvas.addEventListener('click', viaFirst);
    canvas.addEventListener('click', viaSecond);
    clickAt(canvas, THROWS);

    expect(first.getPointResolverErrorCount(registry)).toBe(2);
    expect(second.getPointResolverErrorCount(registry)).toBe(2);
    expect(getPointResolverErrorCount(registry)).toBe(2);
    // The slot is not enumerable: it shows in no key listing or spread of the registry.
    const slot = Symbol.for('@qontinui/ui-bridge/point-resolver-errors@v1');
    expect(Object.getOwnPropertyDescriptor(registry, slot)?.enumerable).toBe(false);
    expect(Object.getOwnPropertySymbols({ ...registry })).not.toContain(slot);
  });

  it("reports passive capture's own throws on its status", async () => {
    registry.registerPointResolver(canvas, resolver);
    const handle = startPassiveCapture({
      registry,
      runnerUrl: 'http://127.0.0.1:9876',
      appId: 'localhost:3001',
      admission: () => 'admitted',
      isHumanEvent: () => true,
      fetchImpl: vi.fn<typeof fetch>(async () => new Response('{}', { status: 202 })),
      warn: () => {},
    });
    try {
      expect(handle.status().pointResolverErrors).toBe(0);
      clickAt(canvas, THROWS);
      clickAt(canvas, RESOLVES);
      clickAt(canvas, THROWS);
      await vi.advanceTimersByTimeAsync(0);
      expect(handle.status().pointResolverErrors).toBe(2);
      expect(
        getPassiveCaptureStatuses().find((s) => s.mountId === handle.status().mountId)
          ?.pointResolverErrors
      ).toBe(2);
    } finally {
      handle.stop();
    }
  });
});
