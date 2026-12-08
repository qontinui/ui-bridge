/**
 * Where a pointer verb on an entity lands (plan
 * 2026-12-06-game-bridge-followups-scene-adapter Phase 1, D5): the candidates
 * in order, the visibility rule and the DOM probe each candidate must pass,
 * the typed refusals, and a click through the registry delivered on the canvas
 * at the chosen point.
 */
import { useLayoutEffect, type ReactNode } from 'react';
import { useThree, type RootState } from '@react-three/fiber';
import { Raycaster, type Group, type Object3D } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { createActionExecutor, type UIBridgeRegistry } from '@qontinui/ui-bridge';
import { POSE_A, TenBoxes, WALL_OVER_PLOT_5_CENTRE } from '../fixtures/ten-boxes';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import type { SceneRuntime } from '../registry/scene-runtime';
import { invoke, mount, rectAt, type Mounted } from '../test-support/mount';
import { Box, Cam, CaptureRuntime } from '../test-support/scene-parts';
import type { ScenePointerTarget } from './pointer-target';
import { classifyPoint, gridPoints, type MeasureContext } from './visibility';

let mounted: Mounted | null = null;
const realElementFromPoint = document.elementFromPoint;

afterEach(async () => {
  document.elementFromPoint = realElementFromPoint;
  await mounted?.renderer.unmount();
  mounted = null;
});

function CaptureThree({ into }: { into: { current: RootState | null } }) {
  const state = useThree();
  useLayoutEffect(() => {
    into.current = state;
  }, [into, state]);
  return null;
}

interface City {
  m: Mounted;
  runtime: SceneRuntime;
  canvas: HTMLCanvasElement;
  /** The visibility rule's context over the mounted scene, with no DOM probe. */
  ctx: () => MeasureContext;
  object: (id: string) => Object3D;
}

/**
 * The ten-boxes fixture in pose A. With `layout` (the default) its canvas is
 * laid out at 1280 x 800 at the origin, so the DOM is probed and the browser
 * viewport (jsdom's 1024 x 768) is measured; without it there is no layout,
 * so neither is, and every entity inside the frustum is measured on the canvas
 * alone (`plot-7` then reads occluded rather than off the viewport).
 */
async function city(
  wallPosition?: [number, number, number],
  { layout = true, host }: { layout?: boolean; host?: HTMLElement } = {}
): Promise<City> {
  const runtime: { current: SceneRuntime | null } = { current: null };
  const three: { current: RootState | null } = { current: null };
  let canvas: HTMLCanvasElement | null = null;
  const m = await mount(
    (registry) => (
      <TenBoxes registry={registry} pose={POSE_A} wallPosition={wallPosition} host={host}>
        <CaptureRuntime into={runtime} />
        <CaptureThree into={three} />
      </TenBoxes>
    ),
    {
      beforeReturn: (c) => {
        canvas = c;
        if (layout) c.getBoundingClientRect = () => rectAt(0, 0, 1280, 800);
      },
    }
  );
  mounted = m;
  const rt = runtime.current as SceneRuntime | null;
  if (!rt || !three.current || !canvas) throw new Error('the scene did not mount');
  const state = three.current;
  return {
    m,
    runtime: rt,
    canvas,
    ctx: () => ({
      scene: state.scene,
      camera: state.camera,
      frame: rt.canvasFrame(),
      nameOf: (o) => rt.nameOf(o),
      domProbe: null,
      viewport: null,
    }),
    object: (id) => {
      const info = rt.entityInfo(id);
      if (!info) throw new Error(`no entity ${id}`);
      return info.object;
    },
  };
}

/** The read action's answer for `entityId`. */
async function target(m: Mounted, entityId: string, sceneId = 'city') {
  return invoke(m, `scene:${sceneId}`, 'pointerTarget', { entityId });
}

/** The canvas-relative rect of `entityId`'s projected bounds. */
function canvasBounds(c: City, entityId: string) {
  const b = c.runtime.measure(entityId)?.projectedBounds;
  if (!b) throw new Error(`no bounds for ${entityId}`);
  const frame = c.runtime.canvasFrame();
  return { x: b.x - frame.left, y: b.y - frame.top, width: b.width, height: b.height };
}

