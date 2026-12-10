/**
 * Picking (6), through the scene component's `pick` action.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { SceneBridge } from '../react/SceneBridge';
import { invoke, mount, type Mounted } from '../test-support/mount';
import { Box, Cam, GroupEntity, ShaderBox } from '../test-support/scene-parts';

let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

function centreOf(m: Mounted, id: string): { x: number; y: number } {
  const bounds = m.scene().entities.find((e) => e.id === id)?.projectedBounds;
  if (!bounds) throw new Error(`no bounds for ${id}`);
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

describe('picking', () => {
  it("returns plot-3 at plot-3's centre", async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'pick', centreOf(mounted, 'plot-3'));
    expect([answer.success, (answer.result as { entityId: string }).entityId]).toEqual([
      true,
      'plot-3',
    ]);
  });

  it('returns occluder-wall where the wall stands in front of plot-7', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'pick', centreOf(mounted, 'plot-7'));
    expect((answer.result as { entityId: string }).entityId).toBe('occluder-wall');
  });

  it('returns entityId null for the sky', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 640, y: 10 });
    expect([answer.success, answer.result]).toEqual([true, { entityId: null }]);
  });

  it("returns a group entity's id for its child mesh", async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 6]} />
          <SceneBridge id="city" registry={registry}>
            <GroupEntity id="house" position={[0, 0, 0]}>
              <mesh name="house-roof" position={[0, 0, 0]}>
                <boxGeometry args={[2, 2, 2]} />
                <meshBasicMaterial />
              </mesh>
            </GroupEntity>
          </SceneBridge>
        </>
      ),
      { width: 800, height: 800 }
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    // The camera at z = 6 meets the roof's front face (z = 1) 5 units away.
    expect(answer.result).toEqual({ entityId: 'house', distance: 5, point: [0, 0, 1] });
  });

  it('answers a pane marked occludes = false at the centre of the entity it lets be seen', async () => {
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[0, 0, 6]} />
          <SceneBridge id="city" registry={registry}>
            <Box id="behind-glass" />
            <mesh name="glass" position={[0, 0, 3]} userData={{ occludes: false }}>
              <boxGeometry args={[4, 4, 0.1]} />
              <meshBasicMaterial transparent opacity={0.3} />
            </mesh>
          </SceneBridge>
        </>
      ),
      { width: 800, height: 800 }
    );
    // The marker lets the entity be seen through the pane...
    expect(mounted.scene().entities.find((e) => e.id === 'behind-glass')?.visibility).toBe(
      'visible'
    );
    // ...but pick does not read it: the camera at z = 6 meets the pane's front
    // face (z = 3.05) 2.95 units away, and the pane is no registered entity.
    const answer = await invoke(mounted, 'scene:city', 'pick', centreOf(mounted, 'behind-glass'));
    expect(answer.result).toEqual({ entityId: null, distance: 2.95, point: [0, 0, 3.05] });
  });

  it('refuses a point outside the canvas with point_outside_canvas', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 2000, y: 100 });
    expect([answer.success, answer.code, answer.failureDetails?.context]).toEqual([
      false,
      'point_outside_canvas',
      { action: 'pick', code: 'point_outside_canvas', x: 2000, y: 100 },
    ]);
    expect(answer.error).toBe('(2000, 100) is outside the canvas at (0, 0) size 1280x800');
  });
});

/** Scene `city` with the camera at z = 6, on an 800 x 800 canvas at (0, 0). */
function mountRig(children: ReactNode): Promise<Mounted> {
  return mount(
    (registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={registry}>
          {children}
        </SceneBridge>
      </>
    ),
    { width: 800, height: 800 }
  );
}

/** An unregistered ground slab at z = -2: its front face (z = -1.95) is 7.95 from the camera. */
function Ground() {
  return (
    <mesh name="ground" position={[0, 0, -2]}>
      <boxGeometry args={[20, 20, 0.1]} />
      <meshBasicMaterial />
    </mesh>
  );
}

