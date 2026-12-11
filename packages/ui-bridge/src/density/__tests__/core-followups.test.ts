// @vitest-environment node
/**
 * The follow-ups recorded against density Phases 4, 5 and 6: reach order and
 * the declared `via`, a text matcher's unread items, displacement over no
 * weight, partly drawn text, a centred last row, row-header rows, form
 * columns, pagers in unregistered landmarks and pager grouping, and the
 * affordances of a capture written before the repeat keys existed. Every expected value is a literal; every id and text is
 * synthetic (plan D5).
 *
 * Plan: 2026-11-23-ui-bridge-measures-information-density-as-reach-per-role-and-plans-the-change (follow-ups of Phases 4-6).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  densityAffordances,
  densityPagerGroups,
  summarizeDensityAffordances,
} from '../affordances';
import { captureDensityFromSnapshot } from '../capture-from-snapshot';
import { maxOf, minOf } from '../extrema';
import { measureDensity, type DensityMeasureReport } from '../measure';
import { densityQuantity, densityQuantityValues } from '../quantities';
import { densityRepeats } from '../repeats';
import { resolveDensityStructure } from '../structure';
import {
  parseDensityCapture,
  parseDensityTargets,
  type DensityCapture,
  type DensityItem,
  type DensityTargets,
} from '../schema';
import {
  DENSITY_TEST_PRODUCER,
  densityTestItem,
  densityTestSnapshot,
  type DensityTestElementSpec,
  type DensityTestSnapshotSpec,
} from './fixtures/snapshot-builder';

const MAIN = '/html/body/main';
/** The structure pass's rect reads per item, at most (it makes 2): a literal bound linear in items. */
const READS_PER_ITEM = 3;

function capture(
  elements: DensityTestElementSpec[],
  targets: DensityTargets | null = null,
  relationships?: DensityTestSnapshotSpec['relationships']
): DensityCapture {
  const obs = captureDensityFromSnapshot(densityTestSnapshot({ elements, relationships }), {
    producer: DENSITY_TEST_PRODUCER,
    role: 'buyer',
    targets,
    evaluatedAt: '2026-11-24T10:00:00.000Z',
  });
  if (obs.status !== 'measured') throw new Error(`expected measured, got ${JSON.stringify(obs)}`);
  return obs.value;
}

function report(c: DensityCapture, targets: DensityTargets | null): DensityMeasureReport {
  const obs = measureDensity(c, {
    producer: DENSITY_TEST_PRODUCER,
    targets,
    evaluatedAt: '2026-11-24T10:00:00.000Z',
  });
  if (obs.status !== 'measured') throw new Error(`expected measured, got ${JSON.stringify(obs)}`);
  return obs.value;
}

