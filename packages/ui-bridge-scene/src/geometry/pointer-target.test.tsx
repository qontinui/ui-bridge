/**
 * Where a pointer verb on an entity lands (plan
 * 2026-12-06-game-bridge-followups-scene-adapter Phase 1, D5): the candidates
 * in order, the visibility rule and the DOM probe each candidate must pass,
 * the typed refusals, and a click through the registry delivered on the canvas
 * at the chosen point.
 */
import { useLayoutEffect, type ReactNode } from 'react';
import { useThree, type RootState } from '@react-three/fiber';
import { Layers, Raycaster, Vector2, type Group, type Mesh, type Object3D } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createActionExecutor,
  type GeometryPointerTarget,
  type GeometryPointerVerb,
  type UIBridgeRegistry,
} from '@qontinui/ui-bridge';
import { POSE_A, TenBoxes, WALL_OVER_PLOT_5_CENTRE } from '../fixtures/ten-boxes';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import type { SceneRuntime } from '../registry/scene-runtime';
import { invoke, mount, rectAt, type Mounted } from '../test-support/mount';
import {
  Box,
  Cam,
  CaptureRuntime,
  GroupEntity,
  Panel,
  ShaderBox,
  type MeshProps,
} from '../test-support/scene-parts';
import type { ScenePointerTarget } from './pointer-target';
import { classifyPoint, gridPoints, type MeasureContext } from './visibility';

vi.mock('./scene-graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./scene-graph')>();
  return { ...actual, castThrough: vi.fn(actual.castThrough) };
});

