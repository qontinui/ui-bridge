/**
 * `isScalarFact` and `readContribution`, read directly (plan
 * 2026-12-13-game-bridge-followups-residue Phase 8, D4): which values pass,
 * the defect each malformed answer is named by, and what one read of an
 * answer gives: the copy a well-formed one is served as, or the defect,
 * worded from that read alone; a read that throws throws out of it. What
 * reaches them through `GET /ai/snapshot` is pinned in
 * `semantic-contributions.facts.test.ts`.
 */
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { isScalarFact, readContribution } from './semantic-contribution-shape';

/** The defect `readContribution` answers for `value`, or `null` when it answers a copy. */
const defectOf = (value: unknown) => {
  const read = readContribution(value);
  return 'defect' in read ? read.defect : null;
};

/** The defect of a contribution whose one fact `a` is `fact`. */
const factDefect = (fact: unknown) => defectOf({ summary: 's', digest: 'd', facts: { a: fact } });

/** The copy `readContribution` answers for `value`, or `null` when it answers a defect. */
const copyOf = (value: unknown) => {
  const read = readContribution(value);
  return 'contribution' in read ? read.contribution : null;
};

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

describe('readContribution names the defect', () => {
  it('answers null for a well-formed contribution, whatever its scalar facts', () => {
    expect(defectOf({ summary: 's', digest: 'd', facts: {} })).toBeNull();
    expect(
      defectOf({
        summary: 's',
        digest: 'd',
        facts: { n: -2.5, s: '', b: false, z: null },
      })
    ).toBeNull();
    expect(defectOf({ summary: 's', digest: 'd', facts: Object.create(null) })).toBeNull();
  });

  it('names the first bad fact key', () => {
    expect(defectOf({ summary: 's', digest: 'd', facts: { ok: 1, a: [1], b: NaN } })).toBe(
      'fact "a" is an array, not a string, a finite number, a boolean or null'
    );
  });

  it('says what each malformed fact is', () => {
    expect(factDefect([1])).toContain('fact "a" is an array,');
    expect(factDefect({ b: 1 })).toContain('fact "a" is an object,');
    expect(factDefect(NaN)).toContain('fact "a" is NaN,');
    expect(factDefect(-Infinity)).toContain('fact "a" is -Infinity,');
    expect(factDefect(undefined)).toContain('fact "a" is undefined,');
    expect(factDefect(1n)).toContain('fact "a" is a bigint,');
    expect(factDefect(new Map())).toContain('fact "a" is an object,');
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(factDefect(revoked)).toContain('fact "a" is a revoked Proxy,');
  });

  it('refuses facts that are not a plain object', () => {
    class Facts {
      visible = 3;
    }
    const withFacts = (facts: unknown) => defectOf({ summary: 's', digest: 'd', facts });
    expect(withFacts([])).toBe('facts is an array, not a plain object');
    expect(withFacts(new Map([['visible', 3]]))).toBe(
      'facts is an instance of Map, not a plain object'
    );
    expect(withFacts(new Set())).toBe('facts is an instance of Set, not a plain object');
    expect(withFacts(new Facts())).toBe(
      'facts is a class instance or an object from another realm, not a plain object'
    );
    const foreign: unknown = runInNewContext('({ visible: 3 })');
    expect(Object.getPrototypeOf(foreign)).not.toBe(Object.prototype);
    expect(withFacts(foreign)).toBe(
      'facts is a class instance or an object from another realm, not a plain object'
    );
    expect(withFacts(null)).toBe('facts is null, not a plain object');
    expect(defectOf({ summary: 's', digest: 'd' })).toBe('facts is undefined, not a plain object');
  });

  it('words the defect from the one read, reading nothing more of a value it refuses', () => {
    let protoReads = 0;
    const flipping = new Proxy(
      { visible: 3 },
      {
        getPrototypeOf() {
          protoReads += 1;
          return protoReads === 1 ? Map.prototype : Object.prototype;
        },
      }
    );
    expect(defectOf({ summary: 's', digest: 'd', facts: flipping })).toBe(
      'facts is an instance of Map, not a plain object'
    );
    expect(protoReads).toBe(1);

    const unreadable = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('a fact is named without reading its prototype');
        },
      }
    );
    expect(factDefect(unreadable)).toContain('fact "a" is an object,');

    class Tagged {
      get [Symbol.toStringTag](): string {
        throw new Error('a refused facts object is named without reading its tag');
      }
    }
    expect(defectOf({ summary: 's', digest: 'd', facts: new Tagged() })).toBe(
      'facts is a class instance or an object from another realm, not a plain object'
    );
  });

  it('refuses an answer that is not an object, or whose summary or digest is not a string', () => {
    expect(defectOf('scene')).toBe('the answer is a string, not an object');
    expect(defectOf(null)).toBe('the answer is null, not an object');
    expect(defectOf({ summary: 1, digest: 'd', facts: {} })).toBe('summary is 1, not a string');
    expect(defectOf({ summary: 's', facts: {} })).toBe('digest is undefined, not a string');
  });
});

