/**
 * Time control (19 of 20; the opt-in refusal is in
 * time-control.disabled.test.tsx, because the dev-controls opt-in lasts for
 * the life of the realm and this file opts in). The last fourteen are plan
 * 2026-12-06-game-bridge-followups-scene-adapter Phase 2: the frozen flag
 * and scene time in provenance, and a clock whose controls answer later
 * (two, a rejected resume and a detach during a resume, folded in from
 * Phase 2's review into Phase 9).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableDevControls } from '@qontinui/ui-bridge';
import {
  POSE_A,
  TenBoxes,
  createAsyncFixtureClock,
  createFixtureClock,
  type AsyncFixtureClock,
  type FixtureClock,
} from '../fixtures/ten-boxes';
import { FRAME_SECONDS, type SceneRuntime } from '../registry/scene-runtime';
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

async function setup<C extends FixtureClock = FixtureClock>(
  clock: C = createFixtureClock(0) as C
): Promise<{
  m: Mounted;
  clock: C;
  runtime: { current: SceneRuntime | null };
}> {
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

/** `from` advanced by `n` frames the way `runFrames` advances it: one addition per frame. */
function framesAfter(from: number, n: number): number {
  let t = from;
  for (let i = 0; i < n; i++) t += FRAME_SECONDS;
  return t;
}

