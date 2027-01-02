// @vitest-environment node
/**
 * Real Chromium: what the page reports between the registered elements of a
 * row (`design-row-space.ts`), and which of its content counts as area
 * (`design-paint.ts`). jsdom computes no lengths, so only a browser shows what
 * made a distance.
 *
 * The modules are bundled from source. Every `[data-testid]` element of a case
 * is registered; nothing else is.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';
import type {
  QualityMargin,
  QualityPageData,
  QualityRect,
  QualityRowLine,
  QualityRowSpace,
} from '../specs/quality-types';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface PageReader {
  read(elementIds?: string[]): QualityPageData | undefined;
  autoMargins(): Array<[string, readonly QualityMargin[]]>;
  inView(elementIds: string[]): Array<[string, QualityRect | null]>;
  covered(): number[];
}

declare global {
  interface Window {
    UBRowSpace: PageReader;
  }
}

let browser: Browser;
let page: Page;
let bundle: string;

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: {
      contents: `
        import { collectDesignBatch } from './specs/quality-request';
        function registered(root) {
          return Array.from(root.querySelectorAll('*')).flatMap((el) => [
            ...(el.dataset?.testid ? [{ id: el.dataset.testid, element: el }] : []),
            ...(el.shadowRoot ? registered(el.shadowRoot) : []),
          ]);
        }
        const batch = (elementIds) =>
          collectDesignBatch(registered(document), elementIds, {
            structure: true,
            customProperties: false,
          });
        export const read = (elementIds) => batch(elementIds).page;
        export const autoMargins = () => [...read().autoMargins];
        export const inView = (elementIds) => [...read(elementIds).inView];
        export const covered = () => {
          const { elements, page } = batch();
          const unregistered = page.paintBoxes.filter((box) => box.elementId === undefined);
          return [...elements.map((e) => e.structure), ...unregistered].map(
            ({ occludedPct = 0 }) => occludedPct
          );
        };
      `,
      resolveDir: SRC,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    globalName: 'UBRowSpace',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  bundle = out.outputFiles[0].text;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 800, height: 600 } });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, 120_000);

const STYLE = `<style>
  * { box-sizing: border-box }
  body { margin: 0; font: 14px/20px sans-serif }
  .row { display: flex; gap: 8px; width: 600px; height: 20px }
  .plain { gap: 0 }
  .wrap { display: flex; flex-wrap: wrap; column-gap: 8px }
  .wrap :is(i, u) { height: 20px; background: #ccc }
  .lines i { display: block; height: 20px; background: #ccc }
  .blank { width: 100px; height: 50px; background: #eee }
  .tool { display: block; width: 40px; height: 30px; padding: 0 }
  .bare { border: 0; background: none }
  .cut { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0) }
</style>`;

async function read(html: string, elementIds?: string[]): Promise<QualityPageData> {
  await page.setContent(
    `<!doctype html><html lang="en"><head>${STYLE}</head><body>${html}</body></html>`
  );
  await page.evaluate(bundle.replace(/^(?:var|const|let) UBRowSpace\s*=/m, 'window.UBRowSpace ='));
  const data = await page.evaluate((ids) => window.UBRowSpace.read(ids), elementIds);
  if (!data) throw new Error('the batch carries no page data');
  return data;
}

/**
 * A line as text, from left to right: `[a]` a registered element, `()`
 * something without an entry, `8` a gap of 8 px, `14(6)` one that holds 6 px
 * padding of a box nobody can see, `0|` painted boxes that touch, `~` free
 * space, `?reason` a distance nobody can judge.
 */
function written({ elementIds, at, things, spaces }: QualityRowLine): string {
  const thing = (i: number): string => {
    const ids = elementIds.filter((_, n) => at[n] === i);
    return ids.length > 0 ? `[${ids.join(' ')}]` : '()';
  };
  const space = ({ kind, reason, width, paddings, isJoint }: QualityRowSpace): string => {
    if (kind !== 'gap') return kind === 'free' ? '~' : `?${reason}`;
    const own = paddings ? `(${paddings.map(Math.round).join(' ')})` : '';
    return `${Math.round(width)}${own}${isJoint ? '|' : ''}`;
  };
  return things.map((_, i) => (i > 0 ? `${space(spaces[i - 1])} ` : '') + thing(i)).join(' ');
}

const A = '<span data-testid="a">Alpha</span>';
const B = '<span data-testid="b">Beta</span>';
const LONG = 'A name that is far too long for the room it has';
const ICON = '<svg width="12" height="12"></svg>';

