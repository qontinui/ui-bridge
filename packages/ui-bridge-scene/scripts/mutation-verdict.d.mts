export declare const REQUIRED_FILE: string;
export declare function mutationVerdict(
  report: unknown,
  packageDir: string,
  requiredFile?: string
): { code: 0 | 1 | 3; counted: string[]; other: string[]; message: string };
