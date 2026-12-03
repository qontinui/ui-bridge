/**
 * The verbs the `ui-bridge-density` command runs, in one list.
 *
 * The command lives in `@qontinui/ui-bridge-headless` and reads this list from
 * its generated copy (scripts/sync-density.mjs): `density-cli.ts` names the
 * verb of an interrupted run from it and re-exports it, and `@qontinui/ui-bridge/density`
 * exports it, so any SDK consumer reads the same list the command parses.
 *
 * Plan: 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 5 (D4).
 */

/** The verbs this build of `ui-bridge-density` runs. */
export const DENSITY_CLI_VERBS = [
  'init',
  'lint',
  'measure',
  'assert',
  'plan',
  'fit',
  'diff',
] as const;

/** One verb of `ui-bridge-density`. */
export type DensityCliVerb = (typeof DENSITY_CLI_VERBS)[number];
