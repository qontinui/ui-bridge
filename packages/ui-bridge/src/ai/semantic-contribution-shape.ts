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
 * already taken.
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

/**
 * `null` when `value` is a well-formed contribution; otherwise what is wrong
 * with it, naming the first bad fact's key. Well formed: an object whose
 * `summary` and `digest` are strings and whose `facts` is a plain object (not
 * an array, a `Map` or a class instance) holding only values that pass
 * {@link isScalarFact}.
 */
export function contributionDefect(value: unknown): string | null {
  const read = readOnce(value);
  return 'defect' in read ? read.defect : null;
}

/**
 * The contribution a snapshot carries for `value`: a fresh copy of its
 * `summary`, `digest` and `facts`, made by the read that checked it, or `null`
 * when it is malformed ({@link contributionDefect} says why). A key the type
 * does not declare is not copied, and a `-0` fact is copied as `0`.
 */
export function readContribution(value: unknown): SemanticContribution | null {
  const read = readOnce(value);
  return 'contribution' in read ? read.contribution : null;
}

/**
 * One read of a contributor's answer: `summary`, `digest`, `facts` and each
 * fact are read once, and the copy those reads make comes back, or the first
 * thing wrong with them.
 */
function readOnce(value: unknown): { contribution: SemanticContribution } | { defect: string } {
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
  if (!isPlainObject(facts)) {
    return { defect: `facts is ${describeValue(facts)}, not a plain object` };
  }
  const copied: Array<[string, ScalarFact]> = [];
  for (const [key, fact] of Object.entries(facts)) {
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

/** Whether `value` is a plain object: its prototype is `Object.prototype` or `null`. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** How a defect names the value it refuses: `undefined`, `NaN`, `a bigint`, `an array`. */
function describeValue(value: unknown): string {
  if (value === null || value === undefined || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return 'an array';
  if (typeof value !== 'object') return `a ${typeof value}`;
  if (isPlainObject(value)) return 'an object';
  const tag = Object.prototype.toString.call(value).slice('[object '.length, -1);
  return tag === 'Object' ? 'a class instance' : `an instance of ${tag}`;
}
