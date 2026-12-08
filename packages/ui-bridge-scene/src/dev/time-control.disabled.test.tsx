/**
 * Time control (1 of 6): without the dev-controls opt-in nothing is
 * registered and the answer is `capability_unavailable_in_build`. Its own
 * file, because no other test here may have opted the realm in.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { devControlsEnabled } from '@qontinui/ui-bridge';
import { POSE_A, TenBoxes, createFixtureClock } from '../fixtures/ten-boxes';
import { invoke, mount, type Mounted } from '../test-support/mount';
import { enableSceneTimeControl } from './index';

let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

describe('time control without the dev-controls opt-in', () => {
  it('registers nothing and answers capability_unavailable_in_build', async () => {
    expect(devControlsEnabled()).toBe(false);
    const clock = createFixtureClock(0);
    const result = enableSceneTimeControl('city', clock);
    expect([
      result.enabled,
      'code' in result ? result.code : null,
      'reason' in result ? result.reason : null,
    ]).toEqual([false, 'capability_unavailable_in_build', 'dev_controls_disabled']);
    mounted = await mount((registry) => (
      <TenBoxes registry={registry} pose={POSE_A} clock={clock} />
    ));
    expect(mounted.registry.getComponent('scene:city')?.actions.map((a) => a.id)).toEqual([
      'pick',
      'camera.set',
      'readback',
      'expect',
      'camera.frame',
      'pointerTarget',
    ]);
    expect(mounted.scene().capabilities.timeControl).toBe(false);
    const answer = await invoke(mounted, 'scene:city', 'time.freeze');
    expect(answer.success).toBe(false);
  });
});
