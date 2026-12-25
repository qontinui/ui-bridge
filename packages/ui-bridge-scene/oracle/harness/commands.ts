/** The commands behind `scripts/scene-oracle.mjs`. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonicalJson } from '../case/canonical';
import type { OracleCase } from '../case/schema';
import { runCase, type CaseResult } from '../compare/compare';
import { familyReport, serialise, REPORT_SCHEMA, type FamilyReport } from '../compare/report';
import { bound, type Bound } from '../compare/detection';
import registry from '../families.json';
import { sentinels } from '../compare/sentinels';
import { failureOf, fingerprint, shrink } from '../compare/shrink';
import { withTwin, type Twin } from '../compare/twin';
import { FAMILIES, generate, generateWithRedraws, seedList } from '../generator/index';
import { bankCases, bankIndex, bankPath, loadCaseFile, ORACLE_DIR } from './bank';
import { heldoutFamily, type KnownFailure } from './heldout';
import { explain } from './explain';
import { failing, fidelityTable } from './measure';
import { realBridge } from './real-bridge';

export interface CliRequest {
  command: string;
  options: Record<string, string>;
  /** Provenance the script computes from git and the machine. */
  header: Record<string, unknown>;
}

export interface CliResult {
  text: string;
  exit: number;
}

/** D10's K, per family: chosen from the measured detection rates. */
const DEFAULT_SEEDS = registry.freshSeeds;
const SHRINKS_PER_RUN = 5;

const sha = (req: CliRequest): string => String(req.header.sha ?? 'unknown');

function familiesOf(req: CliRequest): string[] {
  const f = req.options.family;
  if (f === undefined) return Object.keys(FAMILIES);
  if (!FAMILIES[f]) throw new Error(`unknown family ${f} (${Object.keys(FAMILIES).join(', ')})`);
  return [f];
}

interface Sweep {
  report: FamilyReport;
  results: CaseResult[];
  seeds: string[];
  redraws: number;
  redrawnCases: number;
}

/** One fresh case in ten is cross-checked by the twin, unless `--cross-every` says otherwise. */
const CROSS_EVERY = 10;

async function sweep(req: CliRequest, family: string, count: number, twin: Twin): Promise<Sweep> {
  const every = Number(req.options['cross-every'] ?? CROSS_EVERY);
  const seeds = seedList(
    'scene-oracle',
    sha(req),
    req.options['run-id'] ?? 'local',
    family,
    String(req.header.oracleVersion),
    count
  );
  const results: CaseResult[] = [];
  let redraws = 0;
  let redrawnCases = 0;
  for (const [i, seed] of seeds.entries()) {
    const g = generateWithRedraws(family, seed);
    redraws += g.redraws;
    if (g.redraws) redrawnCases++;
    results.push(await runCase(g.case, realBridge, i % every === 0 ? twin : undefined));
  }
  return { report: familyReport(results), results, seeds, redraws, redrawnCases };
}

