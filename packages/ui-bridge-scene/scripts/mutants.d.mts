import type { MutantTests } from './mutation-verdict.mjs';

/**
 * One line a mutant swaps: the original expression for the mutant one. Every
 * string is non-empty: scripts/mutation-check.mjs refuses an empty one.
 */
export interface MutationSite {
  file: string;
  site: string;
  original: string;
  /** Holds the `MUTANT` marker, by which the next run finds a mutant that a killed run left. */
  mutant: `${string}MUTANT${string}`;
}

export interface Mutant extends MutantTests {
  sites: [MutationSite, ...MutationSite[]];
  suite: 'unit' | 'smoke' | 'oracle';
  /** oracle/mutants.json only: why no oracle test can fail on it. */
  survives?: string;
}

export declare const MUTANTS: Record<
  | 'occluder-filter'
  | 'pointer-interceptor'
  | 'pointer-interceptor-gpu-owned'
  | 'pointer-interceptor-own-hit'
  | 'readback-ablation'
  | 'readback-loss'
  | 'readback-stability'
  | 'readback-read-order',
  Mutant
>;