// A declared gpuDriven entity's CPU geometry is not a surface (plan
// 2026-12-10-ui-bridge-scene-gpu-driven-geometry-neither-occludes-nor-picks):
// `pick` at the canvas centre, over the box at the origin, passes through it to
// the next surface. Each control is the same scene with the box undeclared,
// whose front face (z = 1) is 5 units from the camera.
describe('picking through a gpuDriven entity', () => {
  it('P1: answers the entity behind its CPU place', async () => {
    mounted = await mountRig(
      <>
        <ShaderBox />
        <Box id="behind" position={[0, 0, -4]} />
      </>
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    // The front face of `behind` (z = -3) is 9 units from the camera.
    expect(answer.result).toEqual({ entityId: 'behind', distance: 9, point: [0, 0, -3] });
  });

  it('P1 control: answers the box undeclared', async () => {
    mounted = await mountRig(
      <>
        <ShaderBox gpuDriven={false} />
        <Box id="behind" position={[0, 0, -4]} />
      </>
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect(answer.result).toEqual({ entityId: 'shader-moved', distance: 5, point: [0, 0, 1] });
  });

  it('P2: answers the sky, with no distance, when only the sky is behind it', async () => {
    mounted = await mountRig(<ShaderBox />);
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect([answer.success, answer.result]).toEqual([true, { entityId: null }]);
  });

  it('P2 control: answers the box undeclared against the sky', async () => {
    mounted = await mountRig(<ShaderBox gpuDriven={false} />);
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect((answer.result as { entityId: string }).entityId).toBe('shader-moved');
  });

  it('P3: answers the unregistered ground behind it, with its distance', async () => {
    mounted = await mountRig(
      <>
        <ShaderBox />
        <Ground />
      </>
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect(answer.result).toEqual({ entityId: null, distance: 7.95, point: [0, 0, -1.95] });
  });

  it('P3 control: answers the box undeclared in front of the ground', async () => {
    mounted = await mountRig(
      <>
        <ShaderBox gpuDriven={false} />
        <Ground />
      </>
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect(answer.result).toEqual({ entityId: 'shader-moved', distance: 5, point: [0, 0, 1] });
  });

  // Ownership is the nearest registered entity's: a declared group's own mesh
  // (a pane at z = 2, 3.95 from the camera) is passed through to the
  // undeclared entity inside it, which still answers.
  it("P4: passes a declared group's own mesh through to an undeclared entity inside it", async () => {
    mounted = await mountRig(
      <GroupEntity id="crowd" gpuDriven>
        <mesh name="crowd-pane" position={[0, 0, 2]}>
          <boxGeometry args={[4, 4, 0.1]} />
          <meshBasicMaterial />
        </mesh>
        <Box id="inner" />
      </GroupEntity>
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect(answer.result).toEqual({ entityId: 'inner', distance: 5, point: [0, 0, 1] });
  });

  it("P4 control: answers the group's own mesh, the group undeclared", async () => {
    mounted = await mountRig(
      <GroupEntity id="crowd" gpuDriven={false}>
        <mesh name="crowd-pane" position={[0, 0, 2]}>
          <boxGeometry args={[4, 4, 0.1]} />
          <meshBasicMaterial />
        </mesh>
        <Box id="inner" />
      </GroupEntity>
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect(answer.result).toEqual({ entityId: 'crowd', distance: 3.95, point: [0, 0, 2.05] });
  });

  it('P4: passes a declared child of an undeclared group through to the entity behind', async () => {
    mounted = await mountRig(
      <>
        <GroupEntity id="crowd">
          <ShaderBox />
        </GroupEntity>
        <Box id="behind" position={[0, 0, -4]} />
      </>
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect(answer.result).toEqual({ entityId: 'behind', distance: 9, point: [0, 0, -3] });
  });

  it('P4 control: answers the same child of the group undeclared', async () => {
    mounted = await mountRig(
      <>
        <GroupEntity id="crowd">
          <ShaderBox gpuDriven={false} />
        </GroupEntity>
        <Box id="behind" position={[0, 0, -4]} />
      </>
    );
    const answer = await invoke(mounted, 'scene:city', 'pick', { x: 400, y: 400 });
    expect(answer.result).toEqual({ entityId: 'shader-moved', distance: 5, point: [0, 0, 1] });
  });
});
