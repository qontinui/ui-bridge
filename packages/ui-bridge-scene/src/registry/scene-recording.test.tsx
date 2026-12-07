/**
 * The interaction recorder attributes a canvas click to the entity under the
 * pointer — plan `2026-12-06-game-bridge-followups-scene-adapter`, Phase 11.
 *
 * The scene registers a point resolver on its host at mount: `pick`'s rule,
 * the nearest surface under the point. A recording session (core's
 * `RecordingSessionManager`, reached as an app reaches it: the WebSocket
 * handler's `recording:start` / `recording:stop`) then records a click on an
 * entity as `scene:<sceneId>:<entityId>`, and a click on the sky as the host.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { UIBridgeWSHandler, type WebSocketLike } from '@qontinui/ui-bridge/server';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { mount, type Mounted } from '../test-support/mount';

let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

interface Recorded {
  actionType: string;
  targetElementId: string | null;
  targetFingerprint: string | null;
  point?: { x: number; y: number };
}

/** A recording session over `m`'s registry, driven through the WebSocket handler. */
function recorder(m: Mounted) {
  const sent: string[] = [];
  const ws: WebSocketLike = {
    readyState: 1,
    send: (data) => void sent.push(data),
    close: () => {},
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  const handler = new UIBridgeWSHandler({}, { recording: { registry: m.registry } });
  handler.handleConnection(ws, 'recording-test');
  const request = async (type: string): Promise<{ success: boolean; data?: unknown }> => {
    const id = `${type}-${sent.length}`;
    ws.onmessage?.({ data: JSON.stringify({ id, type, timestamp: Date.now() }) });
    for (let i = 0; i < 50; i++) {
      for (const raw of sent) {
        const msg = JSON.parse(raw) as {
          type: string;
          requestId?: string;
          payload: { success: boolean; data?: unknown };
        };
        if (msg.type === 'response' && msg.requestId === id) return msg.payload;
      }
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error(`no response to ${type}`);
  };
  return {
    start: () => request('recording:start'),
    /** Stop after the session's settle window (300 ms) has passed for every click. */
    stop: async (): Promise<Recorded[]> => {
      await new Promise((done) => setTimeout(done, 600));
      const answer = await request('recording:stop');
      if (!answer.success) throw new Error('recording:stop failed');
      return ((answer.data as { interactions?: Recorded[] }).interactions ?? []).map((i) => ({
        actionType: i.actionType,
        targetElementId: i.targetElementId,
        targetFingerprint: i.targetFingerprint,
        ...(i.point ? { point: i.point } : {}),
      }));
    },
  };
}

/** The scene's host, attached to the document and registered as the DOM row `city-canvas`. */
function host(m: Mounted): HTMLElement {
  const el = m.registry.getElement('scene:city:plot-3')?.element;
  if (!el) throw new Error('plot-3 is not registered');
  if (!el.isConnected) document.body.append(el);
  if (!m.registry.findByDOMElement(el)) m.registry.registerElement('city-canvas', el);
  return el;
}

function centreOf(m: Mounted, id: string): { x: number; y: number } {
  const bounds = m.scene().entities.find((e) => e.id === id)?.projectedBounds;
  if (!bounds) throw new Error(`no bounds for ${id}`);
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

function clickAt(el: HTMLElement, { x, y }: { x: number; y: number }): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
}

describe('recording a scene', () => {
  it("records a click at plot-3's projected centre as scene:city:plot-3", async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const canvas = host(mounted);
    const session = recorder(mounted);
    await session.start();
    const at = centreOf(mounted, 'plot-3');
    clickAt(canvas, at);

    expect(await session.stop()).toEqual([
      {
        actionType: 'click',
        targetElementId: 'scene:city:plot-3',
        targetFingerprint: null,
        // The test renderer's canvas sits at (0, 0): the point is the client point.
        point: at,
      },
    ]);
  });

  it('records a click on the sky as the host', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const canvas = host(mounted);
    const session = recorder(mounted);
    await session.start();
    clickAt(canvas, { x: 640, y: 10 });

    const recorded = await session.stop();
    expect(recorded.map((r) => [r.targetElementId, 'point' in r])).toEqual([
      ['city-canvas', false],
    ]);
  });

  it('records the wall, not plot-7, for a click on the wall in front of plot-7', async () => {
    // pick's rule is the nearest surface: the wall the pointer was over. The
    // visibility rule's own-surface hit would see plot-7 through it.
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const canvas = host(mounted);
    const session = recorder(mounted);
    await session.start();
    clickAt(canvas, centreOf(mounted, 'plot-7'));

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:city:occluder-wall',
    ]);
  });

  it('removes its point resolver when the scene unmounts', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const { registry } = mounted;
    const canvas = host(mounted);
    expect(registry.getPointResolverFor(canvas)?.host).toBe(canvas);

    await mounted.renderer.unmount();
    mounted = null;

    expect(registry.getPointResolverFor(canvas)).toBeUndefined();
  });
});