describe('time control: provenance and an asynchronous clock', () => {
  it('provenance.frozen is true after time.freeze and false after time.resume', async () => {
    const { m } = await setup();
    expect(m.scene().provenance.frozen).toBe(false);
    await invoke(m, 'scene:city', 'time.freeze');
    expect(m.scene().provenance.frozen).toBe(true);
    await invoke(m, 'scene:city', 'time.resume');
    expect(m.scene().provenance.frozen).toBe(false);
  });

  it('sceneTime holds across snapshots while frozen and advances by exactly n frames on step', async () => {
    const { m } = await setup();
    const start = m.scene().provenance.sceneTime;
    expect(typeof start).toBe('number');
    await invoke(m, 'scene:city', 'time.freeze');
    await invoke(m, 'scene:city', 'time.step', { n: 2 });
    const before = m.scene().provenance.sceneTime;
    expect(before).toBe(framesAfter(start, 2));
    // A resume and a second freeze keep the loop clock's time, which R3F's
    // own setFrameloop would zero.
    await invoke(m, 'scene:city', 'time.resume');
    await invoke(m, 'scene:city', 'time.freeze');
    const frozen = m.scene().provenance.sceneTime;
    expect(frozen).toBe(before);
    await m.renderer.advanceFrames(4, 1 / 60);
    expect(m.scene().provenance.sceneTime).toBe(frozen);
    await invoke(m, 'scene:city', 'time.step', { n: 3 });
    expect(m.scene().provenance.sceneTime).toBe(framesAfter(frozen, 3));
  });

  it('with a clock that answers after a timer, step({ n: 3 }) runs three frames and three ticks before it answers', async () => {
    const { m, clock } = await setup(createAsyncFixtureClock(10));
    const frozen = await invoke(m, 'scene:city', 'time.freeze');
    expect(frozen.result).toMatchObject({ frozen: true, frame: 0, worldTick: 10 });
    const answer = await invoke(m, 'scene:city', 'time.step', { n: 3 });
    expect(answer.success).toBe(true);
    expect(answer.result).toEqual({
      frozen: true,
      frame: 3,
      worldTick: 13,
      sunPosition: [13, 50, -13],
    });
    expect(clock.calls).toEqual(['freeze', 'step', 'step', 'step']);
    // setWorldTime answers after the clock has set and its frame has rendered.
    const set = await invoke(m, 'scene:city', 'time.setWorldTime', { t: 70 });
    expect(set.result).toMatchObject({ frame: 4, worldTick: 70 });
    const resumed = await invoke(m, 'scene:city', 'time.resume');
    expect(resumed.result).toMatchObject({ frozen: false });
    expect(clock.calls.at(-1)).toBe('resume');
  });

  it('refuses a second time action while a step is pending with time_control_busy', async () => {
    const { m, clock } = await setup(createAsyncFixtureClock(0, { delayMs: 20 }));
    await invoke(m, 'scene:city', 'time.freeze');
    const stepping = invoke(m, 'scene:city', 'time.step', { n: 3 });
    await vi.waitFor(() => expect(clock.calls).toContain('step'));
    const second = await invoke(m, 'scene:city', 'time.resume');
    expect([second.success, second.code]).toEqual([false, 'time_control_busy']);
    expect(second.failureDetails?.context).toMatchObject({ pending: 'time.step' });
    // The pending step is untouched by the refusal, and still frozen.
    const answer = await stepping;
    expect(answer.result).toMatchObject({ frozen: true, frame: 3, worldTick: 3 });
    expect(m.scene().provenance.frozen).toBe(true);
    // Once it has answered, the next action runs.
    const after = await invoke(m, 'scene:city', 'time.resume');
    expect(after.success).toBe(true);
  });

  it('refuses a step whose clock answers without advancing its tick with world_tick_mismatch', async () => {
    const { m } = await setup(createAsyncFixtureClock(5, { ticksPerStep: 0 }));
    await invoke(m, 'scene:city', 'time.freeze');
    const answer = await invoke(m, 'scene:city', 'time.step', { n: 3 });
    expect([answer.success, answer.code]).toEqual([false, 'world_tick_mismatch']);
    expect(answer.failureDetails?.context).toMatchObject({
      expectedTick: 6,
      actualTick: 5,
      framesRun: 0,
    });
    expect(m.scene().provenance.frame).toBe(0);
  });

  it('names the frames already run when a later step drops its tick', async () => {
    // Steps 1 and 2 keep the contract; step 3 answers without advancing.
    const clock = createFixtureClock(0);
    let steps = 0;
    const flaky: FixtureClock = {
      ...clock,
      step: () => {
        steps++;
        if (steps < 3) clock.step();
        return Promise.resolve();
      },
    };
    const { m } = await setup(flaky);
    await invoke(m, 'scene:city', 'time.freeze');
    const answer = await invoke(m, 'scene:city', 'time.step', { n: 5 });
    expect([answer.success, answer.code]).toEqual([false, 'world_tick_mismatch']);
    expect(answer.failureDetails?.context).toMatchObject({
      expectedTick: 3,
      actualTick: 2,
      framesRun: 2,
    });
    expect(m.scene().provenance.frame).toBe(2);
  });

  it('ends a pending step at the next clock answer when the control is disposed, and holds the busy guard per clock', async () => {
    const clock = createAsyncFixtureClock(0, { delayMs: 20 });
    const { m } = await setup(clock);
    await invoke(m, 'scene:city', 'time.freeze');
    const stepping = invoke(m, 'scene:city', 'time.step', { n: 5 });
    await vi.waitFor(() => expect(clock.calls).toContain('step'));
    // Disposed and re-enabled over the same clock while the step is pending:
    // the new actions are still refused while the old step is in flight.
    if (control?.enabled) control.dispose();
    control = enableSceneTimeControl('city', clock);
    const second = await invoke(m, 'scene:city', 'time.freeze');
    expect([second.success, second.code]).toEqual([false, 'time_control_busy']);
    expect(second.failureDetails?.context).toMatchObject({ pending: 'time.step' });
    const answer = await stepping;
    expect([answer.success, answer.code]).toEqual([false, 'time_control_detached']);
    expect(answer.failureDetails?.context).toMatchObject({ framesRun: 0 });
    // Once the old step has answered, the new actions run.
    const after = await invoke(m, 'scene:city', 'time.freeze');
    expect(after.success).toBe(true);
  });

  it('refuses setWorldTime with time_control_detached when the control is disposed while the clock sets', async () => {
    const clock = createAsyncFixtureClock(0, { delayMs: 20 });
    const { m } = await setup(clock);
    const setting = invoke(m, 'scene:city', 'time.setWorldTime', { t: 9 });
    await vi.waitFor(() => expect(clock.calls).toContain('setTime'));
    if (control?.enabled) control.dispose();
    control = null;
    const answer = await setting;
    expect([answer.success, answer.code]).toEqual([false, 'time_control_detached']);
    expect(m.scene().provenance.frame).toBe(0);
  });

  it('gives the loop back and answers the freeze error when the clock fails to freeze', async () => {
    const clock = createFixtureClock(0);
    const failing: FixtureClock = {
      ...clock,
      freeze: () => Promise.reject(new Error('the kernel refused to freeze')),
    };
    const { m, runtime } = await setup(failing);
    const answer = await invoke(m, 'scene:city', 'time.freeze');
    expect(answer.success).toBe(false);
    expect(answer.error).toContain('the kernel refused to freeze');
    expect(m.scene().provenance.frozen).toBe(false);
    expect(runtime.current?.loop.frameloop()).toBe('never');
    await m.renderer.advanceFrames(2, 1 / 60);
    expect(m.scene().provenance.frame).toBe(2);
  });

  it('keeps the freeze error when the roll-back resume throws synchronously', async () => {
    const clock = createFixtureClock(0);
    const failing: FixtureClock = {
      ...clock,
      freeze: () => Promise.reject(new Error('the kernel refused to freeze')),
      resume: () => {
        throw new Error('resume threw');
      },
    };
    const { m } = await setup(failing);
    const answer = await invoke(m, 'scene:city', 'time.freeze');
    expect(answer.success).toBe(false);
    expect(answer.error).toContain('the kernel refused to freeze');
    expect(m.scene().provenance.frozen).toBe(false);
  });

  it('detaches cleanly from a frozen scene whose clock resume throws synchronously', async () => {
    const clock = createFixtureClock(0);
    const throwing: FixtureClock = {
      ...clock,
      resume: () => {
        throw new Error('resume threw');
      },
    };
    const { m } = await setup(throwing);
    await invoke(m, 'scene:city', 'time.freeze');
    expect(m.scene().provenance.frozen).toBe(true);
    if (control?.enabled) control.dispose();
    control = null;
    expect([m.scene().capabilities.timeControl, m.scene().provenance.frozen]).toEqual([
      false,
      false,
    ]);
  });

  it('keeps the scene frozen when the clock rejects a resume, and a retried resume asks the clock again', async () => {
    const clock = createAsyncFixtureClock(0, { delayMs: 1 });
    let rejectNext = true;
    const flaky: AsyncFixtureClock = {
      ...clock,
      resume: async () => {
        await clock.resume();
        if (rejectNext) {
          rejectNext = false;
          throw new Error('the kernel refused to resume');
        }
      },
    };
    const { m, runtime } = await setup(flaky);
    await invoke(m, 'scene:city', 'time.freeze');
    const refused = await invoke(m, 'scene:city', 'time.resume');
    expect(refused.success).toBe(false);
    expect(refused.error).toContain('the kernel refused to resume');
    // The clock did not resume, so the scene still reads, and is, frozen.
    expect(m.scene().provenance.frozen).toBe(true);
    expect(runtime.current?.loop.frameloop()).toBe('never');
    const retried = await invoke(m, 'scene:city', 'time.resume');
    expect(retried.result).toMatchObject({ frozen: false });
    expect(clock.calls).toEqual(['freeze', 'resume', 'resume']);
    expect(m.scene().provenance.frozen).toBe(false);
  });

  it('refuses a resume with time_control_detached when the control is disposed while the clock resumes, asking the clock once and leaving a later freeze alone', async () => {
    const clock = createAsyncFixtureClock(0, { delayMs: 20 });
    const { m, runtime } = await setup(clock);
    await invoke(m, 'scene:city', 'time.freeze');
    const resuming = invoke(m, 'scene:city', 'time.resume');
    await vi.waitFor(() => expect(clock.calls).toEqual(['freeze', 'resume']));
    if (control?.enabled) control.dispose();
    // The detach gives the loop back at once, without a second resume.
    expect(m.scene().provenance.frozen).toBe(false);
    // A new control, over another clock, freezes the scene before the old
    // resume answers.
    const next = createAsyncFixtureClock(0, { delayMs: 1 });
    control = enableSceneTimeControl('city', next);
    await vi.waitFor(() => expect(m.scene().capabilities.timeControl).toBe(true));
    expect((await invoke(m, 'scene:city', 'time.freeze')).success).toBe(true);
    const answer = await resuming;
    expect([answer.success, answer.code]).toEqual([false, 'time_control_detached']);
    expect(clock.calls).toEqual(['freeze', 'resume']);
    expect(m.scene().provenance.frozen).toBe(true);
    expect(runtime.current?.loop.frameloop()).toBe('never');
  });

  it('refuses a freeze with time_control_detached when the control is disposed while the clock freezes', async () => {
    const clock = createAsyncFixtureClock(0, { delayMs: 20 });
    const { m } = await setup(clock);
    const freezing = invoke(m, 'scene:city', 'time.freeze');
    await vi.waitFor(() => expect(clock.calls).toContain('freeze'));
    if (control?.enabled) control.dispose();
    control = null;
    const answer = await freezing;
    expect([answer.success, answer.code]).toEqual([false, 'time_control_detached']);
    expect(m.scene().provenance.frozen).toBe(false);
    // The detach asked the clock to resume after its freeze.
    await vi.waitFor(() => expect(clock.calls).toEqual(['freeze', 'resume']));
  });
});
