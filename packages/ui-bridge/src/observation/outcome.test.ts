/**
 * The SDK's fold answers the schemas repo's golden vectors (vendored in
 * `__vectors__/outcome-fold/`, see its `SOURCE.md`) and its own `'any'`-mode
 * vectors (`__vectors__/outcome-fold-any/`). Each vector's `expected` is
 * compared with the fold's result directly: the wire form is the same.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { foldOutcomes, foldOutcomesAny, type FoldedOutcome, type Verdict } from './outcome';

const VECTORS = join(dirname(fileURLToPath(import.meta.url)), '__vectors__');

interface Vector {
  description: string;
  input: Verdict[];
  expected: FoldedOutcome;
}

function load(dir: string): Array<[string, Vector]> {
  return readdirSync(join(VECTORS, dir))
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => [name, JSON.parse(readFileSync(join(VECTORS, dir, name), 'utf8')) as Vector]);
}

describe('foldOutcomes — the shared golden vectors', () => {
  const vectors = load('outcome-fold');

  it('finds every vendored vector (a missing file must not pass by running nothing)', () => {
    expect(vectors.map(([name]) => name)).toEqual([
      'empty.json',
      'failed-passed.json',
      'failed-unknown.json',
      'failed.json',
      'passed-x3.json',
      'passed.json',
      'unknown-passed.json',
      'unknown.json',
    ]);
  });

  it.each(vectors)('%s', (_name, vector) => {
    expect(foldOutcomes(vector.input)).toEqual(vector.expected);
  });
});

describe("foldOutcomesAny — the 'any'-mode dual", () => {
  const vectors = load('outcome-fold-any');

  it('finds every any-mode vector', () => {
    expect(vectors).toHaveLength(5);
  });

  it.each(vectors)('%s', (_name, vector) => {
    expect(foldOutcomesAny(vector.input)).toEqual(vector.expected);
  });
});

describe('fold codes', () => {
  it('reports each unknown code once, in first-seen order', () => {
    expect(
      foldOutcomes([
        { outcome: 'unknown', code: 'stale_input' },
        { outcome: 'unknown', code: 'input_missing' },
        { outcome: 'unknown', code: 'stale_input' },
      ]).unknownCodes
    ).toEqual(['stale_input', 'input_missing']);
  });
});
