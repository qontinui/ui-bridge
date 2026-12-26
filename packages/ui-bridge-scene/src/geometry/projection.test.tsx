/**
 * Projection (7): an entity's world bounds to viewport CSS pixels.
 *
 * The standard rig: an 800 x 800 canvas, a perspective camera at z = 3 with a
 * 90-degree fov looking at the origin, so a point at depth d and offset u
 * lands 400 * u / d pixels from the centre. A 2 x 2 x 2 box at the origin has
 * its near face at depth 2: [200, 600] on both axes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  Box3,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
  WebGLCoordinateSystem,
  WebGPUCoordinateSystem,
  type CoordinateSystem,
} from 'three';
import { inFrustum, projectBoxToCanvas } from './projection';
import type { CanvasFrame } from './scene-graph';
import { SceneBridge } from '../react/SceneBridge';
import { invoke, mount, rectAt, type Mounted } from '../test-support/mount';
import { Box, Cam } from '../test-support/scene-parts';

const SIZE = { width: 800, height: 800 };
let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

function entity(m: Mounted, id: string) {
  const found = m.scene('rig').entities.find((e) => e.id === id);
  if (!found) throw new Error(`no entity ${id}`);
  return found;
}

describe('projection', () => {
  it('projects a centred entity to literal bounds', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 3]} />
          <SceneBridge id="rig" registry={registry}>
            <Box id="centre" />
          </SceneBridge>
        </>
      ),
      SIZE
    );
    expect(entity(mounted, 'centre').projectedBounds).toEqual({
      x: 200,
      y: 200,
      width: 400,
      height: 400,
    });
  });

  it('leaves the CSS bounds unchanged at DPR 2', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 3]} />
          <SceneBridge id="rig" registry={registry}>
            <Box id="centre" />
          </SceneBridge>
        </>
      ),
      { ...SIZE, dpr: 2 }
    );
    expect(mounted.scene('rig').viewport).toEqual({ width: 800, height: 800, dpr: 2 });
    expect(entity(mounted, 'centre').projectedBounds).toEqual({
      x: 200,
      y: 200,
      width: 400,
      height: 400,
    });
  });

  it('clips an entity partly outside the frustum to the canvas', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 3]} />
          <SceneBridge id="rig" registry={registry}>
            <Box id="edge" position={[1.5, 0, 0]} />
          </SceneBridge>
        </>
      ),
      SIZE
    );
    // Near face x in [0.5, 2.5] at depth 2 -> [500, 900]; far face at depth 4
    // -> [450, 650]. The union [450, 900] is clipped to the canvas's 800.
    const e = entity(mounted, 'edge');
    expect(e.projectedBounds).toEqual({ x: 450, y: 200, width: 350, height: 400 });
    expect(e.visibility).toBe('visible');
  });

  it('gives an entity wholly behind the camera no bounds, and reads it offscreen', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 3]} />
          <SceneBridge id="rig" registry={registry}>
            <Box id="behind" position={[0, 0, 10]} />
          </SceneBridge>
        </>
      ),
      SIZE
    );
    const e = entity(mounted, 'behind');
    expect(e.projectedBounds).toBe(null);
    expect(e.visibility).toBe('offscreen');
  });

  it('reads an entity beyond the far plane offscreen', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 3]} far={50} />
          <SceneBridge id="rig" registry={registry}>
            <Box id="far" position={[0, 0, -80]} />
          </SceneBridge>
        </>
      ),
      SIZE
    );
    const e = entity(mounted, 'far');
    expect(e.projectedBounds).toBe(null);
    expect(e.visibility).toBe('offscreen');
  });

  it('shifts the bounds by the host rect when the canvas sits offset in the page', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 3]} />
          <SceneBridge id="rig" registry={registry}>
            <Box id="centre" />
          </SceneBridge>
        </>
      ),
      {
        ...SIZE,
        beforeReturn: (canvas) => {
          canvas.getBoundingClientRect = () => rectAt(100, 50, 800, 800);
        },
      }
    );
    expect(entity(mounted, 'centre').projectedBounds).toEqual({
      x: 300,
      y: 250,
      width: 400,
      height: 400,
    });
  });

  it('places the bounds by the canvas rect, not by a host wrapper offset from it', async () => {
    const host = document.createElement('div');
    host.getBoundingClientRect = () => rectAt(500, 500, 1000, 1000);
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 3]} />
          <SceneBridge id="rig" registry={registry} host={host}>
            <Box id="centre" />
          </SceneBridge>
        </>
      ),
      {
        ...SIZE,
        beforeReturn: (canvas) => {
          canvas.getBoundingClientRect = () => rectAt(100, 50, 800, 800);
        },
      }
    );
    expect(entity(mounted, 'centre').projectedBounds).toEqual({
      x: 300,
      y: 250,
      width: 400,
      height: 400,
    });
  });

  type V3 = [number, number, number];
  const read = async (cam: Parameters<typeof Cam>[0], position: V3, size: V3) => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam {...cam} />
          <SceneBridge id="rig" registry={registry}>
            <Box id="box" position={position} size={size} />
          </SceneBridge>
        </>
      ),
      SIZE
    );
    return entity(mounted, 'box');
  };
  const oblique = { position: [5, 5, 6] as V3, fov: 60 };
  const front = { position: [0, 0, 6] as V3 };

  it.each<[string, Parameters<typeof Cam>[0], V3, V3]>([
    ['its rect on the canvas, itself beside it', oblique, [8.17, -5.42, -1.57], [2.92, 3.24, 1.1]],
    ['on the canvas only beyond far', { ...front, far: 10 }, [14, 0, -9], [4, 4, 24]],
    ['a face exactly on near', { ...front, near: 1 }, [0, 0, 5.5], [1, 1, 1]],
    ['a face exactly on far', { ...front, far: 10 }, [0, 0, -4.5], [1, 1, 1]],
    ['an edge exactly on a side', front, [13, 0, 0], [2, 2, 12]],
  ])('gives a box outside the frustum no bounds: %s', async (_, cam, position, size) => {
    const e = await read(cam, position, size);
    expect(e.projectedBounds).toBe(null);
    expect(e.visibility).toBe('offscreen');
  });

  it.each<[string, Parameters<typeof Cam>[0], V3, V3]>([
    ['nearer the corner', oblique, [7.37, -4.62, -1.57], [2.92, 3.24, 1.1]],
    ['just past near', { ...front, near: 1 }, [0, 0, 4.4999], [1, 1, 1]],
    ['just short of far', { ...front, far: 10 }, [0, 0, -4.4999], [1, 1, 1]],
    ['around the whole volume', { ...front, far: 10 }, [0, 0, 0], [50, 50, 50]],
    ['a flat box', front, [0, 0, 0], [1, 1, 0]],
  ])('keeps the bounds of a box that enters the frustum: %s', async (_, cam, position, size) => {
    expect((await read(cam, position, size)).projectedBounds).not.toBe(null);
  });

  it.each<[string, CoordinateSystem, boolean]>([
    ['WebGL', WebGLCoordinateSystem, false],
    ['WebGL, reversed', WebGLCoordinateSystem, true],
    ['WebGPU', WebGPUCoordinateSystem, false],
    ['WebGPU, reversed', WebGPUCoordinateSystem, true],
  ])('tests the frustum in the depth range of %s', (_, system, reversed) => {
    const camera = new PerspectiveCamera(90, 1, 1, 10);
    camera.coordinateSystem = system;
    // The renderer sets this when it draws with a reversed depth buffer.
    Object.assign(camera, { _reversedDepth: reversed });
    expect(camera.reversedDepth).toBe(reversed);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const unitBoxAt = (x: number, depth: number) =>
      new Box3().setFromCenterAndSize(new Vector3(x, 0, -depth), new Vector3(1, 1, 1));
    const inside = (x: number, depth: number) => inFrustum(unitBoxAt(x, depth), camera);
    expect([inside(0, 0.5), inside(0, 0.51), inside(0, 5)]).toEqual([false, true, true]);
    expect([inside(0, 10.49), inside(0, 10.5)]).toEqual([true, false]);
    expect([inside(5.9, 5), inside(6.1, 5)]).toEqual([true, false]);
  });

  it('gives an edge-on box no bounds, whatever width rounding leaves it', () => {
    const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.updateMatrixWorld();
    const frame: CanvasFrame = { left: 0, top: 0, width: 800, height: 800 };
    const slab = (thickness: number) =>
      new Box3(new Vector3(-1, 2 / 7, -1), new Vector3(1, 2 / 7 + thickness, 1));
    // Turning a plane edge-on leaves its box about this thick.
    expect(projectBoxToCanvas(slab(1e-15), camera, frame)).toBe(null);
    expect(projectBoxToCanvas(slab(0), camera, frame)).toBe(null);
    expect(projectBoxToCanvas(slab(1e-6), camera, frame)?.height).toBeCloseTo(1e-4, 8);
  });

  it('projects through an orthographic camera', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 5]} />
          <SceneBridge id="rig" registry={registry}>
            <Box id="centre" />
          </SceneBridge>
        </>
      ),
      {
        ...SIZE,
        r3f: {
          orthographic: true,
          camera: { zoom: 100, position: [0, 0, 5], near: 0.1, far: 100 },
        },
      }
    );
    // zoom 100: one world unit is 100 CSS px, so the 2-unit box is 200 px
    // wide, centred on the 800 x 800 canvas.
    expect(mounted.scene('rig').provenance.camera.type).toBe('OrthographicCamera');
    expect(entity(mounted, 'centre').projectedBounds).toEqual({
      x: 300,
      y: 300,
      width: 200,
      height: 200,
    });
  });

  it('refuses an fov on an orthographic camera with fov_requires_perspective_camera', async () => {
    mounted = await mount(
      (registry) => (
        <SceneBridge id="rig" registry={registry}>
          <Box id="centre" />
        </SceneBridge>
      ),
      {
        ...SIZE,
        r3f: {
          orthographic: true,
          camera: { zoom: 100, position: [0, 0, 5], near: 0.1, far: 100 },
        },
      }
    );
    const answer = await invoke(mounted, 'scene:rig', 'camera.set', {
      position: [0, 0, 5],
      target: [0, 0, 0],
      fov: 60,
    });
    expect([answer.success, answer.code, answer.failureDetails?.context]).toEqual([
      false,
      'fov_requires_perspective_camera',
      {
        action: 'camera.set',
        code: 'fov_requires_perspective_camera',
        cameraType: 'OrthographicCamera',
      },
    ]);
    expect(answer.error).toBe("the scene's camera is a OrthographicCamera, which has no fov");
  });
});
