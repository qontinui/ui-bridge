/** The tests a mutant must fail: its required file, and the patterns a killing test's full name matches. */
export interface MutantTests {
  requiredFile: string;
  kills: RegExp[];
}

export declare function mutationVerdict(
  report: unknown,
  packageDir: string,
  mutant: MutantTests
): { code: 0 | 1 | 3; counted: string[]; other: string[]; message: string };
