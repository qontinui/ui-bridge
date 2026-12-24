#!/usr/bin/env node
/**
 * The scene oracle's command line.
 *
 *   run       [--family f] [--seeds n] [--run-id id] [--out dir]
 *   replay    --case <file|bank id> | --seed <s> --family <f> | --from-report <dir> | --from-run <id>
 *   explain   (a case, as for replay) [--entity id] [--svg file]
 *   shrink    (a case, as for replay) [--out file]
 *   heldout   --land <full sha> --cluster <fingerprint> [--family f]
 *   selftest  run the oracle's own test suite
 *   ci        --mode main|pr [--seeds n] [--out dir]
 *   verdict   --artifact <dir> --sha <head sha> [--newest-sha <sha>] [--floor n]
 *   burn-in   [--limit n] [--branch main]
 *   version   [--commit ref]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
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

/** Runs one command inside the oracle's own vitest environment. */
function inHarness(command, options) {
  const dir = mkdtempSync(join(tmpdir(), 'scene-oracle-'));
  const out = join(dir, 'result.json');
  try {
    const child = spawnSync(
      process.execPath,
      [vitestBin(), 'run', '--config', 'vitest.oracle.config.ts'],
      {
        cwd: PKG,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        env: {
          ...process.env,
          SCENE_ORACLE_CLI: '1',
          SCENE_ORACLE_REQUEST: JSON.stringify({ command, options, header: header() }),
          SCENE_ORACLE_RESULT: out,
        },
      }
    );
    if (!existsSync(out)) {
      process.stderr.write(`${child.stdout ?? ''}${child.stderr ?? ''}`);
      process.stderr.write('scene-oracle: the harness produced no result\n');
      return 2;
    }
    const result = JSON.parse(readFileSync(out, 'utf8'));
    process.stdout.write(`${result.text}\n`);
    return result.exit;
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

export function cli(argv) {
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
      process.stderr.write(
        'scene-oracle: certification (--certify, --begin, --dry-run, --lane) is not built yet; nothing was certified\n'
      );
      return 2;
    }
    return (
      spawnSync(process.execPath, [vitestBin(), 'run', '--config', 'vitest.oracle.config.ts'], {
        cwd: PKG,
        stdio: 'inherit',
      }).status ?? 2
    );
  }
  if (!['run', 'ci', 'replay', 'explain', 'shrink', 'heldout'].includes(command)) {
    process.stderr.write(
      'usage: scene-oracle.mjs run|replay|explain|shrink|heldout|selftest|ci|verdict|burn-in|version\n'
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
    return inHarness(command, options);
  } finally {
    if (downloaded) rmSync(downloaded, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = cli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`scene-oracle: ${error.message}\n`);
    process.exitCode = 2;
  }
}