function targetsOf(asks: Array<Record<string, unknown>>): DensityTargets {
  const parsed = parseDensityTargets({
    schema: 'ui-bridge/density-targets@1',
    surface: '/',
    profile: 'audience_profile/synthetic@1',
    roles: [
      {
        role: 'buyer',
        asks: asks.map((a) => ({
          question: 'Synthetic?',
          source: { doc: 'audience_profile/synthetic@1', quote: 'Synthetic sentence.' },
          ...a,
        })),
      },
    ],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.value;
}

describe('density follow-ups: reach', () => {
  it('runs with no DOM', () => {
    expect(typeof document).toBe('undefined');
  });

  it('need any: an item known to be readable is reached before one whose availability is unknown', () => {
    const targets = targetsOf([
      { id: 'S1', rank: 1, weight: 1, kind: 'state', answer: { ids: ['app.a', 'app.b'] } },
    ]);
    const els: DensityTestElementSpec[] = [
      // On the first screen, but its visibility is not stated: unknown.
      { id: 'app.a', tag: 'span', xpath: `${MAIN}/span[1]`, rect: [0, 100, 80, 20], text: '1' },
      { id: 'app.b', tag: 'span', xpath: `${MAIN}/span[2]`, rect: [0, 900, 80, 20], text: '2' },
    ];
    els[0] = { ...els[0], visible: null };
    const s1 = report(capture(els, targets), targets).role!.asks[0];
    expect([s1.first!.id, s1.first!.scrollPx, s1.first!.available, s1.available]).toEqual([
      'app.b',
      120,
      true,
      true,
    ]);
  });

  it('need all: an item outside every closed container still walks the declared via', () => {
    const targets = targetsOf([
      {
        id: 'A1',
        rank: 1,
        weight: 1,
        kind: 'state',
        need: 'all',
        via: ['Open the details panel'],
        answer: { ids: ['app.panel.value', 'app.loose'] },
      },
    ]);
    const els: DensityTestElementSpec[] = [
      {
        id: 'app.toggle',
        tag: 'button',
        category: 'interactive',
        xpath: `${MAIN}/button`,
        rect: [0, 100, 120, 28],
        text: 'Details',
        ariaExpanded: false,
      },
      { id: 'app.panel', tag: 'div', xpath: `${MAIN}/div[1]`, rect: [0, 140, 400, 40], text: '7' },
      {
        id: 'app.panel.value',
        tag: 'span',
        xpath: `${MAIN}/div[1]/span`,
        rect: [0, 140, 80, 20],
        text: '7',
      },
      // Hidden, with nothing registered around it that says how it is opened.
      {
        id: 'app.loose',
        tag: 'span',
        xpath: `${MAIN}/span`,
        rect: [0, 200, 80, 20],
        text: '9',
        visible: false,
        visibilityReason: 'hidden',
      },
    ];
    const r = report(
      capture(els, targets, [{ source: 'app.toggle', target: 'app.panel', type: 'controls' }]),
      targets
    );
    const all = r.role!.asks[0].all!;
    // One open of the panel, and the declared via for the item outside it.
    expect([all.interactions, all.actions, all.unknownItems]).toEqual([2, 2, 0]);
  });

  it('a text matcher is partial only when an unread item is one its other fields select', () => {
    const asks = [
      {
        id: 'T1',
        rank: 1,
        weight: 1,
        kind: 'reference',
        answer: { idPrefix: 'app.help.', text: 'Synthetic help' },
      },
    ];
    const targets = targetsOf(asks);
    const help: DensityTestElementSpec = {
      id: 'app.help.text',
      tag: 'p',
      xpath: `${MAIN}/p[1]`,
      rect: [0, 100, 400, 20],
      text: 'Synthetic help',
    };
    const secret = (id: string): DensityTestElementSpec => ({
      id,
      tag: 'span',
      xpath: `${MAIN}/span`,
      rect: [0, 140, 200, 20],
      text: 'Synthetic secret',
      redacted: true,
    });
    const elsewhere = report(capture([help, secret('app.other.secret')], targets), targets);
    const t1 = elsewhere.role!.asks[0];
    expect([t1.state, t1.partial, t1.unresolvedBy, elsewhere.role!.unresolvedWeight]).toEqual([
      'rendered',
      false,
      [],
      0,
    ]);
    const inside = report(capture([help, secret('app.help.secret')], targets), targets);
    const t2 = inside.role!.asks[0];
    expect([t2.state, t2.partial, t2.unresolvedBy, inside.role!.unresolvedWeight]).toEqual([
      'rendered',
      true,
      ['text-unevaluated'],
      1,
    ]);
  });

  it('a role whose asks weigh nothing reports displacementPx null, never 0', () => {
    const targets = targetsOf([]);
    const els: DensityTestElementSpec[] = [
      { id: 'app.s', tag: 'section', xpath: `${MAIN}/section`, rect: [0, 0, 600, 200], text: 'A' },
      { id: 'app.s.p', tag: 'p', xpath: `${MAIN}/section/p`, rect: [0, 0, 600, 20], text: 'A' },
    ];
    const r = report(capture(els, targets), targets);
    expect(r.blocks.list.map((b) => [b.id, b.claimedWeight, b.displacementPx])).toEqual([
      ['path:/html/body/main/section', 0, null],
    ]);
    expect(r.unclaimed!.list).toEqual([]);
  });
});

describe('density follow-ups: the capture', () => {
  it('visible text shorter than the counted text leaves charsDrawn unknown', () => {
    const c = capture([
      // A hidden descendant's text is counted by textContent, not drawn.
      {
        id: 'app.partial',
        tag: 'span',
        xpath: `${MAIN}/span[1]`,
        text: 'Total 7 hidden',
        visibleText: 'Total 7',
        nameSource: 'text',
      },
      // innerText breaks lines where textContent does not: the same text.
      {
        id: 'app.lines',
        tag: 'div',
        xpath: `${MAIN}/div`,
        text: 'ab',
        visibleText: 'a\nb',
        nameSource: 'text',
      },
    ]);
    expect(c.items.map((i) => [i.id, i.chars, i.charsDrawn])).toEqual([
      ['app.partial', 14, null],
      ['app.lines', 2, true],
    ]);
    expect(c.coverage.unmeasured).toEqual([
      { dimension: 'charsDrawn', count: 1, code: 'input_missing' },
    ]);
  });
});

describe('density follow-ups: repeats', () => {
  it('a single card one pitch below a grid but outside its edges is not that grid', () => {
    const els: DensityTestElementSpec[] = [
      { id: 'app.g', tag: 'div', xpath: `${MAIN}/div`, rect: [0, 90, 1400, 400], text: '' },
    ];
    for (let i = 0; i < 9; i++) {
      els.push({
        id: `app.g.${i + 1}`,
        tag: 'div',
        xpath: `${MAIN}/div/div[${i + 1}]`,
        rect: [320 * (i % 3), 100 + 110 * Math.floor(i / 3), 300, 100],
        text: `Card ${i + 1}`,
      });
    }
    // One pitch below the last row, to the right of the grid's right edge (940).
    els.push({
      id: 'app.g.10',
      tag: 'div',
      xpath: `${MAIN}/div/div[10]`,
      rect: [1000, 430, 300, 100],
      text: 'Card 10',
    });
    const reps = densityRepeats(capture(els), null);
    expect(reps.map((r) => [r.id, r.rows, r.perRow, r.members.length])).toEqual([
      ['repeat:app.g.1', 3, 3, 9],
    ]);
  });

  it('a row-header-only row after a data row is a data row; a leading all-th row is the header', () => {
    const T = `${MAIN}/table/tbody`;
    const cells: DensityTestElementSpec[] = [1, 2].map((j) => ({
      id: `app.t.h${j}`,
      tag: 'th',
      xpath: `${T}/tr[1]/th[${j}]`,
      rect: [300 * (j - 1), 100, 300, 32],
      text: `Column ${j}`,
    }));
    for (let k = 2; k <= 4; k++) {
      cells.push({
        id: `app.t.r${k}h`,
        tag: 'th',
        xpath: `${T}/tr[${k}]/th`,
        rect: [0, 132 + 40 * (k - 2), 300, 40],
        text: `Row ${k}`,
      });
      // Row 3 registers only its row header.
      if (k !== 3) {
        cells.push({
          id: `app.t.r${k}d`,
          tag: 'td',
          xpath: `${T}/tr[${k}]/td`,
          rect: [300, 132 + 40 * (k - 2), 300, 40],
          text: `Value ${k}`,
        });
      }
    }
    const reps = densityRepeats(capture(cells), null);
    expect(reps.map((r) => [r.id, r.rows, r.members.length, r.firstRow])).toEqual([
      ['repeat:app.t.r2h', 3, 5, { topPx: 132, bottomPx: 172 }],
    ]);
  });

  it('a column of bare checkboxes is a form, not a repeat; a checkbox beside a span is a row', () => {
    const row = (k: number, withText: boolean): DensityTestElementSpec[] => [
      {
        id: `app.c.${k}`,
        tag: 'div',
        xpath: `${MAIN}/div/div[${k}]`,
        rect: [0, 100 + 32 * (k - 1), 300, 28],
        text: withText ? `Task ${k}` : '',
      },
      {
        id: `app.c.${k}.box`,
        tag: 'input',
        role: 'checkbox',
        category: 'interactive',
        xpath: `${MAIN}/div/div[${k}]/input`,
        rect: [0, 104 + 32 * (k - 1), 20, 20],
        text: '',
      },
      ...(withText
        ? [
            {
              id: `app.c.${k}.text`,
              tag: 'span',
              xpath: `${MAIN}/div/div[${k}]/span`,
              rect: [28, 104 + 32 * (k - 1), 200, 20],
              text: `Task ${k}`,
            } as DensityTestElementSpec,
          ]
        : []),
    ];
    const bare = [1, 2, 3].flatMap((k) => row(k, false));
    expect(densityRepeats(capture(bare), null).map((r) => r.id)).toEqual([]);
    const todo = [1, 2, 3].flatMap((k) => row(k, true));
    expect(densityRepeats(capture(todo), null).map((r) => [r.id, r.rows])).toEqual([
      ['repeat:app.c.1', 3],
    ]);
  });

  it('four stacked containers with one odd width are layout; five keep the odd row', () => {
    // Containers (each holds a registered line), so the all-leaves arm does not apply.
    const column = (n: number): DensityTestElementSpec[] =>
      Array.from({ length: n }, (_, i): DensityTestElementSpec[] => [
        {
          id: `app.o.${i + 1}`,
          tag: 'div',
          xpath: `${MAIN}/div/div[${i + 1}]`,
          rect: [0, 100 + 60 * i, i === 1 ? 700 : 600, 50],
          text: `Item ${i + 1}`,
        },
        {
          id: `app.o.${i + 1}.line`,
          tag: 'span',
          xpath: `${MAIN}/div/div[${i + 1}]/span`,
          rect: [0, 100 + 60 * i, 200, 20],
          text: `Item ${i + 1}`,
        },
      ]).flat();
    expect(densityRepeats(capture(column(4)), null).map((r) => r.id)).toEqual([]);
    expect(densityRepeats(capture(column(5)), null).map((r) => [r.id, r.rows])).toEqual([
      ['repeat:app.o.1', 5],
    ]);
  });
});

describe('density follow-ups: pagers', () => {
  /** Three rows in a section, and buttons below them in three navigation landmarks nobody registered. */
  function unregisteredNavs(): DensityTestElementSpec[] {
    const S = `${MAIN}/section`;
    const els: DensityTestElementSpec[] = [
      { id: 'app.s', tag: 'section', xpath: S, rect: [0, 100, 600, 300], text: '' },
    ];
    for (let k = 1; k <= 3; k++) {
      els.push({
        id: `app.s.row-${k}`,
        tag: 'li',
        xpath: `${S}/ul/li[${k}]`,
        rect: [0, 100 + 40 * (k - 1), 600, 36],
        text: `Row ${k}`,
      });
    }
    for (const [k, x] of [
      [1, 0],
      [2, 300],
    ] as const) {
      els.push({
        id: `app.s.page-${k}`,
        tag: 'button',
        category: 'interactive',
        xpath: `${S}/div[${k}]/button`,
        semanticPath: `section > div[role="navigation"] > button`,
        rect: [x, 240, 80, 28],
        text: `Page ${k}`,
      });
    }
    // A third, in an unregistered landmark under a registered bar of its own.
    els.push(
      { id: 'app.s.bar', tag: 'div', xpath: `${S}/div[3]`, rect: [0, 280, 600, 40], text: '' },
      {
        id: 'app.s.page-3',
        tag: 'button',
        category: 'interactive',
        xpath: `${S}/div[3]/div/button`,
        semanticPath: `section > div > div[role="navigation"] > button`,
        rect: [0, 286, 80, 28],
        text: 'Page 3',
      }
    );
    return els;
  }

  it('controls in navigation landmarks nobody registered are one pager per parent element', () => {
    const els = unregisteredNavs();
    // A second button in the first landmark: the same parent element.
    els.push({
      id: 'app.s.page-1b',
      tag: 'button',
      category: 'interactive',
      xpath: `${MAIN}/section/div[1]/button[2]`,
      semanticPath: `section > div[role="navigation"] > button`,
      rect: [100, 240, 80, 28],
      text: 'Page 1b',
    });
    const pagers = densityAffordances(capture(els), null).filter((a) => a.kind === 'pager');
    expect(pagers.map((a) => [a.id, a.rule, a.members])).toEqual([
      ['app.s.page-1', 'nav-after-repeat', ['app.s.page-1', 'app.s.page-1b']],
      ['app.s.page-2', 'nav-after-repeat', ['app.s.page-2']],
      ['app.s.page-3', 'nav-after-repeat', ['app.s.page-3']],
    ]);
  });

  it('pager groups do not depend on the order of the controls', () => {
    const item = (id: string): DensityItem => densityTestItem({ id });
    const first = { key: 'key:/html/body/main/nav[1]', item: item('first') };
    const second = { key: 'key:/html/body/main/nav[2]', item: item('second') };
    // Spells both sibling navs: it cannot say which it is in.
    const anchored = { key: 'tags:html/body/main/nav', item: item('anchored') };
    const ids = (groups: DensityItem[][]) => groups.map((g) => g.map((i) => i.id));
    expect(ids(densityPagerGroups([anchored, first, second]))).toEqual([
      ['anchored'],
      ['first'],
      ['second'],
    ]);
    expect(ids(densityPagerGroups([first, second, anchored]))).toEqual([
      ['first'],
      ['second'],
      ['anchored'],
    ]);
    // Spelling one keyed nav only, it joins that nav, before or after it.
    expect(ids(densityPagerGroups([anchored, first]))).toEqual([['anchored', 'first']]);
    expect(ids(densityPagerGroups([first, anchored]))).toEqual([['first', 'anchored']]);
  });
});

describe('density follow-ups: a capture written before the repeat keys existed', () => {
  function oldCapture(): DensityCapture {
    const c = capture([
      {
        id: 'app.find',
        tag: 'input',
        role: 'searchbox',
        category: 'interactive',
        xpath: `${MAIN}/input`,
        rect: [0, 100, 300, 28],
        text: '',
      },
      {
        id: 'app.tab',
        tag: 'button',
        role: 'tab',
        category: 'interactive',
        xpath: `${MAIN}/div/button`,
        rect: [0, 140, 100, 28],
        text: 'Tab',
        ariaSelected: false,
      },
    ]);
    const old = {
      ...c,
      repeatKeysResolved: undefined,
      items: c.items.map(({ siblingKey: _s, cousinKey: _c, cousinRowKey: _r, ...rest }) => rest),
    };
    const parsed = parseDensityCapture(JSON.parse(JSON.stringify(old)));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    return parsed.value;
  }

  it('the filter and pager rules read null, never 0, and a passed list is honoured', () => {
    const c = oldCapture();
    const passed = densityAffordances(c, null, { repeats: [] }).filter((a) => a.kind === 'tab');
    const s = summarizeDensityAffordances(c, null, passed);
    expect([s.structureResolved && s.byRule, s.structureResolved && s.total]).toEqual([
      {
        'declared-filters': null,
        'declared-controls': null,
        'control-above-repeat': null,
        'nav-after-repeat': null,
        'role-tab': 1,
      },
      1,
    ]);
  });

  it('measure reports its item-local affordances, and their total as a lower bound', () => {
    const r = report(oldCapture(), null);
    expect(r.affordances).toMatchObject({
      repeatKeysResolved: false,
      byKind: { tab: 1, search: 1, filter: null, pager: null },
      total: 2,
    });
    const total = densityQuantityValues(r, densityQuantity('cell.affordances')!);
    expect(total.map((v) => v.value)).toEqual([{ lo: 2, hi: null }]);
  });
});

// ============================================================================
// Plan 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 2:
// follow-up edges c96828e0 (dt/dd pairing), b7efab7b (mixed paginator,
// section-header rows, spread extrema).
// ============================================================================

describe('release-1 follow-ups: definition lists pair by document order', () => {
  /** A `dl` of `n` pairs, each `dt` then its `dd` in the document, drawn by `at`. */
  function dl(
    n: number,
    at: (k: number, tag: 'dt' | 'dd') => [number, number, number, number]
  ): DensityTestElementSpec[] {
    const els: DensityTestElementSpec[] = [];
    for (let k = 1; k <= n; k++) {
      els.push(
        {
          id: `app.dl.term-${k}`,
          tag: 'dt',
          xpath: `${MAIN}/dl/dt[${k}]`,
          rect: at(k, 'dt'),
          text: `Term ${k}`,
        },
        {
          id: `app.dl.def-${k}`,
          tag: 'dd',
          xpath: `${MAIN}/dl/dd[${k}]`,
          rect: at(k, 'dd'),
          text: `Definition ${k}`,
        }
      );
    }
    return els;
  }

  it('a two-column definition list drawn term-right is one repeat of one row per pair', () => {
    // An RTL key-value grid: each definition is drawn LEFT of its term. Read
    // in reading order, every definition would join the previous row's term.
    const els = dl(4, (k, tag) => [tag === 'dt' ? 300 : 0, 100 + 40 * (k - 1), 200, 20]);
    const reps = densityRepeats(capture(els), null);
    expect(
      reps.map((r) => [r.id, r.tag, r.rows, r.members.length, r.rowPitchPx, r.firstRow])
    ).toEqual([['repeat:app.dl.term-1', 'dt', 4, 8, 40, { topPx: 100, bottomPx: 120 }]]);
  });

  it('a definition list flowing into two columns keeps each term with its own definitions', () => {
    // CSS columns: pairs 1-3 in the left column, 4-6 in the right, the right
    // column 20 px lower. A term is 10 px tall and its definition starts 40 px
    // below it, so in reading order each right-column term falls between a
    // left term and its definition and would take that definition, leaving
    // the left term a row of its own (six rows, not three).
    const els = dl(6, (k, tag) => {
      const col = k <= 3 ? 0 : 1;
      const row = (k - 1) % 3;
      const top = 100 + 20 * col + 80 * row + (tag === 'dd' ? 40 : 0);
      return [col * 320 + (tag === 'dd' ? 20 : 0), top, 280, tag === 'dd' ? 20 : 10];
    });
    const reps = densityRepeats(capture(els), null);
    expect(reps.map((r) => [r.id, r.rows, r.members.length, r.firstRow, r.lastRow])).toEqual([
      ['repeat:app.dl.term-1', 3, 12, { topPx: 100, bottomPx: 180 }, { topPx: 260, bottomPx: 340 }],
    ]);
  });

  /** The same list registered in two scans: every `dt`, then every `dd`. */
  const twoScans = (els: DensityTestElementSpec[]) => [
    ...els.filter((e) => e.tag === 'dt'),
    ...els.filter((e) => e.tag === 'dd'),
  ];

  it('a definition list registered terms first then definitions pairs each definition by geometry', () => {
    // Capture order is no document order here: read as one, every definition
    // would join the last term, and the list would be three lone terms and one
    // row holding all four definitions.
    const els = twoScans(
      dl(4, (k, tag) => [0, 100 + 40 * (k - 1) + (tag === 'dd' ? 20 : 0), 400, 20])
    );
    expect(els.map((e) => e.tag).join(' ')).toBe('dt dt dt dt dd dd dd dd');
    const reps = densityRepeats(capture(els), null);
    expect(reps.map((r) => [r.id, r.rows, r.members.length, r.firstRow, r.lastRow])).toEqual([
      ['repeat:app.dl.term-1', 4, 8, { topPx: 100, bottomPx: 140 }, { topPx: 220, bottomPx: 260 }],
    ]);
  });

  it('a column-flowing definition list registered in two scans keeps each term with its definition', () => {
    const els = twoScans(
      dl(6, (k, tag) => {
        const col = k <= 3 ? 0 : 1;
        const row = (k - 1) % 3;
        const top = 100 + 20 * col + 80 * row + (tag === 'dd' ? 40 : 0);
        return [col * 320 + (tag === 'dd' ? 20 : 0), top, 280, tag === 'dd' ? 20 : 10];
      })
    );
    const reps = densityRepeats(capture(els), null);
    expect(reps.map((r) => [r.id, r.rows, r.members.length, r.firstRow, r.lastRow])).toEqual([
      ['repeat:app.dl.term-1', 3, 12, { topPx: 100, bottomPx: 180 }, { topPx: 260, bottomPx: 340 }],
    ]);
  });
});

describe('release-1 follow-ups: a mixed paginator in an unregistered landmark', () => {
  const S = `${MAIN}/section`;
  /** Three list rows in a section, then `landmarks` unregistered navigation landmarks below them. */
  function page(landmarks: number): DensityTestElementSpec[] {
    const els: DensityTestElementSpec[] = [
      { id: 'app.s', tag: 'section', xpath: S, rect: [0, 100, 600, 400], text: '' },
    ];
    for (let k = 1; k <= 3; k++) {
      els.push({
        id: `app.s.row-${k}`,
        tag: 'li',
        xpath: `${S}/ul/li[${k}]`,
        rect: [0, 100 + 40 * (k - 1), 600, 36],
        text: `Row ${k}`,
      });
    }
    for (let n = 1; n <= landmarks; n++) {
      const y = 230 + 40 * (n - 1);
      const nav = `${S}/div[${n}]`;
      // Previous / next buttons directly in the landmark ...
      for (const [b, x] of [
        [1, 0],
        [2, 520],
      ] as const) {
        els.push({
          id: `app.s.nav${n}.button-${b}`,
          tag: 'button',
          category: 'interactive',
          xpath: `${nav}/button[${b}]`,
          semanticPath: `section > div[role="navigation"] > button`,
          rect: [x, y, 80, 28],
          text: b === 1 ? 'Previous' : 'Next',
        });
      }
      // ... and page links in its `ul > li > a`.
      for (let p = 1; p <= 3; p++) {
        els.push({
          id: `app.s.nav${n}.page-${p}`,
          tag: 'a',
          category: 'interactive',
          href: `/rows?page=${p}`,
          xpath: `${nav}/ul/li[${p}]/a`,
          semanticPath: `section > div[role="navigation"] > ul > li > a`,
          rect: [100 + 60 * p, y, 40, 28],
          text: `${p}`,
        });
      }
    }
    return els;
  }

  it('previous and next buttons and ul>li>a page links in one unregistered landmark are one pager', () => {
    const pagers = densityAffordances(capture(page(1)), null).filter((a) => a.kind === 'pager');
    expect(pagers.map((a) => [a.id, a.rule, a.members])).toEqual([
      [
        'app.s.nav1.button-1',
        'nav-after-repeat',
        [
          'app.s.nav1.button-1',
          'app.s.nav1.button-2',
          'app.s.nav1.page-1',
          'app.s.nav1.page-2',
          'app.s.nav1.page-3',
        ],
      ],
    ]);
  });

  it('a previous button with an own-id xpath joins the page links of its unregistered landmark', () => {
    // Its xpath is `//*[@id=...]`, so its chain names no landmark element; it
    // sits in the band of landmark 1's keyed controls, not landmark 2's. An
    // own-id chain names no block element either, so the section is declared
    // a block to put the button in the list's scope.
    const els = page(2).map((e) =>
      e.id === 'app.s.nav1.button-1'
        ? { ...e, xpath: '//*[@id="rows-prev"]', htmlId: 'rows-prev' }
        : e
    );
    const parsed = parseDensityTargets({
      schema: 'ui-bridge/density-targets@1',
      surface: '/',
      profile: 'audience_profile/synthetic@1',
      roles: [{ role: 'buyer', asks: [] }],
      blocks: [{ id: 'rows', match: { ids: ['app.s'] } }],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    const c = capture(els, parsed.value);
    expect(c.items.find((i) => i.id === 'app.s.nav1.button-1')!.landmarkKey).toBeNull();
    const pagers = densityAffordances(c, parsed.value).filter((a) => a.kind === 'pager');
    expect(pagers.map((a) => a.members)).toEqual([
      [
        'app.s.nav1.button-1',
        'app.s.nav1.button-2',
        'app.s.nav1.page-1',
        'app.s.nav1.page-2',
        'app.s.nav1.page-3',
      ],
      [
        'app.s.nav2.button-1',
        'app.s.nav2.button-2',
        'app.s.nav2.page-1',
        'app.s.nav2.page-2',
        'app.s.nav2.page-3',
      ],
    ]);
  });

  it('two mixed paginators in two unregistered landmarks under one section stay two pagers', () => {
    const pagers = densityAffordances(capture(page(2)), null).filter((a) => a.kind === 'pager');
    expect(pagers.map((a) => a.members?.length)).toEqual([5, 5]);
    expect(pagers.map((a) => a.id)).toEqual(['app.s.nav1.button-1', 'app.s.nav2.button-1']);
  });

  it("a control's landmarkKey names its unregistered landmark element", () => {
    const c = capture(page(1));
    const keyOf = (id: string) => c.items.find((i) => i.id === id)!.landmarkKey;
    expect([
      keyOf('app.s.nav1.button-1'),
      keyOf('app.s.nav1.page-2'),
      keyOf('app.s.row-1'),
    ]).toEqual([
      '/html/body/main/section/div[1]',
      '/html/body/main/section/div[1]',
      '/html/body/main',
    ]);
  });

  it("a capture item's landmarkKey is read back, and its absence reads null", () => {
    const c = capture(page(1));
    const round = parseDensityCapture(JSON.parse(JSON.stringify(c)));
    if (!round.ok) throw new Error(JSON.stringify(round));
    expect(round.value.items.find((i) => i.id === 'app.s.nav1.page-1')!.landmarkKey).toBe(
      '/html/body/main/section/div[1]'
    );
    const old = { ...c, items: c.items.map(({ landmarkKey: _k, ...rest }) => rest) };
    const parsed = parseDensityCapture(JSON.parse(JSON.stringify(old)));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    expect(parsed.value.items.every((i) => i.landmarkKey === null)).toBe(true);
  });
});

describe('release-1 follow-ups: a section-header row in tbody', () => {
  const T = `${MAIN}/table/tbody`;
  /** A two-column table: a leading header row, then `rows` (`'data'` or a one-`th` row `width` px wide). */
  function table(rows: Array<'data' | { th: number }>): DensityTestElementSpec[] {
    const cells: DensityTestElementSpec[] = [1, 2].map((j) => ({
      id: `app.t.h${j}`,
      tag: 'th',
      xpath: `${T}/tr[1]/th[${j}]`,
      rect: [300 * (j - 1), 100, 300, 32],
      text: `Column ${j}`,
    }));
    rows.forEach((row, i) => {
      const k = i + 2;
      const y = 132 + 40 * i;
      if (row === 'data') {
        for (let j = 1; j <= 2; j++) {
          cells.push({
            id: `app.t.r${k}c${j}`,
            tag: 'td',
            xpath: `${T}/tr[${k}]/td[${j}]`,
            rect: [300 * (j - 1), y, 300, 40],
            text: `R${k}C${j}`,
          });
        }
      } else {
        cells.push({
          id: `app.t.r${k}s`,
          tag: 'th',
          xpath: `${T}/tr[${k}]/th`,
          rect: [0, y, row.th, 40],
          text: `Section ${k}`,
        });
      }
    });
    return cells;
  }

  it('a single th spanning the table width between data rows is a section header, not a data row', () => {
    const c = capture(table(['data', 'data', { th: 600 }, 'data', 'data']));
    expect(c.items.find((i) => i.id === 'app.t.r4s')!.cousinKey).toBeNull();
    const reps = densityRepeats(c, null);
    expect(reps.map((r) => [r.id, r.rows, r.members.length])).toEqual([
      ['repeat:app.t.r2c1', 4, 8],
    ]);
  });

  it('a single th as wide as one column after a data row stays a data row', () => {
    const c = capture(table(['data', 'data', { th: 300 }, 'data', 'data']));
    expect(c.items.find((i) => i.id === 'app.t.r4s')!.cousinKey).not.toBeNull();
    const reps = densityRepeats(c, null);
    expect(reps.map((r) => [r.id, r.rows, r.members.length])).toEqual([
      ['repeat:app.t.r2c1', 5, 9],
    ]);
  });

  it('a th as wide as a row whose two registered items share one column stays a data row', () => {
    // Each data row registers two stacked spans inside its first cell: two
    // items, one column. A th that wide spans no columns.
    const cells: DensityTestElementSpec[] = [];
    for (let k = 1; k <= 5; k++) {
      const y = 100 + 44 * (k - 1);
      if (k === 3) {
        cells.push({
          id: 'app.t.r3s',
          tag: 'th',
          xpath: `${T}/tr[3]/th`,
          rect: [0, y, 300, 40],
          text: 'Row 3',
        });
        continue;
      }
      for (const n of [1, 2]) {
        cells.push({
          id: `app.t.r${k}n${n}`,
          tag: 'span',
          xpath: `${T}/tr[${k}]/td/span[${n}]`,
          rect: [0, y + 20 * (n - 1), 300, 20],
          text: `R${k} line ${n}`,
        });
      }
    }
    const c = capture(cells);
    expect(c.items.find((i) => i.id === 'app.t.r3s')!.cousinKey).toBe(
      '/html/body/main/table/tbody/tr[*]'
    );
  });

  /**
   * Re-run the structure pass over `cells`' capture with every item's `rect`
   * behind a counting getter: how many rect reads the pass makes, and its items.
   */
  function rectReads(cells: DensityTestElementSpec[]): { reads: number; items: DensityItem[] } {
    const c = capture(cells);
    const xpathOf = new Map(cells.map((e) => [e.id, e.xpath ?? null]));
    let reads = 0;
    const items = c.items.map((item) => {
      const { rect, ...rest } = item;
      const counted = { ...rest } as DensityItem;
      Object.defineProperty(counted, 'rect', {
        enumerable: true,
        get: () => {
          reads++;
          return rect;
        },
      });
      return counted;
    });
    const hints = c.items.map((item) => ({
      xpath: xpathOf.get(item.id) ?? null,
      htmlId: null,
      testId: null,
      semanticPath: null,
    }));
    const out = resolveDensityStructure(items, hints);
    return { reads, items: out };
  }

  it('a table alternating data rows and one-column th rows reads each rect a bounded number of times', () => {
    const rows: Array<'data' | { th: number }> = [];
    for (let k = 0; k < 500; k++) rows.push('data', { th: 300 });
    const { reads, items } = rectReads(table(rows));
    // No th row spans both columns: every row but the leading header row is a data row.
    expect(items.filter((i) => i.cousinKey !== null)).toHaveLength(1_500);
    // 1502 items. Re-reading every data row's cells for each th row would be
    // 500 x 500 x 2 = 500000 reads more.
    expect(reads).toBeLessThanOrEqual(READS_PER_ITEM * 1_502);
  });

  it('a 2000-row table of row headers reads each rect a bounded number of times and keeps every row', () => {
    const cells: DensityTestElementSpec[] = [];
    for (let k = 1; k <= 2_000; k++) {
      cells.push({
        id: `app.t.rh${k}`,
        tag: 'th',
        xpath: `${T}/tr[${k}]/th`,
        rect: [0, 100 + 40 * (k - 1), 300, 40],
        text: `Row ${k}`,
      });
    }
    const { reads, items } = rectReads(cells);
    expect(items.filter((i) => i.cousinKey !== null)).toHaveLength(2_000);
    expect(reads).toBeLessThanOrEqual(READS_PER_ITEM * 2_000);
  });

  it('a th covering a narrower multi-column row is a section header though a wider row exists', () => {
    // Rows 2-3 span 0-600; rows 5-6 span 0-900 (a third column). The th
    // (0-600) covers the narrower extent, so it is a section header.
    const cells = table(['data', 'data', { th: 600 }, 'data', 'data']);
    for (const k of [5, 6]) {
      cells.push({
        id: `app.t.r${k}c3`,
        tag: 'td',
        xpath: `${T}/tr[${k}]/td[3]`,
        rect: [600, 132 + 40 * (k - 2), 300, 40],
        text: `R${k}C3`,
      });
    }
    const c = capture(cells);
    expect(c.items.find((i) => i.id === 'app.t.r4s')!.cousinKey).toBeNull();
  });
});

describe('release-1 follow-ups: extrema without a spread argument list', () => {
  it('maxOf and minOf take a 200000-element list without a RangeError', () => {
    const xs = Array.from({ length: 200_000 }, (_, i) => (i * 7919) % 200_000);
    expect(maxOf(xs)).toBe(199_999);
    expect(minOf(xs)).toBe(0);
    expect([maxOf([]), minOf([])]).toEqual([-Infinity, Infinity]);
  });

  it('maxOf and minOf answer NaN when any value is NaN', () => {
    expect([maxOf([1, NaN, 3]), minOf([1, NaN, 3])]).toEqual([NaN, NaN]);
    expect([maxOf([NaN]), minOf([2, 1, NaN])]).toEqual([NaN, NaN]);
  });

  it('no density core file spreads a list into Math.max or Math.min', () => {
    const dir = join(__dirname, '..');
    /** Each `Math.max(` / `Math.min(` call whose argument list holds a spread, or an `.apply(` of either. */
    const offences = (src: string): string[] => {
      const out: string[] = [];
      if (/Math\.(max|min)\s*\.\s*(apply|call)\s*\(/.test(src)) out.push('apply');
      for (const m of src.matchAll(/Math\.(max|min)\s*\(/g)) {
        let depth = 1;
        let i = m.index! + m[0].length;
        const start = i;
        while (i < src.length && depth > 0) {
          if (src[i] === '(') depth++;
          else if (src[i] === ')') depth--;
          i++;
        }
        // A spread at this call's own level (not inside a nested call or literal).
        let level = 0;
        const args = src.slice(start, i - 1);
        for (let k = 0; k < args.length; k++) {
          const ch = args[k];
          if (ch === '(' || ch === '[' || ch === '{') level++;
          else if (ch === ')' || ch === ']' || ch === '}') level--;
          else if (level === 0 && args.startsWith('...', k)) {
            out.push(src.slice(m.index!, i));
            break;
          }
        }
      }
      return out;
    };
    // The scanner catches every form it is meant to.
    expect(offences('Math.max(...xs)')).toHaveLength(1);
    expect(offences('Math.max(\n  -Infinity,\n  ...xs.map((x) => x)\n)')).toHaveLength(1);
    expect(offences('Math.min(0, a, ...xs)')).toHaveLength(1);
    expect(offences('Math.max.apply(null, xs)')).toEqual(['apply']);
    expect(offences('Math.max(0, f(...xs), [...ys].length)')).toEqual([]);
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && f !== 'extrema.ts')
      .filter((f) => offences(readFileSync(join(dir, f), 'utf8')).length > 0);
    expect(offenders).toEqual([]);
  });
});
