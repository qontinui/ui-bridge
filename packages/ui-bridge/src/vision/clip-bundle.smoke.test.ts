// @vitest-environment node
/**
 * `no_clipping` is ONE model: what the tab answers for a page, the evaluator
 * answers over a vision-core snapshot of that page whose `clip`s came from the
 * published script (`dist/vision/clip.global.js`), in real Chromium. Plan
 * 2026-12-22-no-clipping-reads-one-measured-clip, Phase 2.
 *
 * The BUILT script is under test, so a missing one fails here: run
 * `npm run build` first.
 *
 * Each page is compared twice. Page-wide, the whole result must match, detail
 * included. Then element by element, with only that element registered and in
 * the snapshot, because page-wide one failure hides every other element.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';
import { evalInputFromVisionCoreSnapshot, evaluateVisionAssertion } from './assertion-eval';
import type {} from './clip-bundle'; // declares window.__uiBridgeMeasureClips
import type { VisionAssertResponse, VisionAssertionResult } from './wire';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLIP_SCRIPT = resolve(SRC, '../dist/vision/clip.global.js');

type Outcome = VisionAssertionResult['outcome'];
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

declare global {
  interface Window {
    /** The tab's own evaluation, over the `[data-id]` elements or only the one named. */
    TAB: { noClipping(only: string | null): VisionAssertResponse };
  }
}

let tabBundle: string;
let browser: Browser;
/** Playwright's Chromium hides scrollbars; this one draws them, as a user's does. */
let withScrollbars: Browser;

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: {
      contents: `
        import { evaluateVisionAssertions } from './vision/dom-assertions';
        import { UIBridgeRegistry } from './core/registry';
        export function noClipping(only) {
          const registry = new UIBridgeRegistry();
          for (const el of Array.from(document.querySelectorAll('[data-id]'))) {
            const id = el.getAttribute('data-id');
            if (only === null || id === only) registry.registerElement(id, el, { type: 'generic' });
          }
          return evaluateVisionAssertions(registry, { assertions: [{ type: 'no_clipping' }] });
        }
      `,
      resolveDir: SRC,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    globalName: 'TAB',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  tabBundle = out.outputFiles[0].text;
  [browser, withScrollbars] = await Promise.all([
    chromium.launch(),
    chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] }),
  ]);
}, 120_000);

afterAll(async () => {
  await Promise.all([browser?.close(), withScrollbars?.close()]);
}, 120_000);

async function openPage(on: Browser, body: string): Promise<Page> {
  const page = await on.newPage({ viewport: { width: 800, height: 600 } });
  await page.setContent(`<!doctype html><html><body style="margin:8px">${body}</body></html>`);
  await page.addScriptTag({ content: tabBundle });
  await page.addScriptTag({ content: readFileSync(CLIP_SCRIPT, 'utf8') });
  return page;
}

/** The page's vision-core rows, as a producer builds them: box, parent and the script's clip. */
async function snapshotRows(page: Page, cached: Record<string, Box>) {
  return page.evaluate((cachedBoxes) => {
    const measure = window.__uiBridgeMeasureClips;
    if (!measure) throw new Error('clip.global.js installed no __uiBridgeMeasureClips');
    const clips = measure('data-id');
    return Array.from(document.querySelectorAll('[data-id]')).map((el) => {
      const id = el.getAttribute('data-id')!;
      const r = el.getBoundingClientRect();
      const parent = el.parentElement?.closest('[data-id]')?.getAttribute('data-id');
      return {
        id,
        bbox: cachedBoxes[id] ?? { x: r.left, y: r.top, w: r.width, h: r.height },
        ...(parent ? { parent_id: parent } : {}),
        clip: clips[id],
      };
    });
  }, cached);
}

type Row = Awaited<ReturnType<typeof snapshotRows>>[number];

const evaluated = (elements: Row[]): VisionAssertionResult =>
  evaluateVisionAssertion(
    { type: 'no_clipping' },
    evalInputFromVisionCoreSnapshot(JSON.parse(JSON.stringify({ elements })))
  );

