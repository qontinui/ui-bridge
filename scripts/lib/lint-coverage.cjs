// The lint-coverage half of the redaction-surface ratchet
// (scripts/check-redaction-surface.cjs).
//
// Every guard the ratchet proves (the §4.6 Layer-1 / projection blocks, the
// density core's purity block) is a lint rule, so it guards nothing in a file
// the lint run never reaches. Narrowing the root `lint` script's file
// patterns, or CI's lint job running something narrower, would silently drop
// every guard for the files left out — and every other check here would
// still pass, because they ask ESLint what a file WOULD resolve, not whether
// the run lints it. So this asserts that the root `lint` script and the CI
// lint job's eslint invocations each cover every guarded file.
//
// Plan 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 4
// (follow-up a75007b9).

'use strict';

// The glob matcher ESLint itself resolves file patterns with (a declared
// root devDependency, at the version ESLint's own tree resolves).
const { minimatch } = require('minimatch');
const YAML = require('yaml');
const { words, isEslintBin } = require('./redaction-guard-reach.cjs');

const MAX_EXAMPLES = 3;
/** eslint CLI options that take a separate value (`--max-warnings 0`). */
const VALUE_OPTIONS = new Set([
  '--max-warnings',
  '-f',
  '--format',
  '-o',
  '--output-file',
  '--ext',
  '--cache-location',
  '--cache-strategy',
  '--rulesdir',
  '--plugin',
  '--resolve-plugins-relative-to',
  '--ignore-path',
  '--ignore-pattern',
  '--env',
  '--global',
  '--parser',
  '--parser-options',
  '--rule',
  '-c',
  '--config',
  '--report-unused-disable-directives-severity',
  '--report-unused-inline-configs',
  '--concurrency',
  '--flag',
  '--suppressions-location',
  '--stdin-filename',
]);
/**
 * A package manager option that runs another package's script (or every
 * workspace's) rather than this root's: `-w x`, `--workspace=x`, `-ws`,
 * `--workspaces`, `--prefix`, pnpm's `--filter` / `-C` / `--dir`, yarn's `--cwd`.
 */
const OTHER_PACKAGE = /^(-w|-ws|--workspaces?|--prefix|-C|--filter|--dir|--cwd)(=(?!false$)|$)/;

