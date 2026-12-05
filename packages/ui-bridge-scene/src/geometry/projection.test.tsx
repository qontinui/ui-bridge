/**
 * Projection (7): an entity's world bounds to viewport CSS pixels.
 *
 * The standard rig: an 800 x 800 canvas, a perspective camera at z = 3 with a
 * 90-degree fov looking at the origin, so a point at depth d and offset u
 * lands 400 * u / d pixels from the centre. A 2 x 2 x 2 box at the origin has
 * its near face at depth 2: [200, 600] on both axes.
 */
import { afterEach, describe, expect, it } from 'vitest';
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
