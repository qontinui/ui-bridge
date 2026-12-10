/**
 * The scene component's `camera.frame` action (plan 2026-12-06 Phase 8).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { useLayoutEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { Vector3, type Camera } from 'three';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { CANVAS } from '../fixtures/poses';
import { SceneBridge } from '../react/SceneBridge';
import { invoke, mount, type ActionAnswer, type Mounted } from '../test-support/mount';
import { Box, Cam, GroupEntity, ShaderBox } from '../test-support/scene-parts';
import type { ScreenRect } from '../types';

let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

/**
 * Whether `b` lies inside the canvas inset by `padding` (within 1 px), and
 * touches the inset on at least one side (within 1 px).
 */
function fitsInset(b: ScreenRect, padding: number): { inside: boolean; touches: boolean } {
  const left = CANVAS.width * padding;
  const right = CANVAS.width * (1 - padding);
  const top = CANVAS.height * padding;
  const bottom = CANVAS.height * (1 - padding);
  const gaps = [b.x - left, right - (b.x + b.width), b.y - top, bottom - (b.y + b.height)];
  return {
    inside: gaps.every((g) => g >= -1),
    touches: gaps.some((g) => Math.abs(g) <= 1),
  };
}

/** Hands the scene's camera to the test. */
function CaptureCamera({ into }: { into: { current: Camera | null } }) {
  const camera = useThree((s) => s.camera);
  useLayoutEffect(() => {
    into.current = camera;
  }, [into, camera]);
  return null;
}

function direction(camera: Camera): number[] {
  return camera
    .getWorldDirection(new Vector3())
    .toArray()
    .map((n) => Math.round(n * 1e6) / 1e6);
}