/** The file patterns of the eslint argument list `args`; `[]` when none (eslint's default `.`). */
function patternsOf(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') continue;
    if (a.startsWith('-')) {
      if (!a.includes('=') && VALUE_OPTIONS.has(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

/**
 * The segments of one shell line, each with the operator that follows it
 * (`&&`, `||`, `;`, `|`, or '' at the end of the line).
 */
function segmentsOf(line) {
  const parts = line.split(/(&&|\|\||;|\|)/);
  const out = [];
  for (let i = 0; i < parts.length; i += 2) {
    out.push({ text: parts[i].trim(), op: parts[i + 1] || '' });
  }
  return out;
}

/** A segment that changes directory (`cd x`, `pushd x`) somewhere other than the root. */
function changesDirectory(ws) {
  if (!/^(cd|pushd)$/.test(ws[0] || '')) return false;
  const to = ws[1];
  return !(
    to === '.' ||
    to === './' ||
    /^(\$GITHUB_WORKSPACE|\$\{\{\s*github\.workspace\s*\}\})\/?$/.test(to || '')
  );
}

/**
 * The eslint runs of a shell script that can FAIL it: each is the list of
 * file patterns of one eslint invocation at the repo root, following
 * `npm|pnpm|yarn run <script>` into the root `scripts` (with forwarded
 * arguments). A run is not credited when its failure cannot fail the script:
 * a `||` later in its list (`npm run lint || true`, `eslint . || exit 0`), a
 * pipe into another command without pipefail (`npm run lint | tee x`), a
 * negation (`! eslint`), or after `set +e`. Nor is it credited after a `cd` /
 * `pushd` elsewhere, since it no longer runs at the repo root.
 *
 * @param {string} script  one or more lines (a package script, a step's `run:`)
 * @param {Record<string,string>} scripts  the root package.json scripts
 * @param {{pipefail?: boolean}} [opts]  whether the shell starts with pipefail on
 */
function eslintRuns(script, scripts, opts = {}, seen = new Set()) {
  const runs = [];
  let pipefail = Boolean(opts.pipefail);
  let errexitOff = false;
  let moved = false;
  for (const line of script.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    const segments = segmentsOf(line);
    for (let i = 0; i < segments.length; i++) {
      const { text, op } = segments[i];
      const ws = words(text);
      if (ws[0] === 'set') {
        const flags = ws.slice(1).join(' ');
        if (/(^|\s)-[a-z]*o\s+pipefail\b/.test(flags)) pipefail = true;
        if (/(^|\s)\+[a-z]*o\s+pipefail\b/.test(flags)) pipefail = false;
        if (/(^|\s)\+[a-z]*e/.test(flags)) errexitOff = true;
        if (/(^|\s)-[a-z]*e/.test(flags)) errexitOff = false;
        continue;
      }
      if (changesDirectory(ws)) {
        moved = true;
        continue;
      }
      // Its failure is swallowed when a `||` follows it in the same list, or
      // it is piped onward with no pipefail, or negated, or errexit is off.
      let swallowed = errexitOff || ws[0] === '!' || (op === '|' && !pipefail);
      for (let j = i; j < segments.length && segments[j].op !== ';'; j++) {
        if (segments[j].op === '||') swallowed = true;
      }
      const found = [];
      const bin = ws.findIndex(isEslintBin);
      if (bin !== -1) {
        found.push(patternsOf(ws.slice(bin + 1)));
      } else {
        const pm = ws.findIndex((w) => /^(npm|pnpm|yarn)$/.test(w));
        if (pm === -1) continue;
        const rest = ws.slice(pm + 1);
        // Another package's script lints that package, not this root's.
        if (rest.some((w) => OTHER_PACKAGE.test(w))) continue;
        const verbAt = rest.findIndex((w) => !w.startsWith('-'));
        if (verbAt === -1) continue;
        const nameAt = ['run', 'run-script'].includes(rest[verbAt]) ? verbAt + 1 : verbAt;
        const name = rest[nameAt];
        if (!name || !Object.prototype.hasOwnProperty.call(scripts, name) || seen.has(name)) {
          continue;
        }
        // Arguments the package manager forwards to the script: npm only
        // those after `--`, pnpm and yarn every one after the name.
        const forwarded = rest.slice(nameAt + 1);
        const dashes = forwarded.indexOf('--');
        const extra =
          ws[pm] === 'npm'
            ? dashes === -1
              ? []
              : forwarded.slice(dashes + 1)
            : forwarded.filter((w) => w !== '--');
        const added = patternsOf(extra);
        // npm and pnpm run a script under `sh -c`: no pipefail.
        for (const inner of eslintRuns(scripts[name], scripts, {}, new Set([...seen, name]))) {
          found.push([...inner, ...added]);
        }
      }
      if (!swallowed && !moved) runs.push(...found);
    }
  }
  return runs;
}

/** Whether a step's or job's `if:` is trivially true (absent, or one of GitHub's always-true forms). */
function triviallyTrue(cond) {
  if (cond === undefined || cond === true) return true;
  if (typeof cond !== 'string') return false;
  const c = cond.replace(/^\s*\$\{\{\s*([\s\S]*?)\s*\}\}\s*$/, '$1').trim();
  return ['true', 'success()', 'always()', '!cancelled()'].includes(c);
}
/** Whether `continue-on-error` can let a failure through (anything but absent or false). */
function mayContinue(value) {
  return !(
    value === undefined ||
    value === false ||
    /^\s*(false|\$\{\{\s*false\s*\}\})\s*$/.test(String(value))
  );
}

/** Whether the eslint pattern `pattern` (relative to the repo root) reaches `file`. */
function covers(pattern, file) {
  const p = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
  if (p === '.' || p === '') return true;
  if (/[*?[\]{}!]/.test(p)) return minimatch(file, p, { dot: true });
  return file === p || file.startsWith(`${p}/`);
}

function uncovered(runs, files) {
  // A run with no patterns lints eslint's default `.`.
  return files.filter(
    (f) => !runs.some((run) => (run.length ? run : ['.']).some((p) => covers(p, f)))
  );
}

function missingProblem(what, missing) {
  return (
    `${what} does not lint ${missing.length} guarded SDK file(s) ` +
    `(e.g. ${missing.slice(0, MAX_EXAMPLES).join(', ')}), so every lint guard is off for them — ` +
    `widen its file patterns back to cover packages/ui-bridge/src`
  );
}

/**
 * @param {object} opts
 * @param {string[]} opts.guardedFiles  repo-relative files some guard block reaches
 * @param {string} opts.packageJson     the root package.json text
 * @param {{rel: string, text: string}} opts.workflow  the CI workflow that holds the lint job
 * @param {string} opts.job             that job's id (`lint-and-test`)
 * @returns {string[]} problems
 */
function lintCoverageProblems({ guardedFiles, packageJson, workflow, job }) {
  const problems = [];
  if (!Array.isArray(guardedFiles) || guardedFiles.length === 0) {
    return ['no guarded files were passed, so lint coverage cannot be checked (fail closed)'];
  }
  let scripts;
  try {
    scripts = (JSON.parse(packageJson) || {}).scripts || {};
  } catch (e) {
    return [`package.json does not parse as JSON (${e.message}) (fail closed)`];
  }

  // The root `lint` script.
  if (typeof scripts.lint !== 'string') {
    problems.push('the root package.json has no `lint` script, so nothing lints the guarded files');
  } else {
    // npm runs a script under `sh -c`: no pipefail.
    const runs = eslintRuns(scripts.lint, scripts, {}, new Set(['lint']));
    if (runs.length === 0) {
      problems.push(`the root \`lint\` script (${JSON.stringify(scripts.lint)}) runs no eslint`);
    } else {
      const missing = uncovered(runs, guardedFiles);
      if (missing.length)
        problems.push(missingProblem('the root `lint` script (package.json)', missing));
    }
  }

  // The CI lint job: the union of its eslint runs at the repo root.
  let doc;
  try {
    doc = YAML.parse(workflow.text);
  } catch (e) {
    return [
      ...problems,
      `${workflow.rel} does not parse as YAML (${e.message.split('\n')[0]}) (fail closed)`,
    ];
  }
  const jobDef = doc && doc.jobs && doc.jobs[job];
  if (!jobDef || !Array.isArray(jobDef.steps)) {
    return [
      ...problems,
      `${workflow.rel} has no job \`${job}\` with steps, so CI's lint run cannot be read (fail closed)`,
    ];
  }
  // working-directory and shell: step, then job, then workflow defaults.
  const runDefault = (key) =>
    (jobDef.defaults && jobDef.defaults.run && jobDef.defaults.run[key]) ??
    (doc.defaults && doc.defaults.run && doc.defaults.run[key]);
  const runs = [];
  // A job that may be skipped, or whose failure is let through, credits nothing.
  const jobCounts = triviallyTrue(jobDef.if) && !mayContinue(jobDef['continue-on-error']);
  for (const step of jobCounts ? jobDef.steps : []) {
    if (!step || typeof step.run !== 'string') continue;
    if (!triviallyTrue(step.if) || mayContinue(step['continue-on-error'])) continue;
    const dir = step['working-directory'] ?? runDefault('working-directory');
    if (dir !== undefined && !['.', './', ''].includes(String(dir))) continue;
    // GitHub runs a Linux step under `bash -e` by default, and under
    // `bash -eo pipefail` only when `shell: bash` is named.
    const shell = step.shell ?? runDefault('shell');
    runs.push(...eslintRuns(step.run, scripts, { pipefail: shell === 'bash' }));
  }
  if (runs.length === 0) {
    problems.push(
      `${workflow.rel} job \`${job}\` runs no eslint at the repo root whose failure fails the job, so CI lints no guarded file`
    );
  } else {
    const missing = uncovered(runs, guardedFiles);
    if (missing.length) problems.push(missingProblem(`${workflow.rel} job \`${job}\``, missing));
  }
  return problems;
}

module.exports = {
  lintCoverageProblems,
  eslintRuns,
  patternsOf,
  covers,
  triviallyTrue,
  mayContinue,
};
