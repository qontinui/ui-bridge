/**
 * Types for `additive-guard-block.cjs`, for its TypeScript consumers (the
 * `redaction-surface.additive-guard` test). Typed beside the module rather
 * than by `allowJs`, as `test-support/*.d.mts` are. Only the members a
 * TypeScript consumer imports are declared; keep them in step with the module.
 */
declare const additiveGuardBlock: {
  /**
   * Every reason the additive guard block in `source` (the text of
   * eslint.config.js) is not provably additive. `[]` means it is.
   */
  additiveGuardBlockProblems(source: string): string[];
};

export = additiveGuardBlock;
