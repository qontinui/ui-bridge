/**
 * Visibility (22): three-state visibility from raycasts, the centroid
 * fallback, `unmeasured`, occluder naming, see-through marking, and the
 * element rows' mapping.
 *
 * The bespoke rig: an 800 x 800 canvas, a perspective camera at z = 6 with a
 * 90-degree fov looking at the origin (80 CSS px per world unit at depth 5).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { POSE_A, POSE_B, TenBoxes } from '../fixtures/ten-boxes';
import { SceneBridge } from '../react/SceneBridge';
import type { SceneRuntime } from '../registry/scene-runtime';
import { byVisibility, mount, rectAt, type Mounted } from '../test-support/mount';
import {
  AwayPlane,
  Box,
  Cam,
  CaptureRuntime,
  DiagonalBars,
  GroupEntity,
  Panel,
} from '../test-support/scene-parts';
import type { ReactNode } from 'react';
import type { Mesh } from 'three';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { useSceneEntity } from '../react/useSceneEntity';

const RIG = { width: 800, height: 800 };
let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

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

function entity(m: Mounted, sceneId: string, id: string) {
  const found = m.scene(sceneId).entities.find((e) => e.id === id);
  if (!found) throw new Error(`no entity ${id}`);
  return found;
}

function rowState(m: Mounted, elementId: string) {
  const row = m.registry.getElement(elementId);
  if (!row) throw new Error(`no row ${elementId}`);
  return row.getState();
}

describe('visibility', () => {
  it('pose A: plot-0 to plot-6 visible, with no occluder (the ground behind them is none)', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const entry = mounted.scene();
    expect(byVisibility(entry).visible).toEqual([
      'occluder-wall',
      'plot-0',
      'plot-1',
      'plot-2',
      'plot-3',
      'plot-4',
      'plot-5',
      'plot-6',
    ]);
    const occluders = entry.entities
      .filter((e) => e.visibility === 'visible')
      .map((e) => e.occludedBy ?? null);
    expect(occluders).toEqual([null, null, null, null, null, null, null, null]);
  });

  it('pose A: plot-7 is occluded by occluder-wall at 100%', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const e = entity(mounted, 'city', 'plot-7');
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['occluded', 'occluder-wall', 100]);
    const state = rowState(mounted, 'scene:city:plot-7');
    expect([
      state.visible,
      state.inViewport,
      state.visibilityReason,
      state.occludedBy,
      state.occludedPct,
      // jsdom gives the canvas no layout, so the browser viewport is not
      // measured and inViewport is not claimed.
    ]).toEqual([false, false, 'occluded', 'occluder-wall', 100]);
  });

  it('pose A: plot-8 and plot-9 are offscreen, with inViewport false', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    expect(byVisibility(mounted.scene()).offscreen).toEqual(['plot-8', 'plot-9']);
    for (const id of ['scene:city:plot-8', 'scene:city:plot-9']) {
      const state = rowState(mounted, id);
      expect([state.visible, state.inViewport, state.visibilityReason]).toEqual([
        false,
        false,
        'off-screen',
      ]);
    }
  });

  it('reads a half-covered entity visible, with occludedPct strictly between 0 and 100', async () => {
    // The panel's right edge (x = -0.1 at depth 3) covers the grid's two
    // left columns: 10 of 25 points.
    mounted = await mount(
      rig(
        <>
          <Box id="target" />
          <Panel name="half-panel" position={[-1.1, 0, 3]} size={[2, 4, 0.1]} />
        </>
      ),
      RIG
    );
    const e = entity(mounted, 'rig', 'target');
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['visible', 'half-panel', 40]);
    const state = rowState(mounted, 'scene:rig:target');
    expect([state.visible, state.visibilityReason, state.occludedBy, state.occludedPct]).toEqual([
      true,
      undefined,
      'half-panel',
      40,
    ]);
  });

  it('pose B: plot-7 is visible', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_B} />);
    const entry = mounted.scene();
    expect(byVisibility(entry)).toEqual({
      visible: ['occluder-wall', 'plot-4', 'plot-5', 'plot-6', 'plot-7', 'plot-8', 'plot-9'],
      offscreen: ['plot-0', 'plot-1', 'plot-2', 'plot-3'],
    });
    expect(entity(mounted, 'city', 'plot-7').occludedBy).toBe(undefined);
  });

  it('names an unregistered occluder by its three.js name', async () => {
    mounted = await mount(
      rig(
        <>
          <Box id="target" />
          <Panel name="billboard" position={[0, 0, 3]} size={[4, 4, 0.1]} />
        </>
      ),
      RIG
    );
    const e = entity(mounted, 'rig', 'target');
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['occluded', 'billboard', 100]);
  });

  it('names the hidden occluders of a redacting host [REDACTED] together, so two that each cover fewer points than a registered one outweigh it', async () => {
    // The grid's middle column (5 of 25 points) behind the registered
    // `screen`; the top three points of its left and of its right column
    // behind the unregistered `Secret A` and `Secret B`, 3 each.
    const SCREEN = <Box id="screen" position={[0, 0, 3]} size={[0.2, 2, 0.1]} />;
    const A = <Panel name="Secret A" position={[-0.53, 0.29, 3]} size={[0.34, 0.82, 0.1]} />;
    const B = <Panel name="Secret B" position={[0.53, 0.29, 3]} size={[0.34, 0.82, 0.1]} />;
    const scene = (redact: boolean, blockers: ReactNode = [SCREEN, A, B]) => {
      const host = document.createElement('div');
      if (redact) host.setAttribute('data-bridge-redact', 'true');
      return rig(
        <>
          <Box id="target" />
          {blockers}
        </>,
        host
      );
    };
    // The construction, one blocker at a time: `screen` covers 5 of the 25
    // grid points (20%), each hidden mesh 3 (12%), so each hidden one alone
    // covers fewer than `screen` and the two together cover more.
    const alone = async (blocker: ReactNode) => {
      mounted = await mount(scene(false, blocker), RIG);
      const pct = entity(mounted, 'rig', 'target').occludedPct;
      await mounted.renderer.unmount();
      mounted = null;
      return pct;
    };
    expect([await alone(SCREEN), await alone(A), await alone(B)]).toEqual([20, 12, 12]);
    mounted = await mount(scene(true), RIG);
    const hidden = entity(mounted, 'rig', 'target');
    await mounted.renderer.unmount();
    // The control, which fails if the hidden occluders keep their own names
    // inside the boundary: outside it each is counted apart, and `screen` wins.
    mounted = await mount(scene(false), RIG);
    const open = entity(mounted, 'rig', 'target');
    expect([hidden.visibility, hidden.occludedBy, hidden.occludedPct]).toEqual([
      'visible',
      '[REDACTED]',
      44,
    ]);
    expect([open.visibility, open.occludedBy, open.occludedPct]).toEqual(['visible', 'screen', 44]);
  });

  it('names a nameless unregistered occluder [REDACTED] inside a redacting host, not by its type', async () => {
    const host = document.createElement('div');
    host.setAttribute('data-bridge-redact', 'true');
    mounted = await mount(
      rig(
        <>
          <Box id="target" />
          <Panel name="" position={[0, 0, 3]} size={[4, 4, 0.1]} />
        </>,
        host
      ),
      RIG
    );
    expect(entity(mounted, 'rig', 'target').occludedBy).toBe('[REDACTED]');
  });

  it('re-reads a host that turns redacting within one tick: no row is served from a reading taken before', async () => {
    const host = document.createElement('div');
    const runtime: { current: SceneRuntime | null } = { current: null };
    mounted = await mount(
      rig(
        <>
          <Box id="target" />
          <Panel name="Secret Panel" position={[0, 0, 3]} size={[4, 4, 0.1]} />
          <CaptureRuntime into={runtime} />
        </>,
        host
      ),
      RIG
    );
    const rt = runtime.current as SceneRuntime;
    const row = (e: ReturnType<SceneRuntime['entry']>) => {
      const r = e.entities.find((x) => x.id === 'target');
      return [r?.kind, r?.label, r?.occludedBy];
    };
    const HIDDEN = ['[REDACTED]', '[REDACTED]', '[REDACTED]'];
    // All in one synchronous tick. A reading taken in the clear opens the
    // measurement set; the host then turns redacting, and the entry is read.
    expect(rt.measure('target')?.occludedBy).toBe('Secret Panel');
    host.setAttribute('data-bridge-redact', 'true');
    expect(row(rt.entry())).toEqual(HIDDEN);
    // An entry built in the clear, then the digest's read after the host
    // turns redacting again.
    host.removeAttribute('data-bridge-redact');
    expect(row(rt.entry())).toEqual(['box', 'Box target', 'Secret Panel']);
    host.setAttribute('data-bridge-redact', 'true');
    expect(row(rt.batchEntry())).toEqual(HIDDEN);
    // A caller that passes no verdict gets the host's own, in both directions.
    const panel = mounted.renderer.scene.instance.getObjectByName('Secret Panel');
    expect(panel && rt.nameOf(panel)).toBe('[REDACTED]');
    host.removeAttribute('data-bridge-redact');
    expect(panel && rt.nameOf(panel)).toBe('Secret Panel');
  });

  it("names an unregistered occluder whose name is '' by its type", async () => {
    mounted = await mount(
      rig(
        <>
          <Box id="target" />
          <Panel name="" position={[0, 0, 3]} size={[4, 4, 0.1]} />
        </>
      ),
      RIG
    );
    expect(entity(mounted, 'rig', 'target').occludedBy).toBe('Mesh');
  });

  it('reads a sub-pixel entity no-layout', async () => {
    mounted = await mount(rig(<Box id="speck" size={[0.001, 0.001, 0.001]} />), RIG);
    expect(entity(mounted, 'rig', 'speck').visibility).toBe('sub-pixel');
    const state = rowState(mounted, 'scene:rig:speck');
    expect([state.visible, state.visibilityReason]).toEqual([false, 'no-layout']);
  });

  it('reads a three.js-hidden entity hidden', async () => {
    mounted = await mount(rig(<Box id="ghost" visible={false} />), RIG);
    const e = entity(mounted, 'rig', 'ghost');
    expect([e.visibility, e.projectedBounds]).toEqual(['hidden', null]);
    const state = rowState(mounted, 'scene:rig:ghost');
    expect([state.visible, state.visibilityReason]).toEqual([false, 'hidden']);
  });

  it('measures a thin diagonal entity no grid ray meets through its triangle centroids', async () => {
    // Two parallel bars along the (1, 1) diagonal, 0.57 units either side of
    // it: the bounding box is centred between them, so no grid point lies on
    // a bar.
    const runtime: { current: SceneRuntime | null } = { current: null };
    mounted = await mount(
      rig(
        <>
          <CaptureRuntime into={runtime} />
          <DiagonalBars />
        </>
      ),
      RIG
    );
    expect(entity(mounted, 'rig', 'bars').visibility).toBe('visible');
    expect(runtime.current?.measure('bars')?.sampled).toBe('centroids');
  });

  it('reads an entity no centroid ray meets either as unmeasured, never visible', async () => {
    // A plane turned away from the camera: front-side culling means no ray
    // meets it, through the grid or through its centroids.
    mounted = await mount(rig(<AwayPlane />), RIG);
    expect(entity(mounted, 'rig', 'away').visibility).toBe('unmeasured');
    const state = rowState(mounted, 'scene:rig:away');
    expect([state.visible, state.inViewport, state.visibilityReason, state.occludedBy]).toEqual([
      false,
      false,
      'unmeasured',
      undefined,
    ]);
  });

  it('reads an entity with no world bounds unmeasured, with null bounds and inViewport false', async () => {
    // An empty group has no geometry, so nothing can be projected. The
    // canvas has a layout here, so the viewport IS measurable: the false
    // comes from the missing bounds, not from a missing viewport.
    mounted = await mount(rig(<GroupEntity id="void" position={[0, 0, 0]} />), {
      ...RIG,
      beforeReturn: (canvas) => {
        canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800);
      },
    });
    const e = entity(mounted, 'rig', 'void');
    expect([e.visibility, e.projectedBounds]).toEqual(['unmeasured', null]);
    const state = rowState(mounted, 'scene:rig:void');
    expect([state.visible, state.inViewport, state.visibilityReason]).toEqual([
      false,
      false,
      'unmeasured',
    ]);
  });

  it('reads an entity in a canvas laid out inside the browser viewport visible and inViewport', async () => {
    // jsdom's viewport is 1024 x 768; the canvas sits at its top-left.
    mounted = await mount(rig(<Box id="target" />), {
      ...RIG,
      beforeReturn: (canvas) => {
        canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800);
      },
    });
    const state = rowState(mounted, 'scene:rig:target');
    expect([state.visible, state.inViewport, state.visibilityReason]).toEqual([
      true,
      true,
      undefined,
    ]);
  });

  it('reads an entity in a canvas scrolled below the fold off-screen, keeping its measured bounds', async () => {
    mounted = await mount(rig(<Box id="target" />), {
      ...RIG,
      beforeReturn: (canvas) => {
        canvas.getBoundingClientRect = () => rectAt(0, 2000, 800, 800);
      },
    });
    const e = entity(mounted, 'rig', 'target');
    expect([e.visibility, e.projectedBounds]).toEqual([
      'offscreen',
      { x: 320, y: 2320, width: 160, height: 160 },
    ]);
    const state = rowState(mounted, 'scene:rig:target');
    expect([state.visible, state.inViewport, state.visibilityReason]).toEqual([
      false,
      false,
      'off-screen',
    ]);
  });

  it('lets an unmarked transparent pane occlude, whatever its opacity, and names it', async () => {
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
    const e = entity(mounted, 'rig', 'behind-glass');
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['occluded', 'glass', 100]);
  });

  it('sees through a pane marked userData.occludes = false: the entity behind reads visible', async () => {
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
    const e = entity(mounted, 'rig', 'behind-glass');
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['visible', undefined, undefined]);
  });

  it('lets one mark on a group cover every mesh under it, at any depth', async () => {
    // The pane is a child of the marked group and covers the whole entity;
    // the sash bar is a grandchild and covers its middle row of grid points.
    mounted = await mount(
      rig(
        <>
          <Box id="behind-window" />
          <group name="window" userData={{ occludes: false }}>
            <mesh name="pane" position={[0, 0, 3]}>
              <boxGeometry args={[4, 4, 0.1]} />
              <meshBasicMaterial transparent opacity={0.3} />
            </mesh>
            <group name="sash">
              <mesh name="sash-bar" position={[0, 0, 3.1]}>
                <boxGeometry args={[4, 0.3, 0.1]} />
                <meshBasicMaterial />
              </mesh>
            </group>
          </group>
        </>
      ),
      RIG
    );
    const e = entity(mounted, 'rig', 'behind-window');
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['visible', undefined, undefined]);
  });

  it('still measures a marked entity in its own right: visible, with a projected rect', async () => {
    mounted = await mount(rig(<MarkedGlassBox id="glass-box" />), RIG);
    const e = entity(mounted, 'rig', 'glass-box');
    expect([e.visibility, e.projectedBounds]).toEqual([
      'visible',
      { x: 320, y: 320, width: 160, height: 160 },
    ]);
  });

  it('gives zero entities an empty list and no element rows', async () => {
    mounted = await mount((registry) => <SceneBridge id="empty" registry={registry} />, RIG);
    expect(mounted.scene('empty').entities).toEqual([]);
    const rows = mounted.registry
      .getAllElements()
      .filter((el) => el.id.startsWith('scene:empty:'))
      .map((el) => el.id);
    expect(rows).toEqual([]);
  });

  it('gives one entity exactly one row', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 6]} />
          <SceneBridge id="solo" registry={registry}>
            <Box id="only" />
          </SceneBridge>
        </>
      ),
      RIG
    );
    const rows = mounted.registry
      .getAllElements()
      .filter((el) => el.id.startsWith('scene:solo:'))
      .map((el) => el.id);
    expect(rows).toEqual(['scene:solo:only']);
    expect(mounted.scene('solo').entities.map((e) => e.id)).toEqual(['only']);
  });

  it("reads domOcclusion 'not-measured' under jsdom", async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const values = [...new Set(mounted.scene().entities.map((e) => e.domOcclusion))];
    expect(values).toEqual(['not-measured']);
  });
});

/** A registered 2 x 2 x 2 glass box whose own mesh is marked not to occlude. */
function MarkedGlassBox({ id }: { id: string }) {
  const ref = useSceneEntity<Mesh>({ id, kind: 'glass', label: `Glass ${id}` });
  return (
    <mesh ref={ref} userData={{ occludes: false }}>
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial transparent opacity={0.3} />
    </mesh>
  );
}

