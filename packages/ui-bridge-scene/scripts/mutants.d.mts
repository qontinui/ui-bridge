import type { MutantTests } from './mutation-verdict.mjs';

/** One line a mutant swaps: the original expression for the mutant one. */
export interface MutationSite {
  file: string;
  site: string;
  original: string;
  mutant: string;
}

export interface Mutant extends MutantTests {
  sites: MutationSite[];
  suite: 'unit' | 'smoke';
}

export declare const MUTANTS: Record<
  | 'occluder-filter'
  | 'readback-ablation'
  | 'readback-loss'
  | 'readback-stability'
  | 'readback-read-order',
  Mutant
>;