/** The width of a short word, and the height of a line of text. Both depend on the font. */
const WORD = expect.closeTo(40, -2);
const LINE = expect.closeTo(17, -1);

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('what stands between two registered elements', () => {
  it.each([
    // Set lengths.
    ['a column gap', `<div class="row">${A}${B}</div>`, '[a] 8 [b]'],
    [
      'margins, a border and a padding of wrappers',
      `<div class="row plain"><b style="margin-right: 3px">${A}</b><b style="margin-left: 4px; padding-left: 5px; border-left: 1px solid transparent">${B}</b></div>`,
      '[a] 13 [b]',
    ],
    [
      'an empty box of a set width',
      `<div class="row plain">${A}<i style="width: 24px"></i>${B}</div>`,
      '[a] 24 [b]',
    ],
    [
      'an empty box without a height between two column gaps',
      `<div class="row" style="align-items: center">${A}<i style="width: 24px"></i>${B}</div>`,
      '[a] 40 [b]',
    ],
    [
      'a box of a set width whose content the browser skips',
      `<div class="row">${A}<b style="content-visibility: hidden; width: 24px"><i>x</i></b>${B}</div>`,
      '[a] 40 [b]',
    ],
    [
      'an empty box with a least width',
      `<div class="row plain">${A}<i style="min-width: 24px"></i>${B}</div>`,
      '[a] 24 [b]',
    ],
    [
      'an empty box with a padding',
      `<div class="row plain">${A}<i style="padding: 0 12px"></i>${B}</div>`,
      '[a] 24 [b]',
    ],
    [
      'a margin of an empty box without a height',
      `<div class="row plain" style="align-items: center">${A}<i style="margin-left: 16px"></i>${B}</div>`,
      '[a] 16 [b]',
    ],
    [
      'a column gap in percent of what the padding leaves',
      `<div data-testid="row" class="row" style="column-gap: 2%; padding: 0 50px">${A}${B}</div>`,
      '[a] 10 [b]',
    ],
    [
      'the same with 2 px left over',
      '<div data-testid="row" class="row" style="column-gap: 2%; padding: 0 50px; justify-content: space-between"><i data-testid="a" style="width: 244px"></i><i data-testid="b" style="width: 244px"></i></div>',
      '[a] ~ [b]',
    ],
    [
      'a gap above a wrapped line that touches it',
      `<div class="wrap" style="width: 150px"><i data-testid="a" style="width: 40px; margin-right: 16px"></i><i data-testid="b" style="width: 50px"></i><u style="width: 52px"></u><u style="width: 60px"></u></div>`,
      '[a] 24 [b]',
    ],
    [
      'a gap under a wrapped line with an empty element that grows',
      `<div class="wrap" style="width: 180px; align-items: center"><u style="width: 50px"></u><b style="flex: 1"></b><u style="width: 100px"></u><i data-testid="a" style="width: 50px; margin-right: 16px"></i><i data-testid="b" style="width: 50px"></i></div>`,
      '[a] 24 [b]',
    ],
    [
      'a gap over an empty block as wide as the page',
      `<div class="row">${A}${B}</div><div style="width: 100%"></div>`,
      '[a] 8 [b]',
    ],
    [
      'a gap over an empty block that ends with it',
      '<div class="row plain"><i data-testid="a" style="width: 40px; margin-right: 16px"></i><i data-testid="b" style="width: 50px"></i></div><div style="width: 7%"></div>',
      '[a] 16 [b]',
    ],
    [
      'a gap over an empty block that is centred',
      `<div class="row">${A}${B}</div><div style="margin: 0 auto; width: 9px"></div>`,
      '[a] 8 [b]',
    ],
    [
      'a gap over an empty element that breaks the line',
      '<div class="wrap"><i data-testid="a" style="width: 40px; margin-right: 16px"></i><i data-testid="b" style="width: 50px"></i><b style="flex-basis: 100%"></b><u style="width: 52px"></u></div>',
      '[a] 24 [b]',
    ],
    [
      'the column gap of a grid',
      `<div style="display: inline-grid; grid-template-columns: auto auto; column-gap: 12px">${A}${B}</div>`,
      '[a] 12 [b]',
    ],
    [
      'the border spacing of a table',
      '<table style="border-spacing: 6px"><tr><td style="padding: 0" data-testid="a">Alpha</td><td style="padding: 0" data-testid="b">Beta</td></tr></table>',
      '[a] 6 [b]',
    ],
    [
      'a gap in a scaled box',
      `<div class="row" style="transform: scale(1.5); transform-origin: 0 0">${A}${B}</div>`,
      '[a] 12 [b]',
    ],
    [
      'a gap around slots of an open shadow root',
      `<div><template shadowrootmode="open"><div style="display: flex; gap: 8px"><slot name="x"></slot><slot></slot></div></template><span slot="x" data-testid="a">Alpha</span>${B}</div>`,
      '[a] 8 [b]',
    ],
    [
      'a gap in an open shadow root inside a registered element',
      `<main data-testid="main"><x-bar><template shadowrootmode="open"><div style="display: flex; gap: 8px">${A}${B}</div></template></x-bar></main>`,
      '[a] 8 [b]',
    ],
    [
      'text for a screen reader only',
      `<div class="row">${A}<span class="sr-only">and</span>${B}</div>`,
      '[a] 8 [b]',
    ],
    [
      'a transform that moves nothing',
      `<div class="row">${A}<b style="transform: rotate(180deg) translateZ(0)">${B}</b></div>`,
      '[a] 8 [b]',
    ],
    [
      'a wrapper without a box of its own (`display: contents`)',
      `<div class="row"><b style="display: contents">${A}${B}</b></div>`,
      '[a] 8 [b]',
    ],
    [
      'a registered parent without a box of its own',
      `<div class="row"><b data-testid="group" style="display: contents">${A}${B}</b></div>`,
      '[a] 8 [b]',
    ],
    [
      'nothing of what a closed `<details>` above the row holds',
      '<details><summary>More</summary><div style="width: 4px; height: 20px; margin-left: 42px; background: red"></div></details><div class="row"><i data-testid="a" style="width: 40px"></i><i data-testid="b" style="width: 40px"></i></div>',
      '[a] 8 [b]',
    ],
    [
      'a wrapper that paints a box, up to that box',
      `<div class="row"><b style="padding: 0 6px; background: #eee">${A}</b>${B}</div>`,
      '[a] 8 [b]',
    ],
    [
      'a wrapper that paints nothing and has the same padding on both sides',
      `<div class="row"><b style="padding: 0 6px">${A}</b>${B}</div>`,
      '[a] 14(6) [b]',
    ],
    [
      'the same with another padding around the other element',
      `<div class="row"><b style="padding: 0 6px">${A}</b><b style="padding: 0 9px">${B}</b></div>`,
      '[a] 23(6 9) [b]',
    ],
    [
      'painted boxes that touch',
      '<div class="row plain"><button data-testid="a">Save</button><button data-testid="b">More</button></div>',
      '[a] 0| [b]',
    ],
    // Free space.
    [
      'an empty element that grows',
      `<div class="row">${A}<i style="flex: 1"></i>${B}</div>`,
      '[a] ~ [b]',
    ],
    [
      'an empty element that grows, also when no room is left for it',
      `<div class="row" style="width: max-content">${A}<i style="flex: 1"></i>${B}</div>`,
      '[a] ~ [b]',
    ],
    [
      'an automatic margin',
      `<div class="row">${A}<b style="margin-left: auto">${B}</b></div>`,
      '[a] ~ [b]',
    ],
    [
      '`space-between`',
      `<div class="row" style="justify-content: space-between">${A}${B}</div>`,
      '[a] ~ [b]',
    ],
    [
      '`space-between` over an empty block of a set width',
      `<div class="row" style="justify-content: space-between">${A}${B}</div><div style="width: 600px"></div>`,
      '[a] ~ [b]',
    ],
    [
      'a track wider than its content',
      `<div style="display: grid; grid-template-columns: 1fr auto; justify-items: start; gap: 8px">${A}${B}</div>`,
      '[a] ~ [b]',
    ],
    [
      'a track 3 px wider than its content',
      '<div style="display: inline-grid; grid-template-columns: 43px 40px; column-gap: 8px"><i data-testid="a" style="width: 40px; height: 20px"></i><i data-testid="b"></i></div>',
      '[a] ~ [b]',
    ],
    [
      'a wrapper wider than its content',
      `<div class="row"><b style="flex: 1">${A}</b>${B}</div>`,
      '[a] ~ [b]',
    ],
    [
      'an empty element and a margin in percent',
      `<div class="row">${A}<i style="width: 10%"></i>${B}<b style="margin-left: 5%"><span data-testid="c">Gamma</span></b></div>`,
      '[a] ~ [b] ~ [c]',
    ],
    [
      'a float',
      `<div style="width: 600px">${A}<b style="float: right">${B}</b></div>`,
      '[a] ~ [b]',
    ],
    [
      'an empty cell of a table, also one of a set width',
      `<table><tr><td>${A}</td><td style="width: 60px"></td><td>${B}</td></tr></table>`,
      '[a] ~ [b]',
    ],
    // Something painted without an entry.
    ['a text', `<div class="row">${A}<span>between</span>${B}</div>`, '[a] 8 () 8 [b]'],
    [
      'an icon and a dot',
      `<div class="row">${A}<svg width="12" height="12"></svg><i style="width: 6px; height: 6px; background: red"></i>${B}</div>`,
      '[a] 8 () 8 () 8 [b]',
    ],
    [
      'a dot over the corner of an element',
      `<div class="row"><b style="position: relative">${A}<i style="position: absolute; right: -2px; top: 0; width: 6px; height: 6px; background: red"></i></b>${B}</div>`,
      '[a] 8 [b]',
    ],
    [
      'a text that is cut off, up to where it is cut',
      `<div class="row" style="width: 200px">${A}<b class="cut" style="flex: 1"><i>${LONG}</i></b>${B}</div>`,
      '[a] 8 () 8 [b]',
    ],
    [
      'the same below the first screen of a page that scrolls inside a fixed shell',
      `<div style="height: 100vh; overflow: hidden"><div style="height: 100%; overflow: auto"><div style="height: 2000px"></div><div class="row" style="width: 200px">${A}<b class="cut" style="flex: 1"><i>${LONG}</i></b>${B}</div></div></div>`,
      '[a] 8 () 8 [b]',
    ],
    [
      'two lines of text, one above and one below the line',
      `<div class="row" style="height: 60px; align-items: center">${A}<b><i style="display: block; margin-bottom: 12px">Name</i><i style="display: block">Kind</i></b>${B}</div>`,
      '[a] 8 () 8 [b]',
    ],
    [
      'the line beside the top of a tall element, not the lines below it',
      `<div class="row" style="height: 60px; align-items: flex-start"><i data-testid="a" style="width: 40px; height: 60px"></i><b class="lines"><i style="width: 30px"></i><i style="width: 60px"></i></b>${B}</div>`,
      '[a] 8 () ~ [b]',
    ],
    [
      'a group of icons with a gap of its own',
      `<div class="row">${A}<b style="display: flex; gap: 4px"><svg width="12" height="12"></svg><svg width="12" height="12"></svg></b>${B}</div>`,
      '[a] 8 () 4 () 8 [b]',
    ],
    ['a bare text in a flex row', `<div class="row">${A} and ${B}</div>`, '[a] 8 () 8 [b]'],
    ['a bare text in a line of text, one thing with both', `<p>${A} and ${B}</p>`, '[a b]'],
    [
      'a link stretched over the row is not on its line',
      `<div class="row" style="position: relative"><a data-testid="open" href="#x" style="position: absolute; inset: 0"></a>${A}${B}</div>`,
      '[a] 8 [b]',
    ],
    // What the page cannot say.
    [
      'an offset (`position: relative`)',
      `<div class="row">${A}<b style="position: relative; left: 5px">${B}</b></div>`,
      '[a] ?placed by coordinates [b]',
    ],
    [
      'an empty box whose width follows from its height',
      `<div class="row">${A}<i style="height: 20px; aspect-ratio: 2"></i>${B}</div>`,
      '[a] ?other [b]',
    ],
    [
      'a column gap that is calculated',
      `<div class="row" style="column-gap: calc(1% + 2px)">${A}${B}</div>`,
      '[a] ?gap not readable [b]',
    ],
    [
      'an invisible button',
      `<div class="row">${A}<button style="opacity: 0">Edit</button>${B}</div>`,
      '[a] ?hidden content [b]',
    ],
    [
      'an element in an invisible wrapper',
      `<div class="row">${A}<b style="opacity: 0"><i>Edit</i></b>${B}</div>`,
      '[a] ?hidden content [b]',
    ],
    [
      'a closed shadow root',
      `<div class="row">${A}<x-tag style="width: 40px"><template shadowrootmode="closed">tag</template></x-tag>${B}</div>`,
      '[a] ?closed shadow root [b]',
    ],
    [
      'an element placed by coordinates',
      `<div class="row" style="position: relative">${A}<b style="position: absolute; left: 200px">${B}</b></div>`,
      '[a] ?placed by coordinates [b]',
    ],
  ])('%s', async (_name, html, expected) => {
    const { rowLines } = await read(html);
    expect(rowLines?.map(written)).toEqual([expected]);
  });

  it.each([
    ['before', `${A}<b class="sep">${B}</b>`],
    ['after', `<b class="sep">${A}</b>${B}`],
  ])('generated content of a wrapper: ::%s', async (where, row) => {
    const { rowLines } = await read(
      `<style>.sep::${where} { content: "/" }</style><div class="row">${row}</div>`
    );
    expect(rowLines?.map(written)).toEqual(['[a] ?generated content [b]']);
  });

  it('nothing between registered elements in a closed `<details>`', async () => {
    const { rowLines } = await read(
      `<details><summary>More</summary><div class="row">${A}${B}</div></details>`
    );
    expect(rowLines).toEqual([]);
  });

  it('a text of 65,000 lines above the line and one below it', async () => {
    const block = `<i style="display: block; margin: 20px 0; white-space: pre">${'x\n'.repeat(65_000)}</i>`;
    const { rowLines } = await read(
      `<div class="row" style="align-items: center">${A}<b>${block}${block}</b>${B}</div>`
    );
    expect(rowLines?.map(written)).toEqual(['[a] 8 () 8 [b]']);
  });

  it('a word space in a line of text', async () => {
    const { rowLines } = await read(`<p>${A} ${B}</p>`);
    expect(rowLines).toMatchObject([{ spaces: [{ kind: 'gap' }] }]);
  });

  it('a group inside a row is a container of its own', async () => {
    const { rowLines } = await read(
      `<div class="row">${A}<b style="display: flex; gap: 4px">${B}<span data-testid="c">Gamma</span></b></div>`
    );
    expect(rowLines?.map(written)).toEqual(['[a] 8 [b] 4 [c]']);
    const [outer, inner] = rowLines?.[0].spaces ?? [];
    expect(outer.container).not.toBe(inner.container);
  });
});