describe('camera.frame', () => {
  for (const [entityId, padding] of [
    ['plot-3', 0.1],
    ['occluder-wall', 0.25],
    ['plot-9', 0],
  ] as const) {
    it(`fills the inset of ${padding} with ${entityId}'s projected bounds, keeping the view direction`, async () => {
      const camera: { current: Camera | null } = { current: null };
      mounted = await mount((registry) => (
        <TenBoxes registry={registry} pose={POSE_A}>
          <CaptureCamera into={camera} />
        </TenBoxes>
      ));
      const before = direction(camera.current as Camera);
      const answer = await invoke(mounted, 'scene:city', 'camera.frame', { entityId, padding });
      expect(answer.success).toBe(true);
      const result = answer.result as {
        projectedBounds: ScreenRect;
        padding: number;
        fills: boolean;
      };
      expect(result.fills).toBe(true);
      const bounds = mounted.scene().entities.find((e) => e.id === entityId)?.projectedBounds;
      expect([result.padding, result.projectedBounds]).toEqual([padding, bounds]);
      expect(fitsInset(bounds as ScreenRect, padding)).toEqual({ inside: true, touches: true });
      expect(direction(camera.current as Camera)).toEqual(before);
    });
  }

  it('uses a padding of 0.1 by default', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', { entityId: 'plot-5' });
    const result = answer.result as {
      projectedBounds: ScreenRect;
      padding: number;
      fills: boolean;
    };
    expect([result.padding, result.fills]).toEqual([0.1, true]);
    expect(fitsInset(result.projectedBounds, 0.1)).toEqual({ inside: true, touches: true });
  });

  it('frames with an orthographic camera by its zoom, keeping the view direction', async () => {
    const camera: { current: Camera | null } = { current: null };
    mounted = await mount(
      (registry) => (
        <>
          <Cam position={[3, 4, 10]} target={[0, 0, 0]} />
          <CaptureCamera into={camera} />
          <SceneBridge id="city" registry={registry}>
            <Box id="crate" position={[2, 0, -1]} size={[1, 2, 1]} />
          </SceneBridge>
        </>
      ),
      { r3f: { orthographic: true } }
    );
    const before = direction(camera.current as Camera);
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', {
      entityId: 'crate',
      padding: 0.2,
    });
    const result = answer.result as {
      projectedBounds: ScreenRect;
      camera: { type: string };
      fills: boolean;
    };
    expect([result.camera.type, result.fills]).toEqual(['OrthographicCamera', true]);
    expect(direction(camera.current as Camera)).toEqual(before);
    expect(fitsInset(result.projectedBounds, 0.2)).toEqual({ inside: true, touches: true });
  });

  it('refuses entity_not_found for an unregistered entity', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    // Through the route handler itself, the door every transport reaches.
    const response = (await mounted.handlers.invokeComponentAction('scene:city', 'camera.frame', {
      entityId: 'plot-42',
    })) as { data: ActionAnswer };
    const answer = response.data;
    expect([answer.success, answer.code, answer.failureDetails?.context?.entityId]).toEqual([
      false,
      'entity_not_found',
      'plot-42',
    ]);
  });

  it('refuses entity_hidden for a hidden entity', async () => {
    mounted = await mount((registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={registry}>
          <Box id="ghost" visible={false} />
        </SceneBridge>
      </>
    ));
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', { entityId: 'ghost' });
    expect([answer.success, answer.code]).toEqual([false, 'entity_hidden']);
  });

  it('refuses invalid_params for a padding past 0.45', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', {
      entityId: 'plot-3',
      padding: 0.5,
    });
    expect([answer.success, answer.code]).toEqual([false, 'invalid_params']);
  });

  it('says fills: false when the near plane stops the camera before the bounds reach the inset', async () => {
    mounted = await mount((registry) => (
      <>
        <Cam position={[0, 0, 20]} fov={170} near={5} />
        <SceneBridge id="city" registry={registry}>
          <Box id="pebble" size={[1, 1, 1]} />
        </SceneBridge>
      </>
    ));
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', { entityId: 'pebble' });
    const result = answer.result as { projectedBounds: ScreenRect; fills: boolean };
    expect([answer.success, result.fills]).toEqual([true, false]);
    expect(fitsInset(result.projectedBounds, 0.1)).toEqual({ inside: true, touches: false });
  });

  it('refuses entity_exceeds_frustum when no distance between the planes holds the entity', async () => {
    mounted = await mount((registry) => (
      <>
        <Cam position={[0, 0, 5]} far={10} />
        <SceneBridge id="city" registry={registry}>
          <Box id="mountain" size={[40, 40, 40]} />
        </SceneBridge>
      </>
    ));
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', { entityId: 'mountain' });
    expect([answer.success, answer.code]).toEqual([false, 'entity_exceeds_frustum']);
  });

  it('refuses entity_has_no_bounds for an entity that draws no geometry', async () => {
    mounted = await mount((registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={registry}>
          <GroupEntity id="empty-lot" />
        </SceneBridge>
      </>
    ));
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', { entityId: 'empty-lot' });
    expect([answer.success, answer.code, answer.error]).toEqual([
      false,
      'entity_has_no_bounds',
      'entity "empty-lot" draws no visible geometry, so there is nothing to frame',
    ]);
  });

  // A declared child entity's CPU place is no part of its undeclared group's
  // bounds (plan
  // 2026-12-10-ui-bridge-scene-gpu-driven-geometry-neither-occludes-nor-picks),
  // so the group is framed by its own base, 6 units from the child.
  function crowd(gpuDriven: boolean) {
    return mount((registry) => (
      <>
        <Cam position={[0, 0, 10]} />
        <SceneBridge id="city" registry={registry}>
          <GroupEntity id="crowd">
            <mesh name="crowd-base">
              <boxGeometry args={[2, 2, 2]} />
              <meshBasicMaterial />
            </mesh>
            <ShaderBox position={[6, 0, 0]} gpuDriven={gpuDriven} />
          </GroupEntity>
        </SceneBridge>
      </>
    ));
  }

  it("frames an undeclared group by its own base, leaving a declared child's CPU place out", async () => {
    mounted = await crowd(true);
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', {
      entityId: 'crowd',
      padding: 0.1,
    });
    const result = answer.result as { projectedBounds: ScreenRect; fills: boolean };
    expect([answer.success, result.fills]).toEqual([true, true]);
    expect(fitsInset(result.projectedBounds, 0.1)).toEqual({ inside: true, touches: true });
    // The base alone, about as wide as it is tall.
    expect(result.projectedBounds.width / result.projectedBounds.height).toBeLessThan(1.5);
  });

  it("frames the same group across its child undeclared (the control: the child's place counts)", async () => {
    mounted = await crowd(false);
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', {
      entityId: 'crowd',
      padding: 0.1,
    });
    const result = answer.result as { projectedBounds: ScreenRect };
    expect(answer.success).toBe(true);
    // Base and child together: 8 units wide, 2 tall.
    expect(result.projectedBounds.width / result.projectedBounds.height).toBeGreaterThan(2);
  });

  it('refuses entity_has_no_bounds for a group whose only geometry is a declared child entity', async () => {
    mounted = await mount((registry) => (
      <>
        <Cam position={[0, 0, 10]} />
        <SceneBridge id="city" registry={registry}>
          <GroupEntity id="crowd">
            <ShaderBox />
          </GroupEntity>
        </SceneBridge>
      </>
    ));
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', { entityId: 'crowd' });
    expect([answer.success, answer.code, answer.error]).toEqual([
      false,
      'entity_has_no_bounds',
      'entity "crowd" has no visible CPU geometry of its own to frame (a gpuDriven child entity\'s does not count)',
    ]);
  });

  it('frames the same group by that child undeclared (the control)', async () => {
    mounted = await mount((registry) => (
      <>
        <Cam position={[0, 0, 10]} />
        <SceneBridge id="city" registry={registry}>
          <GroupEntity id="crowd">
            <ShaderBox gpuDriven={false} />
          </GroupEntity>
        </SceneBridge>
      </>
    ));
    const answer = await invoke(mounted, 'scene:city', 'camera.frame', { entityId: 'crowd' });
    expect([answer.success, (answer.result as { fills: boolean }).fills]).toEqual([true, true]);
  });

  // A declared entity framed directly keeps its own CPU geometry's bounds: the
  // skip is for an undeclared entity's declared children only.
  for (const gpuDriven of [true, false]) {
    it(`frames ${gpuDriven ? 'a declared entity' : 'an undeclared entity (the control)'} by its own CPU geometry`, async () => {
      mounted = await mount((registry) => (
        <>
          <Cam position={[0, 0, 10]} />
          <SceneBridge id="city" registry={registry}>
            <ShaderBox gpuDriven={gpuDriven} />
          </SceneBridge>
        </>
      ));
      const answer = await invoke(mounted, 'scene:city', 'camera.frame', {
        entityId: 'shader-moved',
        padding: 0.1,
      });
      // Settle the refusal first, so a regression names its code rather than
      // failing on a missing result.
      expect([answer.success, answer.code]).toEqual([true, undefined]);
      const result = answer.result as {
        projectedBounds: ScreenRect;
        visibility: string;
        fills: boolean;
      };
      expect([answer.success, result.visibility, result.fills]).toEqual([
        true,
        gpuDriven ? 'unmeasured' : 'visible',
        true,
      ]);
      expect(fitsInset(result.projectedBounds, 0.1)).toEqual({ inside: true, touches: true });
    });
  }
});