describe('pointerTargetFor — candidates', () => {
  it("takes the first visible grid point, nearest the centre first, when the wall covers plot-5's centre", async () => {
    const c = await city(WALL_OVER_PLOT_5_CENTRE);
    const rect = canvasBounds(c, 'plot-5');
    const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const ray = new Raycaster();
    const kind = (p: { x: number; y: number }) =>
      classifyPoint(c.ctx(), c.object('plot-5'), p.x, p.y, ray).kind;

    const answer = await target(c.m, 'plot-5');
    expect(answer.success).toBe(true);
    const t = answer.result as ScenePointerTarget;

    expect(kind(centre)).toBe('blocked');
    expect(t.sample).toBe('grid');
    expect(kind(t.canvas)).toBe('visible');
    expect(t.canvas).toEqual(gridPoints(rect)[t.index]);
    // Every grid point nearer the centre than the chosen one is not visible.
    const dist = (p: { x: number; y: number }) => Math.hypot(p.x - centre.x, p.y - centre.y);
    const nearer = gridPoints(rect).filter((p) => dist(p) < dist(t.canvas));
    expect(nearer.length).toBeGreaterThan(0);
    expect(nearer.map(kind).filter((k) => k === 'visible')).toEqual([]);
    expect([t.dom, t.client]).toEqual(['not-measured', t.canvas]);
  });

  it('takes the centre when nothing covers it', async () => {
    const c = await city();
    const rect = canvasBounds(c, 'plot-3');
    const t = (await target(c.m, 'plot-3')).result as ScenePointerTarget;
    expect([t.sample, t.index, t.canvas]).toEqual([
      'centre',
      0,
      { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
    ]);
    expect(t.frame).toBe(c.runtime.frame);
  });

  it('refuses fully occluded plot-7 entity_occluded, naming occluder-wall', async () => {
    const c = await city(undefined, { layout: false });
    const answer = await target(c.m, 'plot-7');
    expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
      false,
      'entity_occluded',
      'occluder-wall',
    ]);
  });
});

describe('pointerTargetFor — the DOM probe', () => {
  it('moves the target off a centre a panel covers, onto a clear point', async () => {
    const c = await city();
    const panel = document.createElement('div');
    panel.id = 'info-panel';
    document.body.appendChild(panel);
    try {
      // The panel covers the right half of plot-3, its centre included. The
      // stub goes in first: a measurement taken in this tick keeps its probe.
      let centreX = Infinity;
      document.elementFromPoint = (x) => (x >= centreX - 0.5 ? panel : c.canvas);
      const rect = canvasBounds(c, 'plot-3');
      centreX = rect.x + rect.width / 2;
      const t = (await target(c.m, 'plot-3')).result as ScenePointerTarget;
      expect(t.sample).toBe('grid');
      expect(t.client.x).toBeLessThan(centreX - 0.5);
      expect(t.dom).toBe('clear');
    } finally {
      panel.remove();
    }
  });

  it('refuses entity_occluded, naming the panel, when every candidate is covered', async () => {
    const c = await city();
    const panel = document.createElement('div');
    panel.id = 'info-panel';
    document.body.appendChild(panel);
    try {
      document.elementFromPoint = () => panel;
      const answer = await target(c.m, 'plot-3');
      expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
        false,
        'entity_occluded',
        'div#info-panel',
      ]);
    } finally {
      panel.remove();
    }
  });

  it('reads a point the probe could not answer as not-measured, never clear', async () => {
    const c = await city();
    document.elementFromPoint = () => null;
    const t = (await target(c.m, 'plot-3')).result as ScenePointerTarget;
    expect([t.sample, t.dom]).toEqual(['centre', 'not-measured']);
  });
});

const RIG = { width: 800, height: 800 };

function rig(children: ReactNode) {
  return (registry: UIBridgeRegistry) => (
    <>
      <Cam position={[0, 0, 6]} />
      <SceneBridge id="rig" registry={registry}>
        {children}
      </SceneBridge>
    </>
  );
}

function EmptyGroup() {
  const ref = useSceneEntity<Group>({ id: 'empty', kind: 'group', label: 'Empty' });
  return <group ref={ref} />;
}

