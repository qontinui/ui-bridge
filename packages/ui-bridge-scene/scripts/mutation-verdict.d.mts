/**
 * The tests a mutant must fail: its required file, and the full names of the
 * tests there it must fail. Every string is non-empty:
 * scripts/mutation-check.mjs refuses an empty one.
 */
export interface MutantTests {
  requiredFile: string;
  kills: [string, ...string[]];
}

export declare function mutationVerdict(
  report: unknown,
  packageDir: string,
  mutant: MutantTests
): { code: 0 | 1 | 3; counted: string[]; missed: string[]; other: string[]; message: string };
