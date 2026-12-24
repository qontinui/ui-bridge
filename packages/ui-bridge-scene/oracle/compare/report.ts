/** The report: canonical, with no timestamps, so two runs of one input are byte-identical. */
import { canonicalJson } from '../case/canonical';
import { REGISTER } from './model';
import type { CaseResult, Outcome } from './compare';

export const REPORT_SCHEMA = 'scene-oracle/report@1';

export interface Tally {
  cases: number;
  pass: number;
  fail: number;
  unknown: number;
  /** Cases UNKNOWN over cases run (`family.unknown_rate_max`). */
  unknownRate: number;
  /** Cases judged (PASS or FAIL) over cases run (`family.coverage_floor`). */
  coverage: number;
  /** Verdict counts per check. */
  checks: Record<string, Record<Outcome, number>>;
  /** UNKNOWN verdict counts per reason. */
  unknownReasons: Record<string, number>;
  /** `occludedBy` checks left unjudged by a tie, of those whose truth names a blocker. */
  tie_unjudged: { count: number; of: number };
  /** Cases holding at least one unjudged tie. */
  casesWithTie: number;
  /** FAIL verdict counts per `check:class`. */
  failClasses: Record<string, number>;
}

export function tally(results: CaseResult[]): Tally {
  const t: Tally = {
    cases: results.length,
    pass: 0,
    fail: 0,
    unknown: 0,
    unknownRate: 0,
    coverage: 0,
    checks: {},
    unknownReasons: {},
    tie_unjudged: { count: 0, of: 0 },
    casesWithTie: 0,
    failClasses: {},
  };
  for (const r of results) {
    t[r.outcome === 'PASS' ? 'pass' : r.outcome === 'FAIL' ? 'fail' : 'unknown']++;
    if (r.verdicts.some((v) => v.tieUnjudged)) t.casesWithTie++;
    for (const v of r.verdicts) {
      const c = (t.checks[v.check] ??= { PASS: 0, FAIL: 0, UNKNOWN: 0 });
      c[v.outcome]++;
      if (v.blocked) t.tie_unjudged.of++;
      if (v.tieUnjudged) t.tie_unjudged.count++;
      if (v.outcome === 'UNKNOWN') {
        t.unknownReasons[v.reason!] = (t.unknownReasons[v.reason!] ?? 0) + 1;
      }
      if (v.outcome === 'FAIL') {
        const key = `${v.check}:${v.class}`;
        t.failClasses[key] = (t.failClasses[key] ?? 0) + 1;
      }
    }
  }
  t.unknownRate = results.length ? t.unknown / results.length : 0;
  t.coverage = results.length ? (t.pass + t.fail) / results.length : 0;
  return t;
}

export interface FamilyReport extends Tally {
  lane: 'L0';
  /** A family over the UNKNOWN cap or under the coverage floor decides nothing. */
  verdict: 'PASS' | 'FAIL' | 'UNKNOWN';
  /** Every case that did not pass, with its non-PASS verdicts. */
  mismatches: CaseResult[];
}

export function familyReport(results: CaseResult[]): FamilyReport {
  const t = tally(results);
  const undecided =
    results.length === 0 ||
    t.unknownRate > REGISTER['family.unknown_rate_max'] ||
    t.coverage < REGISTER['family.coverage_floor'];
  return {
    ...t,
    lane: 'L0',
    verdict: t.fail > 0 ? 'FAIL' : undecided ? 'UNKNOWN' : 'PASS',
    mismatches: results
      .filter((r) => r.outcome !== 'PASS')
      .map((r) => ({ ...r, verdicts: r.verdicts.filter((v) => v.outcome !== 'PASS') })),
  };
}

export const serialise = (report: unknown): string => `${canonicalJson(report)}\n`;
