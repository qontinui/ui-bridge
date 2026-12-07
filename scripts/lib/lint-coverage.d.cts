/**
 * Types for `lint-coverage.cjs`, for its TypeScript consumers (the
 * `redaction-surface.lint-coverage` test). Typed beside the module rather than
 * by `allowJs`, as `test-support/*.d.mts` are. Only the members a TypeScript
 * consumer imports are declared; keep them in step with the module's JSDoc.
 */
declare const lintCoverage: {
  /** The problems with the lint job's coverage of the guarded files; `[]` means none. */
  lintCoverageProblems(opts: {
    /** Repo-relative files some guard block reaches. */
    guardedFiles: string[];
    /** The root package.json text. */
    packageJson: string;
    /** The CI workflow that holds the lint job. */
    workflow: { rel: string; text: string };
    /** That job's id (`lint-and-test`). */
    job: string;
  }): string[];
};

export = lintCoverage;
