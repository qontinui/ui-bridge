/**
 * `spacingConsistency` over rows as the page reports them (`QualityRowLine`).
 * Every rule is held from both sides: the layout it must leave alone, and the
 * fault it must still find. What the page reports is tested in a browser
 * (`ai/design-row-space.smoke.test.ts`).
 *
 * A row is written from left to right:
 *   [80]  an element, 80 px wide      8     a set gap of 8 px
 *   [30+40]  the same with 30 px of text that touches it on the left
 *   (40)  painted, without an entry   ~90   90 px the layout left over
 *   8g    a set gap of an inner group ?8    8 px nobody can judge
 *   20p12 a gap of 20 px, 12 px of it the padding of a box nobody can see;
 *         32p12+12 the same with such a box on each side
 *   0|    two painted boxes that touch
 * A number before the first element is where the row starts.
 */

import { describe, expect, it } from 'vitest';
import type { QualityPageData, QualityRowLine, QualityRowSpace } from '../../quality-types';
import { spacingConsistency } from '../../quality-metrics';
import { siblingRows } from '../../quality/sibling-rows';
import { DESKTOP, el } from './fixtures';

const SPACES: Record<string, Omit<QualityRowSpace, 'width'>> = {
  '': { kind: 'gap', container: 0 },
  g: { kind: 'gap', container: 1 },
  '~': { kind: 'free', container: 0 },
  '?': { kind: 'unknown', container: 0, reason: 'hidden content' },
  '|': { kind: 'gap', container: 0, isJoint: true },
};

function readSpace(part: string): QualityRowSpace {
  const [, before, width, after, paddings] = /^(\D?)(\d+)(\D?)([\d+]*)$/.exec(part) ?? [];
  if (after === 'p')
    return { ...SPACES[''], width: Number(width), paddings: paddings.split('+').map(Number) };
  return { ...SPACES[before + after], width: Number(width) };
}