const answer = (r: VisionAssertionResult) => ({
  outcome: r.outcome,
  code: r.code ?? null,
  detail: r.detail,
});

async function inTab(page: Page, only: string | null): Promise<VisionAssertionResult> {
  return (await page.evaluate((id) => window.TAB.noClipping(id), only)).results[0];
}

/**
 * Both models over one page. `expected` is each element's own outcome, so two
 * models wrong in the same way do not agree their way to green.
 */
async function agree(
  page: Page,
  expected: Record<string, Outcome>,
  cached: Record<string, Box> = {}
): Promise<Row[]> {
  const rows = await snapshotRows(page, cached);
  expect(rows.map((r) => r.id).sort()).toEqual(Object.keys(expected).sort());
  expect(answer(evaluated(rows))).toEqual(answer(await inTab(page, null)));
  const tab: Record<string, Outcome> = {};
  const evaluator: Record<string, Outcome> = {};
  for (const row of rows) {
    tab[row.id] = (await inTab(page, row.id)).outcome;
    evaluator[row.id] = evaluated([row]).outcome;
  }
  expect(tab).toEqual(expected);
  expect(evaluator).toEqual(expected);
  await page.close();
  return rows;
}

describe.skipIf(!PLAYWRIGHT_AVAILABLE)(
  'no_clipping: the tab and a snapshot carrying `clip`',
  () => {
    it('a scrolled list inside a clipping sheet: rows out of view are reachable', async () => {
      const page = await openPage(
        browser,
        `<div data-id="sheet" style="width:240px;height:120px;overflow:hidden">
        <div data-id="list" style="height:100px;overflow-y:auto">
          <div data-id="row1" style="height:40px">Row 1</div>
          <div data-id="row2" style="height:40px">Row 2</div>
          <div data-id="row3" style="height:40px">Row 3</div>
          <div data-id="row4" style="height:40px">Row 4</div>
        </div>
      </div>
      <div data-id="short" style="width:240px;height:80px;overflow:hidden;margin-top:100px">
        <div data-id="tall" style="height:100px;overflow-y:auto"><div style="height:300px"></div></div>
      </div>`
      );
      await page.evaluate(() => {
        document.querySelector('[data-id="list"]')!.scrollTop = 40;
      });
      const rows = await agree(page, {
        sheet: 'unknown',
        list: 'passed',
        row1: 'passed',
        row2: 'passed',
        row3: 'passed',
        row4: 'passed',
        short: 'unknown',
        tall: 'failed',
      });
      // The list scrolls from its top, which lay 40px higher at scroll position
      // 0 (it starts at y 8), and its far side is open.
      const row4 = rows.find((r) => r.id === 'row4')!;
      expect(row4.clip).toMatchObject({ top: -32 });
      expect(row4.clip).not.toHaveProperty('bottom');
    }, 60_000);

    it('the edge a container scrolls from: top, right to left, and a reversed column', async () => {
      const page = await openPage(
        browser,
        `<div data-id="wrap" style="overflow-x:auto;width:300px;margin-top:40px">
        <div style="position:relative;height:30px">Card<span data-id="badge" style="position:absolute;top:-10px;left:40px;width:20px;height:16px"></span></div>
      </div>
      <div data-id="rtl" style="overflow-x:auto;direction:rtl;width:300px;height:40px;margin-top:60px">
        <div data-id="rtlrow" style="width:600px;height:20px"></div>
      </div>
      <div data-id="rtlbox" style="overflow-x:auto;direction:rtl;width:300px;height:40px;margin-top:60px">
        <div style="position:relative;height:20px"><span data-id="rtlbadge" style="position:absolute;right:-10px;width:20px;height:10px"></span></div>
      </div>
      <div data-id="chat" style="display:flex;flex-direction:column-reverse;overflow-y:auto;width:300px;height:100px;margin-top:120px">
        <div data-id="msg1" style="flex:none;height:40px">1</div>
        <div data-id="msg2" style="flex:none;height:40px">2</div>
        <div data-id="msg3" style="flex:none;height:40px">3</div>
      </div>`
      );
      await agree(page, {
        wrap: 'unknown',
        badge: 'failed',
        rtl: 'unknown',
        rtlrow: 'passed',
        rtlbox: 'unknown',
        rtlbadge: 'failed',
        chat: 'unknown',
        msg1: 'passed',
        msg2: 'passed',
        msg3: 'passed',
      });
    }, 60_000);

    it('containing blocks, inline boxes and contain: paint', async () => {
      const page = await openPage(
        browser,
        `<div data-id="card" style="width:200px;height:100px;overflow:hidden;margin:20px">
        <div data-id="row" style="width:150px;height:40px"></div>
        <div data-id="popover" style="position:absolute;left:150px;top:80px;width:200px;height:100px"></div>
      </div>
      <span style="overflow:hidden"><span data-id="inlinechild" style="display:inline-block;width:900px;height:5px"></span></span>
      <div data-id="contained" style="contain:paint;width:100px;height:100px;margin-top:150px">
        <div data-id="wide" style="width:150px;height:10px"></div>
      </div>`
      );
      await agree(page, {
        card: 'unknown',
        row: 'passed',
        popover: 'unknown', // its containing block is the viewport, not the card
        inlinechild: 'unknown', // overflow does not apply to an inline box
        contained: 'unknown',
        wide: 'failed',
      });
    }, 60_000);

    it('overflow on a table row or row group clips nothing; on a cell it does', async () => {
      const cell = (id: string) =>
        `<td style="padding:0"><div style="width:50px"><div data-id="${id}" style="width:200px;height:10px"></div></div></td>`;
      const page = await openPage(
        browser,
        `<table style="border-spacing:0"><tr style="overflow:hidden">${cell('inrow')}</tr></table>
      <table style="border-spacing:0"><tbody style="overflow:hidden"><tr>${cell('ingroup')}</tr></tbody></table>
      <div style="display:table-row;overflow:hidden"><div style="display:table-cell"><div style="width:50px">
        <div data-id="incssrow" style="width:200px;height:10px"></div></div></div></div>
      <table style="border-spacing:0;table-layout:fixed;width:50px"><tr><td style="padding:0;overflow:hidden">
        <div data-id="incell" style="width:200px;height:10px"></div></td></tr></table>`
      );
      await agree(page, {
        inrow: 'unknown',
        ingroup: 'unknown',
        incssrow: 'unknown',
        incell: 'failed',
      });
    }, 60_000);

    it('content-visibility clips by its paint containment', async () => {
      const page = await openPage(
        browser,
        `<div style="content-visibility:auto;width:100px;height:20px">
        <div data-id="pastauto" style="width:200px;height:10px"></div>
      </div>
      <div style="content-visibility:visible;width:100px;height:20px">
        <div data-id="pastvisible" style="width:200px;height:10px"></div>
      </div>`
      );
      const rows = await agree(page, { pastauto: 'failed', pastvisible: 'unknown' });
      expect(rows[0].clip.by_x).toContain('content-visibility: auto');
    }, 60_000);

    it("a contained body keeps its own overflow; an uncontained one's is the viewport's", async () => {
      for (const [root, body, outcome] of [
        ['', 'contain:style', 'failed'],
        ['', 'container-type:inline-size', 'failed'],
        ['contain:style', '', 'failed'],
        ['', '', 'unknown'],
      ] as const) {
        const page = await openPage(
          browser,
          '<div data-id="wide" style="width:200px;height:10px"></div>'
        );
        await page.evaluate(
          ([onRoot, onBody]) => {
            document.documentElement.style.cssText = onRoot;
            document.body.style.cssText = `margin:8px;width:100px;height:50px;overflow:hidden;${onBody}`;
          },
          [root, body]
        );
        await agree(page, { wide: outcome });
      }
    }, 60_000);

    it('an element in an open shadow root is measured, after the document’s own', async () => {
      const page = await openPage(
        browser,
        `<div id="host"></div><i data-id="twin" style="display:block;width:10px;height:5px"></i>`
      );
      const clips = await page.evaluate(() => {
        document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML =
          `<div style="width:50px;overflow:hidden">
            <b data-id="shadowed" style="display:block;width:90px;height:5px"></b>
            <b data-id="twin" style="display:block;height:5px"></b>
          </div>`;
        return window.__uiBridgeMeasureClips!('data-id');
      });
      expect(clips.shadowed).toMatchObject({ left: 8, right: 58 });
      expect(clips.twin).toEqual({});
      await page.close();
    }, 60_000);

    it('the padding edge, to the pixel, and scaled', async () => {
      const page = await openPage(
        browser,
        `<div data-id="edge" style="width:200px;height:50px;overflow:hidden">
        <div data-id="onepx" style="width:201px;height:10px"></div>
        <div data-id="exact" style="width:200px;height:10px"></div>
      </div>
      <div data-id="bordered" style="position:relative;width:200px;height:50px;overflow:hidden;border:10px solid">
        <div data-id="inborder" style="position:absolute;left:-5px;width:20px;height:10px"></div>
      </div>
      <div style="transform:scale(2);transform-origin:0 0;width:300px">
        <div data-id="scaledclip" style="width:100.4px;height:20.4px;overflow:hidden">
          <div data-id="scaledfill" style="width:100.4px;height:20.4px"></div>
        </div>
        <div data-id="scaledclip2" style="width:100.4px;height:20.4px;overflow:hidden;margin-top:10px">
          <div data-id="scaledover" style="width:101px;height:10px"></div>
        </div>
      </div>`
      );
      await agree(page, {
        edge: 'unknown',
        onepx: 'failed',
        exact: 'passed',
        bordered: 'unknown',
        inborder: 'failed', // inside the border box, past the padding edge
        scaledclip: 'unknown',
        scaledfill: 'passed',
        scaledclip2: 'unknown',
        scaledover: 'failed',
      });
    }, 60_000);

    it('a scrollbar or a reserved gutter on the left or the top', async () => {
      const page = await openPage(
        withScrollbars,
        `<div data-id="rtlv" style="direction:rtl;overflow-y:auto;width:200px;height:100px">
        <div style="position:relative;height:300px">
          <span data-id="flush" style="position:absolute;right:0;top:0;width:20px;height:10px"></span>
          <span data-id="past" style="position:absolute;right:-5px;top:20px;width:20px;height:10px"></span>
        </div>
      </div>
      <div data-id="gutters" style="overflow-y:auto;scrollbar-gutter:stable both-edges;width:200px;height:100px">
        <div style="position:relative;height:300px">
          <span data-id="guttered" style="position:absolute;left:0;top:0;width:20px;height:10px"></span>
          <span data-id="pastgutter" style="position:absolute;left:-5px;top:20px;width:20px;height:10px"></span>
        </div>
      </div>
      <div data-id="guttersv" style="writing-mode:vertical-lr;overflow:auto;scrollbar-gutter:stable both-edges;width:200px;height:100px">
        <div style="position:relative;width:400px;height:100%">
          <span data-id="gutteredtop" style="position:absolute;left:0;top:0;width:10px;height:10px"></span>
        </div>
      </div>`
      );
      await agree(page, {
        rtlv: 'unknown',
        flush: 'passed',
        past: 'failed',
        gutters: 'unknown',
        guttered: 'passed',
        pastgutter: 'failed',
        guttersv: 'unknown',
        gutteredtop: 'passed',
      });
    }, 60_000);

    it('an unregistered wrapper clips, though no snapshot row names it', async () => {
      const page = await openPage(
        browser,
        `<div data-id="panel" style="width:400px;height:100px">
        <div class="viewport" style="width:100px;height:50px;overflow:hidden">
          <div data-id="cut" style="width:150px;height:20px"></div>
        </div>
      </div>`
      );
      const rows = await agree(page, { panel: 'unknown', cut: 'failed' });
      expect(rows[1].clip.right).toBe(108);
      expect(rows[1].clip.by_x).toContain('the horizontal clip of <div.viewport>');
    }, 60_000);

    it('a display: none child keeps nothing to compare, whatever box its row cached', async () => {
      const page = await openPage(
        browser,
        `<div data-id="shown" style="width:200px;height:50px;overflow:hidden">
        <div data-id="hidden" style="display:none;width:300px;height:10px"></div>
      </div>`
      );
      const rows = await agree(
        page,
        { shown: 'unknown', hidden: 'unknown' },
        { hidden: { x: 8, y: 8, w: 300, h: 10 } }
      );
      expect(rows[1].clip).toEqual({});
      // The row really is one the parent walk would fail without its clip.
      const { clip: _clip, ...unmeasured } = rows[1];
      expect(
        evaluateVisionAssertion(
          { type: 'no_clipping' },
          evalInputFromVisionCoreSnapshot({ elements: [rows[0], unmeasured] })
        ).outcome
      ).toBe('failed');
    }, 60_000);

    it('the first element wins on a duplicate id, and an empty id is no id', async () => {
      const page = await openPage(
        browser,
        `<div style="width:50px;overflow:hidden"><i data-id="twin" style="display:block"></i></div>
      <i data-id="twin" style="display:block"></i><i data-id="" style="display:block"></i>`
      );
      const clips = await page.evaluate(() => window.__uiBridgeMeasureClips!('data-id'));
      expect(Object.keys(clips)).toEqual(['twin']);
      expect(clips.twin).toMatchObject({ left: 8, right: 58 });
      await page.close();
    }, 60_000);

    it('overflow-clip-margin, an svg and a nested svg are cut where Chromium stops painting', async () => {
      // Each case is one clipping box `#c` holding red content far past it on
      // every side, so the painted red IS the clip. `null` paints past it.
      const red =
        '<div data-id="red" style="position:absolute;left:-100px;top:-100px;width:400px;height:300px;background:#f00"></div>';
      const redRect =
        '<rect data-id="red" x="-100" y="-100" width="400" height="300" fill="#f00"/>';
      const box = (css: string) =>
        `<div style="position:absolute;left:200px;top:200px;width:100px;height:60px;${css}">${red}</div>`;
      const svg = (css: string, inner = redRect, around = '') =>
        `<div style="position:absolute;left:200px;top:200px;${around}"><svg width="100" height="60" style="${css}">${inner}</svg></div>`;
      const nested = (css: string, attributes = '') =>
        `<svg x="10" y="10" width="50" height="30" ${attributes} style="${css}">${redRect}</svg>`;
      const page = await openPage(browser, '');
      const differing: string[] = [];
      let compared = 0;
      for (const html of [
        box('overflow:clip'),
        box('overflow:clip;overflow-clip-margin:20px'),
        box('overflow:clip;overflow-clip-margin:20px;border:5px solid #00f'),
        box(
          'overflow:clip;overflow-clip-margin:content-box 20px;border:5px solid #00f;padding:10px'
        ),
        box('overflow:clip;overflow-clip-margin:border-box;border:5px solid #00f'),
        box('overflow:hidden;overflow-clip-margin:20px'),
        box('overflow-x:clip;overflow-y:hidden;overflow-clip-margin:20px'),
        box('overflow-x:clip;overflow-clip-margin:20px'),
        box('overflow-y:clip;overflow-clip-margin:20px'),
        box('contain:paint;overflow-clip-margin:20px'),
        box('contain:paint;overflow:hidden;overflow-clip-margin:20px'),
        box('contain:paint;overflow-x:clip;overflow-clip-margin:20px'),
        box('content-visibility:auto;overflow-clip-margin:20px'),
        box('overflow:hidden;transform:scale(-1,1);border-left:20px solid #00f'),
        box('overflow:hidden;transform:rotate(90deg);border-left:20px solid #00f'),
        box('overflow:hidden;transform:rotate(-90deg);border-left:20px solid #00f'),
        box('overflow-x:clip;transform:rotate(90deg)'),
        box('overflow:hidden;transform:rotateY(180deg);border-left:20px solid #00f'),
        box('overflow:hidden;rotate:y 180deg;border-left:20px solid #00f'),
        ...['200 120', '50 30'].map(
          (size) =>
            `<svg width="100" height="60" viewBox="0 0 ${size}" style="position:absolute;left:200px;top:200px;overflow:visible">
              <g transform="rotate(30)"><foreignObject width="40" height="20">
                <div data-id="red" style="width:300px;height:200px;background:#f00"></div></foreignObject></g></svg>`
        ),
        `<table style="position:absolute;left:200px;top:200px;border-collapse:collapse;table-layout:fixed;width:120px"><tr>
          <td style="border:15px solid #00f;padding:0;height:30px;overflow:hidden"><div data-id="red" style="width:300px;height:30px;background:#f00"></div></td>
          <td style="border:30px solid #0f0"></td></tr></table>`,
        box('overflow:hidden;transform:rotate(30deg);border-left:20px solid #00f'),
        box('overflow:hidden;transform:skewX(20deg) scaleY(-1);border-top:10px solid #00f'),
        svg(''),
        svg('padding:10px;border:5px solid #00f'),
        svg('display:block;padding:10px;border:5px solid #00f'),
        svg('overflow:visible'),
        svg('overflow:auto'),
        svg('overflow:hidden;overflow-clip-margin:20px'),
        svg('overflow:clip;overflow-clip-margin:padding-box;padding:10px'),
        svg('overflow-x:clip;overflow-y:visible'),
        svg('overflow-y:clip;overflow-x:visible'),
        svg('overflow-x:clip;overflow-y:visible;padding:10px'),
        svg('overflow-x:clip;overflow-y:visible;overflow-clip-margin:20px'),
        svg('overflow:visible;contain:paint;padding:10px'),
        svg('overflow:visible;contain:paint'),
        svg('overflow:visible', `<g style="overflow:hidden">${redRect}</g>`),
        svg('overflow:visible', nested('')),
        svg('overflow:visible', nested('overflow:auto')),
        svg('overflow:visible', nested('overflow:scroll')),
        svg('overflow:visible', nested('overflow-x:clip;overflow-y:visible')),
        svg('overflow:visible', nested('overflow:clip;overflow-clip-margin:5px')),
        svg('overflow:visible', nested('overflow:visible;contain:paint')),
        svg('overflow:visible', nested('', 'viewBox="0 0 25 15"')),
        svg('overflow:visible', nested('', 'viewBox="-5 -5 20 20"')),
        svg(
          'overflow:visible',
          nested('', 'viewBox="0 0 20 20" preserveAspectRatio="xMaxYMin slice"')
        ),
        svg('overflow:visible', nested('', 'viewBox="0 0 20 20" preserveAspectRatio="none"')),
        svg('overflow:visible', nested('', 'transform="translate(40 20)"')),
        svg('overflow:visible', nested('transform:translate(20px,10px) scale(1.5)')),
        svg('overflow:visible', nested('transform:rotate(30deg);transform-box:fill-box')),
        svg('overflow:visible', nested(''), 'transform:scale(2);transform-origin:0 0'),
        svg('overflow:visible', `<g transform="translate(70) scale(-1 1)">${nested('')}</g>`),
        svg(
          'overflow:visible',
          `<foreignObject width="90" height="50" style="overflow:visible"><svg width="40" height="20">${redRect}</svg></foreignObject>`
        ),
      ]) {
        await page.evaluate((h) => {
          document.body.innerHTML = h;
        }, html);
        const shot = (await page.screenshot()).toString('base64');
        const { painted, whole } = await page.evaluate(async (png) => {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext('2d')!;
          context.drawImage(image, 0, 0);
          const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
          const seen = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] < 200 || data[i + 1] > 60 || data[i + 2] > 60) continue;
            const x = (i / 4) % canvas.width;
            const y = Math.floor(i / 4 / canvas.width);
            seen.left = Math.min(seen.left, x);
            seen.right = Math.max(seen.right, x + 1);
            seen.top = Math.min(seen.top, y);
            seen.bottom = Math.max(seen.bottom, y + 1);
          }
          const r = document.querySelector('[data-id="red"]')!.getBoundingClientRect();
          return {
            painted: seen,
            whole: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
          };
        }, shot);
        const clip = await page.evaluate(() => window.__uiBridgeMeasureClips!('data-id').red);
        // What the clip leaves of the content is what was painted.
        const left = {
          left: Math.max(whole.left, clip.left ?? -Infinity),
          top: Math.max(whole.top, clip.top ?? -Infinity),
          right: Math.min(whole.right, clip.right ?? Infinity),
          bottom: Math.min(whole.bottom, clip.bottom ?? Infinity),
        };
        compared += 1;
        const sides = ['left', 'top', 'right', 'bottom'] as const;
        // The corners of a turned or skewed window are drawn in part pixels, and
        // a table lays its cells out at half ones.
        const slack = /rotate\(30|skew/.test(html) ? 1.5 : /<table/.test(html) ? 0.51 : 0.01;
        if (sides.some((k) => Math.abs(left[k] - painted[k]) > slack)) {
          differing.push(
            `${html}\n  painted ${JSON.stringify(painted)}\n  clip ${JSON.stringify(clip)}`
          );
        }
      }
      expect(differing).toEqual([]);
      expect(compared).toBe(54);
      // A nested svg with no width paints nothing, whatever its viewBox.
      await page.setContent(
        `<svg width="100" height="60">
          <svg width="0" height="30" viewBox="0 0 10 10"><rect data-id="red" width="50" height="40" /></svg></svg>`
      );
      const none = await page.evaluate(() => window.__uiBridgeMeasureClips!('data-id').red);
      expect(none.left).toBeDefined();
      expect(none.right).toBe(none.left);
      await page.close();
    }, 120_000);

    it('a scroll container drawn mirrored or turned: the edge it scrolls from changes sides', async () => {
      const list = (id: string, transform: string, css = 'overflow-x:auto') =>
        `<div style="height:220px;padding-left:220px"><div style="width:100px;height:60px;${css};transform:${transform}">
          <div style="position:relative;width:100px;height:40px">
            <span data-id="${id}-far" style="position:absolute;left:50px;top:10px;width:250px;height:10px"></span>
            <span data-id="${id}-near" style="position:absolute;left:-10px;top:10px;width:20px;height:10px"></span>
          </div></div></div>`;
      const page = await openPage(
        browser,
        list('mirrored', 'scaleX(-1)') +
          list('turned', 'rotate(90deg)') +
          list('back', 'rotate(-90deg)') +
          list('zoomed', 'none', 'overflow-x:auto;direction:rtl;zoom:1.5') +
          list('flat', 'none')
      );
      await page.evaluate(() => {
        document.querySelector(
          '[data-id="mirrored-far"]'
        )!.parentElement!.parentElement!.scrollLeft = 30;
      });
      const rows = await agree(page, {
        'mirrored-far': 'passed',
        'mirrored-near': 'failed',
        'turned-far': 'passed',
        'turned-near': 'failed',
        'back-far': 'passed',
        'back-near': 'failed',
        // Right to left, so it scrolls from its right edge.
        'zoomed-far': 'failed',
        'zoomed-near': 'passed',
        'flat-far': 'passed',
        'flat-near': 'failed',
      });
      const clipOfRow = (id: string) => rows.find((r) => r.id === id)!.clip;
      // The box spans x 228-328. Mirrored, it scrolls from its right edge, which
      // lay 30px further right, by the content, at scroll position 0.
      expect(clipOfRow('mirrored-near')).toMatchObject({ right: 358 });
      expect(clipOfRow('mirrored-near')).not.toHaveProperty('left');
      expect(clipOfRow('mirrored-near').by_x).toBe(
        'the scrollable area of <div> (overflow-x: auto), whose right edge no scroll position reaches past'
      );
      expect(clipOfRow('turned-near').by_y).toContain('(overflow-x: auto), whose top edge');
      expect(clipOfRow('back-near').by_y).toContain('(overflow-x: auto), whose bottom edge');
    }, 60_000);
  }
);