describe('pointerTargetFor — refusals read from the measurement', () => {
  it('refuses a three.js-hidden entity entity_hidden', async () => {
    mounted = await mount(rig(<Box id="ghost" visible={false} />), RIG);
    const answer = await target(mounted, 'ghost', 'rig');
    expect([answer.success, answer.code]).toEqual([false, 'entity_hidden']);
  });

  it('refuses an entity outside the frustum entity_offscreen', async () => {
    const c = await city();
    const answer = await target(c.m, 'plot-9');
    expect([answer.success, answer.code]).toEqual([false, 'entity_offscreen']);
  });

  it('refuses a sub-pixel entity entity_sub_pixel', async () => {
    mounted = await mount(rig(<Box id="speck" size={[0.001, 0.001, 0.001]} />), RIG);
    const answer = await target(mounted, 'speck', 'rig');
    expect([answer.success, answer.code]).toEqual([false, 'entity_sub_pixel']);
  });

  it('refuses an entity with no world bounds entity_unmeasured', async () => {
    mounted = await mount(rig(<EmptyGroup />), RIG);
    const answer = await target(mounted, 'empty', 'rig');
    expect([answer.success, answer.code]).toEqual([false, 'entity_unmeasured']);
  });

  it('refuses an entity that is not registered entity_not_found', async () => {
    const c = await city();
    const answer = await target(c.m, 'plot-404');
    expect([answer.success, answer.code]).toEqual([false, 'entity_not_found']);
  });
});

describe('a pointer verb through the registry', () => {
  it('an executeAction click on scene:city:plot-3 delivers pointerdown … click on the canvas at the target', async () => {
    const c = await city();
    const expected = (await target(c.m, 'plot-3')).result as ScenePointerTarget;
    const events: Array<{ type: string; x: number; y: number }> = [];
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      c.canvas.addEventListener(type, (e) => {
        const m = e as MouseEvent;
        events.push({ type, x: m.clientX, y: m.clientY });
      });
    }

    const res = await createActionExecutor(c.m.registry).executeAction('scene:city:plot-3', {
      action: 'click',
    });

    expect(res.success).toBe(true);
    const at = expected.client;
    expect(events).toEqual(
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].map((type) => ({
        type,
        ...at,
      }))
    );
    expect(res.pointerTarget).toMatchObject({
      x: at.x,
      y: at.y,
      detail: { sample: 'centre', verb: 'click' },
    });
  });

  it("answers the point from a host's own origin when the host is not the canvas", async () => {
    // A wrapper host at (100, 70), the canvas at the origin: the reader's
    // point is the client point less the HOST's top-left, never the canvas's.
    const host = document.createElement('div');
    host.getBoundingClientRect = () => rectAt(100, 70, 1280, 800);
    document.body.appendChild(host);
    try {
      const c = await city(undefined, { host });
      const expected = (await target(c.m, 'plot-3')).result as ScenePointerTarget;
      const events: Array<{ type: string; x: number; y: number }> = [];
      for (const type of ['pointerdown', 'click']) {
        host.addEventListener(type, (e) => {
          const m = e as MouseEvent;
          events.push({ type, x: m.clientX, y: m.clientY });
        });
      }

      const res = await createActionExecutor(c.m.registry).executeAction('scene:city:plot-3', {
        action: 'click',
      });

      expect(res.success).toBe(true);
      const { client } = expected;
      expect(res.pointerTarget?.x).toBe(client.x - 100);
      expect(res.pointerTarget?.y).toBe(client.y - 70);
      expect(events).toEqual([
        { type: 'pointerdown', ...client },
        { type: 'click', ...client },
      ]);
    } finally {
      host.remove();
    }
  });

  it('a refused click (plot-7, entity_occluded) dispatches nothing on the canvas', async () => {
    const c = await city(undefined, { layout: false });
    const events: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'click']) {
      c.canvas.addEventListener(type, () => events.push(type));
    }
    const res = await createActionExecutor(c.m.registry).executeAction('scene:city:plot-7', {
      action: 'click',
    });
    expect([res.success, res.code]).toEqual([false, 'entity_occluded']);
    expect(events).toEqual([]);
  });
});
