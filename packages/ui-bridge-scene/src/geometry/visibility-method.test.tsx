/**
 * Visibility names its method; GPU-driven geometry reads unmeasured (plan
 * 2026-12-06-game-bridge-followups-scene-adapter Phase 10, D15).
 *
 * - Each entity row's `visibilityMethod` names the rays that measured it:
 *   `raycast-grid`, `raycast-centroids`, or `none`.
 * - An entity declared `gpuDriven` is never raycast (a spy on `castThrough`
 *   sees no call while it is measured), reads `unmeasured` with
 *   `visibilityMethod: 'none'` and `gpuDriven: true`, and keeps its CPU
 *   geometry's projected bounds.
 *
 * The bespoke rig: an 800 x 800 canvas, a perspective camera at z = 6 with a
 * 90-degree fov looking at the origin (80 CSS px per world unit at depth 5).
 */
import type { ReactNode } from 'react';
import type { Group, Mesh } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import type { SceneRuntime } from '../registry/scene-runtime';
import { mount, rectAt, type Mounted } from '../test-support/mount';
import {
  AwayPlane,
  Box,
  Cam,
  CaptureRuntime,
  DiagonalBars,
  GroupEntity,
  ShaderBox,
} from '../test-support/scene-parts';

vi.mock('./scene-graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./scene-graph')>();
  return { ...actual, castThrough: vi.fn(actual.castThrough) };
});

const { castThrough } = await import('./scene-graph');
const casts = vi.mocked(castThrough);

const RIG = { width: 800, height: 800 };
/** The rig with a laid-out canvas, so the browser viewport is measured. */
const LAID_OUT = {
  ...RIG,
  beforeReturn: (canvas: HTMLCanvasElement) => {
    canvas.getBoundingClientRect = () => rectAt(0, 0, 800, 800);
  },
};
let mounted: Mounted | null = null;

beforeEach(() => {
  casts.mockClear();
});

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

function rig(children: ReactNode, runtime?: { current: SceneRuntime | null }) {
  return (registry: UIBridgeRegistry) => (
    <>
      <Cam position={[0, 0, 6]} />
      <SceneBridge id="rig" registry={registry}>
        {runtime ? <CaptureRuntime into={runtime} /> : null}
        {children}
      </SceneBridge>
    </>
  );
}

function entity(m: Mounted, id: string) {
  const found = m.scene('rig').entities.find((e) => e.id === id);
  if (!found) throw new Error(`no entity ${id}`);
  return found;
}

describe('visibilityMethod', () => {
  it('names raycast-grid for an entity a grid ray meets', async () => {
    mounted = await mount(rig(<Box id="target" />), RIG);
    const e = entity(mounted, 'target');
    expect([e.visibility, e.visibilityMethod, 'gpuDriven' in e]).toEqual([
      'visible',
      'raycast-grid',
      false,
    ]);
  });

  it('names raycast-centroids for an entity only its triangle centroids meet', async () => {
    mounted = await mount(rig(<DiagonalBars />), RIG);
    const e = entity(mounted, 'bars');
    expect([e.visibility, e.visibilityMethod]).toEqual(['visible', 'raycast-centroids']);
  });

  it('names raycast-grid for an occluded entity: its rays met the occluder', async () => {
    mounted = await mount(
      rig(
        <>
          <Box id="target" />
          <mesh name="billboard" position={[0, 0, 3]}>
            <boxGeometry args={[4, 4, 0.1]} />
            <meshBasicMaterial />
          </mesh>
        </>
      ),
      RIG
    );
    const e = entity(mounted, 'target');
    expect([e.visibility, e.visibilityMethod]).toEqual(['occluded', 'raycast-grid']);
  });

  it('names none for every state no ray measured: hidden, offscreen, sub-pixel and unmeasured', async () => {
    mounted = await mount(
      rig(
        <>
          <Box id="ghost" visible={false} />
          <Box id="behind" position={[0, 0, 20]} />
          <Box id="speck" size={[0.001, 0.001, 0.001]} />
          <AwayPlane />
        </>
      ),
      RIG
    );
    const m = mounted;
    expect(
      ['ghost', 'behind', 'speck', 'away'].map((id) => [
        id,
        entity(m, id).visibility,
        entity(m, id).visibilityMethod,
      ])
    ).toEqual([
      ['ghost', 'hidden', 'none'],
      ['behind', 'offscreen', 'none'],
      ['speck', 'sub-pixel', 'none'],
      ['away', 'unmeasured', 'none'],
    ]);
  });
});

