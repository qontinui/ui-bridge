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

const path = require('node:path');
// The glob matcher ESLint itself resolves file patterns with, taken from
// ESLint's own dependency tree (it is not a direct dependency of this repo).
const { minimatch } = require(
  require.resolve('minimatch', { paths: [path.dirname(require.resolve('eslint/package.json'))] })
);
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
/** A package manager invocation that runs a root script, not a workspace's. */
const OTHER_PACKAGE = /^(-w|--workspace|--prefix|-C|--filter|--dir|--cwd)(=|$)/;

/** The file patterns of the eslint argument list `args` (`.` when there are none). */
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
  return out.length ? out : ['.'];
}

/**
 * The file-pattern lists of every eslint invocation `cmd` makes at the repo
 * root, following `npm|pnpm|yarn run <script>` into the root `scripts`
 * (with any forwarded arguments). Returns `[]` when it runs no eslint.
 */
function eslintRuns(cmd, scripts, seen = new Set()) {
  const runs = [];
  for (const segment of cmd.split(/&&|\|\||;|\|/)) {
    const ws = words(segment.trim());
    const bin = ws.findIndex(isEslintBin);
    if (bin !== -1) {
      runs.push(patternsOf(ws.slice(bin + 1)));
      continue;
    }
    const pm = ws.findIndex((w) => /^(npm|pnpm|yarn)$/.test(w));
    if (pm === -1) continue;
    const rest = ws.slice(pm + 1);
    // Another package's script lints that package, not this root's.
    if (rest.some((w) => OTHER_PACKAGE.test(w))) continue;
    const verbAt = rest.findIndex((w) => !w.startsWith('-'));
    if (verbAt === -1) continue;
    let nameAt = verbAt;
    if (['run', 'run-script'].includes(rest[verbAt])) nameAt = verbAt + 1;
    const name = rest[nameAt];
    if (!name || !Object.prototype.hasOwnProperty.call(scripts, name) || seen.has(name)) continue;
    // Arguments the package manager forwards to the script: npm only those
    // after `--`, pnpm and yarn every one after the name.
    const forwarded = rest.slice(nameAt + 1);
    const dashes = forwarded.indexOf('--');
    const extra =
      ws[pm] === 'npm'
        ? dashes === -1
          ? []
          : forwarded.slice(dashes + 1)
        : forwarded.filter((w) => w !== '--');
    const added = extra.some((w) => !w.startsWith('-')) ? patternsOf(extra) : [];
    for (const inner of eslintRuns(scripts[name], scripts, new Set([...seen, name]))) {
      runs.push([...inner, ...added]);
    }
  }
  return runs;
}

/** Whether the eslint pattern `pattern` (relative to the repo root) reaches `file`. */
function covers(pattern, file) {
  const p = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
  if (p === '.' || p === '') return true;
  if (/[*?[\]{}!]/.test(p)) return minimatch(file, p, { dot: true });
  return file === p || file.startsWith(`${p}/`);
}

function uncovered(runs, files) {
  return files.filter((f) => !runs.some((run) => run.some((p) => covers(p, f))));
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
    const runs = eslintRuns(scripts.lint, scripts, new Set(['lint']));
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
  const jobDir = jobDef.defaults && jobDef.defaults.run && jobDef.defaults.run['working-directory'];
  const runs = [];
  for (const step of jobDef.steps) {
    if (!step || typeof step.run !== 'string') continue;
    const dir = step['working-directory'] ?? jobDir;
    if (dir !== undefined && !['.', './', ''].includes(String(dir))) continue;
    const text = step.run.replace(/\\\r?\n/g, ' ');
    for (const line of text.split(/\r?\n/)) runs.push(...eslintRuns(line, scripts));
  }
  if (runs.length === 0) {
    problems.push(
      `${workflow.rel} job \`${job}\` runs no eslint at the repo root, so CI lints no guarded file`
    );
  } else {
    const missing = uncovered(runs, guardedFiles);
    if (missing.length) problems.push(missingProblem(`${workflow.rel} job \`${job}\``, missing));
  }
  return problems;
}

module.exports = { lintCoverageProblems, eslintRuns, patternsOf, covers };
