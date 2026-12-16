/**
 * The strict query-value reader (`query-values.ts`), pinned spelling by
 * spelling: a string is read only when it spells its type exactly, so every
 * near miss below — padding, a sign, an exponent on an integer, an unsafe
 * integer — is refused naming the key, not read approximately.
 */

import { describe, expect, it } from 'vitest';
import {
  CONSOLE_ERRORS_QUERY_TYPES,
  readQueryValue,
  typedQuery,
  type QueryValueType,
} from './query-values';

/** A refusal, or the value read. */
const NO = Symbol('refused');
type Expect = number | boolean | typeof NO;

const NUMERIC_TYPES = ['positive', 'count', 'int', 'number'] as const;

const NUMERIC: Array<[string, Record<Exclude<QueryValueType, 'boolean'>, Expect>]> = [
  ['', { positive: NO, count: NO, int: NO, number: NO }],
  [' 5', { positive: NO, count: NO, int: NO, number: NO }],
  ['+5', { positive: NO, count: NO, int: NO, number: NO }],
  ['1e3', { positive: NO, count: NO, int: NO, number: 1000 }],
  ['Infinity', { positive: NO, count: NO, int: NO, number: NO }],
  // Past Number.MAX_SAFE_INTEGER: no integer type reads it (it would round),
  // while `number` reads the nearest double.
  ['9007199254740993', { positive: NO, count: NO, int: NO, number: 9007199254740992 }],
  ['1.', { positive: NO, count: NO, int: NO, number: 1 }],
  ['.5', { positive: NO, count: NO, int: NO, number: 0.5 }],
  ['-1', { positive: NO, count: NO, int: -1, number: -1 }],
  ['0', { positive: NO, count: 0, int: 0, number: 0 }],
  ['5', { positive: 5, count: 5, int: 5, number: 5 }],
];

const BOOLEAN: Array<[string, Expect]> = [
  ['TRUE', NO],
  ['1', NO],
  ['0', NO],
  ['', NO],
  ['true', true],
  ['false', false],
];

function check(value: unknown, type: QueryValueType, expected: Expect): void {
  const read = readQueryValue('k', value, type);
  if (expected === NO) {
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.key).toBe('k');
      expect(read.message).toContain('Query parameter "k"');
    }
  } else {
    expect(read).toEqual({ ok: true, value: expected });
  }
}

describe('readQueryValue · numeric strings', () => {
  for (const [spelling, byType] of NUMERIC) {
    for (const type of NUMERIC_TYPES) {
      const expected = byType[type];
      it(`${JSON.stringify(spelling)} as ${type} → ${expected === NO ? 'refused' : String(expected)}`, () => {
        check(spelling, type, expected);
      });
    }
  }
});

describe('readQueryValue · boolean strings', () => {
  it.each(BOOLEAN)('%j → %s', (spelling, expected) => {
    check(spelling, 'boolean', expected);
  });
});

describe('readQueryValue · values already typed, and absence', () => {
  const TYPED: Array<[unknown, QueryValueType, Expect]> = [
    [5, 'positive', 5],
    [0, 'positive', NO],
    [0, 'count', 0],
    [-1, 'count', NO],
    [1.5, 'int', NO],
    [Number.NaN, 'number', NO],
    [Number.POSITIVE_INFINITY, 'number', NO],
    [true, 'boolean', true],
    [1, 'boolean', NO],
    ['5', 'boolean', NO],
    [true, 'count', NO],
    [['1', '2'], 'count', NO],
  ];
  it.each(TYPED)('%j as %s', (value, type, expected) => {
    check(value, type, expected);
  });

  it.each([undefined, null])('%s stays absent', (value) => {
    expect(readQueryValue('k', value, 'positive')).toEqual({ ok: true, value: undefined });
  });
});

describe('typedQuery', () => {
  it('refuses an empty ?since= on the console-errors declaration, naming since', () => {
    const read = typedQuery({ since: '' }, CONSOLE_ERRORS_QUERY_TYPES);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.key).toBe('since');
      expect(read.message).toBe('Query parameter "since" must be a finite number; got ""');
    }
  });

  it('refuses ?limit=0, naming limit', () => {
    const read = typedQuery({ limit: '0' }, CONSOLE_ERRORS_QUERY_TYPES);
    expect(read).toEqual({
      ok: false,
      key: 'limit',
      message: 'Query parameter "limit" must be an integer of at least 1; got "0"',
    });
  });

  it('types declared keys, keeps the rest, and drops an absent declared key', () => {
    const query = { limit: '3', sinceId: '0', group: 'true', groupBy: 'message', since: undefined };
    expect(typedQuery(query, CONSOLE_ERRORS_QUERY_TYPES)).toEqual({
      ok: true,
      query: { limit: 3, sinceId: 0, group: true, groupBy: 'message' },
    });
  });

  it('returns the query itself when nothing is declared', () => {
    const query = { limit: 'x' };
    expect(typedQuery(query, undefined)).toEqual({ ok: true, query });
  });
});
