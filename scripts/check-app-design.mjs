#!/usr/bin/env node
/**
 * Checks the style and the media of one app against its `design/` directory.
 *
 * Two commands of the pinned kit run, and both always run, so one report names
 * everything that is wrong:
 *   1. `design-kit compile --check`: the files in <app root>/src/design and
 *      <app root>/design/compiled.json are what design/language.dtcg.json and
 *      design/assets.json compile to.
 *   2. `design-kit assets check`: design/assets.json names every media file git
 *      tracks in the app. With a base it also refuses a NEW file whose origin,
 *      licence or AI mark is not known.
 *
 * The base is a pull request's base branch, or `main` for a merge candidate. A
 * push to the default branch and a run outside GitHub Actions have none. A CI
 * checkout is shallow, so the base is fetched first, and a base that cannot be
 * fetched is exit 3, never a pass.
 *
 * The kit is pinned in design/kit and installed on its own:
 *   npm ci --prefix design/kit
 * After a change to an app's design/:
 *   design/kit/node_modules/.bin/design-kit compile --root <app root> --out src/design
 *
 * Usage:  node scripts/check-app-design.mjs <app root>
 * Exit:   the kit's own codes, the highest of the two: 0 ok, 1 drift or
 *         findings, 2 refused or misused, 3 could not be read
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const KIT_CLI = join(REPO_ROOT, 'design/kit/node_modules/@qontinui/design-kit/dist/cli.js');

/** The branch whose files are "not new", or null when this run has no base. */
export function pickBase(env) {
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    if (!env.GITHUB_BASE_REF) throw new Error('a pull_request run without GITHUB_BASE_REF');
    return env.GITHUB_BASE_REF;
  }
  const candidate = env.GITHUB_REF?.startsWith('refs/heads/merge-candidate');
  return env.GITHUB_EVENT_NAME === 'push' && candidate ? 'main' : null;
}

/** Runs the check; `run(command, args)` answers the exit status. */
export function checkApp(appRoot, env, run) {
  let base;
  try {
    base = pickBase(env);
  } catch (error) {
    console.error(`check-app-design: ${error.message}`);
    return 3;
  }
  if (base !== null) {
    const refspec = `+refs/heads/${base}:refs/remotes/origin/${base}`;
    if (run('git', ['fetch', '--no-tags', '--depth=1', 'origin', refspec]) !== 0) {
      console.error(`check-app-design: the base branch ${base} could not be fetched`);
      return 3;
    }
  }
  const kit = (...args) => run(process.execPath, [KIT_CLI, ...args, '--root', appRoot]);
  const compiled = kit('compile', '--check', '--out', 'src/design');
  const media = kit('assets', 'check', ...(base === null ? [] : ['--base', `origin/${base}`]));
  return Math.max(compiled, media);
}

function main(argv) {
  const [appRoot, ...rest] = argv;
  if (!appRoot || rest.length > 0 || !existsSync(join(REPO_ROOT, appRoot, 'design'))) {
    console.error('Usage: node scripts/check-app-design.mjs <app root with a design/ directory>');
    return 2;
  }
  if (!existsSync(KIT_CLI)) {
    console.error('The design kit is not installed. Run: npm ci --prefix design/kit');
    return 2;
  }
  return checkApp(appRoot, process.env, (command, args) => {
    const { status, error } = spawnSync(command, args, { cwd: REPO_ROOT, stdio: 'inherit' });
    if (error) console.error(`check-app-design: ${command}: ${error.message}`);
    return status ?? 3;
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
