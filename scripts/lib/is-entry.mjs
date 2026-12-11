/**
 * Whether the module at `metaUrl` is the process's entry point, i.e. was run as
 * a CLI rather than imported. Every `scripts/*.mjs` CLI that a test imports
 * gates its `main()` on this.
 *
 * Node resolves the main module's `import.meta.url` through symlinks to the
 * real path, while `process.argv[1]` stays the path as typed. A raw comparison
 * of the two is therefore false whenever the script is run through a symlinked
 * directory (this fleet's agent worktrees are reached through such links), so
 * `main()` never ran and the process exited 0 having printed nothing: a silent
 * false pass. REAL paths are compared, so the symlink collapses on both sides.
 * (`import.meta.main` is no answer: it is undefined on Node 20, which
 * `engines` admits, and reproduces the same silent exit 0.)
 *
 * Modeled on `packages/ui-bridge-headless/src/entry-guard.ts` `isEntryModule`
 * (a published package, which cannot import a repo-root script): the
 * unresolved paths are compared first, then the real paths. When either
 * `realpathSync` throws (an `argv[1]` that names no file, as under
 * `node -e ... argv1-placeholder`), the answer is the unresolved comparison,
 * which has already come out unequal: not the entry. A caller with a misfire
 * tripwire (check-runner-contract.mjs) then still trips on CLI flags.
 *
 * Zero dependencies: `check-runner-contract.mjs` runs with no `npm ci`.
 *
 * Usage:  if (isEntry(import.meta.url)) { ... run main() ... }
 */

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @param {string} metaUrl  the calling module's `import.meta.url`
 * @param {string | undefined} [argv1]  the path the process was started with
 * @returns {boolean}
 */
export function isEntry(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  const here = fileURLToPath(metaUrl);
  const invoked = path.resolve(argv1);
  if (invoked === here) return true;
  try {
    return realpathSync(invoked) === realpathSync(here);
  } catch {
    return false; // the unresolved paths, compared above, differ
  }
}