describe('gpuDriven', () => {
  it('reads a declared entity in plain view unmeasured by no ray, keeping its CPU bounds, and never raycasts it', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    mounted = await mount(rig(<ShaderBox />, runtime), LAID_OUT);
    const rt = runtime.current as SceneRuntime | null;
    if (!rt) throw new Error('the scene did not mount');

    // Drop the mount-time readings, so this read measures the entity afresh.
    rt.invalidateMeasurements();
    casts.mockClear();
    const measurement = rt.measure('shader-moved');
    expect(casts).not.toHaveBeenCalled();
    expect(measurement?.sampled).toBe('none');

    const e = entity(mounted, 'shader-moved');
    expect([e.visibility, e.visibilityMethod, e.gpuDriven, e.projectedBounds]).toEqual([
      'unmeasured',
      'none',
      true,
      // The CPU geometry's projection: the 2 x 2 x 2 box at the origin.
      { x: 320, y: 320, width: 160, height: 160 },
    ]);
    expect(casts).not.toHaveBeenCalled();
    const state = mounted.registry.getElement('scene:rig:shader-moved')?.getState();
    expect([state?.visible, state?.inViewport, state?.visibilityReason]).toEqual([
      false,
      false,
      'unmeasured',
    ]);
  });

  it('raycasts the same entity undeclared (the control: the spy sees its rays)', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    mounted = await mount(rig(<ShaderBox gpuDriven={false} />, runtime), LAID_OUT);
    const rt = runtime.current as SceneRuntime | null;
    if (!rt) throw new Error('the scene did not mount');
    rt.invalidateMeasurements();
    casts.mockClear();
    expect(rt.measure('shader-moved')?.visibility).toBe('visible');
    expect(casts).toHaveBeenCalled();
    // The viewport is measured in this rig: undeclared, the box reads in view.
    const state = mounted.registry.getElement('scene:rig:shader-moved')?.getState();
    expect([state?.visible, state?.inViewport]).toEqual([true, true]);
  });

  it('reads a declared entity unmeasured, not offscreen, on a canvas scrolled below the fold', async () => {
    const belowTheFold = {
      ...RIG,
      beforeReturn: (canvas: HTMLCanvasElement) => {
        canvas.getBoundingClientRect = () => rectAt(0, 2000, 800, 800);
      },
    };
    mounted = await mount(rig(<ShaderBox />), belowTheFold);
    const e = entity(mounted, 'shader-moved');
    expect([e.visibility, e.visibilityMethod, e.gpuDriven, e.projectedBounds]).toEqual([
      'unmeasured',
      'none',
      true,
      // The CPU geometry's projection, carried below the fold with the canvas.
      { x: 320, y: 2320, width: 160, height: 160 },
    ]);
    const state = mounted.registry.getElement('scene:rig:shader-moved')?.getState();
    expect([state?.visible, state?.inViewport, state?.visibilityReason]).toEqual([
      false,
      false,
      'unmeasured',
    ]);
    // The control: undeclared, the same box reads offscreen by the viewport.
    await mounted.renderer.unmount();
    mounted = await mount(rig(<ShaderBox gpuDriven={false} />), belowTheFold);
    expect(entity(mounted, 'shader-moved').visibility).toBe('offscreen');
  });

  it('reads a declared entity unmeasured, not offscreen, when its CPU geometry is behind the camera', async () => {
    mounted = await mount(rig(<ShaderBox position={[0, 0, 20]} />), LAID_OUT);
    const e = entity(mounted, 'shader-moved');
    expect([e.visibility, e.visibilityMethod, e.gpuDriven, e.projectedBounds]).toEqual([
      'unmeasured',
      'none',
      true,
      null,
    ]);
  });

  it('still reads a declared entity hidden when three.js hides it', async () => {
    mounted = await mount(rig(<ShaderBox visible={false} />), RIG);
    const e = entity(mounted, 'shader-moved');
    expect([e.visibility, e.visibilityMethod, e.gpuDriven, e.projectedBounds]).toEqual([
      'hidden',
      'none',
      true,
      null,
    ]);
  });

  it('re-registers the row when the declaration changes, and the reading follows it', async () => {
    mounted = await mount(rig(<ShaderBox gpuDriven={false} />), RIG);
    expect(entity(mounted, 'shader-moved').visibility).toBe('visible');
    await mounted.renderer.update(rig(<ShaderBox />)(mounted.registry));
    const declared = entity(mounted, 'shader-moved');
    expect([declared.visibility, declared.visibilityMethod, declared.gpuDriven]).toEqual([
      'unmeasured',
      'none',
      true,
    ]);
    await mounted.renderer.update(rig(<ShaderBox gpuDriven={false} />)(mounted.registry));
    const undeclared = entity(mounted, 'shader-moved');
    expect([undeclared.visibility, undeclared.visibilityMethod, 'gpuDriven' in undeclared]).toEqual(
      ['visible', 'raycast-grid', false]
    );
  });

  // Its CPU geometry is not a surface for any other ray (plan
  // 2026-12-10-ui-bridge-scene-gpu-driven-geometry-neither-occludes-nor-picks):
  // `behind`, a 2 x 2 x 2 box at z = -4, projects wholly inside the CPU place
  // of the box at the origin, so undeclared that box hides it.
  it('V1: reads an entity behind a declared entity visible, unoccluded by its CPU geometry', async () => {
    mounted = await mount(
      rig(
        <>
          <ShaderBox />
          <Box id="behind" position={[0, 0, -4]} />
        </>
      ),
      RIG
    );
    const e = entity(mounted, 'behind');
    expect([e.visibility, e.visibilityMethod, 'occludedBy' in e]).toEqual([
      'visible',
      'raycast-grid',
      false,
    ]);
  });

  it('V1 control: reads the same entity occluded by the box undeclared', async () => {
    mounted = await mount(
      rig(
        <>
          <ShaderBox gpuDriven={false} />
          <Box id="behind" position={[0, 0, -4]} />
        </>
      ),
      RIG
    );
    const e = entity(mounted, 'behind');
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['occluded', 'shader-moved', 100]);
  });

  // Ownership is per entity: the group's own pane (at z = 2, in front of
  // `inner`) is drawn elsewhere, while `inner`, its own entity, is measured.
  it("V2: measures an undeclared entity inside a declared group through the group's own mesh", async () => {
    mounted = await mount(rig(<CrowdWithPane gpuDriven />), RIG);
    const inner = entity(mounted, 'inner');
    expect([inner.visibility, inner.visibilityMethod, 'occludedBy' in inner]).toEqual([
      'visible',
      'raycast-grid',
      false,
    ]);
    // The group's own declaration still governs its own row.
    expect(entity(mounted, 'crowd').visibility).toBe('unmeasured');
  });

  it("V2 control: reads the same entity occluded by the group's own mesh, the group undeclared", async () => {
    mounted = await mount(rig(<CrowdWithPane gpuDriven={false} />), RIG);
    const inner = entity(mounted, 'inner');
    expect([inner.visibility, inner.occludedBy, inner.occludedPct]).toEqual([
      'occluded',
      'crowd',
      100,
    ]);
    expect(entity(mounted, 'crowd').visibility).toBe('visible');
  });

  it("V3: does not count a declared child entity as its undeclared group's surface", async () => {
    mounted = await mount(
      rig(
        <GroupEntity id="crowd">
          <ShaderBox />
        </GroupEntity>
      ),
      RIG
    );
    const group = entity(mounted, 'crowd');
    expect([group.visibility, group.visibilityMethod]).toEqual(['unmeasured', 'none']);
  });

  it("V3 control: counts the same child undeclared as the group's surface", async () => {
    mounted = await mount(
      rig(
        <GroupEntity id="crowd">
          <ShaderBox gpuDriven={false} />
        </GroupEntity>
      ),
      RIG
    );
    const group = entity(mounted, 'crowd');
    expect([group.visibility, group.visibilityMethod]).toEqual(['visible', 'raycast-grid']);
  });

  it("V4: leaves a declared child entity's CPU place out of its undeclared group's bounds", async () => {
    mounted = await mount(
      rig(
        <GroupEntity id="crowd">
          <mesh name="crowd-base">
            <boxGeometry args={[2, 2, 2]} />
            <meshBasicMaterial />
          </mesh>
          <ShaderBox position={[3, 0, 0]} />
        </GroupEntity>
      ),
      RIG
    );
    const group = entity(mounted, 'crowd');
    // The base alone: the 2 x 2 x 2 box at the origin.
    expect([group.visibility, group.projectedBounds]).toEqual([
      'visible',
      { x: 320, y: 320, width: 160, height: 160 },
    ]);
  });

  it("V4 control: spans the same child's place in the group's bounds undeclared", async () => {
    mounted = await mount(
      rig(
        <GroupEntity id="crowd">
          <mesh name="crowd-base">
            <boxGeometry args={[2, 2, 2]} />
            <meshBasicMaterial />
          </mesh>
          <ShaderBox position={[3, 0, 0]} gpuDriven={false} />
        </GroupEntity>
      ),
      RIG
    );
    const group = entity(mounted, 'crowd');
    // From the base's left face (x = -1) to the child's right face (x = 4), at depth 5.
    expect([group.visibility, group.projectedBounds]).toEqual([
      'visible',
      { x: 320, y: 320, width: 400, height: 160 },
    ]);
  });

  // The centroid fallback leaves out a declared child entity's triangles. Two
  // thin bars, which no grid point meets, and a declared 100 x 100-segment
  // plane (20 000 triangles) listed before them: were the plane's centroids
  // collected, the 256-centroid cap would keep every 79th of the 20 024, and
  // none of the bars' 24 (indices 20 000 to 20 023) would survive.
  it("V5: casts an undeclared group's centroid fallback through its own triangles only", async () => {
    mounted = await mount(rig(<Rail planeGpuDriven />), RIG);
    const rail = entity(mounted, 'rail');
    expect([rail.visibility, rail.visibilityMethod]).toEqual(['visible', 'raycast-centroids']);
  });

  it("V5 control: counts the plane in the group's bounds undeclared, so the grid path meets it", async () => {
    mounted = await mount(rig(<Rail planeGpuDriven={false} />), RIG);
    const rail = entity(mounted, 'rail');
    expect([rail.visibility, rail.visibilityMethod]).toEqual(['visible', 'raycast-grid']);
  });
});

