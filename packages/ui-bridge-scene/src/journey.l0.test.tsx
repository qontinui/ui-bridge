/**
 * The L0 journey (1). Driven ONLY through the bridge's in-process handlers
 * (`createHandlers` from `@qontinui/ui-bridge/server/handlers`): the snapshot
 * route, the element state read and the component action route. No
 * screenshot, no locator, and no three.js object is read in an assertion.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { POSE_A, POSE_B, TenBoxes } from './fixtures/ten-boxes';
import { mount, type Mounted } from './test-support/mount';
import type { SceneEntry } from './types';

let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

async function snapshotScenes(m: Mounted): Promise<SceneEntry[]> {
  const response = (await m.handlers.getControlSnapshot({ skipSettle: true })) as unknown as {
    success: boolean;
    data?: { scenes?: SceneEntry[] };
  };
  if (!response.success || !response.data?.scenes) throw new Error('snapshot carried no scenes');
  return response.data.scenes;
}

function plot7(scenes: SceneEntry[]) {
  const found = scenes.find((s) => s.sceneId === 'city')?.entities.find((e) => e.id === 'plot-7');
  if (!found) throw new Error('plot-7 is not in the snapshot');
  return found;
}

describe('journey (L0)', () => {
  it('finds plot-7 behind the wall, moves the camera, sees it, and picks it', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const h = mounted.handlers;

    // 1. Read the snapshot; find plot-7 and its element id.
    const before = plot7(await snapshotScenes(mounted));
    expect([before.elementId, before.visibility]).toEqual(['scene:city:plot-7', 'occluded']);

    // 2. Read that element's state: occluded, by occluder-wall.
    const state = (await h.getElementState(before.elementId)) as unknown as {
      success: boolean;
      data: { visible: boolean; visibilityReason?: string; occludedBy?: string };
    };
    expect([
      state.success,
      state.data.visible,
      state.data.visibilityReason,
      state.data.occludedBy,
    ]).toEqual([true, false, 'occluded', 'occluder-wall']);

    // 3. Invoke camera.set with pose B.
    const moved = (await h.invokeComponentAction('scene:city', 'camera.set', {
      position: [...POSE_B.position],
      target: [...POSE_B.target],
      fov: POSE_B.fov,
    })) as unknown as { success: boolean; data: { success: boolean } };
    expect([moved.success, moved.data.success]).toEqual([true, true]);

    // 4. Read the snapshot again: plot-7 is visible.
    const after = plot7(await snapshotScenes(mounted));
    expect([after.visibility, after.occludedBy]).toEqual(['visible', undefined]);
    if (!after.projectedBounds) throw new Error('plot-7 has no projected bounds in pose B');

    // 5. Pick at the centre of its new projected bounds: plot-7.
    const picked = (await h.invokeComponentAction('scene:city', 'pick', {
      x: after.projectedBounds.x + after.projectedBounds.width / 2,
      y: after.projectedBounds.y + after.projectedBounds.height / 2,
    })) as unknown as {
      success: boolean;
      data: { success: boolean; result: { entityId: string } };
    };
    expect([picked.data.success, picked.data.result.entityId]).toEqual([true, 'plot-7']);
  });
});
