/**
 * Whether a semantic contributor's answer is a contribution, and the copy of
 * it a semantic snapshot carries: the one shape check
 * `UIBridgeRegistry.getSemanticContributions` applies before a snapshot
 * carries an answer (plan 2026-12-13-game-bridge-followups-residue, D4).
 *
 * A malformed answer is left out whole, never repaired fact by fact: its
 * `digest` covers the state its facts show, so dropping one fact would serve
 * a digest for state the facts no longer show, and the semantic diff names
 * facts. A fact the wire cannot carry is malformed too: a bigint makes the
 * snapshot's JSON serialization throw, and a non-finite number serializes as
 * `null`, which is not the value the diff compared (`diffContributions`
 * compares facts with `Object.is`). A `-0` fact is well formed, and is served
 * as `0`, the number JSON carries, for the same reason.
 *
 * The check and the copy are one read of the answer, so what is served is
 * what was checked: a getter that answers differently on a later read, or a
 * contributor that edits the object it answered, cannot change a snapshot
 * already taken. The defect a malformed answer is named by is worded from
 * that same read: naming a refused value reads nothing more of it.
 */

import type { SemanticContribution } from './types';

/** One fact's value, as `SemanticContribution.facts` types it. */
type ScalarFact = SemanticContribution['facts'][string];

/** Whether `value` may be a contribution's fact: a string, a finite number, a boolean or `null`. */
export function isScalarFact(value: unknown): value is ScalarFact {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

/** What one read of a contributor's answer gave: the copy a snapshot carries, or what is wrong with it. */
export type ContributionRead = { contribution: SemanticContribution } | { defect: string };

/**
 * One read of a contributor's answer: `summary`, `digest`, `facts`, the
 * prototype of `facts` and each fact are read once. Well formed: an object
 * whose `summary` and `digest` are strings and whose `facts` is a plain
 * object (its prototype is this realm's `Object.prototype`, or `null`)
 * holding only values that pass {@link isScalarFact}. A well-formed answer
 * comes back as the copy those reads make (`contribution`): a fresh
 * `summary`, `digest` and `facts`, without any key the type does not declare,
 * and with a `-0` fact copied as `0`. A malformed one comes back as the first
 * thing wrong with it (`defect`), naming the first bad fact's key. A read
 * that throws (a getter or a Proxy trap that throws, or a revoked Proxy of
 * anything but a function as the answer or as `facts`) throws out of
 * `readContribution`, which then answers neither; `getSemanticContributions`
 * leaves that answer out as it leaves out a contributor that threw.
 */
export function readContribution(value: unknown): ContributionRead {
  if (typeof value !== 'object' || value === null) {
    return { defect: `the answer is ${describeValue(value)}, not an object` };
  }
  const summary = 'summary' in value ? value.summary : undefined;
  if (typeof summary !== 'string') {
    return { defect: `summary is ${describeValue(summary)}, not a string` };
  }
  const digest = 'digest' in value ? value.digest : undefined;
  if (typeof digest !== 'string') {
    return { defect: `digest is ${describeValue(digest)}, not a string` };
  }
  const facts = 'facts' in value ? value.facts : undefined;
  if (typeof facts !== 'object' || facts === null || Array.isArray(facts)) {
    return { defect: `facts is ${describeValue(facts)}, not a plain object` };
  }
  const proto: unknown = Object.getPrototypeOf(facts);
  if (proto !== Object.prototype && proto !== null) {
    return { defect: `facts is ${describeInstance(proto)}, not a plain object` };
  }
  const entries: Array<[string, unknown]> = Object.entries(facts);
  const copied: Array<[string, ScalarFact]> = [];
  for (const [key, fact] of entries) {
    if (!isScalarFact(fact)) {
      return {
        defect: `fact "${key}" is ${describeValue(fact)}, not a string, a finite number, a boolean or null`,
      };
    }
    copied.push([key, Object.is(fact, -0) ? 0 : fact]);
  }
  // `Object.fromEntries` defines each key as an own data property, so a
  // `__proto__` fact stays a fact of the copy.
  return { contribution: { summary, digest, facts: Object.fromEntries(copied) } };
}

/** The prototypes a defect names an instance of, compared by identity. */
const NAMED_PROTOTYPES: ReadonlyMap<unknown, string> = new Map<unknown, string>([
  [Map.prototype, 'an instance of Map'],
  [Set.prototype, 'an instance of Set'],
  [Date.prototype, 'an instance of Date'],
]);

/**
 * How a defect names an object, not an array, whose prototype `proto` (as
 * the check read it) is neither `Object.prototype` nor `null`.
 */
function describeInstance(proto: unknown): string {
  return NAMED_PROTOTYPES.get(proto) ?? 'a class instance or an object from another realm';
}

/**
 * How a defect names a value it refuses: `undefined`, `NaN`, `a bigint`,
 * `an array`, `an object`. It reads nothing of the value: `Array.isArray`
 * asks nothing a Proxy can answer, and throws only for a revoked one.
 */
function describeValue(value: unknown): string {
  if (value === null || value === undefined || typeof value === 'number') return String(value);
  if (typeof value !== 'object') return `a ${typeof value}`;
  try {
    return Array.isArray(value) ? 'an array' : 'an object';
  } catch {
    return 'a revoked Proxy';
  }
}
