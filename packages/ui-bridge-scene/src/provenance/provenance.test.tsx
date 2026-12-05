/**
 * Provenance (5): frame, camera, world clock and renderer identity.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { POSE_A, POSE_B, TenBoxes, createFixtureClock } from '../fixtures/ten-boxes';
import { invoke, mount, type Mounted } from '../test-support/mount';

let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

describe('provenance', () => {
  it('advances frame by exactly n after advanceFrames(n)', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    expect(mounted.scene().provenance.frame).toBe(0);
    await mounted.renderer.advanceFrames(7, 1 / 60);
    expect(mounted.scene().provenance.frame).toBe(7);
  });

  it('reports the literal pose after camera.set', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'camera.set', {
      position: [...POSE_B.position],
      target: [...POSE_B.target],
      fov: POSE_B.fov,
    });
    const expected = {
      type: 'PerspectiveCamera',
      position: [14, 3, 8],
      quaternion: [-0.150864, 0, 0, 0.988554],
      near: 0.1,
      far: 100,
      zoom: 1,
      fov: 50,
    };
    expect(answer.result).toEqual({ camera: expected });
    expect(mounted.scene().provenance.camera).toEqual(expected);
  });

  it('reads worldTick and sunPosition from the fixture clock', async () => {
    const clock = createFixtureClock(40);
    mounted = await mount((registry) => <TenBoxes registry={registry} clock={clock} />);
    await mounted.renderer.advanceFrames(2, 1 / 60);
    const p = mounted.scene().provenance;
    expect([p.worldTick, p.sunPosition, p.worldClockReason]).toEqual([
      42,
      [42, 50, -42],
      undefined,
    ]);
  });

  it('reads null worldTick and sunPosition with no-world-clock when the app has no clock', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} />);
    const p = mounted.scene().provenance;
    expect([p.worldTick, p.sunPosition, p.worldClockReason]).toEqual([
      null,
      null,
      'no-world-clock',
    ]);
  });

  it('reads renderer null with a reason at L0', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} />);
    const p = mounted.scene().provenance;
    expect([p.renderer, p.rendererReason, p.backend]).toEqual([
      null,
      'webgl-debug-renderer-info-unavailable',
      'webgl2',
    ]);
  });
});
