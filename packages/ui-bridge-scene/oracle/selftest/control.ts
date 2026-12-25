/**
 * What `scene-oracle.mjs selftest --certify` reads off a self-test run: each
 * test that carries a D10 control records it, once its assertions have held.
 */
import { TestRunner } from 'vitest';
import { seedList } from '../generator/index';

export interface ControlRecord {
  control: string;
  /** The family it certifies, or `*` for one that certifies the oracle as a whole. */
  family: string;
  /** What was counted, as the report prints it. */
  counts: string;
}

declare module 'vitest' {
  interface TaskMeta {
    oracle?: ControlRecord[];
  }
}

export function passed(control: string, family: string, counts: string): void {
  const { meta } = TestRunner.getCurrentTest()!;
  (meta.oracle ??= []).push({ control, family, counts });
}

const ALPHA = 0.05;
const MR_MAX = 0.01;

/** D10's N_0: with no miss in this many cases, the miss rate is under 1% at level 5%. */
export const sampleSize = (bar: number): number =>
  Math.max(bar, Math.ceil(Math.log(ALPHA) / Math.log(1 - MR_MAX)));

/** The dry-run stream: fixed in the plain suite, drawn from the head sha when certifying. */
export const drySeeds = (control: string, family: string, count: number): string[] =>
  seedList(
    'scene-oracle-dry',
    process.env.SCENE_ORACLE_DRY_SHA ?? 'selftest',
    control,
    family,
    'x',
    count
  );