describe('visibility — the DOM over an idle canvas', () => {
  let mountedIdle: Mounted | null = null;
  const realElementFromPoint = document.elementFromPoint;

  afterEach(async () => {
    await mountedIdle?.renderer.unmount();
    mountedIdle = null;
    document.elementFromPoint = realElementFromPoint;
  });

  it('sees a panel opened over the canvas with no frame in between', async () => {
    let canvas: HTMLCanvasElement | null = null;
    let panel: HTMLElement | null = null;
    mountedIdle = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />, {
      beforeReturn: (c) => {
        canvas = c;
        c.getBoundingClientRect = () => rectAt(0, 0, 1280, 800);
      },
    });
    // jsdom has no hit test: the canvas is on top until the panel opens.
    document.elementFromPoint = () => panel ?? canvas;
    const plot3 = () => entity(mountedIdle as Mounted, 'city', 'plot-3');

    const before = plot3();
    expect([before.visibility, before.domOcclusion, before.occludedBy]).toEqual([
      'visible',
      'measured',
      undefined,
    ]);

    // The loop is idle (no frame runs between the two reads), as in an idle
    // `demand` loop or under time.freeze.
    panel = document.createElement('div');
    panel.id = 'menu-panel';
    document.body.appendChild(panel);
    try {
      const after = plot3();
      expect([after.visibility, after.domOcclusion, after.occludedBy, after.occludedPct]).toEqual([
        'occluded',
        'measured',
        'div#menu-panel',
        100,
      ]);
      await Promise.resolve();
      const state = rowState(mountedIdle, 'scene:city:plot-3');
      expect([state.visible, state.visibilityReason]).toEqual([false, 'occluded']);
    } finally {
      panel.remove();
    }
  });
});
