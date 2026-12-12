/**
 * The census rule's own tests: each pins one spelling the shared walker in
 * `escape-census.ts` counts (or must not count), so the two census sentinels
 * that use it are measured with a ruler that is itself checked.
 */

import { describe, it, expect } from 'vitest';
import { censusOf } from './escape-census';

describe('the census walker counts what it names', () => {
  it('counts a double cast, an any and a directive, and none of their prose', () => {
    const text = [
      "// prose: 'as unknown as' and @ts-ignore and any are words here",
      "const s = 'x as unknown as T; any';",
      'const a = (1 as unknown) as string;',
      'const b: Array<any> = [];',
      '// @ts-expect-error a real directive',
      'const c: number = "no";',
      '/* @ts-ignore */',
      '/* @ts-ignore on the first line of a multi-line block suppresses nothing',
      ' */',
      'const n = 0;',
      '/*',
      ' * @ts-expect-error on a middle line suppresses nothing either',
      ' */',
      'const m = 0;',
      '// @ts-ignorefoo tsc honours this spelling too',
      '/*',
      ' * explanation first',
      ' * @ts-expect-error tsc honours a directive on the last line */',
      'const d: number = "no";',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1, any: 1, directive: 4 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts the other assertion spellings and wrappers as double casts', () => {
    const text = [
      'const a = <string>(<unknown>1);',
      'const b = <string>(1 as unknown);',
      'const c = (1 as unknown)! as string;',
      'const d = (1 as unknown satisfies unknown) as string;',
      'const e = 1 as unknown;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 4 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('does not read JSX text as a comment, but still reads comments inside JSX', () => {
    const text = [
      'const a = <div>// @ts-ignore is text here</div>;',
      'const b = <p>/* type-boundary: text, not a marker */ {1 as unknown as string}</p>;',
      'const c = <div>{/* @ts-ignore a real comment in an expression container */}</div>;',
      'const d = <div /* @ts-ignore a real comment between attributes */ id="x" />;',
    ].join('\n');
    expect(censusOf('probe.test.tsx', text, false)).toEqual({
      unmarked: { doubleCast: 1, directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('exempts only @ts-expect-error in a *.test-d.ts file; casts, any and other directives count', () => {
    const text = [
      '// @ts-nocheck',
      '// @ts-expect-error assertion',
      'const a: any = 1 as unknown as string;',
      '// @ts-ignore',
      'const b: number = "no";',
    ].join('\n');
    expect(censusOf('probe.test-d.ts', text, true)).toEqual({
      unmarked: { doubleCast: 1, any: 1, directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts @ts-nocheck whole and in any letter case, in either comment form', () => {
    const text = [
      '// @TS-NOCHECK',
      '/* @ts-nocheck */',
      '// @ts-nocheckfoo is another pragma name',
      '// @ts-nocheck-x is another pragma name',
      '// @ts-nocheck. is another pragma name too (tsc reads the name up to whitespace or a colon)',
      '// @TS-IGNORE suppresses nothing: tsc reads suppressions case-sensitively',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('honours a same-line marker, a marker in the comment block above, and an eslint description', () => {
    const text = [
      'const a = 1 as unknown as string; // type-boundary: the subject is a wrong-typed input',
      '// first line of the block',
      '// type-boundary: a forged brand is the subject',
      '// last line of the block',
      'const b = 2 as unknown as string;',
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any -- type-boundary: untyped bundle',
      'const c: any = 3;',
      '// type-boundary: a blank line breaks the block',
      '',
      'const d = 4 as unknown as string;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1 },
      marked: { doubleCast: 2, any: 1 },
      emptyMarkers: [],
    });
  });

  it('treats an empty reason as no marker and reports it', () => {
    const text = ['// type-boundary:', 'const a = 1 as unknown as string;'].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1 },
      marked: {},
      emptyMarkers: [1],
    });
  });
  it('counts an assertion to never in every spelling, and a double cast to never once', () => {
    const text = [
      'const a = 1 as never;',
      'const b = <never>1;',
      'const c = (1 as never);',
      'const d = 1 as (never);',
      'const e = 1 as unknown as never;',
      'const f = 1 as never; // type-boundary: the subject is an impossible value',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { asNever: 4, doubleCast: 1 },
      marked: { asNever: 1 },
      emptyMarkers: [],
    });
  });

  it('counts a partial fake: an object literal or a Partial/Pick-typed value cast to a type reference', () => {
    const text = [
      'interface X { registry: number; a: string; b: string }',
      "function bridgeOf(parts: Pick<X, 'registry'> & Partial<X>): X {",
      '  return parts as X;',
      '}',
      'const r = ({ x: 1 }) as Foo;',
      'const s = <Foo>{ x: 1 };',
      'const p: Partial<X> = {};',
      'const q = p as X;',
      "const m = {} as X['styles'];",
      'const l = [{ x: 1 }] as Foo[];',
      'const n = [{ x: 1 }] as ReadonlyArray<Foo>;',
      'const u = { x: 1 } as Foo | null;',
      'const v = [{ x: 1 }] as Array<Foo>;',
      'const o = [{ x: 1 }] as readonly Foo[];',
      'const t = [{ x: 1 }] as Foo[] | undefined;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 11 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('does not count a typed builder, `as const`, a full-typed value, or a non-reference target', () => {
    const text = [
      'const ctx = makeUIBridgeContextValue({ registry });',
      'const k = { a: 1 } as const;',
      'const full: X = make();',
      'const y = full as Y;',
      'const z = { a: 1 } as unknown;',
      'const w = { a: 1 } as { a: number };',
      "const el = document.querySelector('input') as HTMLInputElement;",
      'function f(parts: X) { return parts as Y; }',
      'function g(parts: Partial<X>) { const parts2 = parts; return parts2 as X; }',
      'const nums = [1, 2] as Foo[];',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: {},
      marked: {},
      emptyMarkers: [],
    });
  });

  it('sees through `!` and `satisfies` around a partial fake', () => {
    const text = [
      'const r = ({ x: 1 } satisfies Partial<X>) as X;',
      'const p: Partial<X> = {};',
      'const q = p! as X;',
      'const t = (p satisfies Partial<X>)! as X;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 3 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('a catch binding shadows an outer Partial one, and a switch CaseBlock is one scope', () => {
    const text = [
      'const p: Partial<X> = {};',
      'try { f(); } catch (p) { const y = p as Y; }',
      'switch (k) {',
      '  case 1:',
      '    const c: Partial<X> = {};',
      '    use(c as X);',
      '    break;',
      '  default:',
      '    const d: Pick<X, "a"> = { a: 1 };',
      '    use(d as X);',
      '}',
      'switch (j) {',
      '  case 1:',
      '    const s: Partial<X> = {};',
      '    break;',
      '  case 2:',
      '    use(s as X);',
      '}',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 3 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts an assertion chain once, in its most severe category', () => {
    const text = [
      'const a = 1 as any as never;',
      'const b = ({ x: 1 } as Foo) as never;',
      'const c = (1 as never) as unknown as T;',
      'const d = ({ x: 1 } as Foo)! as Bar;',
      'const e = 1 as Array<any>;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { any: 2, asNever: 1, doubleCast: 1, partialCast: 1 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('reads the nearest declaration: an inner full-typed binding shadows an outer Partial one', () => {
    const text = [
      'const v: Partial<X> = {};',
      'function f() {',
      '  const v: X = make();',
      '  return v as Y;',
      '}',
      'const w = v as X;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 1 },
      marked: {},
      emptyMarkers: [],
    });
  });
});
