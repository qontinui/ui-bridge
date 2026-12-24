/** `reset` / `step`: one prediction per step, fixed before the action runs. */
import { afterEach, describe, expect, it } from 'vitest';
import { ceilingBridge } from '../compare/ceiling';
import { degenerate } from '../compare/degenerate';
import { generate, seedList } from '../generator/index';
import { episode, type Episode } from '../harness/episode';
import { realBridge } from '../harness/real-bridge';
import type { Step } from '../case/schema';

type Action = Extract<Step, { op: 'entityAction' }>;

/** The first seed whose world has an action with an effect. */
function seedWithEffect(): { seed: string; action: Action } {
  for (const seed of seedList('scene-oracle-dry', 'selftest', 'episode', 'entities', 'x', 50)) {
    const c = generate('entities-actions', seed);
    const action = c.steps.find(
      (s): s is Action =>
        s.op === 'entityAction' &&
        c.entities.find((e) => e.id === s.entity)!.actions!.find((a) => a.id === s.action)!.rule
          .type !== 'none'
    );
    if (action) return { seed, action };
  }
  throw new Error('no seed with an effect');
}

let live: Episode | null = null;
afterEach(async () => {
  await live?.close();
  live = null;
});

describe('episode', () => {
  const { seed, action } = seedWithEffect();

  it.each([ceilingBridge, realBridge])('reset observes, step confirms ($name)', async (bridge) => {
    live = episode(bridge);
    const first = await live.reset(seed, 'entities-actions', 'L0');
    expect(first.observation.entities.map((e) => e.id).sort()).toEqual(
      first.case.entities.map((e) => e.id).sort()
    );
    const r = await live.step(action);
    expect(r.effect).toBe('confirmed');
    expect(r.predicted!.length).toBeGreaterThan(0);
    expect(r.observed).toEqual(r.predicted);
    expect(r.observation).not.toEqual(first.observation);
  });

  it('a dropped effect reads missing_effect, with the prediction kept', async () => {
    live = episode(degenerate('effect-dropped', ceilingBridge));
    await live.reset(seed, 'entities-actions', 'L0');
    const r = await live.step(action);
    expect(r.effect).toBe('missing_effect');
    expect(r.predicted!.length).toBeGreaterThan(0);
    expect(r.observed).toEqual([]);
    expect(r.outcome).toBe('FAIL');
  });

  it('a new reset replaces the world', async () => {
    live = episode(ceilingBridge);
    await live.reset(seed, 'entities-actions', 'L0');
    await live.step(action);
    const again = await live.reset(seed, 'entities-actions', 'L0');
    expect((await live.step({ op: 'snapshot' })).outcome).toBe('PASS');
    expect(again.observation.entities.length).toBeGreaterThan(0);
  });

  it('refuses a step before reset and a lane that is not built', async () => {
    await expect(episode(ceilingBridge).step({ op: 'snapshot' })).rejects.toThrow(/reset/);
    await expect(
      episode(ceilingBridge).reset(seed, 'entities-actions', 'L1' as 'L0')
    ).rejects.toThrow(/L1/);
  });
});
