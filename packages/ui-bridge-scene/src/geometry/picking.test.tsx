/**
 * Picking (5), through the scene component's `pick` action.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { SceneBridge } from '../react/SceneBridge';
import { invoke, mount, type Mounted } from '../test-support/mount';
import { Cam, GroupEntity } from '../test-support/scene-parts';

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
