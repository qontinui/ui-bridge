/**
 * SB-C9 and SB-C10 on the real bridge, each as the clause states it. No L0
 * family steps the clock yet, so these fixed worlds stand in for one.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openTimed, type TimedScene } from '../harness/timed';

let scene: TimedScene;
beforeEach(async () => {
  scene = await openTimed();
  await scene.settle();
});
afterEach(() => scene.close());

const at = () => {
  const { frame, worldTick, token, camera } = scene.entry().provenance;
  return { frame, worldTick, token, camera };
};
const freeze = async () => {
  expect((await scene.component('time.freeze', {})).refused).toBeUndefined();
};
const AWAY = { position: [3, 4, 5], target: [0, 0, 0] };

describe('SB-C9 time', () => {
  it('a frozen scene advances no frame and no tick', async () => {
    await freeze();
    const before = at();
    for (let i = 0; i < 3; i++) await scene.settle();
    expect(at()).toEqual(before);
  });

  it.each([1, 3, 7])('step{n: %i} advances exactly n frames and n ticks', async (n) => {
    await freeze();
    const before = at();
    expect((await scene.component('time.step', { n })).refused).toBeUndefined();
    const after = at();
    expect([after.frame - before.frame, after.worldTick! - before.worldTick!]).toEqual([n, n]);
  });

  it('a step of a running scene is refused and advances nothing', async () => {
    const before = at();
    expect((await scene.component('time.step', { n: 2 })).refused).toBe('time_not_frozen');
    expect(at()).toEqual(before);
  });

  it('setWorldTime sets the tick', async () => {
    await freeze();
    expect((await scene.component('time.setWorldTime', { t: 500 })).refused).toBeUndefined();
    expect(at().worldTick).toBe(500);
  });
});

describe('SB-C10 freshness', () => {
  it('the token stays while nothing it covers changes', () => {
    expect(at().token).toBe(at().token);
  });

  it('the token changes when only the world tick does', () => {
    const before = at();
    scene.clock.ticks++;
    const after = at();
    expect({ ...after, worldTick: before.worldTick, token: before.token }).toEqual(before);
    expect(after.token).not.toBe(before.token);
  });

  it('the token changes when only the camera moves', async () => {
    await freeze();
    // Straight along the view: the position moves and the orientation stays.
    const before = at();
    const [x, y, z] = before.camera.position;
    const pose = { position: [x, y, z + 1], target: [x, y, z - 10] };
    expect((await scene.component('camera.set', pose)).refused).toBeUndefined();
    const after = at();
    expect([after.frame, after.worldTick]).toEqual([before.frame, before.worldTick]);
    expect(after.camera.quaternion).toEqual(before.camera.quaternion);
    expect(after.token).not.toBe(before.token);
  });

  it('a stale ifToken is refused before the action runs', async () => {
    const stale = at().token;
    await scene.settle();
    const before = at();
    const answer = await scene.component('camera.set', { ...AWAY, ifToken: stale });
    expect(answer.refused).toBe('scene_token_stale');
    expect(at()).toEqual(before);
  });

  it('the current ifToken is accepted', async () => {
    const answer = await scene.component('camera.set', { ...AWAY, ifToken: at().token });
    expect(answer.refused).toBeUndefined();
    expect(at().camera.position).toEqual(AWAY.position);
  });
});
