#!/usr/bin/env node
/**
 * The scene oracle's command line.
 *
 *   run       [--family f] [--seeds n] [--run-id id] [--cross-every n] [--out dir]
 *   replay    --case <file|bank id> | --seed <s> --family <f> | --from-report <dir> | --from-run <id>
 *   explain   (a case, as for replay) [--entity id] [--svg file]
 *   shrink    (a case, as for replay) [--out file]
 *   heldout   --land <full sha> --cluster <fingerprint> [--family f]
 *   selftest  run the oracle's own test suite
 *   selftest  --certify --dry-run: every D10 control for every L0 family, on fresh
 *             cases, then every bridge mutant; the result goes to stdout alone
 *   detect    [--seeds n] [--mutant name] [--write]  each bridge mutant's kill rate
 *   fidelity  [--seeds n]  |served occludedPct - exact| per family
 *   ci        --mode main|pr [--seeds n] [--out dir]
 *   verdict   --artifact <dir> --sha <head sha> [--newest-sha <sha>] [--floor n]
 *   burn-in   [--limit n] [--branch main]
 *   version   [--commit ref]
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, release, tmpdir, totalmem, type } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'qontinui/ui-bridge';
const WORKFLOW = 'scene-oracle.yml';
const require = createRequire(join(PKG, 'package.json'));

/** D8's classes, as anchored patterns over repo-relative paths. */
const P = 'packages/ui-bridge-scene';
const TRUTH = [
  new RegExp(`^${P}/oracle/(case|truth|twin|compare|generator|harness|selftest)/`),
  new RegExp(`^${P}/oracle/(tolerances|families|mutants)\\.json$`),
  new RegExp(`^${P}/oracle/tsconfig\\.json$`),
  new RegExp(`^${P}/vitest\\.oracle\\.config\\.ts$`),
  new RegExp(`^${P}/scripts/scene-oracle[^/]*\\.mjs$`),
  new RegExp(`^${P}/scripts/mutation-check\\.mjs$`),
  new RegExp(`^${P}/src/dev/id-pass`),
  /^\.github\/workflows\/scene-oracle[^/]*\.yml$/,
];
const BANK = [new RegExp(`^${P}/oracle/bank/`)];
const BRIDGE = [/^packages\/ui-bridge(-scene)?\/src\//];
const NOT_BRIDGE =
  /(\.test\.tsx?$|\/__tests__\/|\/fixtures\/|\/test-support\/|\/src\/dev\/id-pass)/;

const git = (...args) =>
  execFileSync('git', ['-C', PKG, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });

/** sha256 of `<path> <blob id>` lines, sorted by path, over the matching files at `commit`. */
export function hashFiles(entries, matches) {
  const lines = entries
    .filter(([path]) => matches(path))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, blob]) => `${path} ${blob}\n`);
  return createHash('sha256').update(lines.join('')).digest('hex');
}

export function versionOf(commit = 'HEAD') {
  const sha = git('rev-parse', commit).trim();
  const entries = git('ls-tree', '-r', '--full-tree', sha)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [meta, path] = line.split('\t');
      return [path, meta.split(' ')[2]];
    });
  const truthHash = hashFiles(entries, (p) => TRUTH.some((r) => r.test(p)));
  return {
    sha,
    truthHash,
    oracleVersion: truthHash.slice(0, 12),
    bankHash: hashFiles(entries, (p) => BANK.some((r) => r.test(p))),
    bridgeHash: hashFiles(entries, (p) => BRIDGE.some((r) => r.test(p)) && !NOT_BRIDGE.test(p)),
  };
}

const packageVersion = (name) => {
  let dir = dirname(require.resolve(name));
  for (;;) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      const json = JSON.parse(readFileSync(file, 'utf8'));
      if (json.name === name) return json.version;
    }
    dir = dirname(dir);
  }
};

function header() {
  return {
    ...versionOf(),
    dirty: git('status', '--porcelain', '--', '.').trim() !== '',
    node: process.version,
    os: `${type()} ${release()}`,
    cpus: availableParallelism(),
    memoryBytes: totalmem(),
    vitest: { version: packageVersion('vitest'), maxWorkers: 1 },
    three: packageVersion('three'),
    fiber: packageVersion('@react-three/fiber'),
  };
}

