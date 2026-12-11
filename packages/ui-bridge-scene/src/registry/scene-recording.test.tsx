/**
 * The interaction recorder attributes a canvas click to the entity under the
 * pointer — plan `2026-12-06-game-bridge-followups-scene-adapter`, Phase 11.
 *
 * The scene registers a point resolver on its host at mount: `pick`'s rule,
 * the nearest surface under the point, passing through a surface marked
 * `occludes: false` as a pointer verb's click does. A recording session (core's
 * `RecordingSessionManager`, reached as an app reaches it: the WebSocket
 * handler's `recording:start` / `recording:stop`) then records a click on an
 * entity as `scene:<sceneId>:<entityId>`, and a click on the sky as the host.
 */
import type { ReactNode } from 'react';
import type { Mesh } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { createActionExecutor } from '@qontinui/ui-bridge';
import { UIBridgeWSHandler, type WebSocketLike } from '@qontinui/ui-bridge/server';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import { mount, rectAt, type Mounted } from '../test-support/mount';
import { Box, Cam, ShaderBox } from '../test-support/scene-parts';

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
function host(m: Mounted): HTMLElement | SVGElement {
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

function clickAt(el: HTMLElement | SVGElement, { x, y }: { x: number; y: number }): void {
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

  it("measures the point from the scene's host (a wrapper), the origin its pointer verbs use", async () => {
    // The app passes a wrapper at (10, 20) as the host; the canvas inside it
    // sits at (30, 40). The point is the wrapper's, as `params.position` is.
    const wrapper = document.createElement('div');
    wrapper.getBoundingClientRect = () => rectAt(10, 20, 1400, 900);
    document.body.append(wrapper);
    mounted = await mount(
      (registry) => <TenBoxes registry={registry} pose={POSE_A} host={wrapper} />,
      {
        beforeReturn: (canvas) => {
          wrapper.append(canvas);
          canvas.getBoundingClientRect = () => rectAt(30, 40, 1280, 800);
        },
      }
    );
    mounted.registry.registerElement('city-wrapper', wrapper);
    const canvas = wrapper.querySelector('canvas');
    if (!canvas) throw new Error('the canvas is not inside the wrapper');
    const session = recorder(mounted);
    await session.start();
    const at = centreOf(mounted, 'plot-3');
    clickAt(canvas, at);

    expect(await session.stop()).toEqual([
      {
        actionType: 'click',
        targetElementId: 'scene:city:plot-3',
        targetFingerprint: null,
        point: { x: at.x - 10, y: at.y - 20 },
      },
    ]);
  });

  it('records an SDK click on an entity of a wrapper-hosted scene as that entity, at the point the verb answered', async () => {
    // The pointer verb dispatches on the row's element, the wrapper; the
    // resolver sits on the canvas inside it.
    const wrapper = document.createElement('div');
    wrapper.getBoundingClientRect = () => rectAt(10, 20, 1400, 900);
    document.body.append(wrapper);
    mounted = await mount(
      (registry) => <TenBoxes registry={registry} pose={POSE_A} host={wrapper} />,
      {
        beforeReturn: (canvas) => {
          wrapper.append(canvas);
          canvas.getBoundingClientRect = () => rectAt(30, 40, 1280, 800);
        },
      }
    );
    mounted.registry.registerElement('city-wrapper', wrapper);
    const session = recorder(mounted);
    await session.start();
    const res = await createActionExecutor(mounted.registry).executeAction('scene:city:plot-3', {
      action: 'click',
    });
    expect(res.success).toBe(true);
    const answered = res.pointerTarget;
    if (!answered) throw new Error('the click answered no pointerTarget');

    expect(await session.stop()).toEqual([
      {
        actionType: 'click',
        targetElementId: 'scene:city:plot-3',
        targetFingerprint: null,
        point: { x: answered.x, y: answered.y },
      },
    ]);
  });

  it("records a click on a wrapper host's padding, outside the canvas, as the wrapper", async () => {
    const wrapper = document.createElement('div');
    wrapper.getBoundingClientRect = () => rectAt(10, 20, 1400, 900);
    document.body.append(wrapper);
    mounted = await mount(
      (registry) => <TenBoxes registry={registry} pose={POSE_A} host={wrapper} />,
      {
        beforeReturn: (canvas) => {
          wrapper.append(canvas);
          canvas.getBoundingClientRect = () => rectAt(30, 40, 1280, 800);
        },
      }
    );
    mounted.registry.registerElement('city-wrapper', wrapper);
    const session = recorder(mounted);
    await session.start();
    // (15, 25): inside the wrapper, left of and above the canvas.
    clickAt(wrapper, { x: 15, y: 25 });

    const recorded = await session.stop();
    expect(recorded.map((r) => [r.targetElementId, 'point' in r])).toEqual([
      ['city-wrapper', false],
    ]);
  });

  it('keeps a registered DOM control beside the canvas in a wrapper host as the target of its own click (the resolver sits on the canvas)', async () => {
    const wrapper = document.createElement('div');
    document.body.append(wrapper);
    mounted = await mount(
      (registry) => <TenBoxes registry={registry} pose={POSE_A} host={wrapper} />,
      { beforeReturn: (canvas) => void wrapper.append(canvas) }
    );
    const hud = document.createElement('button');
    wrapper.append(hud);
    mounted.registry.registerElement('hud-buy', hud);
    const session = recorder(mounted);
    await session.start();
    // At plot-3's centre, where the canvas would attribute the click to plot-3.
    clickAt(hud, centreOf(mounted, 'plot-3'));

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['hud-buy']);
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

/** A pane 0.1 deep at z = 3, in front of a box at the origin; marked `occludes: false` when `marked`. */
function Pane({ marked }: { marked: boolean }) {
  return (
    <mesh name="glass" position={[0, 0, 3]} userData={marked ? { occludes: false } : {}}>
      <boxGeometry args={[4, 4, 0.1]} />
      <meshBasicMaterial transparent opacity={0.3} />
    </mesh>
  );
}

/** A registered pane at z = 3, its own mesh marked `occludes: false`. */
function GlassEntity({ id }: { id: string }) {
  const ref = useSceneEntity<Mesh>({ id, kind: 'glass', label: `Glass ${id}` });
  return (
    <mesh ref={ref} position={[0, 0, 3]} userData={{ occludes: false }}>
      <boxGeometry args={[4, 4, 0.1]} />
      <meshBasicMaterial transparent opacity={0.3} />
    </mesh>
  );
}

/** An unregistered, unmarked ground slab at z = -2, behind everything else. */
function Ground() {
  return (
    <mesh name="ground" position={[0, 0, -2]}>
      <boxGeometry args={[20, 20, 0.1]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/** Mount scene `rig` (camera at z = 6) and register its canvas as the DOM row `rig-canvas`. */
async function mountRig(children: ReactNode, anyEntity: string): Promise<HTMLElement> {
  mounted = await mount(
    (registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="rig" registry={registry}>
          {children}
        </SceneBridge>
      </>
    ),
    { width: 800, height: 800 }
  );
  const el = mounted.registry.getElement(`scene:rig:${anyEntity}`)?.element;
  if (!el) throw new Error(`${anyEntity} is not registered`);
  if (!el.isConnected) document.body.append(el);
  if (!mounted.registry.findByDOMElement(el)) mounted.registry.registerElement('rig-canvas', el);
  return el as HTMLElement;
}

describe('recording a scene — surfaces marked occludes = false', () => {
  // The resolver passes through a marked surface as a pointer verb's click
  // does: the nearest occluding surface decides when it is an entity's, else
  // the nearest marked entity in front of it; an SDK verb's own click records
  // the entity it was aimed at.
  it('records a click on an entity behind a marked pane as that entity', async () => {
    const canvas = await mountRig(
      <>
        <Box id="behind-glass" />
        <Pane marked />
      </>,
      'behind-glass'
    );
    const session = recorder(mounted!);
    await session.start();
    // The box's centre, drawn at the canvas's centre, behind the pane.
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:rig:behind-glass',
    ]);
  });

  it("records the SDK's click on an entity behind a marked pane as that entity", async () => {
    await mountRig(
      <>
        <Box id="behind-glass" />
        <Pane marked />
      </>,
      'behind-glass'
    );
    const session = recorder(mounted!);
    await session.start();
    const res = await createActionExecutor(mounted!.registry).executeAction(
      'scene:rig:behind-glass',
      { action: 'click' }
    );
    expect(res.success).toBe(true);

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:rig:behind-glass',
    ]);
  });

  it('records a click on an unmarked pane in front of an entity as the host', async () => {
    // The unmarked pane occludes, and it is no registered entity.
    const canvas = await mountRig(
      <>
        <Box id="behind-glass" />
        <Pane marked={false} />
      </>,
      'behind-glass'
    );
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['rig-canvas']);
  });

  it('records a click on a marked entity with only the sky behind it as that entity', async () => {
    const canvas = await mountRig(<GlassEntity id="pane" />, 'pane');
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['scene:rig:pane']);
  });

  it('records a click on a marked entity in front of another entity as the one behind', async () => {
    const canvas = await mountRig(
      <>
        <Box id="behind-glass" />
        <GlassEntity id="pane" />
      </>,
      'pane'
    );
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:rig:behind-glass',
    ]);
  });

  it('records a click on a marked entity in front of the ground as that entity', async () => {
    const canvas = await mountRig(
      <>
        <Ground />
        <GlassEntity id="pane" />
      </>,
      'pane'
    );
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['scene:rig:pane']);
  });

  it("records the SDK's click on a marked entity in front of the ground as that entity", async () => {
    await mountRig(
      <>
        <Ground />
        <GlassEntity id="pane" />
      </>,
      'pane'
    );
    const session = recorder(mounted!);
    await session.start();
    const res = await createActionExecutor(mounted!.registry).executeAction('scene:rig:pane', {
      action: 'click',
    });
    expect(res.success).toBe(true);

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['scene:rig:pane']);
  });

  it("records the SDK's click on a marked entity in front of another entity as the marked one, and a later click at that point as the one behind", async () => {
    await mountRig(
      <>
        <Box id="behind-glass" />
        <GlassEntity id="pane" />
      </>,
      'pane'
    );
    const session = recorder(mounted!);
    await session.start();
    const executor = createActionExecutor(mounted!.registry);
    const res = await executor.executeAction('scene:rig:pane', { action: 'click' });
    expect(res.success).toBe(true);
    const aimed = res.pointerTarget?.detail as { client: { x: number; y: number } } | undefined;
    expect(aimed?.client).toBeDefined();
    // The aim lasts only for the verb's own dispatch: a human click at the
    // same point afterwards is attributed by the pass-through rule.
    clickAt(mounted!.registry.getElement('scene:rig:pane')!.element as HTMLElement, aimed!.client);

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:rig:pane',
      'scene:rig:behind-glass',
    ]);
  });

  it("records the SDK's click on a marked entity as that entity when the browser floors the click's clientX and clientY", async () => {
    // Chromium floors a constructed MouseEvent's clientX / clientY, so a
    // verb aimed at a fractional point is dispatched a fraction of a pixel
    // up and left of it. The canvas sits at (0.7, 0.7), so the aim is.
    const canvas = await mountRig(
      <>
        <Box id="behind-glass" />
        <GlassEntity id="pane" />
      </>,
      'pane'
    );
    canvas.getBoundingClientRect = () => rectAt(0.7, 0.7, 800, 800);
    const Real = globalThis.MouseEvent;
    class Floored extends Real {
      constructor(type: string, init: MouseEventInit = {}) {
        super(type, {
          ...init,
          clientX: Math.floor(init.clientX ?? 0),
          clientY: Math.floor(init.clientY ?? 0),
        });
      }
    }
    globalThis.MouseEvent = Floored;
    try {
      const session = recorder(mounted!);
      await session.start();
      const res = await createActionExecutor(mounted!.registry).executeAction('scene:rig:pane', {
        action: 'click',
      });
      expect(res.success).toBe(true);
      const aimed = res.pointerTarget?.detail as { client: { x: number; y: number } } | undefined;
      expect(aimed && aimed.client.x % 1).toBeGreaterThanOrEqual(0.5);

      expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['scene:rig:pane']);
    } finally {
      globalThis.MouseEvent = Real;
    }
  });

  it("records the SDK's click on an entity behind a marked entity as the one behind", async () => {
    await mountRig(
      <>
        <Box id="behind-glass" />
        <GlassEntity id="pane" />
      </>,
      'pane'
    );
    const session = recorder(mounted!);
    await session.start();
    const res = await createActionExecutor(mounted!.registry).executeAction(
      'scene:rig:behind-glass',
      { action: 'click' }
    );
    expect(res.success).toBe(true);

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:rig:behind-glass',
    ]);
  });
});

