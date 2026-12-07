/**
 * Types for `redaction-guard-reach.cjs`, for its TypeScript consumers (the
 * `redaction-surface.guard-reach` test). Typed beside the module rather than by
 * `allowJs`, as `test-support/*.d.mts` are. Only the members a TypeScript
 * consumer imports are declared; keep them in step with the module's JSDoc,
 * which is the source of these shapes.
 */
import type { ESLint } from 'eslint';

declare namespace redactionGuardReach {
  /** A tracked file: its repo-relative path and its text. */
  interface Tracked {
    rel: string;
    text: string;
  }

  /** The `files` / `ignores` of the two sanctioned §4.6 guard blocks. */
  interface Sanctioned {
    layer1Files: string[];
    layer1Ignores: string[];
    projectionFiles: string[];
    projectionIgnores: string[];
  }

  /** The tracked files `suppressionProblems` reads. */
  interface SuppressionInputs {
    suppressionFiles: Tracked[];
    packageFiles: Tracked[];
    workflowFiles?: Tracked[];
    ciTomlFiles?: Tracked[];
    srcPrefix: string;
  }

  interface GuardReachOptions {
    /** The flattened config array eslint.config.js exports. */
    configs: unknown[];
    /** The repo root (the base path of every pattern). */
    cwd: string;
    /** Repo-relative SDK source files. */
    sdkFiles: string[];
    sanctioned: Sanctioned;
    /** ESLint constructor options for what actually RUNS. Default: `configs` itself. */
    lintOptions?: ESLint.Options;
    /** With a lookup `lintOptions`, the config file every SDK file must resolve (absolute). */
    rootConfigFile?: string;
    /** The tracked files `suppressionProblems` reads; REQUIRED with `rootConfigFile`. */
    suppressionInputs?: SuppressionInputs;
    /** A guarded file's real text. Default: read it from disk under `cwd`. */
    readSource?: (relFile: string) => string;
    /** The ratcheted `files` / `ignores` strings of the additive guard blocks. */
    additiveScopes?: string[];
    /** The ESLint class to lint with. Default: `eslint`'s own. */
    ESLint?: typeof ESLint;
  }

  interface GuardReachResult {
    /** eslint.config.js defects. */
    problems: string[];
    /** The guard switched off from outside it. */
    sourceBypassProblems: string[];
    /** This check failing to establish its own verdict. */
    checkProblems: string[];
    /** The SDK files some guard block (sanctioned or additive) reaches. */
    guardedFiles: string[];
    ignoredSdkFiles: string[];
    layer1Selectors: string[];
    projectionSelectors: string[];
    inlineDirectiveControls: string[];
  }
}

declare const redactionGuardReach: {
  guardReachProblems(
    opts: redactionGuardReach.GuardReachOptions
  ): Promise<redactionGuardReach.GuardReachResult>;
  suppressionProblems(opts: redactionGuardReach.SuppressionInputs): string[];
  trackedSuppressionInputs(
    cwd: string,
    srcPrefix: string
  ): Required<redactionGuardReach.SuppressionInputs>;
  /** One violation of every §4.6 Layer-1 selector and the two Layer-2 reads. */
  CANARY: string;
  /** The §4.6 rule's directive forms (the positive control's list for it). */
  INLINE_DIRECTIVE_CONTROLS: string[];
};

export = redactionGuardReach;
