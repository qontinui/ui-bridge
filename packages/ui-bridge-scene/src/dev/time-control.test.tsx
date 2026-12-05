/**
 * Time control (5 of 6; the opt-in refusal is in
 * time-control.disabled.test.tsx, because the dev-controls opt-in lasts for
 * the life of the realm and this file opts in).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { enableDevControls } from '@qontinui/ui-bridge';
import { POSE_A, TenBoxes, createFixtureClock, type FixtureClock } from '../fixtures/ten-boxes';
import type { SceneRuntime } from '../registry/scene-runtime';
import { invoke, mount, type Mounted } from '../test-support/mount';
import { CaptureRuntime } from '../test-support/scene-parts';
import { enableSceneTimeControl } from './index';
import type { SceneTimeControl } from './types';

let mounted: Mounted | null = null;
let control: SceneTimeControl | null = null;

beforeAll(() => {
  enableDevControls('explicit');
});

afterEach(async () => {
  if (control?.enabled) control.dispose();
  control = null;
  await mounted?.renderer.unmount();
  mounted = null;
});

async function setup(): Promise<{
  m: Mounted;
  clock: FixtureClock;
  runtime: { current: SceneRuntime | null };
}> {
  const clock = createFixtureClock(0);
  control = enableSceneTimeControl('city', clock);
  const runtime: { current: SceneRuntime | null } = { current: null };
  mounted = await mount((registry) => (
    <TenBoxes registry={registry} pose={POSE_A} clock={clock}>
      <CaptureRuntime into={runtime} />
    </TenBoxes>
  ));
  return { m: mounted, clock, runtime };
}

function frameAndTick(m: Mounted): [number, number | null] {
  const p = m.scene().provenance;
  return [p.frame, p.worldTick];
}

describe('time control', () => {
  it('freeze stops frame', async () => {
    const { m } = await setup();
    await m.renderer.advanceFrames(3, 1 / 60);
    expect(frameAndTick(m)).toEqual([3, 3]);
    const answer = await invoke(m, 'scene:city', 'time.freeze');
    expect(answer.success).toBe(true);
    await m.renderer.advanceFrames(5, 1 / 60);
    expect(frameAndTick(m)).toEqual([3, 3]);
  });

  it('step({ n: 3 }) while frozen moves both frame and tick by exactly 3', async () => {
    const { m } = await setup();
    await m.renderer.advanceFrames(2, 1 / 60);
    await invoke(m, 'scene:city', 'time.freeze');
    const answer = await invoke(m, 'scene:city', 'time.step', { n: 3 });
    expect(answer.result).toEqual({
      frozen: true,
      frame: 5,
      worldTick: 5,
      sunPosition: [5, 50, -5],
    });
    expect(frameAndTick(m)).toEqual([5, 5]);
  });

  it('refuses step while unfrozen with time_not_frozen', async () => {
    const { m } = await setup();
    const answer = await invoke(m, 'scene:city', 'time.step', { n: 3 });
    expect([answer.success, answer.code, answer.error]).toEqual([
      false,
      'time_not_frozen',
      'freeze the scene before stepping it',
    ]);
    expect(frameAndTick(m)).toEqual([0, 0]);
  });

  it('setWorldTime moves both the tick and the sun position', async () => {
    const { m } = await setup();
    await invoke(m, 'scene:city', 'time.freeze');
    await invoke(m, 'scene:city', 'time.setWorldTime', { t: 500 });
    const p = m.scene().provenance;
    expect([p.worldTick, p.sunPosition]).toEqual([500, [500, 50, -500]]);
  });

  it('declares all four actions write, and resume restarts the loop', async () => {
    const { m, runtime } = await setup();
    const effects = m.registry
      .getComponent('scene:city')
      ?.actions.filter((a) => a.id.startsWith('time.'))
      .map((a) => [a.id, a.effect]);
    expect(effects).toEqual([
      ['time.freeze', 'write'],
      ['time.step', 'write'],
      ['time.setWorldTime', 'write'],
      ['time.resume', 'write'],
    ]);
    expect(m.scene().capabilities.timeControl).toBe(true);
    // The test renderer runs its loop as `never`; resume restores exactly that.
    expect(runtime.current?.loop.frameloop()).toBe('never');
    await invoke(m, 'scene:city', 'time.freeze');
    await m.renderer.advanceFrames(2, 1 / 60);
    expect(frameAndTick(m)).toEqual([0, 0]);
    const answer = await invoke(m, 'scene:city', 'time.resume');
    expect((answer.result as { frozen: boolean }).frozen).toBe(false);
    expect(runtime.current?.loop.frameloop()).toBe('never');
    await m.renderer.advanceFrames(4, 1 / 60);
    expect(frameAndTick(m)).toEqual([4, 4]);
  });
});