/** Group `crowd`, its own 4 x 4 pane at z = 2 in front of the entity `inner` at the origin. */
function CrowdWithPane({ gpuDriven }: { gpuDriven: boolean }) {
  return (
    <GroupEntity id="crowd" gpuDriven={gpuDriven}>
      <mesh name="crowd-pane" position={[0, 0, 2]}>
        <boxGeometry args={[4, 4, 0.1]} />
        <meshBasicMaterial />
      </mesh>
      <Box id="inner" />
    </GroupEntity>
  );
}

/**
 * Entity `rail`: a group whose own geometry is the two thin diagonal bars of
 * `DiagonalBars`, holding the entity `dense`, a 2 x 2 plane of 100 x 100
 * segments at (5, 0, -1), first among its children. The plane lies beside the
 * bars on screen, so no ray through one of its centroids can meet a bar.
 */
function Rail({ planeGpuDriven }: { planeGpuDriven: boolean }) {
  const rail = useSceneEntity<Group>({ id: 'rail', kind: 'rail', label: 'Rail' });
  const dense = useSceneEntity<Mesh>({
    id: 'dense',
    kind: 'plane',
    label: 'Dense',
    gpuDriven: planeGpuDriven,
  });
  return (
    <group ref={rail}>
      <mesh ref={dense} position={[5, 0, -1]}>
        <planeGeometry args={[2, 2, 100, 100]} />
        <meshBasicMaterial />
      </mesh>
      <mesh position={[-0.4, 0.4, 0]} rotation={[0, 0, Math.PI / 4]}>
        <boxGeometry args={[3, 0.03, 0.03]} />
        <meshBasicMaterial />
      </mesh>
      <mesh position={[0.4, -0.4, 0]} rotation={[0, 0, Math.PI / 4]}>
        <boxGeometry args={[3, 0.03, 0.03]} />
        <meshBasicMaterial />
      </mesh>
    </group>
  );
}