const vitestBin = () => join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');

const VITEST_RUN = ['run', '--config', 'vitest.oracle.config.ts'];

/** A child's status and everything it printed. */
const capture = (args, env) =>
  new Promise((done, reject) => {
    const child = spawn(process.execPath, args, { cwd: PKG, env: { ...process.env, ...env } });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (output += d));
    child.on('error', reject);
    child.on('close', (status) => done({ status, output }));
  });

/** Runs one command inside the oracle's own vitest environment. */
async function inHarness(command, options, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'scene-oracle-'));
  const out = join(dir, 'result.json');
  try {
    const child = await capture([vitestBin(), ...VITEST_RUN], {
      ...env,
      SCENE_ORACLE_CLI: '1',
      SCENE_ORACLE_REQUEST: JSON.stringify({ command, options, header: header() }),
      SCENE_ORACLE_RESULT: out,
    });
    if (existsSync(out)) {
      const result = JSON.parse(readFileSync(out, 'utf8'));
      if (child.status === 0 || result.exit !== 0) return result;
      // The command finished, and something it left running then threw.
      const why = `scene-oracle: the harness exited ${child.status} after the command`;
      return { text: `${result.text}\n${child.output.slice(-3000)}\n${why}`, exit: 2 };
    }
    return { text: `${child.output}\nscene-oracle: the harness produced no result`, exit: 2 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const MUTANTS = join(PKG, 'oracle/mutants.json');
const oracleMutants = () => JSON.parse(readFileSync(MUTANTS, 'utf8'));

/** Families draw no world these mutants touch: fixed worlds kill them every time. */
const FIXED_WORLDS = 'oracle/selftest/time.bridge.oracle.ts';

/** D10's detection power. The mutants are applied in memory, so runs overlap safely. */
async function detectCommand(options) {
  const stored = (name) => all[name].detection?.seeds ?? 300;
  const all = oracleMutants();
  const measurable = (name) => !all[name].survives && all[name].requiredFile !== FIXED_WORLDS;
  const names = Object.keys(all).filter((name) =>
    options.mutant ? name === options.mutant : measurable(name)
  );
  // A rate of zero, once stored, would become every run's bound.
  if (options.write && !names.every(measurable)) {
    throw new Error(`${options.mutant} survives, or is killed by fixed worlds: it has no rate`);
  }
  if (!names.length) throw new Error(`no oracle mutant ${options.mutant}`);
  // The unbroken bridge, on as many seeds as any mutant: a case it fails would be
  // counted as a detection.
  const seedsOf = (name) =>
    options.seeds ?? String(name ? stored(name) : Math.max(...names.map(stored)));
  const queue = [null, ...names];
  const results = new Map();
  let broken = 0;
  const worker = async () => {
    while (queue.length) {
      const name = queue.shift();
      const env = name ? { SCENE_ORACLE_BRIDGE_MUTANT: name } : {};
      const { text, exit } = await inHarness('detect', { seeds: seedsOf(name) }, env);
      process.stdout.write(`${name ?? '(no mutant)'}: ${text}\n`);
      if (exit !== 0) broken++;
      else results.set(name, JSON.parse(text));
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker));
  if (broken) return 2;
  if (Object.values(results.get(null).failing).some((n) => n > 0)) {
    process.stderr.write(
      'scene-oracle: the unbroken bridge fails cases, so no rate was recorded\n'
    );
    return 1;
  }
  if (options.write) {
    for (const name of names) all[name].detection = results.get(name);
    writeFileSync(MUTANTS, `${JSON.stringify(all, null, 2)}\n`);
  }
  return 0;
}

/** D10's controls that a self-test records, by the family each certifies. */
const RELATIONS = ['rename-ids', 'permute-order', 'rigid-move', 'far-occluder', 'hide-entity'];
const DEGENERATE = [
  'empty',
  'all-visible',
  'all-hidden',
  'full-canvas',
  'at-origin',
  'one-frame-stale',
  'ids-shuffled',
  'bounds-shifted-1px',
  'occludedPct-50',
  'actions-do-nothing',
];
const SELF_MUTANTS = [
  'rounding-mode',
  'y-flip-dropped',
  'near-clip-skipped',
  'nearest-hit-inverted',
];
const PER_FAMILY = [
  'ceiling',
  'twin agreement',
  ...DEGENERATE.map((d) => `degenerate ${d}`),
  ...RELATIONS.map((r) => `metamorphic ${r}`),
  'peeking canary',
  'determinism',
];
const MIN_KILLED = 8;

/** The controls owed to the oracle as a whole, given the mutants it declares. */
const wholeOracle = (mutants) => [
  ...['pose-B plot-5', 'pose-B plot-6', 'half panel'].map((a) => `hand anchor ${a}`),
  ...SELF_MUTANTS.map((m) => `self-mutant ${m}`),
  ...RELATIONS.map((r) => `metamorphic ${r} can fail`),
  'independence',
  'twin hand-derived tests',
  'detection inputs are current',
  'honesty canary (ceiling)',
  'honesty canary (real)',
  'in-run sentinels',
  ...Object.entries(mutants).flatMap(([name, m]) =>
    m.survives || m.requiredFile === FIXED_WORLDS ? [] : [`detection ${name}`]
  ),
];

/**
 * What a self-test run and the mutation runs certify: a line per control, and
 * the families every control holds for. A control no test recorded is missing,
 * and missing is not passing. Nor is a skipped test, or a suite that exited
 * nonzero with every test passed (an unhandled rejection does that).
 *
 * @param {{ exit: number | null, success: boolean, testResults: { name: string, assertionResults: { status: string, meta?: object }[] }[] }} suite
 * @param {{ name: string, exit: number | null, killed: boolean, declaredSurvivor: boolean, ok: boolean }[]} kills
 */
export function certification(suite, kills, { families, mutants, files }) {
  const tests = suite.testResults.flatMap((f) => f.assertionResults);
  const ran = suite.testResults.filter((f) => f.assertionResults.length).map((f) => f.name);
  const absent = files.filter((file) => !ran.some((name) => name.endsWith(`/${file}`)));
  const green =
    suite.exit === 0 &&
    suite.success &&
    !absent.length &&
    tests.every((t) => t.status === 'passed');
  const records = tests.flatMap((t) => (t.status === 'passed' ? (t.meta?.oracle ?? []) : []));
  const lines = [];
  const holds = (control, family) => {
    const record = records.find((r) => r.control === control && r.family === family);
    lines.push(
      `${record ? 'PASS' : 'NOT PASSED'} ${family} | ${control}${record ? ` | ${record.counts}` : ''}`
    );
    return record !== undefined;
  };
  const whole = wholeOracle(mutants).filter((control) => !holds(control, '*')).length === 0;
  for (const k of kills) {
    const survived = k.ok ? 'survives, as declared' : `not decided as declared (exit ${k.exit})`;
    const what = k.killed ? 'killed' : survived;
    lines.push(`${k.ok ? 'PASS' : 'NOT PASSED'} * | bridge mutant ${k.name} | ${what}`);
  }
  const killed = kills.filter((k) => k.ok && k.killed).length;
  const all = Object.keys(mutants).every((name) => kills.some((k) => k.name === name && k.ok));
  const mutation = all && killed >= MIN_KILLED;
  lines.push(
    `${mutation ? 'PASS' : 'NOT PASSED'} * | bridge mutants | ${killed} killed (bar ${MIN_KILLED}), ` +
      `${kills.length} of ${Object.keys(mutants).length} run`
  );
  if (!green) {
    const missed = tests.filter((t) => t.status !== 'passed').length;
    lines.push(`NOT PASSED * | self-test suite | exit ${suite.exit}, ${missed} tests did not pass`);
    for (const file of absent) lines.push(`NOT PASSED * | self-test file ${file} | did not run`);
  }
  const certified = families.filter((family) => {
    const own = PER_FAMILY.filter((control) => !holds(control, family)).length === 0;
    return own && whole && mutation && green;
  });
  for (const f of families) {
    lines.push(`${f}: ${certified.includes(f) ? 'every control passed' : 'NOT certifiable'}`);
  }
  return { lines, ok: families.length > 0 && certified.length === families.length };
}

/** Every self-test file on disk: one that stops being collected is not a pass. */
const selfTests = () =>
  readdirSync(join(PKG, 'oracle'), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.oracle.ts'))
    .map((f) => f.replaceAll('\\', '/'));

/** Why the tree is not `sha`, or `null`. The seeds and the oracle version are HEAD's. */
function notHead(sha) {
  const changed = git('status', '--porcelain').trim();
  if (changed) return `these files are not as HEAD has them\n${changed}`;
  return versionOf().sha === sha ? null : 'HEAD moved during the run';
}

async function certifyDryRun() {
  const refuse = (why) => {
    process.stderr.write(`scene-oracle: nothing was certified: ${why}\n`);
    return 2;
  };
  const before = notHead(versionOf().sha);
  if (before) return refuse(before);
  const dir = mkdtempSync(join(tmpdir(), 'scene-oracle-certify-'));
  const out = join(dir, 'suite.json');
  const { sha, oracleVersion } = versionOf();
  const started = Date.now();
  const minutes = () => ((Date.now() - started) / 60_000).toFixed(1);
  const say = (line) => process.stdout.write(`${line}\n`);
  try {
    say(`certify dry run at ${sha}, oracle ${oracleVersion}, level 5% (n = 0)`);
    const run = await capture(
      [vitestBin(), ...VITEST_RUN, '--reporter=json', `--outputFile=${out}`],
      { SCENE_ORACLE_DRY_SHA: sha }
    );
    if (!existsSync(out)) {
      process.stderr.write(run.output);
      throw new Error('the self-test suite wrote no result');
    }
    const suite = { ...JSON.parse(readFileSync(out, 'utf8')), exit: run.status };
    if (run.status !== 0) say(run.output.slice(-3000));
    for (const t of suite.testResults.flatMap((f) => f.assertionResults)) {
      if (t.status === 'failed') say(`FAILED ${t.fullName}\n${t.failureMessages.join('\n')}`);
    }
    say(
      `self-test suite: ${suite.numPassedTests} of ${suite.numTotalTests} passed, ${minutes()} min`
    );
    const mutants = oracleMutants();
    const kills = [];
    // One at a time: each rewrites the bridge's source, then restores it.
    for (const [name, m] of Object.entries(mutants)) {
      const { status, output } = await capture([join(PKG, 'scripts/mutation-check.mjs'), name], {});
      const declaredSurvivor = m.survives !== undefined;
      // A crash exits 1 as a survivor does, and prints no such line.
      const survived = status === 1 && output.includes(`${name}: FAIL: the mutant survived`);
      const ok = declaredSurvivor ? survived : status === 0;
      kills.push({ name, exit: status, declaredSurvivor, killed: status === 0, ok });
      if (!ok) say(`${name}: exit ${status}\n${output.slice(-3000)}`);
    }
    const { lines, ok } = certification(suite, kills, {
      families: l0Families(),
      mutants,
      files: selfTests(),
    });
    const after = notHead(sha);
    if (after) return refuse(after);
    for (const line of lines) say(line);
    say(`dry run: ${ok ? 'every L0 family would certify' : 'NOT certifiable'}, ${minutes()} min`);
    return ok ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function findReport(dir) {
  if (!existsSync(dir)) return null;
  if (statSync(dir).isFile()) return dir;
  const name = readdirSync(dir, { recursive: true, encoding: 'utf8' }).find((f) =>
    f.endsWith('report.json')
  );
  return name ? join(dir, name) : null;
}

/** The report at `dir`, or why it cannot be judged. */
export function readReport(dir) {
  const file = findReport(dir);
  if (!file) return { unknown: 'artifact missing' };
  let report;
  try {
    report = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { unknown: 'artifact is not JSON' };
  }
  const valid =
    report?.schema === 'scene-oracle/report@1' &&
    report.mode !== undefined &&
    typeof report.header?.sha === 'string' &&
    typeof report.bank?.total === 'number' &&
    Array.isArray(report.bank?.cases) &&
    typeof report.families === 'object';
  return valid ? { report } : { unknown: 'artifact is schema-invalid' };
}

const l0Families = () =>
  Object.entries(
    JSON.parse(readFileSync(join(PKG, 'oracle/families.json'), 'utf8')).families
  ).flatMap(([name, f]) => (f.lane === 'L0' ? [name] : []));

/** D6: a pure function of the artifact and what the verdict run knows about it. */
export function verdict({ report, unknown }, { sha, newestSha, floor, known }) {
  const state = (reason) => ({ conformance: 'unknown', regression: 'unknown', reason });
  if (unknown) return state(unknown);
  if (report.outcome !== 'COMPLETE') return state(`run outcome ${report.outcome}`);
  if (report.header.sha !== sha) return state(`artifact sha ${report.header.sha} is not ${sha}`);
  if (newestSha && newestSha !== sha) return state(`a newer main run judged ${newestSha}`);
  const executed = report.bank.cases.length;
  const least = floor ?? report.bank.total;
  if (executed === 0 || executed < least) return state(`executed ${executed} of ${least} cases`);
  if (report.mode !== 'main' && report.mode !== 'pr') return state(`run mode ${report.mode}`);
  // A main run owes every L0 family a decided verdict; a missing one is not a pass.
  if (report.mode === 'main') {
    for (const name of l0Families()) {
      const family = report.families[name];
      if (family?.lane !== 'L0') return state(`family ${name} missing`);
    }
  }
  for (const [name, family] of Object.entries(report.families)) {
    if (family.lane === 'L0' && family.verdict !== 'PASS' && family.verdict !== 'FAIL') {
      return state(`family ${name} UNKNOWN`);
    }
  }
  const undecided = report.bank.cases.find((c) => c.outcome === 'UNKNOWN');
  if (undecided) return state(`bank case ${undecided.case} UNKNOWN`);
  const failing = report.bank.cases.filter((c) => c.outcome === 'FAIL');
  const isKnown = (c) => known.some((k) => k.fingerprint === c.fingerprint);
  const covers = (k) =>
    failing
      .concat(report.bank.cases)
      .some((c) => c.fingerprint === k.fingerprint || c.case === k.case);
  return {
    conformance: failing.length === 0 ? 'success' : 'failure',
    regression: failing.every(isKnown) && known.every(covers) ? 'success' : 'failure',
    unexpectedPass: known
      .filter((k) => report.bank.cases.some((c) => c.case === k.case && c.outcome === 'PASS'))
      .map((k) => k.fingerprint),
  };
}

function verdictCommand(options) {
  if (!options.artifact || !options.sha) throw new Error('verdict needs --artifact and --sha');
  const known = JSON.parse(readFileSync(join(PKG, 'oracle/known-failures.json'), 'utf8')).failures;
  const result = verdict(readReport(resolve(options.artifact)), {
    sha: options.sha,
    newestSha: options['newest-sha'],
    floor: options.floor === undefined ? undefined : Number(options.floor),
    known,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.conformance === 'unknown') return 3;
  return result.conformance === 'success' && result.regression === 'success' ? 0 : 1;
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 28 });

function download(runId, dir) {
  gh(
    'run',
    'download',
    String(runId),
    '--repo',
    REPO,
    '--name',
    'scene-oracle-report',
    '--dir',
    dir
  );
}

/** Counts over main runs for D9's gating entry: computed, never eyeballed. */
export function burnIn(runs) {
  const seen = new Map();
  let flips = 0;
  const days = new Set();
  let judged = 0;
  const unknownRates = [];
  for (const { createdAt, report } of runs) {
    if (!report) continue;
    judged++;
    days.add(createdAt.slice(0, 10));
    const { bridgeHash, truthHash, bankHash } = report.header;
    const inputs = `${bridgeHash}|${truthHash}|${bankHash}`;
    const bits = JSON.stringify(report.bank.cases.map((c) => [c.case, c.outcome]));
    if (seen.has(inputs) && seen.get(inputs) !== bits) flips++;
    seen.set(inputs, bits);
    for (const family of Object.values(report.families)) unknownRates.push(family.unknownRate);
  }
  const stamps = runs.filter((r) => r.report).map((r) => Date.parse(r.createdAt));
  return {
    runs: runs.length,
    judged,
    days: days.size,
    spanDays: stamps.length ? (Math.max(...stamps) - Math.min(...stamps)) / 86_400_000 : 0,
    flipsAtConstantInputs: flips,
    maxFamilyUnknownRate: unknownRates.length ? Math.max(...unknownRates) : null,
  };
}

function burnInCommand(options) {
  const list = JSON.parse(
    gh(
      'run',
      'list',
      '--repo',
      REPO,
      '--workflow',
      WORKFLOW,
      '--branch',
      options.branch ?? 'main',
      '--event',
      'push',
      '--status',
      'completed',
      '--limit',
      options.limit ?? '40',
      '--json',
      'databaseId,createdAt'
    )
  );
  const dir = mkdtempSync(join(tmpdir(), 'scene-oracle-burn-in-'));
  try {
    const runs = list.map(({ databaseId, createdAt }) => {
      const at = join(dir, String(databaseId));
      try {
        download(databaseId, at);
      } catch {
        return { createdAt, report: null };
      }
      return { createdAt, report: readReport(at).report ?? null };
    });
    process.stdout.write(`${JSON.stringify(burnIn(runs.reverse()), null, 2)}\n`);
    return runs.some((r) => r.report) ? 0 : 3;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function parse(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (!flag.startsWith('--')) throw new Error(`unexpected argument ${flag}`);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) options[flag.slice(2)] = 'true';
    else options[flag.slice(2)] = rest[++i];
  }
  return { command, options };
}

const PATHS = ['out', 'case', 'svg', 'from-report', 'artifact'];

export async function cli(argv) {
  const { command, options } = parse(argv);
  for (const key of PATHS) {
    // A bank id stays as written; a file path is made absolute.
    if (options[key] && (key !== 'case' || existsSync(options[key]))) {
      options[key] = resolve(options[key]);
    }
  }
  if (command === 'version') {
    const v = versionOf(options.commit);
    process.stdout.write(
      `sha ${v.sha}\ntruthHash ${v.truthHash}\noracleVersion ${v.oracleVersion}\nbankHash ${v.bankHash}\n`
    );
    return 0;
  }
  if (command === 'verdict') return verdictCommand(options);
  if (command === 'burn-in') return burnInCommand(options);
  if (command === 'selftest') {
    if (['certify', 'begin', 'dry-run', 'lane'].some((f) => f in options)) {
      if (options.certify && options['dry-run'] && !options.begin && !options.lane) {
        return certifyDryRun();
      }
      process.stderr.write(
        'scene-oracle: only `selftest --certify --dry-run` is built; an attempt (--certify alone, --begin, --lane) is not, and nothing was certified\n'
      );
      return 2;
    }
    return (
      spawnSync(process.execPath, [vitestBin(), ...VITEST_RUN], { cwd: PKG, stdio: 'inherit' })
        .status ?? 2
    );
  }
  if (command === 'detect') return detectCommand(options);
  if (!['run', 'ci', 'replay', 'explain', 'shrink', 'heldout', 'fidelity'].includes(command)) {
    process.stderr.write(
      'usage: scene-oracle.mjs run|replay|explain|shrink|heldout|selftest|detect|fidelity|ci|verdict|burn-in|version\n'
    );
    return 2;
  }
  let downloaded;
  if (options['from-run']) {
    downloaded = mkdtempSync(join(tmpdir(), 'scene-oracle-run-'));
    download(options['from-run'], downloaded);
    options['from-report'] = downloaded;
  }
  try {
    const { text, exit } = await inHarness(command, options);
    process.stdout.write(`${text}\n`);
    return exit;
  } finally {
    if (downloaded) rmSync(downloaded, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await cli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`scene-oracle: ${error.message}\n`);
    process.exitCode = 2;
  }
}
