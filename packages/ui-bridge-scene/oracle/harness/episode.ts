/**
 * The episode API (D11). `reset` builds the world and returns its first
 * observation; `step` fixes the predicted change from the world's own rules,
 * runs the action through the bridge, and reads the observed change. The read
 * follows a rendered frame, so it is of the current world. The shape imitates
 * Gymnasium; nothing of it is imported.
 */
import type { OracleCase, Step } from '../case/schema';
import { Run, outcomeOf, type Outcome, type StepEffect, type Verdict } from '../compare/compare';
import type { Bridge, BridgeSession, Observation } from '../compare/observation';
import { generate } from '../generator/index';
import { realBridge } from './real-bridge';

export interface Reset {
  case: OracleCase;
  observation: Observation;
}

export interface StepResult extends Partial<StepEffect> {
  observation: Observation;
  /** This step's verdicts. */
  verdicts: Verdict[];
  /** The episode's outcome so far. */
  outcome: Outcome;
}

export interface Episode {
  reset(seed: string, family: string, lane: 'L0'): Promise<Reset>;
  step(action: Step): Promise<StepResult>;
  close(): Promise<void>;
}

export function episode(bridge: Bridge = realBridge): Episode {
  let live: { c: OracleCase; session: BridgeSession; run: Run } | null = null;
  const close = async () => {
    const open = live;
    live = null;
    await open?.session.close();
  };
  return {
    async reset(seed, family, lane) {
      if (lane !== 'L0') throw new Error(`lane ${String(lane)} is not built`);
      await close();
      const c = generate(family, seed);
      const session = await bridge.open(c);
      live = { c, session, run: new Run(c, session) };
      return { case: c, observation: await session.snapshot() };
    },
    async step(action) {
      if (!live) throw new Error('step before reset');
      const { c, session, run } = live;
      const result = await run.step(action);
      return {
        ...result,
        observation: await session.snapshot(),
        outcome: outcomeOf(c, run.verdicts),
      };
    },
    close,
  };
}