async function shrinkSome(sweeps: Map<string, Sweep>) {
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const [family, s] of sweeps) {
    for (const r of s.results) {
      if (out.length >= SHRINKS_PER_RUN) return out;
      const failure = failureOf(r.verdicts);
      if (!failure) continue;
      const key = `${family}|${failure.check}|${failure.class}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const small = await shrink(generate(family, r.seed!), failure, realBridge);
      out.push({ family, failure, seed: r.seed, ...small });
    }
  }
  return out;
}

/** What finding nothing in these seeds would mean (D10): a bound, never absence. */
const detectionOf = (sweeps: Map<string, Sweep>): Bound =>
  bound(Object.fromEntries([...sweeps].map(([f, s]) => [f, s.seeds.length])));

function detectionLine(sweeps: Map<string, Sweep>): string {
  const b = detectionOf(sweeps);
  const seeds = [...sweeps.values()].reduce((n, s) => n + s.seeds.length, 0);
  return (
    `detection: ${seeds} fresh cases show each of ${b.classes} measured bridge bugs with ` +
    `probability >= ${b.probability.toFixed(3)} (weakest: ${b.weakest}); no mismatch means no more than that`
  );
}

function table(sweeps: Map<string, Sweep>): string[] {
  const lines: string[] = [];
  for (const [family, { report, redraws, redrawnCases }] of sweeps) {
    lines.push(
      `${family}: ${report.cases} cases, ${report.pass} pass, ${report.fail} fail, ${report.unknown} unknown ` +
        `(${(100 * report.unknownRate).toFixed(2)}%), ${redrawnCases} cases redrawn for boundary ties (${redraws} redraws) -> ${report.verdict}`
    );
    const { count: tied, of } = report.tie_unjudged;
    lines.push(
      `  tie_unjudged: ${tied} of ${of} occludedBy checks with a blocker, casesWithTie: ${report.casesWithTie}`
    );
    const { cases, compared, ties, disputes } = report.cross;
    lines.push(
      `  twin: ${cases} cases, ${compared} outputs compared, ${ties} in a tie band, ${disputes.length} disputed`
    );
    for (const d of disputes) lines.push(`  DISPUTED ${JSON.stringify(d)}`);
    for (const [k, n] of Object.entries(report.failClasses)) lines.push(`  FAIL ${k}: ${n}`);
    for (const [k, n] of Object.entries(report.unknownReasons)) lines.push(`  UNKNOWN ${k}: ${n}`);
  }
  return lines;
}

const run = (req: CliRequest): Promise<CliResult> => withTwin((twin) => runWith(req, twin));
const ci = (req: CliRequest): Promise<CliResult> => withTwin((twin) => ciWith(req, twin));

async function runWith(req: CliRequest, twin: Twin): Promise<CliResult> {
  const count = Number(req.options.seeds ?? DEFAULT_SEEDS);
  const planted = await sentinels();
  const sweeps = new Map<string, Sweep>();
  for (const family of familiesOf(req)) sweeps.set(family, await sweep(req, family, count, twin));
  const shrunk = await shrinkSome(sweeps);
  const lines = [...table(sweeps), detectionLine(sweeps)];
  for (const s of shrunk as { family: string; fingerprint: string; seed: string }[]) {
    lines.push(`shrunk ${s.family} seed ${s.seed} -> cluster ${s.fingerprint}`);
  }
  if (!planted.ok) lines.unshift(`SELFTEST_FAIL sentinels ${JSON.stringify(planted.outcomes)}`);
  if (req.options.out) {
    writeReport(req.options.out, {
      schema: REPORT_SCHEMA,
      mode: 'run',
      header: req.header,
      sentinels: planted,
      families: Object.fromEntries([...sweeps].map(([f, s]) => [f, s.report])),
      detection: detectionOf(sweeps),
      shrunk,
    });
  }
  return { text: lines.join('\n'), exit: planted.ok ? 0 : 2 };
}

function writeReport(dir: string, report: unknown): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'report.json'), serialise(report));
}

/** `ci --mode main|pr`: exactly what the workflow runs. */
async function ciWith(req: CliRequest, twin: Twin): Promise<CliResult> {
  const mode = req.options.mode;
  if (mode !== 'main' && mode !== 'pr') throw new Error('ci needs --mode main or --mode pr');
  const planted = await sentinels();
  const bank = [];
  for (const c of bankCases()) {
    const r = await runCase(c, realBridge, twin);
    const failure = failureOf(r.verdicts);
    bank.push({
      case: `${c.family}/${c.id}`,
      outcome: r.outcome,
      fingerprint: failure ? fingerprint(c, failure) : undefined,
      cross: r.cross,
      verdicts: r.verdicts.filter((v) => v.outcome !== 'PASS'),
    });
  }
  const sweeps = new Map<string, Sweep>();
  if (mode === 'main') {
    const count = Number(req.options.seeds ?? DEFAULT_SEEDS);
    for (const family of familiesOf(req)) sweeps.set(family, await sweep(req, family, count, twin));
  }
  const out = req.options.out ?? 'scene-oracle-report';
  writeReport(out, {
    schema: REPORT_SCHEMA,
    mode,
    header: req.header,
    outcome: planted.ok ? 'COMPLETE' : 'SELFTEST_FAIL',
    sentinels: planted,
    bank: { total: bankIndex().cases.length, executed: bank.length, cases: bank },
    families: Object.fromEntries([...sweeps].map(([f, s]) => [f, s.report])),
    detection: sweeps.size ? detectionOf(sweeps) : undefined,
    shrunk: await shrinkSome(sweeps),
  });
  const failed = bank.filter((b) => b.outcome === 'FAIL').length;
  return {
    text: [
      `bank: ${bank.length} cases, ${failed} fail, ${bank.reduce((n, b) => n + (b.cross?.disputes.length ?? 0), 0)} disputed by the twin`,
      ...table(sweeps),
      ...(sweeps.size ? [detectionLine(sweeps)] : []),
      `report: ${resolve(out, 'report.json')}`,
      ...(planted.ok ? [] : ['SELFTEST_FAIL']),
    ].join('\n'),
    // A mismatch never fails the run (D6); a broken comparator does.
    exit: planted.ok ? 0 : 2,
  };
}

function caseByRef(ref: string): OracleCase {
  if (existsSync(ref)) return loadCaseFile(ref);
  const entry = bankIndex().cases.find((e) => e.id === ref || `${e.family}/${e.id}` === ref);
  if (!entry) throw new Error(`no case file or bank case "${ref}"`);
  return loadCaseFile(bankPath(entry.family, entry.id));
}

/** The cases a `--case`, `--seed`, or downloaded run report names. */
function selectCases(req: CliRequest): OracleCase[] {
  const { case: ref, seed, family, 'from-report': report } = req.options;
  if (ref) return [caseByRef(ref)];
  if (seed) {
    if (!family) throw new Error('--seed needs --family');
    return [generate(family, seed)];
  }
  if (report) {
    const files = readdirSync(report, { recursive: true, encoding: 'utf8' });
    const json = files.find((f) => f.endsWith('report.json'));
    if (!json) throw new Error(`no report.json under ${report}`);
    const data = JSON.parse(readFileSync(resolve(report, json), 'utf8')) as {
      families?: Record<string, FamilyReport>;
      bank?: { cases: { case: string; outcome: string }[] };
    };
    const fresh = Object.entries(data.families ?? {}).flatMap(([f, r]) =>
      r.mismatches.map((m) => generate(f, m.seed!))
    );
    const banked = (data.bank?.cases ?? [])
      .filter((b) => b.outcome !== 'PASS')
      .map((b) => caseByRef(b.case));
    return [...banked, ...fresh];
  }
  throw new Error('name a case with --case, --seed --family, or --from-run');
}

const REPLAYS = 30;

async function replay(req: CliRequest): Promise<CliResult> {
  const lines: string[] = [];
  let allPassed = true;
  for (const c of selectCases(req)) {
    let passed = 0;
    let last: CaseResult | undefined;
    for (let i = 0; i < REPLAYS; i++) {
      last = await runCase(c, realBridge);
      if (last.outcome === 'PASS') passed++;
    }
    lines.push(`replay ${passed}/${REPLAYS} on ${sha(req).slice(0, 12)}`);
    if (passed < REPLAYS) {
      allPassed = false;
      const v = last!.verdicts.find((x) => x.outcome !== 'PASS');
      lines.push(`  ${c.family}/${c.id}: ${last!.outcome} ${v?.check} ${v?.class ?? v?.reason}`);
    }
  }
  if (!lines.length) lines.push('replay: the report names no case that did not pass');
  return { text: lines.join('\n'), exit: allPassed ? 0 : 1 };
}

async function explainCommand(req: CliRequest): Promise<CliResult> {
  const [c] = selectCases(req);
  const out = await explain(c, realBridge, req.options.entity);
  if (req.options.svg) writeFileSync(req.options.svg, out.svg);
  return { text: out.text, exit: 0 };
}

async function shrinkCommand(req: CliRequest): Promise<CliResult> {
  const [c] = selectCases(req);
  const failure = failureOf((await runCase(c, realBridge)).verdicts);
  if (!failure) return { text: 'nothing to shrink: the case does not fail', exit: 1 };
  const small = await shrink(c, failure, realBridge);
  if (req.options.out) writeFileSync(req.options.out, `${canonicalJson(small.case)}\n`);
  return {
    text: `${failure.check}:${failure.class} shrunk in ${small.evaluations} evaluations to ${small.case.entities.length} entities\nfingerprint ${small.fingerprint}`,
    exit: 0,
  };
}

/** D12: 40 seeds drawn from the land sha for one cluster. */
async function heldout(req: CliRequest): Promise<CliResult> {
  const { land, cluster } = req.options;
  if (!land || !/^[0-9a-f]{40}$/.test(land)) throw new Error('heldout needs --land <full sha>');
  if (!cluster) throw new Error('heldout needs --cluster <fingerprint>');
  const known = JSON.parse(readFileSync(resolve(ORACLE_DIR, 'known-failures.json'), 'utf8')) as {
    failures: KnownFailure[];
  };
  const family = heldoutFamily(cluster, req.options, bankIndex().cases, known.failures);
  if (!FAMILIES[family]) throw new Error(`unknown family ${family}`);
  const seeds = Array.from({ length: 40 }, (_, i) =>
    createHash('sha256').update(`${land}|${cluster}|${i}`).digest('hex')
  );
  const failing: string[] = [];
  for (const seed of seeds) {
    if ((await runCase(generate(family, seed), realBridge)).outcome !== 'PASS') failing.push(seed);
  }
  return {
    text: `heldout ${40 - failing.length}/40 from ${land} failing: ${failing.join(',')}`,
    exit: failing.length <= 2 ? 0 : 1,
  };
}

/** One mutant's failing cases, as JSON; `scene-oracle.mjs detect` runs it once per mutant. */
async function detect(req: CliRequest): Promise<CliResult> {
  const seeds = Number(req.options.seeds);
  return { text: JSON.stringify({ seeds, failing: await failing(sha(req), seeds) }), exit: 0 };
}

async function fidelity(req: CliRequest): Promise<CliResult> {
  const lines = await fidelityTable(sha(req), Number(req.options.seeds ?? DEFAULT_SEEDS));
  return { text: lines.join('\n'), exit: 0 };
}

export async function main(req: CliRequest): Promise<CliResult> {
  const commands: Record<string, (r: CliRequest) => Promise<CliResult>> = {
    run,
    ci,
    replay,
    explain: explainCommand,
    shrink: shrinkCommand,
    heldout,
    detect,
    fidelity,
  };
  const command = commands[req.command];
  if (!command) throw new Error(`unknown command ${req.command}`);
  return command(req);
}