describe('readContribution', () => {
  it('answers a fresh copy of a well-formed contribution, holding its declared fields only', () => {
    const facts = { n: 1, s: 'top', b: true, z: null };
    const answer = { summary: 's', digest: 'd', facts, extra: 1n };

    const copy = copyOf(answer);

    expect(copy).toEqual({
      summary: 's',
      digest: 'd',
      facts: { n: 1, s: 'top', b: true, z: null },
    });
    expect(copy).not.toHaveProperty('extra');
    expect(copy?.facts).not.toBe(facts);
  });

  it('copies a -0 fact as 0, the number JSON carries', () => {
    const copy = copyOf({ summary: 's', digest: 'd', facts: { yaw: -0, n: -1.5 } });

    expect(Object.is(copy?.facts.yaw, 0)).toBe(true);
    expect(copy?.facts.n).toBe(-1.5);
  });

  it('keeps a __proto__ fact an own fact of the copy, not its prototype', () => {
    const facts: unknown = JSON.parse('{"__proto__": 1, "n": 2}');

    const copy = copyOf({ summary: 's', digest: 'd', facts });

    expect(Object.keys(copy?.facts ?? {})).toEqual(['__proto__', 'n']);
    expect(Object.getPrototypeOf(copy?.facts)).toBe(Object.prototype);
  });

  it('reads summary, digest, facts and each fact once, and the copy holds what that read gave', () => {
    const reads = { summary: 0, digest: 0, facts: 0, visible: 0 };
    const answer = {
      get summary() {
        reads.summary += 1;
        return reads.summary === 1 ? 'first' : 1n;
      },
      get digest() {
        reads.digest += 1;
        return reads.digest === 1 ? 'd1' : 'd2';
      },
      get facts() {
        reads.facts += 1;
        return {
          get visible() {
            reads.visible += 1;
            return reads.visible === 1 ? 3 : NaN;
          },
        };
      },
    };

    const copy = copyOf(answer);

    expect(copy).toEqual({ summary: 'first', digest: 'd1', facts: { visible: 3 } });
    expect(reads).toEqual({ summary: 1, digest: 1, facts: 1, visible: 1 });
  });

  it('names the defect its one read found, though the answer reads well formed on a later read', () => {
    let reads = 0;
    const answer = {
      summary: 's',
      digest: 'd',
      get facts() {
        reads += 1;
        return reads === 1 ? { visible: 1n } : { visible: 7 };
      },
    };

    expect(readContribution(answer)).toEqual({
      defect: 'fact "visible" is a bigint, not a string, a finite number, a boolean or null',
    });
    expect(reads).toBe(1);
  });

  it('throws what a read of the answer throws, answering neither a copy nor a defect', () => {
    const { proxy: answer, revoke } = Proxy.revocable({ summary: 's', digest: 'd', facts: {} }, {});
    revoke();
    expect(() => readContribution(answer)).toThrow(TypeError);

    const { proxy: facts, revoke: revokeFacts } = Proxy.revocable({}, {});
    revokeFacts();
    expect(() => readContribution({ summary: 's', digest: 'd', facts })).toThrow(TypeError);

    const unreadable = {
      summary: 's',
      get digest(): string {
        throw new Error('digest unreadable');
      },
      facts: {},
    };
    expect(() => readContribution(unreadable)).toThrow('digest unreadable');

    const withFacts = (facts: unknown) => ({ summary: 's', digest: 'd', facts });
    const prototypeThrows = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('prototype unreadable');
        },
      }
    );
    expect(() => readContribution(withFacts(prototypeThrows))).toThrow('prototype unreadable');
    const keysThrow = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('keys unreadable');
        },
      }
    );
    expect(() => readContribution(withFacts(keysThrow))).toThrow('keys unreadable');
    const factThrows = {
      get visible(): number {
        throw new Error('fact unreadable');
      },
    };
    expect(() => readContribution(withFacts(factThrows))).toThrow('fact unreadable');
  });

  it('answers a defect, and no copy, for a malformed answer', () => {
    const answers: unknown[] = [
      null,
      'scene',
      { summary: 1, digest: 'd', facts: {} },
      { summary: 's', facts: {} },
      { summary: 's', digest: 'd', facts: [] },
      { summary: 's', digest: 'd', facts: new Map() },
      { summary: 's', digest: 'd', facts: { ok: 1, a: NaN } },
      { summary: 's', digest: 'd', facts: { a: 1n } },
    ];
    for (const answer of answers) {
      expect(readContribution(answer), String(answer)).toEqual({ defect: expect.any(String) });
    }
  });
});