/**
 * Boxes as `[name, width, height]`, as far as they show: `[a]` is the element
 * `a`, and `a` something in it without an entry.
 */
const boxesOf = ({ paintBoxes }: QualityPageData) =>
  paintBoxes?.map(({ elementId, parentId, rect, inView }) => {
    const { width, height } = inView ?? rect;
    return [elementId === undefined ? parentId : `[${elementId}]`, width, height];
  });

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('painted content', () => {
  it.each<[string, string, Array<[string | undefined, number, number]>]>([
    [
      'the innermost painted elements, not the boxes around them',
      `<div data-testid="card" style="padding: 9px; background: #eee"><div style="border: 1px solid"><p style="margin: 0; width: 60px">Text</p><svg width="20" height="20" style="display: block"></svg></div></div>`,
      [
        ['card', 60, 20],
        ['card', 20, 20],
      ],
    ],
    [
      'an empty box that paints, but not the surface under other content',
      '<div style="position: relative; height: 90px"><div style="position: absolute; inset: 0; background: #eee"></div><div style="position: absolute; width: 50px; height: 10px; background: #ccc"></div></div>',
      [[undefined, 50, 10]],
    ],
    [
      'blank cards, but not the one that a dot stands on',
      '<div style="display: flex; gap: 10px; position: relative"><div class="blank"></div><div class="blank" style="width: 110px"></div><div class="blank" style="width: 120px"></div><i style="position: absolute; left: 190px; top: 20px; width: 9px; height: 9px; background: red"></i></div>',
      [
        [undefined, 100, 50],
        [undefined, 9, 9],
        [undefined, 120, 50],
      ],
    ],
    [
      'not the surface under a text that begins a pixel beside it',
      '<div style="position: relative; height: 90px"><div class="blank" style="position: absolute; left: 10px"></div><p style="position: absolute; left: 9px; margin: 0; width: 60px">Text</p></div>',
      [[undefined, 60, 20]],
    ],
    [
      'not the surface under a text when a panel lies over both, but the panel',
      '<div class="blank" style="position: absolute"></div><p style="position: relative; margin: 0; width: 60px">Text</p><div style="position: absolute; inset: 0 50% 0 0; background: #fff"></div>',
      [
        [undefined, 60, 20],
        [undefined, 400, 600],
      ],
    ],
    [
      'words beside a block as far as the element around both lets them show',
      `<div style="width: 60px; overflow: hidden; white-space: nowrap"><b data-testid="b" style="display: block">B</b>${LONG}</div>`,
      [
        ['[b]', 60, 20],
        [undefined, 60, LINE],
      ],
    ],
    [
      'a blank panel that lies over other content',
      '<div style="position: relative; height: 90px"><p style="margin: 0; width: 60px">Text</p><div class="blank" style="position: absolute; top: 0"></div></div>',
      [
        [undefined, 60, 20],
        [undefined, 100, 50],
      ],
    ],
    [
      'a blank box where a scroller beside it hides a text with an entry and one without',
      '<div style="height: 40px; overflow: auto"><div style="height: 50px"></div><p data-testid="p" style="margin: 0; width: 60px">Text</p><div data-testid="card"><p style="margin: 0; width: 50px">Text</p></div></div><div class="blank" style="height: 80px"></div>',
      [
        ['[p]', 60, 20],
        ['card', 50, 20],
        [undefined, 100, 80],
      ],
    ],
    [
      'a blank box of which a scroller hides the part that a text stands under',
      '<div style="height: 40px; overflow: auto"><div data-testid="card"><div class="blank" style="height: 80px"></div></div></div><p style="margin: 0; width: 60px">Text</p>',
      [
        [undefined, 60, 20],
        ['card', 100, 40],
      ],
    ],
    [
      'not the surface under a text when a scroller hides both',
      '<div style="position: relative; height: 40px; overflow: auto"><div style="height: 50px"></div><div data-testid="card"><div class="blank" style="position: absolute"></div><p style="position: relative; margin: 0; width: 60px">Text</p></div></div>',
      [['card', 60, 20]],
    ],
    [
      'not the surface under a scroller that shows a part of a text',
      '<div style="position: relative; height: 40px"><div style="position: absolute; inset: 0; background: #eee"></div><div style="position: relative; height: 40px; overflow: auto"><p data-testid="p" style="margin: 0; width: 60px; height: 80px">Text</p></div></div>',
      [['[p]', 60, 40]],
    ],
    [
      'what an open shadow root shows',
      '<x-card data-testid="card"><template shadowrootmode="open"><p style="margin: 0; width: 60px">Text</p></template></x-card>',
      [['card', 60, 20]],
    ],
    [
      'only what an ancestor lets show',
      '<div style="width: 100px; overflow: hidden"><div style="width: 300px; height: 20px; background: red"></div></div>',
      [[undefined, 100, 20]],
    ],
    [
      'all of a box placed outside of a parent that cuts off what overflows it',
      '<div style="width: 100px; overflow: hidden"><div style="width: 300px; height: 20px; background: red"></div><div style="position: absolute; top: 60px; width: 300px; height: 20px; background: red"></div></div>',
      [
        [undefined, 100, 20],
        [undefined, 300, 20],
      ],
    ],
    [
      'what an inner scroller shows now',
      '<div style="height: 50px; overflow: auto; width: 100px"><div style="height: 300px; background: red"></div></div>',
      [[undefined, 100, 50]],
    ],
    [
      'content below the first screen of a page that scrolls inside a fixed shell',
      '<div style="height: 100vh; overflow: hidden"><div style="height: 100%; overflow: auto"><div style="height: 2000px"></div><div data-testid="card"><p style="margin: 0; width: 60px">Text</p></div></div></div>',
      [['card', 60, 20]],
    ],
    [
      'an image with a badge on it, but not one that fills the window behind other content',
      '<canvas style="position: fixed; inset: 0; width: 100vw; height: 100vh"></canvas><div style="position: relative; width: 700px; height: 500px"><canvas style="display: block; width: 700px; height: 500px"></canvas><b style="position: absolute; top: 0; right: 0; width: 20px">1</b></div>',
      [
        [undefined, 700, 500],
        [undefined, 20, 20],
      ],
    ],
    [
      'an image that fills the window when nothing stands on it',
      '<canvas style="position: fixed; inset: 0; width: 100vw; height: 100vh"></canvas>',
      [[undefined, 800, 600]],
    ],
    [
      'a control and a heading as a whole, wherever in them their text stands',
      '<button style="display: block; width: 200px; height: 40px"><svg width="12" height="12"></svg><span>Save</span></button><h2 style="margin: 0; width: 300px; font: inherit"><span>Title</span></h2><div role="button" style="width: 90px"><b>More</b></div>',
      [
        [undefined, 200, 40],
        [undefined, 300, 20],
        [undefined, 90, 20],
      ],
    ],
    [
      'a button with an icon as a whole when it paints a box, else its icon',
      `<button class="tool">${ICON}</button><button class="tool bare">${ICON}</button><button class="tool bare">${ICON}<b class="sr-only">Edit</b></button>`,
      [
        [undefined, 40, 30],
        [undefined, 12, 12],
        [undefined, 12, 12],
      ],
    ],
    [
      'nothing of a link over a card whose text is for a screen reader',
      '<div style="position: relative; height: 90px"><p style="margin: 0; width: 60px">Text</p><a href="#x" style="position: absolute; inset: 0"><span class="sr-only">Open</span></a></div>',
      [[undefined, 60, 20]],
    ],
    [
      'nothing that does not show',
      '<p style="visibility: hidden">a</p><p style="opacity: 0">b</p><p style="display: none">c</p><p class="sr-only">d</p><div style="content-visibility: hidden; height: 20px">e<p>f</p></div>',
      [],
    ],
    [
      'the summary of a closed `<details>`, not what it holds',
      '<details style="width: 100px"><summary>More</summary>bare text<p>Text</p></details>',
      [[undefined, 100, 20]],
    ],
  ])('%s', async (_name, html, expected) => {
    expect(boxesOf(await read(html))).toEqual(expected);
  });

  // `{a}` marks an element that may have an entry.
  it.each<[string, string, number[][]]>([
    [
      'a text with a link and a bold word in its line, as one',
      '<ul {a} style="margin: 0; padding: 0"><li {b} style="display: block"><a {c} href="#x">Report</a> was <b {d}>changed</b></li></ul>',
      [[800, 20]],
    ],
    [
      'a text with two parts of an inline box in its line, as one',
      '<p {a} style="margin: 0">By <span {b} style="display: inline-flex"><b {c}>A</b><b {d}>B</b></span> today</p>',
      [[800, 20]],
    ],
    [
      'a label around a checkbox, as one',
      '<label {a} style="display: block; height: 20px"><input {b} type="checkbox"> Agree</label>',
      [[800, 20]],
    ],
    [
      'a heading with its text in a span, as one',
      '<h2 {a} style="margin: 0; font: inherit"><span {b}>Title</span></h2>',
      [[800, 20]],
    ],
    [
      'a heading with an icon beside its text, as one',
      `<h2 {a} style="display: flex; margin: 0; font: inherit">${ICON}<span {b}>Title</span></h2>`,
      [[800, 20]],
    ],
    [
      'a link around a card, as one',
      '<a {a} href="#x" style="display: block; width: 300px; padding: 10px"><p {b} style="margin: 0">Title</p><p {c} style="margin: 0">Text</p></a>',
      [[300, 60]],
    ],
    [
      'a heading that is a link, by the link',
      '<h2 {a} style="margin: 0; font: inherit"><a {b} href="#x" style="display: inline-block; width: 90px">Title</a></h2>',
      [[90, 20]],
    ],
    [
      'a card to click with a button in it, by what it holds',
      '<div {a} role="button"><p {b} style="margin: 0">Text</p><button {c} class="tool" style="display: inline-block">Go</button></div>',
      [
        [800, 20],
        [40, 30],
      ],
    ],
    [
      'a heading and a button at the ends of a row, each by itself',
      '<h2 {a} class="row" style="margin: 0; font: inherit; justify-content: space-between"><span {b} style="width: 60px">Title</span><button {c} class="tool">Go</button></h2>',
      [
        [60, 20],
        [40, 30],
      ],
    ],
    [
      'a heading with its text in an inline block, as one',
      '<h2 {a} style="margin: 0"><span {b} style="display: inline-block">Word</span></h2>',
      [[800, LINE]],
    ],
    [
      'a heading that shows only an icon, by the icon',
      '<h2 {a} style="margin: 0"><i {b} style="display: inline-block; width: 12px; height: 12px; background: #333"></i></h2>',
      [[12, 12]],
    ],
    [
      'a text with a hidden block in it, as one',
      '<div {a} style="height: 40px">Word<p {b} style="margin: 0; visibility: hidden">Text</p></div>',
      [[800, 40]],
    ],
    [
      'a text that shows in a hidden one, by itself',
      '<p {a} style="margin: 0; visibility: hidden">Word <b {b} style="display: inline-block; width: 50px; visibility: visible">Text</b></p>',
      [[50, 20]],
    ],
    [
      'words in an element without a box, beside a block',
      '<div {a}><span {b} style="display: contents">Word</span><p {c} style="margin: 0">Text</p></div>',
      [
        [WORD, LINE],
        [800, 20],
      ],
    ],
    [
      'a caption of two paragraphs, each by itself',
      '<figcaption {a}><p {b} style="margin: 0; width: 90px">One</p><p {c} style="margin: 0; width: 80px">Two</p></figcaption>',
      [
        [90, 20],
        [80, 20],
      ],
    ],
    [
      'words beside a block, line by line',
      '<div {a} style="width: 60px">Word<br>Word<p {b} style="margin: 0">Text</p></div>',
      [
        [WORD, LINE],
        [WORD, LINE],
        [60, 20],
      ],
    ],
    [
      'words beside a badge in a flex row, each by itself',
      '<div {a} class="row">Word<b {b} style="width: 30px">3</b></div>',
      [
        [WORD, LINE],
        [30, 20],
      ],
    ],
    [
      'words above a field in one label, each by itself',
      '<label {a} style="display: block">Word<input {b} style="display: block; width: 90px; height: 30px"></label>',
      [
        [WORD, LINE],
        [90, 30],
      ],
    ],
    [
      'an item and the menu that hangs from it, each by itself',
      '<div {a} style="position: relative; width: 90px">Word<div {b} style="position: absolute; top: 20px; width: 200px"><p {c} style="margin: 0">Open</p></div></div>',
      [
        [WORD, LINE],
        [200, 20],
      ],
    ],
    [
      'inline texts without words of the element around them, each by itself',
      '<div {a}><span {b} style="display: inline-block; width: 50px">A</span> <span {c} style="display: inline-block; width: 40px">B</span></div>',
      [
        [50, 20],
        [40, 20],
      ],
    ],
    [
      'a link, and the picture that is higher than its line',
      `<div><a {a} href="#x"><b><svg {b} width="100" height="50"></svg></b>Word</a></div>`,
      [
        [expect.closeTo(140, -2), LINE],
        [100, 50],
      ],
    ],
    [
      'a link, and the hint that stands beside it',
      '<a {a} href="#x" style="display: block; position: relative; width: 90px">Word<b {b} style="position: absolute; left: 300px; width: 60px">Hint</b></a>',
      [
        [90, 20],
        [60, 20],
      ],
    ],
    [
      'a link, and the map that hangs from it, which nobody can read',
      '<a {a} href="#x" style="display: block; position: relative; width: 90px">Word<x-map {b} style="position: absolute; width: 100px; height: 50px"><template shadowrootmode="closed"><p>Text</p></template></x-map></a>',
      [
        [90, 20],
        [100, 50],
      ],
    ],
    [
      'a link with a hint that is hidden now, as one',
      '<a {a} href="#x" style="display: block; position: relative; width: 90px">Word<i style="opacity: 0"><b {b} style="position: absolute; left: 300px; width: 60px">Hint</b></i></a>',
      [[90, 20]],
    ],
    [
      'a text, and the picture that hangs out of it',
      '<p {a} style="margin: 0"><i {b} class="blank" style="float: left"></i>Word</p>',
      [
        [800, 20],
        [100, 50],
      ],
    ],
    [
      'a text with a picture of which only a part in the line shows, as one',
      '<p {a} style="margin: 0; overflow: hidden; height: 20px"><i {b} class="blank" style="float: left"></i>Word</p>',
      [[800, 20]],
    ],
    [
      'a text with higher letters in it, as one',
      '<p {a} style="margin: 0"><b {b} style="font-size: 40px; line-height: 0">Word</b></p>',
      [[800, 20]],
    ],
    [
      'a card that paints a box around a text that is hidden, as a blank box',
      '<div {a} class="blank"><p {b} style="visibility: hidden">Text</p></div>',
      [[100, 50]],
    ],
    [
      'the text on a blank box, not the box',
      '<div {a} style="position: relative; height: 90px"><div {b} class="blank" style="position: absolute"></div><p {c} style="position: relative; margin: 0; width: 60px">Text</p></div>',
      [[60, 20]],
    ],
    [
      'the same when the blank box is a custom element',
      '<div {a} style="position: relative; height: 90px"><x-back {b} class="blank" style="display: block; position: absolute"></x-back><p {c} style="position: relative; margin: 0; width: 60px">Text</p></div>',
      [[60, 20]],
    ],
    [
      'an image that fills the window with a text in it, as one',
      '<svg {a} style="position: fixed; inset: 0; width: 100vw; height: 100vh"><text {b} y="20">Text</text></svg>',
      [[800, 600]],
    ],
    [
      'the text on an image that fills the window, not the image',
      '<canvas {a} style="position: fixed; inset: 0; width: 100vw; height: 100vh"></canvas><p {b} style="position: relative; margin: 0; width: 60px">Text</p>',
      [[60, 20]],
    ],
    [
      'the words in a box that fills the window, not the box',
      '<div {a} style="display: grid; place-items: center; height: 100vh">Word</div>',
      [[WORD, LINE]],
    ],
    [
      'the words in a box as large as the main pane of a page, not the box',
      '<div {a} style="width: 500px; height: 400px; background: #eee">Word</div>',
      [[WORD, LINE]],
    ],
    [
      'the words in a small main landmark, not the pane',
      '<div {a} role="main" style="background: #eee">Word</div>',
      [[WORD, LINE]],
    ],
    [
      'nothing of a blank box as large as the main pane, nor of a blank `<main>`',
      '<div {a} style="width: 500px; height: 400px; background: #eee"></div><main {b} class="blank"></main>',
      [],
    ],
    [
      'a text longer than the window in a small scroller, whole',
      '<div style="height: 50px; overflow: auto"><p {a} style="margin: 0; height: 700px">Text</p></div>',
      [[800, 700]],
    ],
    [
      'an element with a closed shadow root, as one',
      '<x-map {a} style="display: block; width: 90px; height: 40px"><template shadowrootmode="closed"><p>Text</p></template></x-map>',
      [[90, 40]],
    ],
  ])('counts alike whatever has an entry: %s', async (_name, html, expected) => {
    const names = Array.from(html.matchAll(/\{(\w)\}/g), ([, name]) => name);
    for (const entries of [[], ...names.map((name) => [name]), names]) {
      const { paintBoxes } = await read(
        html.replace(/\{(\w)\}/g, (_, name) =>
          entries.includes(name) ? `data-testid="${name}"` : ''
        )
      );
      const sizes = paintBoxes?.map(({ rect }) => [rect.width, rect.height]);
      expect({ entries, sizes }).toEqual({ entries, sizes: expected });
    }
  });

  it.each([
    ['an empty custom element as large as the page', '<app-root></app-root>'],
    ['the same with a margin', '<app-root style="margin: 20px"></app-root>'],
    [
      'a blank box as large as the page that says it is no editor',
      '<div contenteditable="false" style="height: 500px; background: #eee"></div>',
    ],
    [
      'empty cells of a table between lines',
      '<table style="width: 100%; height: 300px; border-collapse: collapse"><tr><td data-testid="a" style="border: 1px solid">&nbsp;</td><td style="border: 1px solid"></td></tr></table>',
    ],
  ])('nothing counts: %s', async (_name, html) => {
    const { paintBoxes } = await read(
      `<style>app-root { display: block; height: 100vh }</style>${html}`
    );
    expect(paintBoxes).toEqual([]);
  });

  it.each([
    ['an editor', '<div contenteditable style="height: 500px; background: #fff"></div>'],
    [
      'the same by its role',
      '<div role="textbox" style="height: 500px; background: #fff"><br></div>',
    ],
  ])('%s counts, also as large as the main pane and empty', async (_name, html) => {
    expect(boxesOf(await read(html))).toEqual([[undefined, 800, 500]]);
  });

  it.each([
    ['a colour, as in a heat map', 'background: #06c'],
    ['a font icon', 'border: 1px solid'],
  ])('an empty cell counts with %s', async (name, css) => {
    const data = await read(
      `<style>td { ${css} } ${name.includes('icon') ? "td::before { content: '*' }" : ''}</style>` +
        '<table><tr><td style="box-sizing: border-box; padding: 0; width: 90px; height: 30px"></td></tr></table>'
    );
    expect(boxesOf(data)).toEqual([[undefined, 90, 30]]);
  });

  it('a registered control says what it holds when some of it has an entry', async () => {
    const card = (tag: string, id: string, text: string): string =>
      `<${tag} href="#x" ${id && `data-testid="${id}"`} style="display: block; position: relative; width: 300px; height: 200px">${text}</${tag}>`;
    const TEXT = '<p style="margin: 0; width: 60px; height: 20px">Price</p>';
    const IMAGE =
      '<canvas style="position: absolute; left: 90px; width: 50px; height: 40px"></canvas>';
    const GROUND =
      '<i class="blank" style="position: absolute; inset: 0; width: auto; height: auto"></i>';
    const TITLE = '<h3 data-testid="t" style="margin: 0; width: 90px; height: 20px">Title</h3>';
    const { paintBoxes } = await read(
      card(
        'a',
        'a',
        GROUND + TITLE + TEXT + IMAGE + '<i class="blank" style="display: block"></i>'
      ) +
        card('a', 'b', TEXT + TEXT) +
        card('p', 'c', 'Text <b data-testid="d">bold</b>') +
        card('a', '', '<b data-testid="u">Title</b>')
    );
    expect(paintBoxes?.map(({ elementId }) => elementId)).toEqual(['a', 'b', 'c', undefined]);
    expect(paintBoxes?.map(({ holds }) => holds?.length)).toEqual([
      4,
      undefined,
      undefined,
      undefined,
    ]);
    expect(paintBoxes?.[0].holds).toMatchObject([
      { elementId: 't', parentId: 'a', rect: { width: 90, height: 20 } },
      { parentId: 'a', rect: { width: 60, height: 20 } },
      { parentId: 'a', rect: { width: 50, height: 40 } },
      { parentId: 'a' },
    ]);
  });

  it('what stands out of a registered card is said once', async () => {
    const BADGES = [
      '<i class="blank" style="position: absolute; left: 290px"></i>',
      '<b data-testid="b" style="position: absolute; left: 290px; top: 90px; width: 60px">New</b>',
    ];
    const { paintBoxes } = await read(
      `<a href="#x" data-testid="a" style="display: block; position: relative; width: 300px; height: 200px"><h3 data-testid="t" style="margin: 0">Title</h3>${BADGES.join('')}</a>`
    );
    const all = paintBoxes?.flatMap((box) => [box, ...(box.holds ?? [])]);
    expect(all?.map(({ elementId }) => elementId)).toEqual(['a', 't', 'b', undefined]);
    expect(all?.slice(1).map(({ parentId }) => parentId)).toEqual(['a', 'a', 'a']);
  });

  const PANE = 'width: 600px; height: 500px; background: #333';

  it.each<[string, number, string]>([
    ['a log', 1, `<pre style="${PANE}">Line</pre>`],
    ['a button', 1, `<button style="${PANE}">Go</button>`],
    ['a blank box', 1, `<div style="${PANE}"></div>`],
    ['an app that did not start', 1, '<app-main style="display: block; height: 600px"></app-main>'],
    [
      'a map nobody can read, which may be an app that did not start',
      1,
      '<x-map style="display: block; height: 500px"><template shadowrootmode="closed"><p>Text</p></template></x-map>',
    ],
    ['a log below the window', 0, `<pre style="${PANE}; margin-top: 900px">Line</pre>`],
    ['a main landmark of one line', 0, '<main>Word</main>'],
    [
      'a ground with the text beside it in the page',
      0,
      `<div style="${PANE}; position: absolute"></div><p style="position: relative; width: 60px">Text</p>`,
    ],
    ['a smaller log', 0, `<pre style="${PANE}; height: 300px">Line</pre>`],
    [
      'a pane that is scrolled away',
      0,
      '<div style="height: 90px; overflow: auto"><p style="height: 200px">Text</p><main style="height: 500px; background: #eee"></main></div>',
    ],
    ['a pane with a text in it', 0, `<div style="${PANE}"><p>Text</p></div>`],
    ['a field', 0, `<textarea style="${PANE}"></textarea>`],
    ['a log nobody sees', 0, `<pre style="${PANE}; visibility: hidden">Line</pre>`],
    [
      'a log under a sheet',
      0,
      `<pre style="${PANE}">Line</pre><div style="position: fixed; inset: 0; background: #fff"><p>Text</p></div>`,
    ],
    [
      'a canvas that fills the window',
      0,
      '<canvas style="position: fixed; inset: 0; width: 100vw; height: 100vh"></canvas><p style="position: relative">Text</p>',
    ],
  ])(
    'things as large as the main pane that count by what they hold: %s, %i',
    async (_name, expected, html) => {
      expect((await read(html)).panes).toBe(expected);
    }
  );

  it('an image that fills the window beside a scroll bar is the surface under a text', async () => {
    const withoutBars = page;
    const showsBars = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
    try {
      page = await showsBars.newPage({ viewport: { width: 800, height: 600 } });
      // The window scrolls the page, and then the body does.
      for (const css of ['', 'html, body { height: 100%; overflow: auto }']) {
        const data = await read(
          `<style>::-webkit-scrollbar { width: 15px } ${css}</style><div style="display: grid"><canvas style="grid-area: 1 / 1; width: 100%; height: 1500px"></canvas><p style="grid-area: 1 / 1; margin: 0; width: 60px; height: 20px">Text</p></div>`
        );
        expect(await page.evaluate(() => document.querySelector('canvas')?.clientWidth)).toBe(785);
        expect(boxesOf(data)).toEqual([[undefined, 60, 20]]);
      }
    } finally {
      page = withoutBars;
      await showsBars.close();
    }
  });

  it('a box has the id of its element, and of the registered one around it', async () => {
    const { paintBoxes } = await read(
      '<div data-testid="card">Word<p data-testid="p">Text</p><div data-testid="b" class="blank"></div><div class="blank"></div><p data-testid="q"><i class="blank" style="float: left"></i>Text</p></div>'
    );
    expect(paintBoxes?.map(({ elementId, parentId }) => [elementId, parentId])).toEqual([
      [undefined, 'card'],
      ['p', 'card'],
      ['q', 'card'],
      ['b', 'card'],
      [undefined, 'card'],
      [undefined, 'q'],
    ]);
  });

  it('a scroller shows a part of what is in it, with or without an entry', async () => {
    const block = (height: number, id = '') =>
      `<p ${id && `data-testid="${id}"`} style="margin: 0; height: ${height}px">Text</p>`;
    const { paintBoxes } = await read(
      `<div style="height: 50px; width: 90px; overflow: auto">${block(30, 'a')}${block(30, 'b')}${block(30)}<div data-testid="card">${block(30)}</div>${block(30, 'c')}</div><div class="cut" style="width: 60px"><p data-testid="d" style="margin: 0; width: 200px">Text</p></div>`
    );
    // The first 50 px show.
    const all = { width: 90, height: 30 };
    const part = { x: 0, y: 30, width: 90, height: 20 };
    const cut = { x: 0, y: 50, width: 60, height: 20 };
    expect(paintBoxes).toMatchObject([
      { elementId: 'a', rect: all },
      { elementId: 'b', rect: all, inView: part },
      { rect: all, inView: null },
      { parentId: 'card', rect: all, inView: null },
      { elementId: 'c', rect: all, inView: null },
      { elementId: 'd', rect: cut },
    ]);
    expect(paintBoxes?.filter((box) => 'inView' in box)).toHaveLength(4);
    // A request that names elements gets the same about them.
    const inView = await page.evaluate(() => window.UBRowSpace.inView(['a', 'b', 'c', 'd']));
    expect(inView).toEqual([
      ['b', part],
      ['c', null],
      ['d', cut],
    ]);
  });

  it('a registered element that paints nothing is no content', async () => {
    const { paintBoxes } = await read(
      '<div style="position: relative; height: 90px; background: #eee"><a data-testid="open" href="#x" aria-label="Open" style="position: absolute; inset: 0 9px"><b class="sr-only">Open</b></a></div><div data-testid="menu"><p style="visibility: hidden">Edit</p></div><p data-testid="p" style="height: 20px">Text</p>'
    );
    expect(boxesOf({ paintBoxes })).toEqual([
      ['[p]', 800, 20],
      [undefined, 800, 90],
    ]);
    expect(await page.evaluate(() => window.UBRowSpace.inView(['open', 'menu', 'p']))).toEqual([
      ['open', null],
      ['menu', null],
    ]);
  });

  it('says where content is, never what it says', async () => {
    const { rowLines, paintBoxes } = await read(
      `<div class="row">${A}<span>between</span>${B}</div>`
    );
    expect([rowLines?.length, paintBoxes?.length]).toEqual([1, 3]);
    expect(JSON.stringify([rowLines, paintBoxes])).not.toMatch(/Alpha|between|Beta/);
  });

  it('is not read for a request that names elements', async () => {
    const html = `<div class="row">${A}<span>between</span>${B}</div>`;
    expect(boxesOf(await read(html))).toHaveLength(3);
    expect(boxesOf(await read(html, ['a', 'b']))).toBeUndefined();
  });
});

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('how much of a text is painted over', () => {
  const TEXTS = '<p data-testid="p" style="width: 60px">With an entry</p><p>Without</p>';
  const over = (tag: string, style: string): string =>
    `<${tag} href="#x" aria-label="Open" style="position: absolute; inset: 0; ${style}"></${tag}>`;
  const OPEN = `<script>document.querySelector('dialog').showModal()</script>`;
  const inShadow = (html: string): string =>
    `<x-page><template shadowrootmode="open">${html}</template></x-page>`;
  const side = (left: number): string =>
    `<div style="position: absolute; left: ${left}px; top: 0; width: 100px; height: 100px; background: #fff"></div>`;

  // What is expected of each text or box, and last of what lies over them when it counts too.
  it.each<[string, string, number[]]>([
    ['a link stretched over them', TEXTS + over('a', ''), [0, 0]],
    ['a panel with a background', TEXTS + over('div', 'background: #fff'), [100, 100]],
    ['the same before it fades in', TEXTS + over('div', 'background: #fff; opacity: 0'), [0, 0]],
    [
      'a panel with a background under a link stretched over it',
      TEXTS + over('div', 'background: #fff') + over('a', ''),
      [100, 100],
    ],
    [
      'the field they stand on, which a click reaches through them',
      `<div style="position: relative; z-index: 1; pointer-events: none">${TEXTS}</div><div style="position: fixed; inset: 0; background: #eee"></div>`,
      [0, 0],
    ],
    [
      'the ground of a dialog, on a page that takes no clicks',
      `<div style="pointer-events: none">${TEXTS}</div>${over('div', 'background: rgb(0 0 0 / 50%)')}`,
      [100, 100],
    ],
    [
      'the backdrop of a dialog without a ground of its own',
      `${TEXTS}<dialog style="height: 500px; border: 0; background: none"><p>Sure?</p></dialog>${OPEN}`,
      [100, 100, 0],
    ],
    [
      'a clear backdrop, which a click reaches as the dialog',
      `<style>::backdrop { background: none }</style>${TEXTS}<dialog>Sure?</dialog>${OPEN}`,
      [0, 0, 0],
    ],
    [
      'a clear part of a button that stretches it over them',
      `<style>a::after { content: ''; position: absolute; inset: 0 }</style>${TEXTS}<a href="#x" style="background: #06c">Open</a>`,
      [0, 0, 0],
    ],
    [
      'the same of a link of two lines, beside its second line',
      `<style>a::after { content: ''; position: absolute; inset: 0 }</style><p data-testid="p" style="position: absolute; left: 90px; top: 20px; margin: 0; width: 60px">Text</p><a href="#x" style="background: #06c"><i class="tool" style="display: inline-block; width: 190px; height: 9px"></i><br>x</a>`,
      [0, 0],
    ],
    ...['before', 'after'].map((part): [string, string, number[]] => [
      `a tinted ::${part} that stretches an empty element over them`,
      `<style>i::${part} { content: ''; position: absolute; inset: 0; background: rgb(0 0 0 / 50%) }</style>${TEXTS}<i></i>`,
      [100, 100],
    ]),
    [
      'a link stretched over them, with a dot of its own',
      `<style>a::before { content: ''; display: block; width: 4px; height: 4px; background: red }</style>${TEXTS}${over('a', '')}`,
      [0, 0],
    ],
    ...[
      ['in its line', 'display: inline-block'],
      ['in a corner', 'position: absolute; right: 0; bottom: 0'],
      [
        'that a pointer would stretch',
        'position: absolute; inset: 0; width: auto; height: auto; transform: scaleX(0)',
      ],
      ['that fades in', 'position: absolute; inset: 0; width: auto; height: auto; opacity: 0'],
    ].map(([name, css]): [string, string, number[]] => [
      `a link that a clear part stretches over them, with a filled part ${name}`,
      `<style>a::before { content: ''; width: 9px; height: 9px; background: red; ${css} } a::after { content: ''; position: absolute; inset: 0 }</style>${TEXTS}<a href="#x">Open</a>`,
      [0, 0, 0],
    ]),
    ...[
      'position: absolute; inset: 0',
      'position: fixed; inset: 0',
      'display: block; height: 100%',
    ].map((css): [string, string, number[]] => [
      `an overlay that a part of it tints: ${css}`,
      `<style>section::before { content: ''; background: rgb(0 0 0 / 50%); ${css} }</style>${TEXTS}${over('section', '')}`,
      [100, 100],
    ]),
    [
      'a tinted part on one side, moved by its margin, its border and a transform',
      `<style>section::after { content: ''; position: absolute; right: auto; left: -55px; top: 0; margin-left: 10px; border: 5px solid; width: 40px; height: 40px; transform: translateX(100px); background: #fff }</style><div data-testid="a" class="blank"></div>${over('section', '')}`,
      [33],
    ],
    [
      'a part that is fixed, in a page that is scrolled',
      `<style>body { height: 3000px } i::before { content: ''; position: fixed; left: 0; top: 0; width: 100px; height: 30px; background: #fff }</style><div data-testid="a" class="blank" style="position: absolute; top: 400px"></div><i style="position: absolute; left: 300px; top: 500px"></i><script>scrollTo(0, 400)</script>`,
      [67],
    ],
    [
      'a part that stands in a scroller with a border',
      `<style>i::before { content: ''; position: absolute; left: 0; top: 300px; width: 40px; height: 10px; background: #fff }</style><div data-testid="a" class="blank"></div><div id="s" style="position: absolute; left: 0; top: 0; width: 120px; height: 80px; border: 20px solid transparent; overflow: auto"><p style="height: 500px"></p><i></i></div><script>document.getElementById('s').scrollTop = 300</script>`,
      [11],
    ],
    ...[
      [
        'whose width holds its padding',
        'width: 60px; padding-left: 40px; box-sizing: border-box',
        67,
      ],
      ['that is drawn smaller', 'width: 100px; transform: scaleX(0.6)', 33],
      ['that is not rendered', 'width: 100px; height: 50px; display: none', 0],
      ['that waits for a pointer', 'width: 100px; visibility: hidden', 0],
      ['with a padding beside its width', 'width: 20px; padding-left: 40px', 67],
      ['that is moved away', 'width: 100px; translate: 100% 0', 0],
      ['that is moved by its width', 'width: 50px; translate: 100%', 67],
      ['that is drawn smaller both ways', 'width: 100px; height: 50px; scale: 0.6', 11],
      ['that is centred', 'width: 100px; left: 50px; translate: -50%', 100],
      ['that is moved down', 'width: 100px; top: -40px; height: 50px; translate: 0 40px', 100],
      ['that is drawn narrower', 'width: 100px; scale: 0.6 1', 33],
      ['that is drawn with no height', 'width: 100px; scale: 1 0', 0],
      ['that is cut off', 'width: 100px; clip-path: inset(50%)', 0],
    ].map(([name, css, expected]): [string, string, number[]] => [
      `a part ${name}`,
      `<style>section::after { content: ''; position: absolute; left: 0; top: 0; height: 100%; background: #fff; ${css} }</style><div data-testid="a" class="blank"></div>${over('section', '')}`,
      [Number(expected)],
    ]),
    ...['transform: scale(2)', 'zoom: 2'].map((css): [string, string, number[]] => [
      `a part in an element with ${css}`,
      `<style>section::after { content: ''; position: absolute; left: 20px; top: 0; width: 30px; height: 28px; background: #fff }</style><div data-testid="a" class="blank"></div>${over('section', `${css}; transform-origin: 0 0`)}`,
      [67],
    ]),
    [
      'a part with a fill, but without content, which makes none',
      `<style>section::after { position: absolute; left: 0; top: 0; width: 100px; height: 100px; background: #fff }</style>${TEXTS}${over('section', '')}`,
      [0, 0],
    ],
    [
      'a part of an element in a page that is scrolled',
      `<style>body { height: 3000px } i::before { content: ''; position: absolute; top: 500px; left: 0; width: 100%; height: 200px; background: #fff }</style><p data-testid="p" style="position: absolute; top: 550px; margin: 0; width: 60px">Text</p><i></i><script>scrollTo(0, 400)</script>`,
      [100],
    ],
    [
      'a backdrop that fades in',
      `<style>::backdrop { opacity: 0 }</style>${TEXTS}<dialog>Sure?</dialog>${OPEN}`,
      [0, 0, 0],
    ],
    [
      'a ground that only blurs what is under it',
      TEXTS + over('div', 'backdrop-filter: blur(4px)'),
      [100, 100],
    ],
    ['nothing, in a shadow tree', inShadow(TEXTS), [0, 0]],
    [
      'a panel in the same shadow tree',
      inShadow(TEXTS + over('div', 'background: #fff')),
      [100, 100],
    ],
    ['a panel over the shadow tree', inShadow(TEXTS) + over('div', 'background: #fff'), [100, 100]],
    [
      'a panel in another shadow tree',
      TEXTS + inShadow(over('div', 'background: #fff')),
      [100, 100],
    ],
    ['a link in another shadow tree', TEXTS + inShadow(over('a', '')), [0, 0]],
    [
      'the same on a field that all of them stand on',
      `<div style="position: relative; height: 200px; background: #eee">${TEXTS}${inShadow(over('a', ''))}</div>`,
      [0, 0],
    ],
    ['a canvas', TEXTS + over('canvas', 'width: 100%; height: 100%'), [100, 100, 0]],
    [
      'a panel on one side of a box, not by what the box holds',
      `<div data-testid="a" style="width: 100px"><div class="blank"></div></div>${side(80)}`,
      [33, 33, 0],
    ],
    [
      'the same on a round box, not by what shows at its corners',
      `<div style="background: #ddd"><div data-testid="a" class="blank" style="border-radius: 50%"></div></div>${side(80)}`,
      [33, 0],
    ],
    [
      'the same on a box that is cut off, of what is left of it',
      `<div style="width: 60px; overflow: hidden"><div data-testid="a" class="blank"></div></div>${side(45)}`,
      [33, 0],
    ],
    [
      'a panel in the corner, of what the window shows of a larger box',
      '<p data-testid="p" style="position: absolute; left: -400px; top: -300px; width: 1600px; height: 1200px">Text</p><div style="position: absolute; left: 380px; top: 280px; width: 420px; height: 320px; background: #fff"></div>',
      [44, 44, 0],
    ],
    [
      'a bar at the bottom of a scroller, of what the scroller shows',
      '<div style="height: 100px; overflow: auto"><p data-testid="p" style="margin: 0; height: 1200px">Text</p><div style="position: sticky; bottom: 0; height: 40px; background: #fff"></div></div>',
      [33, 0],
    ],
  ])('%s', async (_name, html, expected) => {
    await read(html);
    expect(await page.evaluate(() => window.UBRowSpace.covered())).toEqual(expected);
  });

  // No click reaches the word or a box around it, so the browser does not say what is above it.
  const word = (style = ''): string =>
    `<p data-testid="p" style="margin: 0; pointer-events: none; ${style}">Word</p>`;
  const field = (style = ''): string =>
    `<div class="blank" style="grid-area: 1 / 1; ${style}"></div>`;
  const around = (style: string, html: string): string =>
    `<div style="grid-area: 1 / 1; pointer-events: none; ${style}">${html}</div>`;

  const coverOf = async (html: string): Promise<number> => {
    await read(`<div style="display: grid; position: relative; width: 60px">${html}</div>`);
    return (await page.evaluate(() => window.UBRowSpace.covered()))[0];
  };

  it.each<[string, number, string]>([
    ['a field placed before it', 100, field('position: relative') + around('', word())],
    [
      'a field placed after it',
      100,
      around('position: relative', word()) + field('position: relative'),
    ],
    ['a field in the flow after it', 0, around('position: relative', word()) + field()],
    [
      'a field in the flow after it, when a box around it is a layer, but not placed',
      0,
      around('opacity: 0.9', word()) + field(),
    ],
    ['a field on a level below', 0, around('', word()) + field('z-index: -1')],
    [
      'a field, when a box around it has a higher level',
      0,
      around('position: relative; z-index: 1', word()) + field('position: relative'),
    ],
    [
      'a field, when it has a higher level, and the box around it none',
      0,
      around('position: relative', word('position: relative; z-index: 1')) +
        field('position: relative'),
    ],
    [
      'a field, when it has a level without being placed',
      100,
      around('', word('z-index: 1')) + field('position: relative'),
    ],
    [
      'a field, when it has a level as an item of the grid',
      0,
      word('grid-area: 1 / 1; z-index: 1') + field('position: relative'),
    ],
    [
      'a field, when a box around it has a higher level, and a box around that a lower one',
      100,
      around(
        'position: relative; z-index: 1',
        `<div style="position: relative; z-index: 9">${word()}</div>`
      ) + field('z-index: 2'),
    ],
    [
      'a dialog in the top layer, whatever its level',
      100,
      `${around('position: relative; z-index: 9', word())}<dialog style="inset: 0; margin: 0; width: 500px; height: 300px">Sure?</dialog>${OPEN}`,
    ],
    [
      'the field it stands on, as a floating label does',
      0,
      '<input style="position: relative; grid-area: 1 / 1; width: 100px; height: 50px; padding: 0; border: 0">' +
        word('grid-area: 1 / 1; position: relative'),
    ],
  ])('a word that takes no clicks, and %s: %i %', async (_name, expected, html) => {
    expect(await coverOf(html)).toBe(expected);
  });

  it.each([
    'position: fixed',
    'position: sticky',
    'opacity: 0.9',
    'transform: translateX(0)',
    'translate: 0 0',
    'rotate: 0deg',
    'scale: 1.001',
    'perspective: 9px',
    'filter: brightness(1)',
    'backdrop-filter: blur(0)',
    'clip-path: inset(0)',
    'mask-image: linear-gradient(#000, #000)',
    'mix-blend-mode: multiply',
    'isolation: isolate',
    'content-visibility: auto',
    'contain: paint',
    'will-change: clip-path',
  ])('the level of such a word does not count outside of a box with %s', async (style) => {
    const html = around(style, word('position: relative; z-index: 1'));
    expect(await coverOf(html + field('position: relative'))).toBe(100);
  });

  it.each(['will-change: left', 'contain: style'])(
    'but it does outside of one with %s',
    async (style) => {
      const html = around(style, word('position: relative; z-index: 1'));
      expect(await coverOf(html + field('position: relative'))).toBe(0);
    }
  );
});

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('margins', () => {
  it('an automatic margin is named, a set one is not', async () => {
    const { marginsNotReadable } = await read(
      '<div class="row"><b data-testid="a" style="margin-left: auto">a</b><b data-testid="b" style="margin-left: 13px">b</b></div>'
    );
    expect(marginsNotReadable).toBe(0);
    expect(await page.evaluate(() => window.UBRowSpace.autoMargins())).toEqual([
      ['a', ['marginLeft']],
    ]);
  });
});
