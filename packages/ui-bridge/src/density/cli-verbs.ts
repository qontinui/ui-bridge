/**
 * The verbs the `ui-bridge-density` command runs, in one list.
 *
 * The command lives in `@qontinui/ui-bridge-headless` and reads this list from
 * its generated copy (scripts/sync-density.mjs), so a consumer of the SDK — the
 * docs test above all — reads the same list the command parses, and a new verb
 * cannot be added to one without the other.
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
