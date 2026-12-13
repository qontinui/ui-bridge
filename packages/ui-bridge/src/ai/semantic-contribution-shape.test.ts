/**
 * `isScalarFact` and `contributionDefect`, read directly (plan
 * 2026-12-13-game-bridge-followups-residue Phase 8, D4): which values pass,
 * and the defect each malformed answer is named by. What reaches them through
 * `GET /ai/snapshot` is pinned in `semantic-contributions.facts.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { contributionDefect, isScalarFact } from './semantic-contribution-shape';

/** The defect of a contribution whose one fact `a` is `fact`. */
const factDefect = (fact: unknown) =>
  contributionDefect({ summary: 's', digest: 'd', facts: { a: fact } });

describe('isScalarFact', () => {
  it('accepts a string, a finite number, a boolean and null', () => {
    for (const value of ['', 'top', 0, -0, 1.5, -2, Number.MAX_VALUE, true, false, null]) {
      expect(isScalarFact(value), String(value)).toBe(true);
    }
  });

  it('refuses a non-finite number, a bigint, undefined, a symbol, a function, an array and any object', () => {
    const refused: unknown[] = [NaN, Infinity, -Infinity, 1n, undefined, Symbol('s'), () => 1];
    refused.push([1], {}, { b: 1 }, new Map(), new Date(0));
    for (const value of refused) {
      expect(isScalarFact(value), String(value)).toBe(false);
    }
  });
});

describe('contributionDefect', () => {
  it('answers null for a well-formed contribution, whatever its scalar facts', () => {
    expect(contributionDefect({ summary: 's', digest: 'd', facts: {} })).toBeNull();
    expect(
      contributionDefect({
        summary: 's',
        digest: 'd',
        facts: { n: -2.5, s: '', b: false, z: null },
      })
    ).toBeNull();
    expect(
      contributionDefect({ summary: 's', digest: 'd', facts: Object.create(null) })
    ).toBeNull();
  });

  it('names the first bad fact key', () => {
    expect(
      contributionDefect({ summary: 's', digest: 'd', facts: { ok: 1, a: [1], b: NaN } })
    ).toBe('fact "a" is an array, not a string, a finite number, a boolean or null');
  });

  it('says what each malformed fact is', () => {
    expect(factDefect([1])).toContain('fact "a" is an array,');
    expect(factDefect({ b: 1 })).toContain('fact "a" is an object,');
    expect(factDefect(NaN)).toContain('fact "a" is NaN,');
    expect(factDefect(-Infinity)).toContain('fact "a" is -Infinity,');
    expect(factDefect(undefined)).toContain('fact "a" is undefined,');
    expect(factDefect(1n)).toContain('fact "a" is a bigint,');
    expect(factDefect(new Map())).toContain('fact "a" is an instance of Map,');
  });

  it('refuses facts that are not a plain object', () => {
    class Facts {
      visible = 3;
    }
    const withFacts = (facts: unknown) => contributionDefect({ summary: 's', digest: 'd', facts });
    expect(withFacts([])).toBe('facts is an array, not a plain object');
    expect(withFacts(new Map([['visible', 3]]))).toBe(
      'facts is an instance of Map, not a plain object'
    );
    expect(withFacts(new Facts())).toBe('facts is a class instance, not a plain object');
    expect(withFacts(null)).toBe('facts is null, not a plain object');
    expect(contributionDefect({ summary: 's', digest: 'd' })).toBe(
      'facts is undefined, not a plain object'
    );
  });

  it('refuses an answer that is not an object, or whose summary or digest is not a string', () => {
    expect(contributionDefect('scene')).toBe('the answer is a string, not an object');
    expect(contributionDefect(null)).toBe('the answer is null, not an object');
    expect(contributionDefect({ summary: 1, digest: 'd', facts: {} })).toBe(
      'summary is 1, not a string'
    );
    expect(contributionDefect({ summary: 's', facts: {} })).toBe(
      'digest is undefined, not a string'
    );
  });
});