const { castThrough } = await import('./scene-graph');
const casts = vi.mocked(castThrough);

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
      nameOf: (o) => rt.nameOf(o, false),
      drawnElsewhere: (o) => rt.drawnElsewhere(o),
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

  it('takes a centre whose floored pixel alone a panel covers: the page is probed where a click is hit-tested, at the point', async () => {
    const c = await city();
    const panel = document.createElement('div');
    panel.id = 'info-panel';
    document.body.appendChild(panel);
    try {
      // The panel covers one point: the whole pixel up and left of plot-3's
      // centre. A dispatched click is not hit-tested, and a trusted one is
      // hit-tested at the fractional point, so neither reaches the panel.
      let pixel = { x: NaN, y: NaN };
      document.elementFromPoint = (x, y) => (x === pixel.x && y === pixel.y ? panel : c.canvas);
      const rect = canvasBounds(c, 'plot-3');
      const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      pixel = { x: Math.floor(centre.x), y: Math.floor(centre.y) };
      // The canvas sits at the origin, so client and canvas points agree.
      expect(pixel).not.toEqual(centre);
      const t = (await target(c.m, 'plot-3')).result as ScenePointerTarget;
      expect([t.sample, t.dom]).toEqual(['centre', 'clear']);
      expect(t.client).toEqual(centre);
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

function rig(children: ReactNode, host?: HTMLElement) {
  return (registry: UIBridgeRegistry) => (
    <>
      <Cam position={[0, 0, 6]} />
      <SceneBridge id="rig" registry={registry} host={host}>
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

  it('refuses a gpuDriven entity entity_unmeasured, though its CPU geometry is in plain view', async () => {
    mounted = await mount(rig(<ShaderBox />), RIG);
    const answer = await target(mounted, 'shader-moved', 'rig');
    expect([answer.success, answer.code]).toEqual([false, 'entity_unmeasured']);
    // The control: the same box undeclared is clickable at its centre.
    await mounted.renderer.unmount();
    mounted = await mount(rig(<ShaderBox gpuDriven={false} />), RIG);
    expect((await target(mounted, 'shader-moved', 'rig')).success).toBe(true);
  });

  it('refuses an entity that is not registered entity_not_found', async () => {
    const c = await city();
    const answer = await target(c.m, 'plot-404');
    expect([answer.success, answer.code]).toEqual([false, 'entity_not_found']);
  });
});

describe('pointerTargetFor — behind a gpuDriven entity', () => {
  // A declared entity's CPU geometry is not a surface (plan
  // 2026-12-10-ui-bridge-scene-gpu-driven-geometry-neither-occludes-nor-picks):
  // `behind`, a 2 x 2 x 2 box at z = -4, projects wholly inside the CPU place of
  // the box at the origin.
  it('T1: takes the centre of an entity behind a declared entity', async () => {
    mounted = await mount(
      rig(
        <>
          <ShaderBox />
          <Box id="behind" position={[0, 0, -4]} />
        </>
      ),
      RIG
    );
    const answer = await target(mounted, 'behind', 'rig');
    expect(answer.success).toBe(true);
    const t = answer.result as ScenePointerTarget;
    expect([t.sample, t.index, t.canvas]).toEqual(['centre', 0, { x: 400, y: 400 }]);
  });

  it('T1 control: refuses the same entity entity_occluded behind the box undeclared', async () => {
    mounted = await mount(
      rig(
        <>
          <ShaderBox gpuDriven={false} />
          <Box id="behind" position={[0, 0, -4]} />
        </>
      ),
      RIG
    );
    const answer = await target(mounted, 'behind', 'rig');
    expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
      false,
      'entity_occluded',
      'shader-moved',
    ]);
  });
});

describe('pointerTargetFor — see-through surfaces, by the visibility rule', () => {
  it('refuses an entity behind an unmarked transparent pane entity_occluded, naming the pane', async () => {
    mounted = await mount(
      rig(
        <>
          <Box id="behind-glass" />
          <mesh name="glass" position={[0, 0, 3]}>
            <boxGeometry args={[4, 4, 0.1]} />
            <meshBasicMaterial transparent opacity={0.3} />
          </mesh>
        </>
      ),
      RIG
    );
    const answer = await target(mounted, 'behind-glass', 'rig');
    expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
      false,
      'entity_occluded',
      'glass',
    ]);
  });

  it('takes the centre of an entity behind a pane marked userData.occludes = false', async () => {
    mounted = await mount(
      rig(
        <>
          <Box id="behind-glass" />
          <mesh name="glass" position={[0, 0, 3]} userData={{ occludes: false }}>
            <boxGeometry args={[4, 4, 0.1]} />
            <meshBasicMaterial transparent opacity={0.3} />
          </mesh>
        </>
      ),
      RIG
    );
    const answer = await target(mounted, 'behind-glass', 'rig');
    expect(answer.success).toBe(true);
    const t = answer.result as ScenePointerTarget;
    expect([t.sample, t.index]).toEqual(['centre', 0]);
  });

  it('moves the target off a centre whose floored pixel, where the recorder reads a click, lies behind an occluder edge', async () => {
    // The camera is 3 units from the occluder's plane (z = 3), and a fov of 90
    // over 800 px puts 400/3 px in a unit there, so the occluder's right edge,
    // at x = -0.00375, falls at canvas x 399.5. The entity's centre is at
    // canvas x 400, visible; with the canvas at client x 0.7 its client point
    // is 400.7. A browser that floors a dispatched click's clientX (Chromium
    // does) reports 400, and the recorder resolves the click there, at canvas
    // x 399.3, behind the occluder.
    const edge = -0.5 / (400 / 3);
    mounted = await mount(
      rig(
        <>
          <Box id="beside-edge" />
          <mesh name="edge-wall" position={[(-2 + edge) / 2, 0, 3]}>
            <boxGeometry args={[2 + edge, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
        </>
      ),
      {
        ...RIG,
        beforeReturn: (canvas) => (canvas.getBoundingClientRect = () => rectAt(0.7, 0.7, 800, 800)),
      }
    );
    const answer = await target(mounted, 'beside-edge', 'rig');
    expect(answer.success).toBe(true);
    const t = answer.result as ScenePointerTarget;
    expect(t.sample).toBe('grid');
    expect(t.canvas.x).toBeGreaterThan(400);
  });

  it('moves the target off a centre whose nearest whole canvas pixel, where R3F raycasts a click, lies behind an occluder edge', async () => {
    // At the entity's front face (z = 1), 5 units from the camera, a unit is
    // 80 px, so the entity at x = 0.0075 has its centre at canvas x 400.6,
    // visible. The occluder's left edge, 3 units from the camera at x =
    // 0.006, falls at canvas x 400.8. R3F raycasts at the click's offsetX,
    // which Chromium rounds to 401, behind the occluder; the floored clientX,
    // 400, with the canvas at the origin, is not.
    const edge = 0.8 / (400 / 3);
    mounted = await mount(
      rig(
        <>
          <Box id="beside-edge" position={[0.6 / 80, 0, 0]} />
          <mesh name="edge-wall" position={[edge + 1, 0, 3]}>
            <boxGeometry args={[2, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
        </>
      ),
      {
        ...RIG,
        beforeReturn: (canvas) => (canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800)),
      }
    );
    const answer = await target(mounted, 'beside-edge', 'rig');
    expect(answer.success).toBe(true);
    const t = answer.result as ScenePointerTarget;
    expect(t.sample).toBe('grid');
    expect(t.canvas.x).toBeLessThan(400);
  });

  it('names what covers a candidate at a later read when its first failing read misses', async () => {
    // The sliver of the next test, from canvas x 400.03 to 401.07, with a
    // wall 3 units from the camera whose left edge falls at canvas x 400.99,
    // past every candidate (the grid's last column is at 400.97). Each
    // candidate's floored read, x 400, misses the sliver; those at 400.5 or
    // more, the centre among them, round to 401, behind the wall. Nothing
    // else covers any candidate, so the refusal names the wall, not
    // entity_unclickable.
    const edge = 0.99 / (400 / 3);
    mounted = await mount(
      rig(
        <>
          <Box id="sliver" position={[0.55 / 80, 0, 0]} size={[1.04 / 80, 2, 2]} />
          <mesh name="edge-wall" position={[edge + 1, 0, 3]}>
            <boxGeometry args={[2, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
        </>
      ),
      {
        ...RIG,
        beforeReturn: (canvas) => (canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800)),
      }
    );
    const answer = await target(mounted, 'sliver', 'rig');
    expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
      false,
      'entity_occluded',
      'edge-wall',
    ]);
  });

  it("names a surface found past a candidate's first miss below the measurement's occluder", async () => {
    // The sliver and wall of the test above, and a plate 3 units from the
    // camera from canvas x 400.7 to 400.98, in front of the grid's two right
    // columns (400.76 and 400.97) and clear of the centre (400.55) and of the
    // wall. The centre misses at its floored read and the wall covers its
    // rounded one; the plate covers the right columns at their points, which
    // are among the measurement's samples, so the measurement names it. The
    // refusal names the plate, which a click at those points would meet.
    const unit = 400 / 3;
    const [left, right, edge] = [0.7 / unit, 0.98 / unit, 0.99 / unit];
    mounted = await mount(
      rig(
        <>
          <Box id="sliver" position={[0.55 / 80, 0, 0]} size={[1.04 / 80, 2, 2]} />
          <mesh name="plate" position={[(left + right) / 2, 0, 3]}>
            <boxGeometry args={[right - left, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
          <mesh name="edge-wall" position={[edge + 1, 0, 3]}>
            <boxGeometry args={[2, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
        </>
      ),
      {
        ...RIG,
        beforeReturn: (canvas) => (canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800)),
      }
    );
    const answer = await target(mounted, 'sliver', 'rig');
    expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
      false,
      'entity_occluded',
      'plate',
    ]);
  });

  it("names a blocker a candidate meets at a pixel a click is read at before a surface found past another's first miss", async () => {
    // A sliver from canvas x 399.8 to 401.1, with the canvas at client x 0.5,
    // so a candidate's floored read falls half a pixel left of its rounded
    // one. The grid's columns are at 399.93, 400.19, 400.45 (the centre),
    // 400.71 and 400.97. The three left ones read at 399.5, off the sliver,
    // then at 400, where a thin post covers it; the two right ones read at
    // 400.5, on it, then at 401, where a thin rail covers it. Neither covers a
    // grid point, so the measurement names nothing. The rail is met at a read
    // that showed the entity until then; the post only past a first miss.
    const unit = 400 / 3;
    const wall = (name: string, from: number, to: number) => (
      <mesh name={name} position={[(from + to) / 2 / unit, 0, 3]}>
        <boxGeometry args={[(to - from) / unit, 4, 0.01]} />
        <meshBasicMaterial />
      </mesh>
    );
    mounted = await mount(
      rig(
        <>
          <Box id="sliver" position={[0.45 / 80, 0, 0]} size={[1.3 / 80, 2, 2]} />
          {wall('post', -0.04, 0.1)}
          {wall('rail', 0.985, 1.05)}
        </>
      ),
      {
        ...RIG,
        beforeReturn: (canvas) => (canvas.getBoundingClientRect = () => rectAt(0.5, 0, 800, 800)),
      }
    );
    // The premise: the measurement names no occluder, so only a candidate's
    // own read can name the rail.
    const sliver = mounted.scene('rig').entities.find((e) => e.id === 'sliver');
    expect([sliver?.visibility, sliver?.occludedBy]).toEqual(['visible', undefined]);
    const answer = await target(mounted, 'sliver', 'rig');
    expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
      false,
      'entity_occluded',
      'rail',
    ]);
  });

  it('probes the page only at a point that shows the entity, never at one where it is not drawn', async () => {
    // Two boxes either side of a gap 80 px wide at the front face, from
    // canvas x 360 to 440, around the group's centre at 400. The centre
    // misses the entity; a panel over it in the page covers nothing of the
    // entity, so it is never asked about, and a grid point on a box is taken.
    let canvasEl: HTMLCanvasElement | null = null;
    const probed: [number, number][] = [];
    mounted = await mount(
      rig(
        <GroupEntity id="pair">
          <mesh position={[-1, 0, 0]}>
            <boxGeometry args={[1, 2, 2]} />
            <meshBasicMaterial />
          </mesh>
          <mesh position={[1, 0, 0]}>
            <boxGeometry args={[1, 2, 2]} />
            <meshBasicMaterial />
          </mesh>
        </GroupEntity>
      ),
      {
        ...RIG,
        beforeReturn: (canvas) => {
          canvasEl = canvas;
          canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800);
        },
      }
    );
    const panel = document.createElement('div');
    document.elementFromPoint = (x, y) => {
      probed.push([x, y]);
      return Math.abs(x - 400) < 1 && Math.abs(y - 400) < 1 ? panel : canvasEl;
    };
    const answer = await target(mounted, 'pair', 'rig');
    expect(answer.success).toBe(true);
    const t = answer.result as ScenePointerTarget;
    expect([t.sample, t.dom]).toEqual(['grid', 'clear']);
    expect(probed.length).toBeGreaterThan(0);
    expect(probed.filter(([x, y]) => Math.abs(x - 400) < 1 && Math.abs(y - 400) < 1)).toEqual([]);
  });

  it('refuses entity_unclickable, not entity_occluded, an entity nothing covers whose every candidate a click is read beside', async () => {
    // A box 1.04 px wide at its front face, from canvas x 400.03 to 401.07,
    // with nothing in front of it. Every grid column lies before 401, so the
    // recorder would read a click at any candidate at x 400, just left of the
    // box: each candidate misses there, none is covered. The page answers
    // the probe at every candidate: nothing but the canvas there.
    let canvasEl: HTMLCanvasElement | null = null;
    mounted = await mount(
      rig(<Box id="sliver" position={[0.55 / 80, 0, 0]} size={[1.04 / 80, 2, 2]} />),
      {
        ...RIG,
        beforeReturn: (canvas) => {
          canvasEl = canvas;
          canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800);
        },
      }
    );
    document.elementFromPoint = () => canvasEl;
    const answer = await target(mounted, 'sliver', 'rig');
    const context = answer.failureDetails?.context;
    expect([answer.success, answer.code, context?.by, context?.dom]).toEqual([
      false,
      'entity_unclickable',
      undefined,
      undefined,
    ]);
  });

  it('marks entity_unclickable dom: not-measured when the page could not be probed at the candidates', async () => {
    // The sliver again, with a page that answers no probe.
    mounted = await mount(
      rig(<Box id="sliver" position={[0.55 / 80, 0, 0]} size={[1.04 / 80, 2, 2]} />),
      {
        ...RIG,
        beforeReturn: (canvas) => (canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800)),
      }
    );
    document.elementFromPoint = () => null;
    const answer = await target(mounted, 'sliver', 'rig');
    const context = answer.failureDetails?.context;
    expect([answer.success, answer.code, context?.dom]).toEqual([
      false,
      'entity_unclickable',
      'not-measured',
    ]);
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

/** A handler that does nothing: only its presence on `__r3f.handlers` counts. */
const noop = () => {};

/** A layer mask holding layer `n` alone, for an R3F `layers` prop. */
function layer(n: number): Layers {
  const layers = new Layers();
  layers.set(n);
  return layers;
}

/** Sets the default camera's layers (`edit` is handed `camera.layers`). */
function CameraLayers({ edit }: { edit: (layers: Layers) => void }) {
  const camera = useThree((s) => s.camera);
  useLayoutEffect(() => {
    edit(camera.layers);
  }, [camera, edit]);
  return null;
}

/** A see-through pane 3 units from the camera, in front of `behind`, with R3F props of its own. */
function Pane({
  name,
  occludes = false,
  ...props
}: { name: string; occludes?: boolean } & MeshProps) {
  return (
    <mesh
      name={name}
      position={[0, 0, 3]}
      userData={occludes ? {} : { occludes: false }}
      {...props}
    >
      <boxGeometry args={[4, 4, 0.1]} />
      <meshBasicMaterial transparent opacity={0.3} />
    </mesh>
  );
}

interface Rigged {
  m: Mounted;
  runtime: SceneRuntime;
  canvas: HTMLCanvasElement;
}

/** The bespoke rig over `children`, with its runtime and canvas (no layout: the page is not probed). */
async function rigged(children: ReactNode, host?: HTMLElement): Promise<Rigged> {
  const runtime: { current: SceneRuntime | null } = { current: null };
  let canvas: HTMLCanvasElement | null = null;
  mounted = await mount(
    rig(
      <>
        {children}
        <CaptureRuntime into={runtime} />
      </>,
      host
    ),
    { ...RIG, beforeReturn: (c) => void (canvas = c) }
  );
  const rt = runtime.current as SceneRuntime | null;
  if (!rt || !canvas) throw new Error('the rig did not mount');
  return { m: mounted, runtime: rt, canvas };
}

/** What entity `id`'s pointer reader answers for `verb`: the door core dispatches a verb through. */
function aim(r: Rigged, verb: GeometryPointerVerb = 'click', id = 'behind'): GeometryPointerTarget {
  return r.runtime.pointerTarget(id, verb);
}

/** The reader's answer, reduced to what these cases compare: the point's sample, or the refusal. */
function outcome(answer: GeometryPointerTarget) {
  if (answer.ok) {
    const detail = answer.detail as { sample?: string; index?: number };
    return { ok: true, sample: detail.sample, index: detail.index };
  }
  return { ok: false, code: answer.code, by: answer.fields?.by, through: answer.fields?.through };
}

const CENTRE = { ok: true, sample: 'centre', index: 0 };

/** A registered 2 x 2 x 2 box, written out here rather than taken from the scene parts. */
function PlainEntity({ id, position }: { id: string; position: [number, number, number] }) {
  const ref = useSceneEntity<Mesh>({ id, kind: 'box', label: `Box ${id}` });
  return (
    <mesh ref={ref} position={position}>
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/** `behind`: a 2 x 2 x 2 box at z = -4, from canvas x 355.6 to 444.4 (front face 9 units away). */
const BEHIND = <Box id="behind" position={[0, 0, -4]} />;

describe('pointerTargetFor — R3F would deliver the click elsewhere first', () => {
  // R3F 9 raycasts every object carrying pointer handlers (and its subtree)
  // with no surface filter, sorts the hits by distance, and calls each hit's
  // handler-bearing chain in turn: a handler on anything the visibility rule
  // passes through (gpuDriven geometry, a pane marked occludes: false, an
  // invisible mesh) runs before the entity behind sees the event, and may
  // stop it (plan
  // 2026-12-11-ui-bridge-scene-pointer-verb-skips-points-r3f-delivers-elsewhere-first).

  it('pin: the test renderer fills __r3f.handlers and eventCount from handler props, and leaves a mesh with none empty', async () => {
    const objects: { with?: Object3D | null; without?: Object3D | null } = {};
    mounted = await mount(
      rig(
        <>
          <mesh ref={(o) => void (objects.with = o)} onClick={noop}>
            <boxGeometry />
            <meshBasicMaterial />
          </mesh>
          <mesh ref={(o) => void (objects.without = o)}>
            <boxGeometry />
            <meshBasicMaterial />
          </mesh>
        </>
      ),
      RIG
    );
    type R3fInstance = { __r3f?: { handlers: Record<string, unknown>; eventCount: number } };
    const withR3f = (objects.with as R3fInstance | null | undefined)?.__r3f;
    const withoutR3f = (objects.without as R3fInstance | null | undefined)?.__r3f;
    expect(typeof withR3f?.handlers.onClick).toBe('function');
    expect(withR3f?.eventCount).toBe(1);
    expect(withoutR3f?.handlers).toEqual({});
    expect(withoutR3f?.eventCount).toBe(0);
  });

  it('1: refuses entity_intercepted an entity a declared box carrying onClick covers, naming it by and through', async () => {
    const r = await rigged(
      <>
        <ShaderBox meshProps={{ onClick: noop }} />
        {BEHIND}
      </>
    );
    expect(aim(r)).toEqual({
      ok: false,
      code: 'entity_intercepted',
      message: expect.any(String),
      fields: {
        entityId: 'behind',
        visibility: 'visible',
        by: 'shader-moved',
        through: 'shader-moved',
      },
    });
  });

  it('2: moves the target off the half a declared box carrying onClick covers, onto the first clear grid point', async () => {
    // The box's left face, 3 to 5 units from the camera at x = -0.015, falls
    // at canvas x 398 to 398.8: over the centre (400) and the grid's three
    // right columns, clear of its two left ones (364.4 and 382.2).
    const r = await rigged(
      <>
        <ShaderBox position={[0.985, 0, 2]} meshProps={{ onClick: noop }} />
        {BEHIND}
      </>
    );
    const answer = aim(r);
    expect(outcome(answer)).toMatchObject({ ok: true, sample: 'grid' });
    expect(answer.ok && answer.x).toBeLessThan(398);
  });

  it('3: refuses an entity behind a declared box whose undeclared ancestor carries onPointerDown, naming the ancestor', async () => {
    const r = await rigged(
      <>
        <group name="selector" onPointerDown={noop}>
          <ShaderBox />
        </group>
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'selector',
      through: 'shader-moved',
    });
  });

  it('4: refuses an entity behind an undeclared child mesh carrying onClick inside a declared group', async () => {
    const r = await rigged(
      <>
        <GroupEntity id="crowd" gpuDriven>
          <mesh name="crowd-body" onClick={noop}>
            <boxGeometry args={[2, 2, 2]} />
            <meshBasicMaterial />
          </mesh>
        </GroupEntity>
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'crowd',
      through: 'crowd',
    });
  });

  it('5: refuses an entity behind a declared box when a root group around both carries onClick, naming the root group', async () => {
    // R3F calls the shared ancestor first with e.object the declared box.
    const r = await rigged(
      <group name="world" onClick={noop}>
        <ShaderBox />
        {BEHIND}
      </group>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'world',
      through: 'shader-moved',
    });
  });

  it('6: refuses an entity behind a pane marked occludes: false that carries onClick, naming the pane', async () => {
    const r = await rigged(
      <>
        <Pane name="glass" onClick={noop} />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'glass',
      through: 'glass',
    });
  });

  it('7: refuses an entity behind an invisible mesh that carries onClick', async () => {
    const r = await rigged(
      <>
        <mesh name="hit-area" position={[0, 0, 3]} visible={false} onClick={noop}>
          <boxGeometry args={[4, 4, 0.1]} />
          <meshBasicMaterial />
        </mesh>
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'hit-area',
      through: 'hit-area',
    });
  });

  it('8 control: with no handler anywhere, takes the centre behind a declared box', async () => {
    const r = await rigged(
      <>
        <ShaderBox />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it('9 control: takes the centre when the declared box carrying onClick is behind the entity', async () => {
    const r = await rigged(
      <>
        <ShaderBox position={[0, 0, -8]} meshProps={{ onClick: noop }} />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it("10 control: takes the centre in front of which the entity's own invisible hit-area carries onClick", async () => {
    const r = await rigged(
      <GroupEntity id="behind" position={[0, 0, -4]}>
        <mesh>
          <boxGeometry args={[2, 2, 2]} />
          <meshBasicMaterial />
        </mesh>
        <mesh name="own-hit-area" position={[0, 0, 3]} visible={false} onClick={noop}>
          <boxGeometry args={[4, 4, 0.1]} />
          <meshBasicMaterial />
        </mesh>
      </GroupEntity>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it('11 control: takes the centre behind a declared box carrying onClick that opts out of the raycast', async () => {
    const r = await rigged(
      <>
        <ShaderBox meshProps={{ onClick: noop, raycast: () => null }} />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it('12: refuses entity_occluded, not entity_intercepted, an entity covered at some candidates and intercepted at the rest', async () => {
    // An opaque panel covers the grid's two left columns (to canvas x 395);
    // the declared box of case 2, carrying onClick, the centre and the rest.
    const r = await rigged(
      <>
        <Panel name="left-panel" position={[-1.525, 0, 2]} size={[2.95, 4, 0.1]} />
        <ShaderBox position={[0.985, 0, 2]} meshProps={{ onClick: noop }} />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_occluded',
      by: 'left-panel',
      through: undefined,
    });
  });

  it('13: an executor click refused entity_intercepted dispatches nothing on the canvas', async () => {
    const r = await rigged(
      <>
        <ShaderBox meshProps={{ onClick: noop }} />
        {BEHIND}
      </>
    );
    const events: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      r.canvas.addEventListener(type, () => events.push(type));
    }
    const res = await createActionExecutor(r.m.registry).executeAction('scene:rig:behind', {
      action: 'click',
    });
    expect([res.success, res.code]).toEqual([false, 'entity_intercepted']);
    expect(events).toEqual([]);
  });

  it('13b: an executor click behind an invisible mesh carrying onClick is refused and dispatches nothing', async () => {
    // The arming case: it enters through core's executor alone, over parts
    // written out here, so it names no scene part this change touches.
    const r = await rigged(
      <>
        <mesh name="hit-area" position={[0, 0, 3]} visible={false} onClick={noop}>
          <boxGeometry args={[4, 4, 0.1]} />
          <meshBasicMaterial />
        </mesh>
        <PlainEntity id="behind" position={[0, 0, -4]} />
      </>
    );
    const events: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      r.canvas.addEventListener(type, () => events.push(type));
    }
    const res = await createActionExecutor(r.m.registry).executeAction('scene:rig:behind', {
      action: 'click',
    });
    expect([res.success, res.code]).toEqual([false, 'entity_intercepted']);
    expect(events).toEqual([]);
  });

  it('14: the pointerTarget read action answers the same refusal', async () => {
    const r = await rigged(
      <>
        <ShaderBox meshProps={{ onClick: noop }} />
        {BEHIND}
      </>
    );
    const answer = await target(r.m, 'behind', 'rig');
    const context = answer.failureDetails?.context;
    expect([answer.success, answer.code, context?.by, context?.through]).toEqual([
      false,
      'entity_intercepted',
      'shader-moved',
      'shader-moved',
    ]);
  });

  it('15 control: a click takes the centre behind a pane whose only handler is onPointerMissed', async () => {
    const r = await rigged(
      <>
        <Pane name="glass" onPointerMissed={noop} />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it('16: behind a pane whose only handler is onPointerOver, a click takes the centre and a hover is refused', async () => {
    const r = await rigged(
      <>
        <Pane name="glass" onPointerOver={noop} />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r, 'click'))).toEqual(CENTRE);
    expect(outcome(aim(r, 'hover'))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'glass',
      through: 'glass',
    });
  });

  it('17 control: a hover takes the centre behind a pane whose only handler is onClick', async () => {
    const r = await rigged(
      <>
        <Pane name="glass" onClick={noop} />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r, 'hover'))).toEqual(CENTRE);
  });

  it("18 control: takes the centre of a group carrying onClick around a nested declared entity in front of the group's own surface", async () => {
    // R3F's first call is the group's own handler, with e.object the nested box.
    const r = await rigged(
      <GroupEntity id="behind" groupProps={{ onClick: noop }}>
        <mesh position={[0, 0, -4]}>
          <boxGeometry args={[2, 2, 2]} />
          <meshBasicMaterial />
        </mesh>
        <ShaderBox />
      </GroupEntity>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it("19 control: takes the centre when the entity's own invisible hit-area carrying onClick is in front of a pane carrying onClick", async () => {
    // From the camera: the own hit-area (7 units), the pane (8), the own surface (9).
    const r = await rigged(
      <>
        <GroupEntity id="behind" position={[0, 0, -4]}>
          <mesh>
            <boxGeometry args={[2, 2, 2]} />
            <meshBasicMaterial />
          </mesh>
          <mesh name="own-hit-area" position={[0, 0, 3]} visible={false} onClick={noop}>
            <boxGeometry args={[4, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
        </GroupEntity>
        <Pane name="glass" position={[0, 0, -2]} onClick={noop} />
      </>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it("20 control: takes the centre behind a pane carrying onClick on layer 1 alone, which the camera renders and R3F's raycaster does not read", async () => {
    const r = await rigged(
      <>
        <CameraLayers edit={(layers) => layers.enable(1)} />
        <Pane name="glass" layers={layer(1)} onClick={noop} />
        {BEHIND}
      </>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it('21: refuses an entity on layer 1 behind a pane carrying onClick on layer 0, which the camera does not render and R3F raycasts', async () => {
    const r = await rigged(
      <>
        <CameraLayers edit={(layers) => layers.set(1)} />
        <Pane name="pane" occludes onClick={noop} />
        <Box id="behind" position={[0, 0, -4]} meshProps={{ layers: layer(1) }} />
      </>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'pane',
      through: 'pane',
    });
  });

  it("22 control: takes the centre when the entity's own handler-less invisible hit-box is in front of its surface, under a root group carrying onClick", async () => {
    // R3F's first call is the root group's either way, with e.object the
    // entity's own hit-box here and its own surface without it.
    const r = await rigged(
      <group name="world" onClick={noop}>
        <GroupEntity id="behind" position={[0, 0, -4]}>
          <mesh>
            <boxGeometry args={[2, 2, 2]} />
            <meshBasicMaterial />
          </mesh>
          <mesh name="own-hit-box" position={[0, 0, 3]} visible={false}>
            <boxGeometry args={[4, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
        </GroupEntity>
      </group>
    );
    expect(outcome(aim(r))).toEqual(CENTRE);
  });

  it('23: refuses an entity whose nested declared child carrying onClick stands in front of its surface, naming the child', async () => {
    // The child is drawn elsewhere: not the entity's surface, and its handler
    // is not the entity's own.
    const r = await rigged(
      <GroupEntity id="behind">
        <mesh position={[0, 0, -4]}>
          <boxGeometry args={[2, 2, 2]} />
          <meshBasicMaterial />
        </mesh>
        <ShaderBox meshProps={{ onClick: noop }} />
      </GroupEntity>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'shader-moved',
      through: 'shader-moved',
    });
  });

  it('24: refuses an entity level with an unregistered copy of it carrying onClick, which R3F may call first', async () => {
    // A see-through shell with the entity's own geometry and place, after it
    // in the scene: every ray meets the two at one distance, and R3F's
    // distance sort leaves their order to its own bookkeeping.
    const three: { current: RootState | null } = { current: null };
    const r = await rigged(
      <>
        <CaptureThree into={three} />
        {BEHIND}
        <mesh name="shell" position={[0, 0, -4]} userData={{ occludes: false }} onClick={noop}>
          <boxGeometry args={[2, 2, 2]} />
          <meshBasicMaterial transparent opacity={0.3} />
        </mesh>
      </>
    );
    // The premise: at the centre the two are met at exactly one distance.
    const state = three.current;
    if (!state) throw new Error('no R3F state');
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(0, 0), state.camera);
    const hits = ray.intersectObject(state.scene, true);
    const first = (name: string) => hits.find((h) => h.object.name === name)?.distance;
    expect(first('shell')).toBeDefined();
    expect(first('shell')).toBe(first(''));
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'shell',
      through: 'shell',
    });
  });

  it('25: refuses an entity whose own handler-less invisible hit-box is nearest, in front of a pane carrying onClick, naming the pane', async () => {
    // From the camera: the own hit-box (7 units), the pane (8), the own
    // surface (9). R3F calls nothing for the hit-box, whose chain carries no
    // handler, and calls the pane's onClick first.
    const r = await rigged(
      <>
        <GroupEntity id="behind" position={[0, 0, -4]}>
          <mesh>
            <boxGeometry args={[2, 2, 2]} />
            <meshBasicMaterial />
          </mesh>
          <mesh name="own-hit-box" position={[0, 0, 3]} visible={false}>
            <boxGeometry args={[4, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
        </GroupEntity>
        <Pane name="glass" position={[0, 0, -2]} onClick={noop} />
      </>
    );
    expect(outcome(aim(r))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'glass',
      through: 'glass',
    });
  });

  it("the read action's verb names whose handlers count; with none, any verb's do; an unknown verb is refused", async () => {
    const r = await rigged(
      <>
        <Pane name="glass" onPointerOver={noop} />
        {BEHIND}
      </>
    );
    const read = (params: Record<string, unknown>) =>
      invoke(r.m, 'scene:rig', 'pointerTarget', { entityId: 'behind', ...params });
    expect((await read({ verb: 'click' })).success).toBe(true);
    const hover = await read({ verb: 'hover' });
    const verbless = await read({});
    const unknown = await read({ verb: 'tap' });
    expect([hover.success, hover.code, verbless.success, verbless.code]).toEqual([
      false,
      'entity_intercepted',
      false,
      'entity_intercepted',
    ]);
    expect([unknown.success, unknown.code]).toEqual([false, 'invalid_params']);
  });
});

describe('pointerTargetFor — the R3F check reuses the visibility rule’s own hit', () => {
  /**
   * The camera-layer casts a pointer read makes, counted on `castThrough`, and
   * R3F's casts (a default raycaster: `far` Infinity), counted on
   * `Raycaster.prototype.intersectObject`.
   */
  function countCasts(read: () => void): { camera: number; r3f: number } {
    const counts = { camera: 0, r3f: 0 };
    const original = Raycaster.prototype.intersectObject;
    const spy = vi.spyOn(Raycaster.prototype, 'intersectObject').mockImplementation(function (
      this: Raycaster,
      ...args
    ) {
      if (this.far === Infinity) counts.r3f++;
      return original.apply(this, args);
    });
    casts.mockClear();
    try {
      read();
    } finally {
      spy.mockRestore();
    }
    counts.camera = casts.mock.calls.length;
    return counts;
  }

  it('casts no camera-layer ray more for a scene with an R3F handler than for the same scene without one (follow-up 9f3aabc0)', async () => {
    // The same geometry twice: a declared box behind the entity, once bare and
    // once carrying onClick. The handler adds R3F's cast at each read, and
    // must add no second camera-layer cast for the entity's own hit there,
    // which classifyPoint has already found at that read.
    const bare = await rigged(
      <>
        <ShaderBox position={[0, 0, -8]} />
        {BEHIND}
      </>
    );
    const without = countCasts(() => expect(outcome(aim(bare))).toEqual(CENTRE));
    await mounted?.renderer.unmount();
    mounted = null;
    const handled = await rigged(
      <>
        <ShaderBox position={[0, 0, -8]} meshProps={{ onClick: noop }} />
        {BEHIND}
      </>
    );
    const withHandler = countCasts(() => expect(outcome(aim(handled))).toEqual(CENTRE));
    expect(without.r3f).toBe(0);
    expect(withHandler.r3f).toBeGreaterThan(0);
    expect(without.camera).toBeGreaterThan(0);
    expect(withHandler.camera).toBe(without.camera);
  });
});

describe('pointerTargetFor — a redacting host names no unregistered blocker', () => {
  /** A host inside a `data-bridge-redact` boundary, or one outside every boundary. */
  function host(redact: boolean): HTMLElement {
    const el = document.createElement('div');
    if (redact) el.setAttribute('data-bridge-redact', 'true');
    return el;
  }

  /** An opaque, undeclared mesh in front of `behind`, named from an asset. */
  const PANEL = (
    <mesh name="Secret Panel" position={[0, 0, 3]}>
      <boxGeometry args={[4, 4, 0.1]} />
      <meshBasicMaterial />
    </mesh>
  );

  it('refuses entity_occluded behind an unregistered mesh naming it [REDACTED], in the detail and the message', async () => {
    const answer = aim(
      await rigged(
        <>
          {PANEL}
          {BEHIND}
        </>,
        host(true)
      )
    );
    expect(outcome(answer)).toEqual({
      ok: false,
      code: 'entity_occluded',
      by: '[REDACTED]',
      through: undefined,
    });
    expect(JSON.stringify(answer)).not.toMatch(/secret/i);
  });

  it('control: outside a boundary the same refusal names the mesh', async () => {
    expect(
      outcome(
        aim(
          await rigged(
            <>
              {PANEL}
              {BEHIND}
            </>,
            host(false)
          )
        )
      )
    ).toEqual({
      ok: false,
      code: 'entity_occluded',
      by: 'Secret Panel',
      through: undefined,
    });
  });

  it('refuses entity_intercepted behind an unregistered pane carrying onClick naming it [REDACTED] by and through', async () => {
    const answer = aim(
      await rigged(
        <>
          <Pane name="Secret Handler" onClick={noop} />
          {BEHIND}
        </>,
        host(true)
      )
    );
    expect(outcome(answer)).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: '[REDACTED]',
      through: '[REDACTED]',
    });
    expect(JSON.stringify(answer)).not.toMatch(/secret/i);
  });

  it('control: outside a boundary the intercepting pane is named by and through', async () => {
    const answer = aim(
      await rigged(
        <>
          <Pane name="Secret Handler" onClick={noop} />
          {BEHIND}
        </>,
        host(false)
      )
    );
    expect(outcome(answer)).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'Secret Handler',
      through: 'Secret Handler',
    });
  });

  it('names the receiver and the object hit apart: a group carrying onClick around an unhandled pane', async () => {
    // R3F calls the group's handler for a hit on the pane inside it, so `by`
    // names the group and `through` the pane; both are unregistered.
    const scene = (
      <>
        <group name="Secret Group" onClick={noop}>
          <Pane name="Secret Mesh" />
        </group>
        {BEHIND}
      </>
    );
    const hidden = aim(await rigged(scene, host(true)));
    expect(outcome(hidden)).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: '[REDACTED]',
      through: '[REDACTED]',
    });
    expect(JSON.stringify(hidden)).not.toMatch(/secret/i);
    await mounted?.renderer.unmount();
    mounted = null;
    // The control, outside a boundary: the two names differ, so a mix-up of
    // receiver and hit fails here.
    expect(outcome(aim(await rigged(scene, host(false))))).toEqual({
      ok: false,
      code: 'entity_intercepted',
      by: 'Secret Group',
      through: 'Secret Mesh',
    });
  });

  it('still names a registered occluder by its entity id: plot-7 is covered by occluder-wall', async () => {
    const c = await city(undefined, { layout: false, host: host(true) });
    const row = c.m.scene().entities.find((e) => e.id === 'plot-7');
    expect([row?.visibility, row?.occludedBy]).toEqual(['occluded', 'occluder-wall']);
    const answer = await target(c.m, 'plot-7');
    expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
      false,
      'entity_occluded',
      'occluder-wall',
    ]);
  });
});