// A declared gpuDriven entity's CPU geometry is not a surface (plan
// 2026-12-10-ui-bridge-scene-gpu-driven-geometry-neither-occludes-nor-picks): a
// click at the canvas centre, over the box at the origin, is attributed to what
// the ray meets behind it. Each control is the same scene with the box
// undeclared.
describe('recording a scene — gpuDriven entities', () => {
  it('R1: records a click over its CPU place on the entity behind as that entity', async () => {
    const canvas = await mountRig(
      <>
        <ShaderBox />
        <Box id="behind" position={[0, 0, -4]} />
      </>,
      'behind'
    );
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['scene:rig:behind']);
  });

  it('R1 control: records the same click as the box undeclared', async () => {
    const canvas = await mountRig(
      <>
        <ShaderBox gpuDriven={false} />
        <Box id="behind" position={[0, 0, -4]} />
      </>,
      'behind'
    );
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:rig:shader-moved',
    ]);
  });

  it('R2: records a click over its CPU place with only the sky behind as the host', async () => {
    const canvas = await mountRig(<ShaderBox />, 'shader-moved');
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['rig-canvas']);
  });

  it('R2 control: records the same click as the box undeclared', async () => {
    const canvas = await mountRig(<ShaderBox gpuDriven={false} />, 'shader-moved');
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:rig:shader-moved',
    ]);
  });

  it('R3: records a click over its CPU place with the ground behind as the host', async () => {
    // The ground is no registered entity, so the click falls back to the host.
    const canvas = await mountRig(
      <>
        <ShaderBox />
        <Ground />
      </>,
      'shader-moved'
    );
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['rig-canvas']);
  });

  it('R3 control: records the same click as the box undeclared', async () => {
    const canvas = await mountRig(
      <>
        <ShaderBox gpuDriven={false} />
        <Ground />
      </>,
      'shader-moved'
    );
    const session = recorder(mounted!);
    await session.start();
    clickAt(canvas, { x: 400, y: 400 });

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual([
      'scene:rig:shader-moved',
    ]);
  });

  it("R4: records the SDK's click on the entity behind a declared entity as that entity", async () => {
    await mountRig(
      <>
        <ShaderBox />
        <Box id="behind" position={[0, 0, -4]} />
      </>,
      'behind'
    );
    const session = recorder(mounted!);
    await session.start();
    const res = await createActionExecutor(mounted!.registry).executeAction('scene:rig:behind', {
      action: 'click',
    });
    expect(res.success).toBe(true);

    expect((await session.stop()).map((r) => r.targetElementId)).toEqual(['scene:rig:behind']);
  });

  it("R4 control: refuses the SDK's click on the same entity behind the box undeclared, and records nothing", async () => {
    await mountRig(
      <>
        <ShaderBox gpuDriven={false} />
        <Box id="behind" position={[0, 0, -4]} />
      </>,
      'behind'
    );
    const session = recorder(mounted!);
    await session.start();
    const res = await createActionExecutor(mounted!.registry).executeAction('scene:rig:behind', {
      action: 'click',
    });
    expect(res.success).toBe(false);

    expect(await session.stop()).toEqual([]);
  });
});
