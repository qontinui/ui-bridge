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
import type { ReactNode, RefObject } from 'react';
import type { Mesh } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import type { SceneRuntime } from '../registry/scene-runtime';
import { mount, rectAt, type Mounted } from '../test-support/mount';
import { AwayPlane, Box, Cam, CaptureRuntime, DiagonalBars } from '../test-support/scene-parts';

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

/**
 * A 2 x 2 x 2 box (at the origin by default), registered the way an app registers one,
 * with its `gpuDriven` declaration (default: declared).
 */
function ShaderBox({
  gpuDriven = true,
  visible = true,
  position = [0, 0, 0],
}: {
  gpuDriven?: boolean;
  visible?: boolean;
  position?: [number, number, number];
}) {
  const ref: RefObject<Mesh | null> = useSceneEntity({
    id: 'shader-moved',
    kind: 'box',
    label: 'Shader-moved box',
    gpuDriven,
  });
  return (
    <mesh ref={ref} visible={visible} position={position}>
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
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
});