/** Rows below each other in one list: the elements, and the line of each row. */
function readRows(rows: readonly string[]) {
  const elements = [el('list', 'generic', { x: 0, y: 0, width: 1200, height: 400 }, {})];
  const rowLines = rows.map((row, r) => {
    const y = r * 50;
    const parentId = `row-${r}`;
    elements.push(
      el(parentId, 'generic', { x: 0, y, width: 1200, height: 40 }, { parentId: 'list' })
    );
    const line: QualityRowLine = { elementIds: [], at: [], things: [], spaces: [] };
    let x = 0;
    for (const part of row.split(' ')) {
      const [, text = 0, own] = (/^\D?(?:(\d+)\+)?(\d+)/.exec(part) ?? []).map(Number);
      const width = (text || 0) + own;
      if (/^[[(]/.test(part)) {
        if (part.startsWith('[')) {
          const id = `${r}.${line.elementIds.length}`;
          const rect = { x: x + width - own, y: y + 10, width: own, height: 20 };
          elements.push(el(id, 'paragraph', rect, { tagName: 'p', parentId }));
          line.elementIds.push(id);
          line.at.push(line.things.length);
        }
        line.things.push({ x1: x, x2: x + width });
      } else if (line.things.length > 0) line.spaces.push(readSpace(part));
      x += width;
    }
    return line;
  });
  return { elements, rowLines };
}

interface Grid {
  columns: number;
  misaligned: number;
  flowColumns: number;
  unknownColumns?: number;
}

function judge(rows: readonly string[], page?: (lines: QualityRowLine[]) => QualityPageData) {
  const { elements, rowLines } = readRows(rows);
  const result = spacingConsistency(elements, DESKTOP, page ? page(rowLines) : { rowLines });
  const raw = result.rawData as {
    grids?: Grid[];
    freeSpaces?: number;
    notMeasured?: Record<string, number>;
    unevenRows?: Array<{ gaps: number[] }>;
    unmeasured?: string;
    flowColumns?: number;
    unknownColumns?: number;
  };
  return {
    score: result.score === null ? null : Math.round(result.score),
    findings: result.findings.map((f) => f.message),
    ...raw,
  };
}

/** Widths of a column of names: no two alike. */
const NAMES = [80, 160, 60, 120];
/** The same row under every name. */
const underNames = (row: (name: number, i: number) => string): string[] => NAMES.map(row);

describe('a gap is a distance the page set, with nothing painted in it', () => {
  it.each([
    ['even gaps', '[80] 8 [40] 8 [50] 8 [40]'],
    ['a text without an entry', '[80] 8 (40) 8 [50] 8 [40]'],
    ['8, 8, free, 8', '[80] 8 [40] 8 [50] ~300 [40] 8 [60]'],
    ['free space twice', '[80] 8 [40] ~90 [50] ~90 [40] 8 [60]'],
    ['one element on the left and three on the right', '[80] ~300 [40] 8 [50] 8 [60]'],
    ['a group with a gap of its own', '[80] 16 [40] 4g [50] 4g [30] 16 [60]'],
    ['pairs of a label and a value', '[40] 4 [60] 16 [40] 4 [60] 16 [40] 4 [60]'],
    [
      'the same in two groups',
      '[40] 4 [60] 16 [40] 4 [60] 16 [40] 4 [60] ~99 [40] 4 [60] 16 [40] 4 [60] 16 [40]',
    ],
    ['a row of boxes that all touch', '[40] 0| [60] 0| [50]'],
    ['gaps that differ by a pixel', '[80] 1 [40] 2 [50] 1 [40]'],
    ['a text in a box nobody can see', '[80] 20p12 (40) 20p12 [50] 8 [40]'],
    ['the same box around each, one of them painted', '[40] 24p12+12 [40] 12p12 (60) 12p12 [40]'],
    ['a group beside the row, with gaps of its own', '(40) 8g (40) 24g (40) 8 [80] 8 [40] 8 [50]'],
  ])('even: %s', (_name, row) => {
    expect(judge([row])).toMatchObject({ score: 100, findings: [] });
  });

  it.each([
    ['8, 8, 24, 8', 42, '[80] 8 [40] 8 [50] 24 [40] 8 [60]', [8, 8, 24, 8]],
    ['… beside a text without an entry', 42, '[80] 8 (40) 8 [50] 24 [40] 8 [60]', [8, 8, 24, 8]],
    ['8, 24, free, 8', 43, '[80] 8 [40] 24 [50] ~300 [40] 8 [60]', [8, 24, 8]],
    ['8, 8, 40, 8', 13, '[80] 8 [40] 8 [50] 40 [40] 8 [60]', [8, 8, 40, 8]],
    ['8, 16, 24', 59, '[80] 8 [40] 16 [50] 24 [40]', [8, 16, 24]],
    ['8 and 24 in the group on the right', 50, '[80] ~300 [40] 8 [50] 24 [60]', [8, 24]],
    ['4 and 16 in an inner group', 70, '[80] 8 [40] 4g [50] 16g [30] 8 [60]', [4, 16]],
    ['8 and 40 around an even inner group', 67, '[80] 8 [40] 4g [50] 4g [30] 40 [60]', [8, 40]],
    [
      'a group beside gaps with more padding in them than room',
      80,
      '[80] 8p6+6 [40] 6p6 [50] 6p6 [40] 6p6 [30] 4g [30] 16g [30]',
      [4, 16],
    ],
    ['4, 16, 4: too short to be pairs', 29, '[40] 4 [60] 16 [40] 4 [60]', [4, 16, 4]],
    ['pairs with one gap that does not fit', 29, '[9] 4 [9] 16 [9] 4 [9] 24 [9]', [4, 16, 4, 24]],
    ['a gap that is missing', 29, '[80] 8 [40] 0 [50] 8 [60]', [8, 0, 8]],
    [
      'boxes nobody can see, one of them wider inside than the others',
      31,
      '[40] 8p4+4 [40] 44p4+40 [40] 44p40+4 [40] 8p4+4 [40]',
      [8, 44, 44, 8],
    ],
    [
      'a fault beside a box nobody can see',
      57,
      '[80] 14p6 (40) 14p6 [50] 8 [40] 24 [50] 8 [60]',
      [14, 14, 8, 24, 8],
    ],
  ])('uneven: %s', (_name, score, row, gaps) => {
    expect(judge([row])).toMatchObject({
      score,
      findings: ['Uneven horizontal spacing between siblings in 1 of 1 row(s).'],
      unevenRows: [{ gaps }],
    });
  });

  it.each([
    ['names of four lengths', NAMES],
    ['names of one length', NAMES.map(() => 80)],
  ])('a list with even gaps is even, and one with 8, 8, 24, 8 is not: %s', (_name, names) => {
    const list = (gap: number) =>
      judge(names.map((name) => `[30] 8 [${name}] 8 [40] ${gap} [50] 8 [60]`));
    expect(list(8)).toMatchObject({ score: 100, findings: [] });
    expect(list(24)).toMatchObject({
      score: 42,
      findings: ['Uneven horizontal spacing between siblings in 4 of 4 row(s).'],
    });
  });

  it('pairs are even in a list too', () => {
    const pairs = underNames((name) => `[40] 4 [${name}] 16 [40] 4 [60] 16 [40] 4 [60]`);
    expect(judge(pairs)).toMatchObject({ score: 100, findings: [] });
  });

  it('a distance ends at a painted wrapper, not at the content in it', () => {
    // Each element stands in a painted box with 20 px padding, 8 px apart.
    const boxed = (lines: QualityRowLine[]) =>
      lines.map((line) => ({ ...line, spaces: line.spaces.map((s) => ({ ...s, width: 8 })) }));
    const row = '[80] 48 [40] 48 [50] 8 [60]';
    expect(judge([row])).toMatchObject({ score: 46 });
    expect(judge([row], (lines) => ({ rowLines: boxed(lines) }))).toMatchObject({ score: 100 });
  });

  it('boxes that touch are even, whatever rounding leaves between them', () => {
    const scaled = (lines: QualityRowLine[]) =>
      lines.map((line) => ({
        ...line,
        spaces: line.spaces.map((s, i) => ({ ...s, width: i * 4e-6 })),
      }));
    expect(judge(['[40] 0| [60] 0| [50]'], (lines) => ({ rowLines: scaled(lines) }))).toMatchObject(
      { score: 100, findings: [] }
    );
  });

  it('ten uneven rows are listed, and all are counted', () => {
    const { findings, unevenRows } = judge(Array(12).fill('[80] 8 [40] 8 [50] 24 [40] 8 [60]'));
    expect(unevenRows).toHaveLength(10);
    expect(findings).toEqual(['Uneven horizontal spacing between siblings in 12 of 12 row(s).']);
  });
});

describe('which elements are a row', () => {
  const at = (id: string, x: number, width: number, y = 10, height = 20) =>
    el(id, 'generic', { x, y, width, height }, { parentId: 'row' });
  const ids = (elements: ReturnType<typeof at>[]) =>
    siblingRows(elements, true).map(({ items }) => items.map((i) => i.elementId));

  it('a link stretched over the row is not one of them', () => {
    const link = at('link', 0, 400, 8, 24);
    expect(ids([link, at('name', 20, 80), at('kind', 108, 40)])).toEqual([['name', 'kind']]);
  });

  it('a field with icons on it is', () => {
    const field = at('field', 100, 200, 8, 24);
    expect(ids([at('label', 0, 80), field, at('search', 104, 16), at('clear', 280, 16)])).toEqual([
      ['label', 'field', 'search', 'clear'],
    ]);
  });
});

describe('a column of a repeated row may follow what stands beside it', () => {
  it.each([
    ['right-aligned numbers', underNames((n) => `${200 - n} [${n}] 8 [40] 8 [50]`), 0],
    ['centred names', underNames((n) => `${200 - n / 2} [${n}] ~${100 - n / 2} [40] 8 [50]`), 0],
    ['a badge after a name', underNames((n) => `[${n}] 8 [40] ~${400 - n} [50]`), 1],
    [
      'a badge after a title after a right-aligned number',
      underNames((n, i) => `${60 - 10 * i} [${10 * i + 10}] 8 [${n}] 8 [40] 8 [50]`),
      2,
    ],
    [
      'a status before a right-aligned time',
      underNames((n, i) => `[80] ~${500 - 10 * i} [40] 8 [${10 * i + 30}]`),
      1,
    ],
    [
      'the same with an icon between them in some rows',
      underNames((n, i) =>
        i % 2 > 0
          ? `[80] ~${472 - 10 * i} [40] 8 (20) 8 [${10 * i + 30}]`
          : `[80] ~${500 - 10 * i} [40] 8 [${10 * i + 30}]`
      ),
      1,
    ],
    [
      'two badges after a title, with an icon before some titles',
      underNames((n, i) => `${i % 2 > 0 ? '(16) 8' : '24'} [${n}] 8 [40] 8 [50] ~${400 - n} [30]`),
      2,
    ],
    ['a badge after a text without an entry', underNames((n) => `[${n}+40] ~${400 - n} [50]`), 1],
  ])('in order: %s', (_name, rows, flowColumns) => {
    const { score, findings, grids } = judge(rows);
    expect({ score, findings }).toEqual({ score: 100, findings: [] });
    expect(grids).toMatchObject([{ misaligned: 0, flowColumns }]);
  });

  it('in order: indented comments are a list, not a grid', () => {
    const comments = underNames((n, i) => `${24 * (i % 3)} [${n}] 8 [${50 + 7 * i}] 8 [40]`);
    expect(judge(comments)).toMatchObject({ score: 100, findings: [], grids: [] });
  });

  it.each([
    // The head of a comment looks like this, and so does a table whose columns do not line up.
    ['a status, a date and a button after a name', (n: number) => `[${n}] 8 [40] 8 [70] 8 [30]`, 3],
    [
      'the same, with an icon before one of the names',
      (_: number, i: number) => `${i === 2 ? '(16) 8 ' : ''}[80] 8 [40] 8 [70] 8 [30]`,
      3,
    ],
  ])('not judged, and counted: %s', (_name, row, flowColumns) => {
    expect(judge(underNames(row))).toMatchObject({ score: 100, findings: [], flowColumns });
  });

  it.each([
    ['every row moved', NAMES.map((_, i) => `${11 * i} [80] 8 [40] 8 [50]`), '3 of 3', 0],
    ['one row moved', NAMES.map((_, i) => `${i === 2 ? 11 : 0} [80] 8 [40] 8 [50]`), '3 of 3', 0],
    // The last column follows the names and is not judged.
    [
      'every row moved, with names of four lengths',
      NAMES.map((name, i) => `${11 * i} [40] 8 [${name}] 8 [50]`),
      '2 of 2',
      0,
    ],
    [
      'the middle of `space-between`',
      underNames((n) => `[${n}] ~${200 - n / 2} [40] ~${260 - n / 2} [60]`),
      '1 of 3',
      67,
    ],
  ])('misaligned: %s', (_name, rows, misaligned, score) => {
    expect(judge(rows)).toMatchObject({
      score,
      findings: [expect.stringContaining(`${misaligned} grid column(s) are misaligned`)],
    });
  });
});

describe('what the page cannot say is counted and not judged', () => {
  it('an unknown distance neither raises nor lowers the score', () => {
    expect(judge(['[80] 8 [40] ?30 [50] 8 [40] 8 [60]'])).toMatchObject({
      score: 100,
      notMeasured: { 'hidden content': 1 },
    });
    expect(judge(['[80] 8 [40] ?30 [50] 8 [40] 24 [60]'])).toMatchObject({
      score: 43,
      notMeasured: { 'hidden content': 1 },
    });
  });

  it('no score stands on the smaller part of a row', () => {
    expect(judge(['[80] 8 [40] 8 [50] ?30 [40] ?30 [60] ?30 [70]'])).toMatchObject({
      score: null,
      findings: [],
      unmeasured: '5 distance(s) between siblings could not be judged',
      notMeasured: { 'hidden content': 3, 'most of the row is unknown': 2 },
    });
    expect(judge(['[80] 8 [40] 8 [50] ?30 [40] ?30 [60]'])).toMatchObject({
      score: 100,
      notMeasured: { 'hidden content': 2 },
    });
  });

  it.each([
    ['free space', '~90'],
    ['a gap with no other one to compare', '4g'],
  ])('a distance is known when it is %s', (_name, known) => {
    const row = (distance: string) =>
      judge([`[80] 8 [40] 8 [50] ${distance} [40] ?30 [60] ?30 [70] ?30 [80]`]);
    expect(row(known)).toMatchObject({ score: 100, notMeasured: { 'hidden content': 3 } });
    expect(row('?30')).toMatchObject({ score: null });
  });

  it('a row nobody can judge does not hide the fault of another row', () => {
    const unknown = '[40] ?20 [40] ?20 [40] ?20 [40] ?20 [40] ?20 [40]';
    expect(judge([unknown, '[80] 8 [40] 8 [50] 24 [40] 8 [60]'])).toMatchObject({
      score: 42,
      findings: ['Uneven horizontal spacing between siblings in 1 of 1 row(s).'],
      notMeasured: { 'hidden content': 5 },
    });
  });

  it('a list nobody can judge does not hide the fault of another list', () => {
    const unknown = NAMES.map((_, i) => `[40] ?${20 + 11 * i}${' [40] ?20'.repeat(4)} [40]`);
    const moved = NAMES.map((_, i) => `${11 * i} [80] 8 [40] 8 [50]`);
    expect(judge([...unknown, ...moved])).toMatchObject({
      score: 0,
      findings: [expect.stringContaining('3 of 3 grid column(s) are misaligned')],
      unknownColumns: 5,
    });
  });

  it('a list counts when as many of its columns are known as are not', () => {
    const list = (unknown: number) =>
      NAMES.map(
        (_, i) => `[40] ?${20 + 11 * i}${' [40] ?9'.repeat(unknown)} [40] ?${99 - 11 * i} [40]`
      );
    expect(judge(list(1))).toMatchObject({
      score: 100,
      grids: [{ columns: 4, misaligned: 0, unknownColumns: 2 }],
    });
    expect(judge(list(2))).toMatchObject({ score: null, unknownColumns: 3 });
  });

  it('a column that moves beside an unknown distance is unknown, not misaligned', () => {
    const rows = NAMES.map((_, i) => `[80] 8 [40] ?${20 + 11 * i} [50]`);
    expect(judge(rows)).toMatchObject({
      score: 100,
      findings: [],
      grids: [{ columns: 3, misaligned: 0, unknownColumns: 1 }],
    });
  });

  it('without page data gaps and moving columns are not measured, and a grid in line scores', () => {
    const moved = NAMES.map((_, i) => `${11 * i} [80] 8 [40] 24 [50]`);
    expect(judge(moved, () => ({}))).toMatchObject({
      score: null,
      findings: [],
      unmeasured: '8 distance(s) between siblings and 3 column(s) could not be judged',
    });
    const inLine = NAMES.map(() => '[80] 8 [40] 24 [50]');
    expect(judge(inLine, () => ({}))).toMatchObject({
      score: 100,
      findings: [],
      notMeasured: { 'what stands between the elements was not collected': 8 },
    });
  });

  it('boxes that touch in a row with gaps: one control in two parts, or a fault', () => {
    expect(judge(['[40] 0| [20] 8 [50] 8 [40]'])).toMatchObject({
      score: 100,
      notMeasured: { 'painted boxes that touch': 1 },
    });
  });

  it('a row with free space only has no gap to judge', () => {
    expect(judge(['60 [80] ~60 [40] ~60 [50]'])).toMatchObject({
      score: null,
      freeSpaces: 2,
      unmeasured: 'no two gaps of one container to compare',
    });
  });
});
