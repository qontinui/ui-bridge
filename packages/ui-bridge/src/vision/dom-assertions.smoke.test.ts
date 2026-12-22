// @vitest-environment node
/**
 * Real-Chromium proof of the in-tab vision assertions (plan
 * 2026-11-09-ui-bridge-relay-evaluates-vision-assertions-in-the-tab, Phase 1).
 *
 * jsdom does no layout, paints nothing and has no hit test, so a jsdom-only
 * test of these five kinds would be green with the measurement broken. Every
 * case here measures a real page: `vision/dom-assertions.ts` is bundled from
 * source with esbuild (with the real `UIBridgeRegistry`) and injected, the
 * fixture's `[data-id]` elements are registered, and the request goes through
 * the same `evaluateVisionAssertions` both SDK transports call.
 *
 * Each kind has at least one passed, one failed and one unknown case, and each
 * case asserts its code (none on a verdict).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';
import { MAX_VISION_ASSERTIONS } from './assertion-request';
import type { VisionAssertResponse } from './wire';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
/**
 * Opt-in: gate the relay-budget timing below on its 8 s ceiling. Off by
 * default, the timing is still measured and logged, and every correctness
 * assertion in that test still runs.
 */
const MEASURE_VISION_BUDGET = process.env.UIB_MEASURE_VISION_BUDGET === '1';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');

let browser: Browser;
let bundle: string;

/** What the reads-on-the-hot-path probe records, per DOM accessor. */
interface SeenReads {
  children: number[];
  nodes: number[];
}

declare global {
  interface Window {
    /** The bundle below, as its esbuild IIFE publishes it (`globalName: 'VA'`). */
    VA: { run(request: unknown): VisionAssertResponse };
    /** The DOM-read spy a page installs for the scaling test. */
    __seen: SeenReads;
    /** The calibration loop's result, kept live so the loop cannot be elided. */
    __calibration: number;
  }
}

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: {
      contents: `
        import { evaluateVisionAssertions } from './vision/dom-assertions';
        import { UIBridgeRegistry } from './core/registry';
        export function run(request) {
          const registry = new UIBridgeRegistry();
          for (const el of Array.from(document.querySelectorAll('[data-id]'))) {
            registry.registerElement(el.getAttribute('data-id'), el, { type: 'generic' });
          }
          return evaluateVisionAssertions(registry, request);
        }
      `,
      resolveDir: SRC,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    globalName: 'VA',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  bundle = out.outputFiles[0].text;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, 120_000);

/** Open `body` (on a white, light-scheme page) with the evaluator injected. */
async function openPage(body: string, viewport = { width: 800, height: 600 }): Promise<Page> {
  const page = await browser.newPage({ viewport });
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:8px">${body}</body></html>`
  );
  await page.addScriptTag({ content: bundle });
  return page;
}

async function assertOn(page: Page, assertions: unknown[]): Promise<VisionAssertResponse> {
  return page.evaluate((request) => window.VA.run(request), { assertions });
}

/** `[outcome, code]` per result: a verdict carries no code, an unknown carries exactly one. */
function verdicts(res: VisionAssertResponse): Array<[string, string | null]> {
  return res.results.map((r) => [r.outcome, r.code ?? null]);
}

const PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('vision assertions in the tab (real Chromium)', () => {
  it('contrast_meets_wcag: composited colours, large text, and what the DOM cannot read', async () => {
    const page = await openPage(`
      <p data-id="ok" style="color:#000;background:#fff">Readable</p>
      <p data-id="faint" style="color:#999">Faint grey on white</p>
      <p data-id="big" style="color:#949494;font-size:24px;margin:0">Large text</p>
      <p data-id="small" style="color:#949494;font-size:16px">Small text</p>
      <p data-id="okl" style="color:oklch(0.2 0 0);background:oklch(0.98 0 0)">Tailwind v4 colours</p>
      <div style="background:#000"><p data-id="veil" style="color:#fff;background:rgba(255,255,255,0.5)">Veiled</p></div>
      <div style="background:#fff"><p data-id="muted" style="color:#000;opacity:0.3">Muted by opacity</p></div>
      <div style="background:linear-gradient(red, blue)"><p data-id="grad" style="color:#fff">Over a gradient</p></div>
      <div style="opacity:0.5;background:#fff"><p data-id="faded" style="color:#000">Faded group</p></div>
      <div style="position:relative;width:240px;height:40px">
        <img src="${PIXEL_PNG}" style="display:block;width:240px;height:40px">
        <p data-id="caption" style="position:absolute;top:0;left:0;margin:0;color:#fff">Caption over an image</p>
      </div>
      <p data-id="nopointer" style="color:#000;pointer-events:none">Not hit-testable</p>
      <p data-id="below" style="position:absolute;top:2000px;color:#000">Below the fold</p>
    `);
    const res = await assertOn(
      page,
      [
        'ok',
        'faint',
        'big',
        'small',
        'okl',
        'veil',
        'muted',
        'grad',
        'faded',
        'caption',
        'nopointer',
        'below',
        'absent',
      ].map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    expect(verdicts(res)).toEqual([
      ['passed', null], // 21:1
      ['failed', null], // #999 on white: 2.85:1
      ['passed', null], // 3.03:1 passes AA for 24px (large) text...
      ['failed', null], // ...and fails it for 16px text
      ['passed', null], // oklch() read from the computed style
      ['failed', null], // white text on 50% white over black: ~3.95:1
      ['failed', null], // black at opacity 0.3 over white: ~2.1:1
      ['unknown', 'input_missing'], // a background-image under the text
      ['unknown', 'input_missing'], // an opacity group containing the opaque layer
      ['unknown', 'input_missing'], // an <img>'s pixels under the text
      ['unknown', 'hit_test_unmeasurable'], // pointer-events: none
      ['unknown', 'hit_test_unmeasurable'], // outside the viewport; never scrolled
      ['unknown', 'input_missing'], // not registered
    ]);
    expect(res.results[0].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[1].detail).toContain('contrast ratio 2.85:1 below WCAG Aa minimum 4.5:1');
    expect(res.results[2].detail).toContain('needs 3.0:1 for large text');
    expect(res.results[3].detail).toContain('minimum 4.5:1 for normal text');
    expect(res.results[5].detail).toMatch(/contrast ratio 3\.9\d:1/);
    expect(res.results[6].detail).toMatch(/contrast ratio 2\.1\d:1/);
    expect(res.results[7].detail).toContain('background-image');
    expect(res.results[8].detail).toContain('opacity 0.5');
    expect(res.results[9].detail).toContain('<img');
    expect(res.results[11].detail).toContain('outside the viewport');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: an unreadable page background decides only where it shows through', async () => {
    const page = await openPage(`
      <div style="background:#fff"><p data-id="oncard" style="color:#000">On a white card</p></div>
      <p data-id="onpage" style="color:#000">On the textured page</p>
    `);
    await page.evaluate(() => {
      document.body.style.backgroundImage = 'linear-gradient(#000, #fff)';
    });
    const res = await assertOn(page, [
      { type: 'contrast_meets_wcag', element: 'oncard' },
      { type: 'contrast_meets_wcag', element: 'onpage' },
    ]);
    expect(verdicts(res)).toEqual([
      ['passed', null], // the opaque card covers the page background
      ['unknown', 'input_missing'],
    ]);
    expect(res.results[1].detail).toContain('the page background image');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a layer painted over the text, and an element with no text, are unknown', async () => {
    const page = await openPage(`
      <div style="position:relative;width:300px;height:40px">
        <p data-id="scrimmed" style="color:#000;background:#fff;margin:0">Under a scrim</p>
        <div style="position:absolute;inset:0;background:rgba(255,255,255,0.8)"></div>
      </div>
      <div style="position:relative;width:300px;height:40px">
        <p data-id="covered" style="color:#000;margin:0">Under a sticky header</p>
        <div style="position:absolute;inset:0;background:#fff"></div>
      </div>
      <div style="position:relative;width:300px;height:40px">
        <p data-id="glass" style="color:#000;margin:0">Under a clear overlay</p>
        <div style="position:absolute;inset:0"></div>
      </div>
      <button data-id="icon" style="width:40px;height:40px;color:#eee;background:#fff"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="currentColor"/></svg></button>
      <div data-id="blank" style="width:50px;height:20px;color:#000"></div>
      <div style="position:relative;width:300px;height:40px">
        <p data-id="shadowed" style="color:#000;background:#fff;margin:0">Under a shadow-root scrim</p>
        <x-scrim style="position:absolute;inset:0;display:block"></x-scrim>
      </div>
      <div style="position:relative;width:300px;height:40px">
        <p data-id="deepshadow" style="color:#000;background:#fff;margin:0">Two shadow roots deep</p>
        <x-outer style="position:absolute;inset:0;display:block"></x-outer>
      </div>
      <div style="position:relative;width:300px;height:40px">
        <p data-id="closedshadow" style="color:#000;background:#fff;margin:0">Under a closed root</p>
        <x-closed style="position:absolute;inset:0;display:block"></x-closed>
      </div>
      <x-btn data-id="slotted" style="display:block;width:200px">Slotted label</x-btn>
      <x-label data-id="lightce" style="display:block;color:#000;background:#fff">Light-DOM component text</x-label>
      <div style="position:relative;width:300px;height:40px">
        <p data-id="ghosted" style="color:#000;background:#fff;margin:0">Under an invisible overlay</p>
        <div style="position:absolute;inset:0;background:rgba(0,0,0,0.6);opacity:0"></div>
      </div>
    `);
    await page.evaluate(() => {
      const host = document.querySelector('x-scrim')!;
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML =
        '<div style="position:absolute;inset:0;background:rgba(255,255,255,0.8)"></div>';
      const outer = document.querySelector('x-outer')!.attachShadow({ mode: 'open' });
      outer.innerHTML = '<x-inner style="position:absolute;inset:0;display:block"></x-inner>';
      outer.querySelector('x-inner')!.attachShadow({ mode: 'open' }).innerHTML =
        '<div style="position:absolute;inset:0;background:rgba(255,255,255,0.8)"></div>';
      document.querySelector('x-btn')!.attachShadow({ mode: 'open' }).innerHTML =
        '<button style="color:#fff;background:#777;font-size:16px"><slot></slot></button>';
      customElements.define('x-closed', class extends HTMLElement {});
      customElements.define('x-label', class extends HTMLElement {});
      document.querySelector('x-closed')!.attachShadow({ mode: 'closed' }).innerHTML =
        '<div style="position:absolute;inset:0;background:rgba(255,255,255,0.8)"></div>';
    });
    const res = await assertOn(
      page,
      [
        'scrimmed',
        'covered',
        'glass',
        'icon',
        'blank',
        'shadowed',
        'deepshadow',
        'closedshadow',
        'slotted',
        'lightce',
        'ghosted',
      ].map((element) => ({
        type: 'contrast_meets_wcag',
        element,
      }))
    );
    expect(verdicts(res)).toEqual([
      // Black under an 80% white scrim is #ccc on white: ~1.61:1, never the
      // 21:1 the text and its card alone would give.
      ['failed', null],
      ['unknown', 'input_missing'], // an opaque box hides the text
      ['passed', null], // a transparent overlay paints nothing: measured through it
      ['unknown', 'input_missing'], // icon-only: no text to measure
      ['unknown', 'input_missing'], // empty box
      ['failed', null], // the same scrim inside an open shadow root
      ['failed', null], // the same scrim two open shadow roots deep
      ['unknown', 'input_missing'], // a custom element with a closed shadow root
      ['failed', null], // slotted text: white on the shadow <button>'s #777, 4.48:1
      ['passed', null], // a light-DOM custom element holding text is measured
      ['passed', null], // an opacity:0 overlay paints nothing
    ]);
    for (const i of [0, 5, 6]) expect(res.results[i].detail).toContain('contrast ratio 1.61:1');
    expect(res.results[1].detail).toContain('paints over the text');
    expect(res.results[1].detail).toContain('with an opaque background');
    expect(res.results[3].detail).toContain('no rendered text');
    expect(res.results[7].detail).toContain('no open shadow root');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: text slotted into an open shadow tree is read through its slot', async () => {
    const ids = ['ok', 'low', 'backdrop', 'overlay', 'nested', 'child', 'unslotted'];
    const page = await openPage(
      ids
        .map(
          (id) =>
            `<x-${id} data-id="${id}" style="display:block;position:relative;width:200px;` +
            `height:30px;color:#000;background:#fff">${
              id === 'child' ? '<span data-id="inner">Label</span>' : 'Label'
            }</x-${id}>`
        )
        .join('')
    );
    await page.evaluate(() => {
      const shadow = (tag: string, html: string): void => {
        document.querySelector(tag)!.attachShadow({ mode: 'open' }).innerHTML = html;
      };
      shadow('x-ok', '<div style="color:#fff;background:#000"><slot></slot></div>');
      shadow('x-low', '<div style="color:#999;background:#aaa"><slot></slot></div>');
      // A black sheet beside the slot, painted beneath the black text.
      shadow(
        'x-backdrop',
        '<div style="position:absolute;inset:0;background:#000"></div>' +
          '<span style="position:relative"><slot></slot></span>'
      );
      shadow(
        'x-overlay',
        '<slot></slot><div style="position:absolute;inset:0;background:rgba(255,255,255,0.8)"></div>'
      );
      shadow('x-nested', '<x-mid><slot></slot></x-mid>');
      document
        .querySelector('x-nested')!
        .shadowRoot!.querySelector('x-mid')!
        .attachShadow({ mode: 'open' }).innerHTML =
        '<div style="color:#fff;background:#000"><slot></slot></div>';
      shadow('x-child', '<div style="background:#000"><slot></slot></div>');
      shadow('x-unslotted', '<div style="background:#000">shadow only</div>');
    });
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    expect(verdicts(res)).toEqual([
      ['passed', null], // white on the slot's ancestor's black
      ['failed', null], // #999 on #aaa, inherited through the slot
      ['failed', null], // black text on the shadow tree's black sheet
      ['failed', null], // black under an 80% white sheet beside the slot
      ['passed', null], // two slots deep
      ['failed', null], // a slotted child's black on the shadow black
      ['unknown', 'input_missing'], // no slot: the text is not rendered
    ]);
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: slotted text under a sheet inside a stretched-link card is measured', async () => {
    const page = await openPage(`
      <style>.card::after{content:"";position:absolute;inset:0}</style>
      <div class="card" style="position:relative;width:200px"><x-card data-id="linked" style="display:block;position:relative;height:30px;color:#000;background:#fff">Label</x-card></div>
    `);
    await page.evaluate(() => {
      document.querySelector('x-card')!.attachShadow({ mode: 'open' }).innerHTML =
        '<slot></slot><div style="position:absolute;inset:0;background:rgba(255,255,255,0.9)"></div>';
    });
    const res = await assertOn(page, [{ type: 'contrast_meets_wcag', element: 'linked' }]);
    expect(verdicts(res)).toEqual([['failed', null]]);
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: slotted text in a stretched-link card with nothing over it is measured', async () => {
    const page = await openPage(`
      <style>.card::after{content:"";position:absolute;inset:0}</style>
      <div class="card" style="position:relative;width:200px"><x-plain data-id="plain" style="display:block;position:relative;height:30px;color:#000;background:#fff">Label</x-plain></div>
    `);
    await page.evaluate(() => {
      document.querySelector('x-plain')!.attachShadow({ mode: 'open' }).innerHTML =
        '<div style="position:relative;background:#fff"><slot></slot></div>';
    });
    const res = await assertOn(page, [{ type: 'contrast_meets_wcag', element: 'plain' }]);
    expect(verdicts(res)).toEqual([['passed', null]]);
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a stretched-link card never paints over the text box inside it', async () => {
    const card = (id: string, outer: string, inner: string) =>
      `<div class="card" style="position:relative;width:200px;background:${outer}">` +
      `<x-inner data-id="${id}" style="display:block;position:relative;height:30px;color:#000;` +
      `background:${inner}">Label</x-inner></div>`;
    const page = await openPage(
      '<style>.card::after{content:"";position:absolute;inset:0}</style>' +
        card('readable', '#000', '#fff') +
        card('unreadable', '#fff', '#000')
    );
    await page.evaluate(() => {
      for (const el of Array.from(document.querySelectorAll('x-inner'))) {
        el.attachShadow({ mode: 'open' }).innerHTML = '<slot></slot>';
      }
    });
    const res = await assertOn(
      page,
      ['readable', 'unreadable'].map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['failed', null],
    ]);
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a veil between a path element’s ::after and its box is never a backdrop', async () => {
    const veil =
      '<div style="position:absolute;inset:0;z-index:1;background:rgba(255,255,255,0.9)"></div>';
    const stretched = 'content:"";position:absolute;inset:0;z-index:2';
    const ids = ['wrapper', 'host', 'slot'];
    const page = await openPage(
      `<style>x-host::after{${stretched}}</style>` +
        ids
          .map(
            (id) =>
              `<x-${id} data-id="${id}" style="display:block;position:relative;width:200px;` +
              `height:30px;color:#000;background:#fff">Label</x-${id}>`
          )
          .join('')
    );
    await page.evaluate(
      ([sheet, after]) => {
        document.querySelector('x-wrapper')!.attachShadow({ mode: 'open' }).innerHTML =
          `<style>.wrap::after{${after}}</style>` +
          `<div class="wrap" style="position:relative;height:30px"><slot></slot>${sheet}</div>`;
        document.querySelector('x-host')!.attachShadow({ mode: 'open' }).innerHTML =
          `<slot></slot>${sheet}`;
        document.querySelector('x-slot')!.attachShadow({ mode: 'open' }).innerHTML =
          `<style>slot::after{${after}}</style><slot></slot>${sheet}`;
      },
      [veil, stretched]
    );
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    expect(verdicts(res)).toEqual(ids.map(() => ['unknown', 'hit_test_unmeasurable']));
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a fixed scrim over the text tints the text and its backdrop', async () => {
    const page = await openPage(`
      <p data-id="scrimmed" style="color:#000">Black text under a white scrim</p>
      <div style="position:fixed;inset:0;background:rgba(255,255,255,0.8)"></div>
    `);
    const res = await assertOn(page, [{ type: 'contrast_meets_wcag', element: 'scrimmed' }]);
    // Black under 80% white is #ccc on white: ~1.61:1, never the 21:1 the
    // text and the page alone would give.
    expect(verdicts(res)).toEqual([['failed', null]]);
    expect(res.results[0].detail).toContain('contrast ratio 1.61:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: the layers painted above the text', async () => {
    const page = await openPage(`
      <div style="position:relative;height:50px;background:#000"><p data-id="tinted" style="margin:0;color:#fff">Under a translucent sheet</p><div style="position:absolute;inset:0;background:rgba(255,255,255,0.5)"></div></div>
      <div style="position:relative;height:50px"><p data-id="faded" style="margin:0;color:#000">Under a faded white sheet</p><div style="position:absolute;inset:0;background:#fff;opacity:0.8"></div></div>
      <div style="position:relative;height:50px"><p data-id="covered" style="margin:0;color:#000">Under an opaque sheet</p><div class="sheet" style="position:absolute;inset:0;background:#fff"></div></div>
      <div style="position:relative;height:50px"><p data-id="pictured" style="margin:0;color:#000">Under an image</p><img src="${PIXEL_PNG}" style="position:absolute;left:0;top:0;width:300px;height:50px;opacity:0.5"></div>
      <div style="position:relative;height:50px"><p data-id="linked" style="margin:0;color:#000;background:#fff">Under an empty stretched link</p><a href="#" style="position:absolute;inset:0"></a></div>
      <div style="position:relative;z-index:0;height:50px;background:#000"><div style="position:relative;height:50px;background:rgba(255,255,255,0.5)"><p data-id="sunk" style="position:relative;z-index:-1;margin:0;color:#fff">Beneath its own translucent card</p></div></div>
    `);
    const res = await assertOn(
      page,
      ['tinted', 'faded', 'covered', 'pictured', 'linked', 'sunk'].map((element) => ({
        type: 'contrast_meets_wcag',
        element,
      }))
    );
    expect(verdicts(res)).toEqual([
      ['failed', null], // white on black under a 50% white sheet: #fff on #808080, ~3.95:1
      ['failed', null], // an opaque white sheet at opacity 0.8: the same tint as an 80% scrim
      ['unknown', 'input_missing'], // an opaque layer covers the text
      ['unknown', 'input_missing'], // an image's pixels cover the text
      ['passed', null], // a transparent link over the card paints nothing
      // z-index: -1 sinks the text beneath its own parent's 50% white card,
      // which therefore tints it once, from above: #fff on #808080, ~3.95:1.
      // Counted beneath the text as well, the card would read ~1.84:1.
      ['failed', null],
    ]);
    expect(res.results[0].detail).toMatch(/contrast ratio 3\.9\d:1/);
    expect(res.results[1].detail).toContain('contrast ratio 1.61:1');
    expect(res.results[2].detail).toContain('<div.sheet> paints over the text at');
    expect(res.results[2].detail).toContain(
      'with an opaque background (rgb(255, 255, 255)) that covers it'
    );
    expect(res.results[3].detail).toContain('<img> paints over the text at');
    expect(res.results[3].detail).toContain('with pixels the DOM cannot read');
    expect(res.results[4].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[5].detail).toMatch(/contrast ratio 3\.9\d:1/);
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: layers above the text composite in paint order', async () => {
    const page = await openPage(`
      <div style="position:relative;height:50px;background:#fff"><p data-id="twosheets" style="margin:0;color:#000">Under two sheets</p><div style="position:absolute;inset:0;background:rgba(0,0,0,0.5)"></div><div style="position:absolute;inset:0;background:rgba(255,255,255,0.5)"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="tintedhost" style="margin:0;color:#000">Under a tinted host</p><x-tint style="position:absolute;inset:0;display:block;background:rgba(0,0,0,0.5)"></x-tint></div>
    `);
    await page.evaluate(() => {
      document.querySelector('x-tint')!.attachShadow({ mode: 'open' }).innerHTML =
        '<div style="position:absolute;inset:0;background:rgba(255,255,255,0.5)"></div>';
    });
    const res = await assertOn(
      page,
      ['twosheets', 'tintedhost'].map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A 50% black sheet, then a 50% white one above it: the text is #808080
    // on #bfbfbf, ~2.15:1. Composited the other way round it would be
    // #404040 on #808080, ~2.62:1. A shadow root's content paints over its
    // host's own background, so the host's black is the lower sheet.
    expect(verdicts(res)).toEqual([
      ['failed', null],
      ['failed', null],
    ]);
    expect(res.results[0].detail).toContain('contrast ratio 2.15:1');
    expect(res.results[1].detail).toContain('contrast ratio 2.15:1');
    await page.close();

    // White text sunk beneath the body (z-index: -1): the body's black is
    // propagated to the canvas, beneath everything, so the body above the
    // text paints nothing over it.
    const sunk = await openPage(`
      <style>body { background: #000 }</style>
      <p data-id="underbody" style="position:relative;z-index:-1;color:#fff">Beneath the body</p>
    `);
    const sunkRes = await assertOn(sunk, [{ type: 'contrast_meets_wcag', element: 'underbody' }]);
    expect(verdicts(sunkRes)).toEqual([['passed', null]]);
    expect(sunkRes.results[0].detail).toContain('contrast ratio 21.00:1');
    await sunk.close();
  }, 60_000);

  it('contrast_meets_wcag: a layer above the text that paints its own text or generated content', async () => {
    const page = await openPage(`
      <style>
        .tint::before { content: ""; position: absolute; left: 0; top: 0; width: 300px; height: 50px; background: rgba(255, 0, 0, 0.5) }
        .aside::before { content: ""; position: absolute; left: 400px; top: 0; width: 50px; height: 50px; background: rgba(255, 0, 0, 0.5) }
        .glyph::before { content: "*" }
      </style>
      <div style="position:relative;height:50px;background:#fff"><p data-id="lettered" style="margin:0;color:#000">Under a lettered overlay</p><div class="letters" style="position:absolute;inset:0;color:#c00">Under a lettered overlay</div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="letteredaside" style="margin:0;color:#000">Under an overlay lettered lower down</p><div style="position:absolute;inset:0;padding-top:30px;color:#c00">Lower down</div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="genned" style="margin:0;color:#000">Under generated content</p><div class="tint" style="position:absolute;inset:0"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="gennedaside" style="margin:0;color:#000">Beside generated content</p><div class="aside" style="position:absolute;inset:0"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="gennedmaybe" style="margin:0;color:#000">Under a generated glyph</p><div class="glyph" style="position:absolute;inset:0"></div></div>
    `);
    const res = await assertOn(
      page,
      ['lettered', 'letteredaside', 'genned', 'gennedaside', 'gennedmaybe'].map((element) => ({
        type: 'contrast_meets_wcag',
        element,
      }))
    );
    // Each overlay is transparent, so its background paints nothing over the
    // text. What else it paints there decides: its own text or generated
    // content over the text is paint the DOM cannot read, while the same
    // overlay with its text lower down, or its generated box pinned beside
    // the text, leaves the text's own 21:1.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
    ]);
    expect(res.results[0].detail).toContain('<div.letters> paints over the text at');
    expect(res.results[0].detail).toContain('with its own text at the same position');
    expect(res.results[1].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[2].detail).toContain('<div.tint> paints over the text at');
    expect(res.results[2].detail).toContain('with ::before generated content that covers it');
    expect(res.results[3].detail).toContain('contrast ratio 21.00:1');
    // A glyph in normal flow has no box the computed style pins down.
    expect(res.results[4].detail).toContain('<div.glyph> paints over the text at');
    expect(res.results[4].detail).toContain('with ::before generated content that may cover it');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a layer above the text whose border or inset box-shadow lies over it', async () => {
    const page = await openPage(`
      <style>
        .shadowpseudo::after { content: ""; position: absolute; left: 0; top: 0; width: 300px; height: 50px; box-shadow: inset 0 0 0 100px rgba(0, 0, 0, 0.5) }
        .ringpseudo::after { content: ""; position: absolute; left: 0; top: 0; width: 300px; height: 50px; box-shadow: inset 0 0 0 2px #c00 }
      </style>
      <div style="position:relative;height:50px;background:#fff"><p data-id="shadowscrim" style="margin:0;color:#000">Under a scrim drawn with an inset shadow</p><div class="shadowed" style="position:absolute;inset:0;background:rgba(0,0,0,0.1);box-shadow:inset 0 0 0 100vmax rgba(0,0,0,0.5)"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="ringinset" style="margin:0;color:#000">Inside a thin inset ring</p><div style="position:absolute;inset:0;box-shadow:inset 0 0 0 2px #c00"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="bordered" style="margin:0;color:#000">Under a layer's top border</p><div class="banded" style="position:absolute;inset:0;border-top:20px solid rgba(255,0,0,0.5)"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="shadowpseudo" style="margin:0;color:#000">Under generated content's inset shadow</p><div class="shadowpseudo" style="position:absolute;inset:0"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="ringpseudo" style="margin:0;color:#000">Inside generated content's thin ring</p><div class="ringpseudo" style="position:absolute;inset:0"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="inlineframed" style="margin:0;color:#000">Under an inline box's top border</p><div style="position:absolute;left:0;right:0;top:12px"><span class="inlineband" style="padding:0 150px;border-top:10px solid rgba(255,0,0,0.5)"></span></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="inlineclear" style="margin:0;color:#000">Under an empty inline box</p><div style="position:absolute;left:0;right:0;top:0"><span style="padding:0 150px"></span></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="clearshadow" style="margin:0;color:#000">Under a transparent inset shadow</p><div style="position:absolute;inset:0;box-shadow:inset 0 0 0 100px rgba(0,0,0,0)"></div></div>
      <div style="position:relative;height:50px;margin-top:10px;background:#fff"><p data-id="outershadow" style="margin:0;color:#000">Inside a layer's outer shadow</p><div style="position:absolute;inset:0;box-shadow:0 0 0 20px rgba(0,0,0,0.5)"></div></div>
      <div style="position:relative;height:50px;margin-top:30px;background:#fff"><p data-id="inlinering" style="margin:0;padding-left:20px;color:#000">Inside an inline box's ring</p><div style="position:absolute;left:0;right:0;top:0"><span style="padding:12px 150px;border:2px solid #c00"></span></div></div>
    `);
    const ids = [
      'shadowscrim',
      'ringinset',
      'bordered',
      'shadowpseudo',
      'ringpseudo',
      'inlineframed',
      'inlineclear',
      'clearshadow',
      'outershadow',
      'inlinering',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A box paints its border and an inset box-shadow over its own
    // background, and neither is composited: the scrim's 10% tint alone
    // would read ~16.8:1 where its 50% shadow over it leaves ~4.4:1. A ring
    // that does not reach the text, a transparent shadow, and an outer
    // shadow (painted outside the box only) leave the text's own 21:1.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
    ]);
    expect(res.results[0].detail).toContain('<div.shadowed> paints over the text at');
    expect(res.results[0].detail).toContain('with its inset box-shadow');
    expect(res.results[1].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[2].detail).toContain('<div.banded> paints over the text at');
    expect(res.results[2].detail).toContain('with its border or scrollbar');
    expect(res.results[3].detail).toContain('<div.shadowpseudo> paints over the text at');
    expect(res.results[3].detail).toContain('with ::after generated content that covers it');
    expect(res.results[4].detail).toContain('contrast ratio 21.00:1');
    // An inline box draws its border around each line fragment, above the
    // line where the border is a top one.
    expect(res.results[5].detail).toContain('<span.inlineband> paints over the text at');
    expect(res.results[5].detail).toContain('with its border or scrollbar');
    expect(res.results[6].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[7].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[8].detail).toContain('contrast ratio 21.00:1');
    // An inline box's ring lies around its line fragment, not across it.
    expect(res.results[9].detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a frame that paints nothing, or lies anywhere in a layer above the text', async () => {
    const page = await openPage(`
      <style>
        .staticframe::after { content: ""; display: block; height: 30px; border-top: 20px solid rgba(255, 0, 0, 0.5) }
        .staticclear::after { content: ""; display: block; height: 30px }
        .staticclearborder::after { content: ""; display: block; height: 30px; border-top: 20px solid transparent }
      </style>
      <div style="position:relative;height:50px;background:#fff"><p data-id="staticframe" style="margin:0;color:#000">Under generated content in normal flow with a border</p><div class="staticframe" style="position:absolute;inset:0"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="staticclear" style="margin:0;color:#000">Under transparent generated content in normal flow</p><div class="staticclear" style="position:absolute;inset:0"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="staticclearborder" style="margin:0;color:#000">Under generated content with a transparent border</p><div class="staticclearborder" style="position:absolute;inset:0"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="clearband" style="margin:0;color:#000">Under a layer's transparent top border</p><div style="position:absolute;inset:0;border-top:20px solid transparent"></div></div>
    `);
    const ids = ['staticframe', 'staticclear', 'staticclearborder', 'clearband'];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A ::before / ::after in normal flow has no box the computed style pins
    // down, so its border may lie anywhere in the layer, the text included:
    // here a 50% red band over black text (~4.5:1, #800000 on #ff8080) read
    // 21:1 when it was skipped. A transparent border paints nothing, on generated content or
    // on the layer itself, and leaves the text's own 21:1.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['passed', null],
    ]);
    expect(res.results[0].detail).toContain('<div.staticframe> paints over the text at');
    expect(res.results[0].detail).toContain('with ::after generated content that may cover it');
    for (const i of [1, 2, 3]) expect(res.results[i].detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a frame or generated content beneath the text', async () => {
    const page = await openPage(`
      <style>
        .ancpseudo { position: relative }
        .ancpseudo::after { content: ""; position: absolute; left: 0; top: 0; width: 300px; height: 10px; border-top: 20px solid rgba(255, 0, 0, 0.5); pointer-events: none }
        .ancring { position: relative }
        .ancring::after { content: ""; position: absolute; inset: 0; border: 2px solid #c00; pointer-events: none }
        .negframe { position: relative; z-index: 0 }
        .negframe::before { content: ""; position: absolute; left: 0; top: 0; width: 300px; height: 10px; z-index: -1; border-top: 20px solid #000 }
        .ownglyph { position: relative }
        .ownglyph::after { content: "XXXXXXXXXXXXXXXXXXXX"; position: absolute; left: 0; top: 0; color: #f00 }
        .ownshadow { position: relative }
        .ownshadow::after { content: ""; position: absolute; inset: 0; box-shadow: inset 0 0 0 100px rgba(0, 0, 0, 0.5) }
        .negglyph { position: relative; z-index: 0 }
        .negglyph::before { content: "SALE"; position: absolute; left: 0; top: 0; width: 300px; height: 50px; z-index: -1; color: #ccc; font-size: 40px }
        .chevron { position: relative }
        .chevron::before { content: "v"; position: absolute; right: 30px; top: 50%; color: #000; transform: translateY(-50%) rotateX(20deg) }
        .chevron::after { content: ""; position: absolute; right: 12px; top: 50%; width: 8px; height: 8px; border-right: 2px solid #000; border-bottom: 2px solid #000; transform: translateY(-50%) rotate(45deg) }
      </style>
      <div class="under" style="background:#fff;border-top:30px solid #000"><p data-id="beneathborder" style="margin:-30px 0 0;color:#fff">Over its container's border</p></div>
      <div class="vignette" style="margin-top:10px;height:50px;background:#fff;box-shadow:inset 0 0 0 100px rgba(0,0,0,0.6)"><p data-id="beneathshadow" style="margin:0;color:#000">Over an inset shadow</p></div>
      <div style="height:50px;background:#fff;box-shadow:inset 0 0 0 100px rgba(0,0,0,0.6)"><div style="background:#fff"><p data-id="beneathcovered" style="margin:0;color:#000">Over an opaque layer above an inset shadow</p></div></div>
      <div style="height:50px;background:#fff;padding:12px;box-shadow:inset 0 0 0 2px #c00"><p data-id="beneathring" style="margin:0;color:#000">Inside an inset ring that does not reach it</p></div>
      <div class="ancpseudo" style="height:50px;background:#fff"><p data-id="ancpseudo" style="margin:0;color:#000">Under an ancestor's click-through border</p></div>
      <div class="ancring" style="height:50px;background:#fff;padding:12px"><p data-id="ancring" style="margin:0;color:#000">Inside an ancestor's click-through ring</p></div>
      <div class="negframe" style="height:50px;background:#fff"><p data-id="negframe" style="margin:0;color:#fff">Over a border its ancestor paints beneath it</p></div>
      <div style="height:50px;background:#fff"><p data-id="ownglyph" class="ownglyph" style="margin:0;color:#000">Under its own positioned glyphs</p></div>
      <div style="height:50px;background:#fff"><p data-id="ownshadow" class="ownshadow" style="margin:0;color:#595959;background:#fff">Under its own inset-shadow pseudo</p></div>
      <div class="negglyph" style="height:50px;background:#fff"><p data-id="negglyph" style="margin:0;color:#000">Over glyphs its ancestor paints beneath it</p></div>
      <div class="chevron" style="height:50px;background:#fff;padding:12px 40px 12px 12px"><p data-id="chevron" style="margin:0;color:#000">Beside a rotated chevron and an arrow</p></div>
    `);
    const ids = [
      'beneathborder',
      'beneathshadow',
      'beneathcovered',
      'beneathring',
      'ancpseudo',
      'ancring',
      'negframe',
      'ownglyph',
      'ownshadow',
      'negglyph',
      'chevron',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A box paints its border and an inset box-shadow over its own background
    // and beneath its content, and neither is composited: white text over a
    // black border is 21:1 where the container's own white would read 1:1,
    // and black text over a 60% black shadow ~3.7:1, not 21:1. Where an
    // opaque layer above the frame hides it, or the frame does not reach the
    // text, the text's own colours decide. A positioned ::before / ::after
    // that paints only glyphs, a border or an inset box-shadow is read the
    // same way, the text's own one included (the hit test lists it as the
    // text's owner): red glyphs over the text, and #595959 under a 50% black
    // shadow (~3.5:1, #2c2c2c on #808080), read 21:1 and 7:1 when such a
    // pseudo was skipped.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
    ]);
    expect(res.results[0].detail).toContain(
      'the border or scrollbar of <div.under> lies beneath the text where the backdrop shows through'
    );
    expect(res.results[1].detail).toContain('the inset box-shadow of <div.vignette> lies beneath');
    expect(res.results[2].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[3].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[4].detail).toContain(
      "<div.ancpseudo>::after is a positioned box that covers the text's position"
    );
    expect(res.results[5].detail).toContain('contrast ratio 21.00:1');
    // A negative z-index sinks the pseudo, its border and its glyphs beneath
    // the text.
    expect(res.results[6].detail).toContain(
      'the border or scrollbar of <div.negframe>::before lies beneath'
    );
    expect(res.results[7].detail).toContain(
      "'ownglyph'::after is a positioned box that covers the text's position"
    );
    expect(res.results[8].detail).toContain(
      "'ownshadow'::after is a positioned box that covers the text's position"
    );
    expect(res.results[9].detail).toContain(
      'the generated content of <div.negglyph>::before lies beneath'
    );
    // The chevron's 2D turn is read where it places it, beside the text. The
    // arrow's 3D turn leaves its box not pinned down, and a transparent one,
    // glyphs or a frame, is taken to paint nothing there.
    expect(res.results[10].detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: text in a border-collapse cell stands on the cell, not on the half of its border outside it', async () => {
    // A collapsed cell holds half of the border it shares: 6px of these 12px,
    // so text at its padding edge lies on the white. The second text is drawn
    // 6px back over the border, which is what the text of a cell that really
    // reaches its border reads.
    const cell = (id: string, margin: string) =>
      `<table style="border-collapse:collapse;margin-bottom:20px"><tr><td style="border:12px solid #222;background:#fff;padding:0"><span data-id="${id}" style="display:block;color:#444;margin-left:${margin}">h</span></td></tr></table>`;
    const page = await openPage(`${cell('oncell', '0')}${cell('onborder', '-6px')}`);
    const res = await assertOn(page, [
      { type: 'contrast_meets_wcag', element: 'oncell' },
      { type: 'contrast_meets_wcag', element: 'onborder' },
    ]);
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['unknown', 'input_missing'],
    ]);
    expect(res.results[1].detail).toContain('the border or scrollbar of <td> lies beneath');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a colour the parser cannot read is never taken for transparent', async () => {
    const page = await openPage(`
      <div style="position:relative;height:50px;background:#fff"><p data-id="pep3" style="margin:0;color:#000">Under a click-through display-p3 scrim</p><div class="pep3" style="position:absolute;inset:0;pointer-events:none;background:color(display-p3 0 0 0 / 0.6)"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="peclear" style="margin:0;color:#000">Under a click-through transparent layer</p><div style="position:absolute;inset:0;pointer-events:none;background:rgba(0,0,0,0)"></div></div>
      <div style="height:50px;background:#fff"><p data-id="fillp3" style="margin:0;color:#000;-webkit-text-fill-color:color(display-p3 1 1 1)">A display-p3 white fill over a black color</p></div>
      <div style="height:50px;background:#fff"><p data-id="fillrgb" style="margin:0;color:#fff;-webkit-text-fill-color:#000">A readable black fill over a white color</p></div>
    `);
    const ids = ['pep3', 'peclear', 'fillp3', 'fillrgb'];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // Each unreadable row read 21:1 passed before: the p3 scrim was dropped as
    // painting nothing (the page shows ~3.7:1), and the p3 white fill fell back
    // to the black `color` (the page shows white on white, 1:1).
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
    ]);
    expect(res.results[0].detail).toContain(
      "<div.pep3> paints a background whose colour could not be read at the text's position but computes pointer-events: none"
    );
    expect(res.results[1].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[2].detail).toContain(
      'its text colour "color(display-p3 1 1 1)" could not be read'
    );
    expect(res.results[3].detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a pointer-events: none layer that paints a frame or generated content', async () => {
    const page = await openPage(`
      <style>
        .sibpseudo::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6) }
        .sibpseudomiss::after { content: ""; position: absolute; left: 600px; top: 0; width: 40px; height: 40px; background: rgba(0, 0, 0, 0.6) }
        .sibpseudoflow::before { content: ""; display: block; height: 40px; background: rgba(0, 0, 0, 0.6) }
        .sibclear::after { content: ""; position: absolute; inset: 0; border: 20px solid transparent }
        .sibring::after { content: ""; position: absolute; inset: 0; border: 2px solid #c00 }
        .hiddenhost::after { content: ""; position: absolute; inset: 0; visibility: visible; background: rgba(0, 0, 0, 0.6) }
      </style>
      <div style="position:relative;height:50px;background:#fff"><p data-id="peshadow" style="margin:0;color:#000">Under a click-through inset-shadow scrim</p><div class="peshadow" style="position:absolute;inset:0;pointer-events:none;box-shadow:inset 0 0 0 100px rgba(0,0,0,0.6)"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="peborder" style="margin:0;color:#000">Under a click-through layer's top border</p><div class="peborder" style="position:absolute;inset:0;pointer-events:none;border-top:20px solid rgba(255,0,0,0.5)"></div></div>
      <div style="position:relative;height:50px;background:#fff;padding:12px"><p data-id="pering" style="margin:0;color:#000">Inside a click-through ring that does not reach it</p><div style="position:absolute;inset:0;pointer-events:none;box-shadow:inset 0 0 0 2px #c00"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="sibpseudo" style="margin:0;color:#000">Under a click-through layer's ::after scrim</p><div class="sibpseudo" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="sibpseudomiss" style="margin:0;color:#000">Beside a click-through layer's ::after scrim</p><div class="sibpseudomiss" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="sibpseudoflow" style="margin:0;color:#000">Under a click-through layer's ::before in normal flow</p><div class="sibpseudoflow" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="sibclear" style="margin:0;color:#000">Under a click-through layer's transparent ::after</p><div class="sibclear" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="position:relative;height:50px;background:#fff;padding:12px"><p data-id="sibring" style="margin:0;color:#000">Inside a click-through ::after ring that does not reach it</p><div class="sibring" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="hiddenhost" style="margin:0;color:#000">Under a hidden click-through layer's visible ::after</p><div class="hiddenhost" style="position:absolute;inset:0;pointer-events:none;visibility:hidden"></div></div>
    `);
    const ids = [
      'peshadow',
      'peborder',
      'pering',
      'sibpseudo',
      'sibpseudomiss',
      'sibpseudoflow',
      'sibclear',
      'sibring',
      'hiddenhost',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // The hit test skips each of these layers, so where it lies in the paint
    // order is unknown: a frame that reaches the text, and a ::before /
    // ::after that paints there, make contrast unknown like a background.
    // Each read 21:1 when only a background was looked for, where the page
    // shows ~3.7:1 (a 60% black scrim) or ~4.5:1 (a 50% red band over the
    // text).
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
    ]);
    const blind = "at the text's position but computes pointer-events: none";
    expect(res.results[0].detail).toContain(`<div.peshadow> paints its inset box-shadow ${blind}`);
    expect(res.results[1].detail).toContain(
      `<div.peborder> paints its border or scrollbar ${blind}`
    );
    expect(res.results[2].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[3].detail).toContain(`<div.sibpseudo>::after paints ${blind}`);
    expect(res.results[4].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[5].detail).toContain(`<div.sibpseudoflow>::before paints ${blind}`);
    expect(res.results[6].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[7].detail).toContain('contrast ratio 21.00:1');
    // A box at visibility: hidden paints nothing, but its pseudo-element can.
    expect(res.results[8].detail).toContain(`<div.hiddenhost>::after paints ${blind}`);
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a layer at visibility: collapse paints nothing, as one at hidden', async () => {
    const page = await openPage(`
      <style>
        .collapsehost::after { content: ""; position: absolute; inset: 0; visibility: visible; background: rgba(0, 0, 0, 0.6) }
        .collapsedpseudo::after { content: ""; position: absolute; inset: 0; visibility: collapse; background: rgba(0, 0, 0, 0.6) }
      </style>
      <div style="position:relative;height:50px;background:#fff"><p data-id="pecollapse" style="margin:0;color:#000">Under a collapsed click-through scrim</p><div style="position:absolute;inset:0;pointer-events:none;visibility:collapse;background:rgba(0,0,0,0.6);border-top:20px solid rgba(255,0,0,0.5)"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="collapsehost" style="margin:0;color:#000">Under a collapsed click-through layer's visible ::after</p><div class="collapsehost" style="position:absolute;inset:0;pointer-events:none;visibility:collapse"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="collapsedpseudo" style="margin:0;color:#000">Under a click-through layer's collapsed ::after</p><div class="collapsedpseudo" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="position:relative;height:50px;background:#fff"><div style="visibility:collapse;background:rgba(0,0,0,0.6);border-top:20px solid rgba(255,0,0,0.5)"><p data-id="incollapse" style="visibility:visible;margin:0;color:#000">Visible text inside a collapsed box</p></div></div>
    `);
    const ids = ['pecollapse', 'collapsehost', 'collapsedpseudo', 'incollapse'];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // `collapse` outside a table behaves as `hidden`: the box paints no
    // background, border or frame, while a ::after that sets visibility:
    // visible still paints (and a collapsed ::after does not). Cases 0 and 2
    // pin the click-through census (hitHiddenLayers, pseudoShown): either
    // checking `hidden` alone would read them ~3.7:1 or unknown. Case 3 is
    // visible text in a collapsed box, read through the layers beneath it
    // (paintOf): the box's own background paints nothing there. Its border
    // lies above the text, so it pins no frame reader.
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
    ]);
    for (const i of [0, 2, 3]) expect(res.results[i].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[1].detail).toContain(
      "<div.collapsehost>::after paints at the text's position but computes pointer-events: none"
    );
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a pointer-events: none layer that paints text', async () => {
    const page = await openPage(`
      <style>
        .watermark::after { content: "DRAFT"; position: absolute; left: 0; top: 0; width: 300px; height: 40px; color: rgba(255, 0, 0, 0.5); font-size: 30px }
        .glyphaside::before { content: "*"; position: absolute; left: 600px; top: 0; color: #c00 }
      </style>
      <div style="position:relative;height:50px;background:#fff"><p data-id="watermarked" style="margin:0;color:#000">Under a click-through watermark</p><div class="watermark" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="glyphaside" style="margin:0;color:#000">Beside a click-through glyph</p><div class="glyphaside" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="tipped" style="margin:0;color:#000">Under a click-through tooltip's text</p><div class="tip" style="position:absolute;left:0;top:0;pointer-events:none;color:#c00">A tooltip over the text</div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="labelaside" style="margin:0;color:#000">Beside a click-through label</p><div style="position:absolute;left:0;top:0;width:700px;pointer-events:none;color:#c00;text-align:right">Label</div></div>
      <div style="position:relative;height:50px;background:#fff"><p data-id="tagaside" style="margin:0;padding-top:20px;color:#000">In a click-through tag's box, away from its text</p><div style="position:absolute;left:0;top:0;width:400px;height:48px;border:1px solid #999;pointer-events:none;color:#555;font-size:9px;line-height:10px">Tag</div></div>
    `);
    const ids = ['watermarked', 'glyphaside', 'tipped', 'labelaside', 'tagaside'];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // Glyphs a click-through layer paints over the text, its own or its
    // ::before / ::after's, are as unplaceable as its background; where they
    // lie elsewhere in its box, the text's own colours decide.
    // A framed one is read in its box, its own text only where that text
    // lies: the tag's text, at its top-left corner, misses the point.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
    ]);
    const blind = "at the text's position but computes pointer-events: none";
    expect(res.results[0].detail).toContain(`<div.watermark>::after paints ${blind}`);
    expect(res.results[1].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[2].detail).toContain(`<div.tip> paints its own text ${blind}`);
    expect(res.results[3].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[4].detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a ::before / ::after where its 2D transform places it', async () => {
    const row = 'position:relative;height:50px;margin-top:10px;background:#fff';
    const top = 'margin:0;color:#000;line-height:20px';
    const low = 'margin:0;padding-top:30px;color:#000;line-height:20px';
    const page = await openPage(
      `
      <style>
        .bullet { padding-left: 16px }
        .bullet::before { content: ""; position: absolute; left: 0; top: 50%; width: 6px; height: 6px; background: #c00; transform: translateY(-50%) }
        .pctband::after { content: ""; position: absolute; left: 0; top: 0; width: 100%; height: 20px; background: rgba(0, 0, 0, 0.6); translate: 0 150% }
        .ribbon { overflow: hidden }
        .ribbon::before { content: "SALE"; position: absolute; right: -30px; top: 8px; width: 120px; text-align: center; color: #fff; background: #c00; transform: rotate(45deg) }
        .rotband::after { content: ""; position: absolute; inset: 0; border-top: 25px solid rgba(0, 0, 0, 0.6); rotate: 180deg }
        .scaleband::after { content: ""; position: absolute; left: 0; top: 0; width: 100%; height: 25px; background: rgba(0, 0, 0, 0.6); transform-origin: 0 100%; scale: 1 -1 }
        .movedaway::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); translate: 2000px 0 }
        .flat::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); transform: scale(0) }
        .band::after { content: ""; position: absolute; inset: 0; border-top: 25px solid rgba(0, 0, 0, 0.6); transform: rotate(180deg) }
        .bulletover::before { content: ""; position: absolute; left: 0; top: 50%; width: 300px; height: 24px; background: rgba(0, 0, 0, 0.6); transform: translateY(-50%) }
        .ownrot::after { content: "XXXXXXXXXXXXXXXXXXXX"; position: absolute; left: 0; top: 0; color: #f00; transform: rotate(0.5deg) }
        .old { position: relative; display: inline-block; color: #000; font-size: 20px }
        .slashrot::after { content: ""; position: absolute; left: 0; top: calc(50% - 3px); width: 100%; border-top: 6px solid #fff; transform: rotate(-3deg) }
        .pathed::after { content: ""; position: absolute; left: 400px; top: 0; width: 300px; height: 50px; background: rgba(0, 0, 0, 0.6); offset-path: path('M -250 25 L -249 25') }
        .persp::after { content: ""; position: absolute; left: 300px; top: 10px; width: 200px; height: 30px; background: rgba(0, 0, 0, 0.6); transform-origin: 100% 50%; transform: perspective(100px) translateZ(50px) }
        .boxed::after { content: ""; position: absolute; left: 0; top: 0; width: 150px; height: 50px; padding-left: 150px; background: rgba(0, 0, 0, 0.6); transform-box: content-box; transform-origin: 0 0; transform: scale(-1, 1) }
        .rotx::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); rotate: x 30deg }
        .scalez::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); scale: 1 1 2 }
        .transz::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); translate: 0 0 10px }
        .negband { z-index: 0 }
        .negband::before { content: ""; position: absolute; inset: 0; z-index: -1; border-top: 25px solid #000; transform: rotate(180deg) }
      </style>
      <div class="bullet" style="${row}"><p data-id="bullet" style="margin:0;color:#000;line-height:50px">Beside a transformed bullet</p></div>
      <div class="pctband" style="${row}"><p data-id="pctband" style="${top}">Above a band a percentage translate moves down</p></div>
      <div class="ribbon" style="${row};width:700px"><p data-id="ribbon" style="margin:0;color:#000">A card title away from its ribbon</p></div>
      <div class="rotband" style="${row}"><p data-id="rotband" style="${top}">Above a band the rotate property turns down</p></div>
      <div class="movedaway" style="${row}"><p data-id="movedaway" style="margin:0;color:#000">A scrim its translate moves away</p></div>
      <div class="flat" style="${row}"><p data-id="flat" style="margin:0;color:#000">A scrim a scale(0) flattens</p></div>
      <div class="band" style="${row}"><p data-id="ringflip" style="${top}">Above a band turned to the bottom</p></div>
      <div class="band" style="${row}"><p data-id="ringover" style="${low}">Under a band turned to the bottom</p></div>
      <div class="bulletover" style="${row}"><p data-id="bulletover" style="margin:0;color:#000;line-height:50px">Under a translated scrim</p></div>
      <div style="${row}"><p data-id="ownrot" class="ownrot" style="margin:0;color:#000">Under its own rotated glyphs</p></div>
      <div style="${row}"><span data-id="slashrot" class="old slashrot">$1,299.00</span></div>
      <div class="pathed" style="${row}"><p data-id="pathed" style="margin:0;color:#000">Under a scrim a motion path moves</p></div>
      <div class="persp" style="${row}"><p data-id="persp" style="margin:0;color:#000">Under a scrim a perspective enlarges</p></div>
      <div class="boxed" style="${row}"><p data-id="boxed" style="margin:0;color:#000">Under a scrim flipped about its content</p></div>
      <div class="rotx" style="${row}"><p data-id="rotx" style="margin:0;color:#000">Under a scrim turned about its x axis</p></div>
      <div class="scalez" style="${row}"><p data-id="scalez" style="margin:0;color:#000">Under a scrim scaled along z</p></div>
      <div class="transz" style="${row}"><p data-id="transz" style="margin:0;color:#000">Under a scrim moved along z</p></div>
      <div class="negband" style="${row}"><p data-id="negband" style="${low};color:#fff">Over a band turned beneath it</p></div>
      <div style="${row}"><p data-id="pebandaway" style="${top}">Above a click-through band turned away</p><div class="band" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div style="${row}"><p data-id="pebandover" style="${low}">Under a click-through band turned onto it</p><div class="band" style="position:absolute;inset:0;pointer-events:none"></div></div>
      <div class="scaleband" style="${row}"><p data-id="scaleband" style="${top}">Above a band the scale property flips down</p></div>
    `,
      { width: 800, height: 1400 }
    );
    const ids = [
      'bullet',
      'pctband',
      'ribbon',
      'rotband',
      'movedaway',
      'flat',
      'ringflip',
      'ringover',
      'bulletover',
      'ownrot',
      'slashrot',
      'pathed',
      'persp',
      'boxed',
      'rotx',
      'scalez',
      'transz',
      'negband',
      'pebandaway',
      'pebandover',
      'scaleband',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A positioned ::before / ::after is read where its 2D transform places
    // it, the text's point taken into its own box: a bullet and a ribbon
    // beside the text, a scrim a translate moves away or a scale(0)
    // flattens, a band a half turn moves off the text, and a band that the
    // translate, rotate or scale property alone moves off it (by a
    // percentage of its own height, a half turn, a flip about its bottom
    // edge) each leave the text's own 21:1, where each read unknown while a
    // transform left the box unknown and those three properties were not
    // read. Moved onto the text, the band, a scrim and the text's own
    // turned glyphs or strike-through stop the measurement as covering it:
    // the last two read 21:1 when a transformed pseudo was taken to paint
    // nothing. The same band sunk beneath white text is a frame beneath it,
    // where skipping it read 1:1. A box the computed style does not pin
    // down — a motion path, a perspective, a transform about its content
    // box, a rotate, scale or translate property in 3D — may cover the text:
    // each lies over it here.
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
    ]);
    for (const i of [0, 1, 2, 3, 4, 5, 6, 18, 20]) {
      expect(res.results[i].detail).toContain('contrast ratio 21.00:1');
    }
    expect(res.results[7].detail).toContain('<div.band> paints over the text at');
    expect(res.results[7].detail).toContain('with ::after generated content that covers it');
    expect(res.results[8].detail).toContain('with ::before generated content that covers it');
    expect(res.results[9].detail).toContain(
      "'ownrot'::after is a positioned box that covers the text's position"
    );
    expect(res.results[10].detail).toContain(
      "'slashrot'::after is a positioned box that covers the text's position"
    );
    for (const i of [11, 12, 13, 14, 15, 16]) {
      expect(res.results[i].detail).toContain('with ::after generated content that may cover it');
    }
    expect(res.results[17].detail).toContain(
      'the border or scrollbar of <div.negband>::before lies beneath'
    );
    expect(res.results[19].detail).toContain(
      "<div.band>::after paints at the text's position but computes pointer-events: none"
    );
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a stretched link across its card, a tint at rest, a pseudo in normal flow', async () => {
    const page = await openPage(
      `
      <style>
        .card { position: relative; background: #fff; border: 1px solid #ddd; padding: 12px; width: 400px; margin-top: 8px }
        .stretched::after { content: ""; position: absolute; inset: 0; z-index: 1 }
        .chev::before { content: ""; position: absolute; right: 16px; top: 50%; width: 6px; height: 6px; border-top: 2px solid #06c; border-right: 2px solid #06c; transform: translateY(-50%) rotate(45deg) }
        .chevin::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 6px; border-top: 2px solid #06c; border-right: 2px solid #06c; transform: rotate(45deg) }
        .slide::before { content: ""; display: inline-block; width: 380px; height: 0; border-top: 24px solid rgba(0, 0, 0, 0.6); transform: translateY(-30px) }
        .btn { display: inline-block; padding: 6px 12px; border: 1px solid #0d6efd; background: #0d6efd; color: #fff; text-decoration: none }
        .soft { display: inline-block; margin-top: 30px; padding: 6px 12px; background: rgba(13, 110, 253, 0.5); color: #052c65; text-decoration: none }
        .tint::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.4); opacity: 0 }
        .overlay { position: absolute; inset: 0; pointer-events: none }
        .overlay::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.4); opacity: 0 }
        .fadedneg { position: relative; z-index: 0; height: 50px; margin-top: 10px; background: #fff }
        .fadedneg::before { content: ""; position: absolute; inset: 0; z-index: -1; background: #000; opacity: 0.5 }
        .softin { background: rgba(13, 110, 253, 0.5); color: #052c65 }
        .nudge::before { content: ""; display: inline-block; position: relative; top: -30px; width: 380px; height: 0; border-top: 24px solid rgba(0, 0, 0, 0.6) }
        .slideup::before { content: ""; display: inline-block; width: 300px; height: 0; border-top: 20px solid rgba(0, 0, 0, 0.6); transform: translateY(-28px) }
      </style>
      <div class="card"><h3 data-id="chevlink" style="margin:0;color:#000">A card whose link has a chevron</h3><a class="stretched chev" href="#">Read more</a></div>
      <div class="card"><h3 data-id="chevinline" style="margin:0;color:#000">A card whose link leads with a chevron</h3><a class="stretched chevin" href="#">Read more</a></div>
      <div class="card"><h3 data-id="slid" style="margin:0;color:#000">A card under a band its link slides up</h3><a class="stretched slide" href="#">Read more</a></div>
      <div class="card"><h3 data-id="btncard" style="margin:0;color:#000">A card with a stretched button</h3><a class="btn stretched" href="#">Go somewhere</a></div>
      <div class="card"><p data-id="softdesc" style="margin:0;color:#595959">A card description in grey</p><a class="soft stretched" href="#">Go somewhere</a></div>
      <div class="card tint"><p data-id="tint" style="margin:0;color:#000">A card with a hover tint at rest</p></div>
      <div class="card"><p data-id="overlay" style="margin:0;color:#000">A card with a click-through tint at rest</p><div class="overlay"></div></div>
      <div class="fadedneg"><p data-id="fadedneg" style="margin:0;color:#000">Over a half-faded backdrop beneath it</p></div>
      <div style="position:relative;height:50px;margin-top:10px;background:#fff"><p data-id="peimg" style="margin:0;color:#000">Under a click-through image</p><img src="${PIXEL_PNG}" style="position:absolute;left:0;top:0;width:300px;height:40px;pointer-events:none;opacity:0.5"></div>
      <div style="position:relative;height:50px;margin-top:10px;background:#fff"><p data-id="tipoverflow" style="margin:0;color:#000">Under a label that overflows its box</p><div style="position:absolute;left:0;top:0;width:0;white-space:nowrap;pointer-events:none;color:#c00">A label wider than its box</div></div>
      <div class="card" style="width:200px"><p data-id="wrapped" style="margin:0;color:#000">Before it <a class="softin stretched" href="#">a link that wraps onto a second line</a></p></div>
      <div class="card"><h3 data-id="nudged" style="margin:0;color:#000">A card under a band its link nudges up</h3><a class="stretched nudge" href="#">Read more</a></div>
      <div style="position:relative;height:60px;margin-top:10px;background:#fff"><p data-id="peslid" style="margin:0;color:#000">Under a click-through band slid up</p><div class="slideup" style="pointer-events:none;padding-top:10px"></div></div>
    `,
      { width: 800, height: 1300 }
    );
    const ids = [
      'chevlink',
      'chevinline',
      'slid',
      'btncard',
      'softdesc',
      'tint',
      'overlay',
      'fadedneg',
      'peimg',
      'tipoverflow',
      'wrapped',
      'nudged',
      'peslid',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A stretched link is listed across its card for its ::after, so the
    // hit test lists it over the card's title. Its chevron, turned in place
    // or laid out in its line, lies on the link, and its own background (a
    // button's fill, solid or half blue) only inside its box: the title
    // keeps its 21:1 and the grey description its 7:1, where the fill read
    // over the title as covering it, or as 2.88:1. An inline link's fill
    // lies on its line fragments alone: the words before it, inside its
    // bounding box, keep their 21:1. A pseudo in normal flow that its own
    // transform or its relative offsets move up over the title may cover
    // it, and so does a click-through one its transform moves. A tint at
    // opacity 0 paints nothing, the card's own or a click-through layer's;
    // a sunk ::before at opacity 0.5 tints the backdrop half-way (#000 at
    // 50% over white: 5.32:1, where reading it opaque gave 1:1). A
    // click-through image is replaced content, and a click-through label's
    // text is looked for where it overflows its box.
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
    ]);
    for (const i of [0, 1, 3, 5, 6, 10]) {
      expect(res.results[i].detail).toContain('contrast ratio 21.00:1');
    }
    expect(res.results[2].detail).toContain('<a.stretched.slide> paints over the text at');
    expect(res.results[2].detail).toContain('with ::before generated content that may cover it');
    expect(res.results[4].detail).toContain('contrast ratio 7.00:1');
    expect(res.results[7].detail).toContain('contrast ratio 5.32:1');
    const blind = "at the text's position but computes pointer-events: none";
    expect(res.results[8].detail).toContain(`<img> paints replaced content ${blind}`);
    expect(res.results[9].detail).toContain(`<div> paints its own text ${blind}`);
    expect(res.results[11].detail).toContain('<a.stretched.nudge> paints over the text at');
    expect(res.results[11].detail).toContain('with ::before generated content that may cover it');
    expect(res.results[12].detail).toContain(`<div.slideup>::before paints ${blind}`);
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a ::before / ::after the transforms and zoom above it draw', async () => {
    const page = await openPage(
      `
      <style>
        .row { position: relative; height: 110px; margin-top: 10px; background: #fff }
        .twice, .twiceaway { position: absolute; left: 0; top: 0; width: 300px; height: 50px; transform: scale(2); transform-origin: 0 0 }
        .twice::after { content: ""; position: absolute; left: 150px; top: 0; width: 150px; height: 50px; background: rgba(0, 0, 0, 0.6) }
        .twiceaway::after { content: ""; position: absolute; left: 0; top: 0; width: 100px; height: 50px; background: rgba(0, 0, 0, 0.6) }
        .flip { position: absolute; left: 0; top: 0; width: 600px; height: 50px; transform: scale(-1, 1) }
        .flip::after { content: ""; position: absolute; left: 0; top: 0; width: 200px; height: 50px; background: rgba(0, 0, 0, 0.6) }
        .quarter { position: absolute; left: 0; top: 0; width: 100px; height: 100px; transform: rotate(90deg) }
        .quarter::after { content: ""; position: absolute; left: 0; top: 0; width: 100px; height: 20px; background: rgba(0, 0, 0, 0.6) }
        .byscale { scale: 2; transform-origin: 0 0; width: 300px; height: 50px }
        .byscale::after { content: ""; position: absolute; left: 150px; top: 0; width: 150px; height: 50px; background: rgba(0, 0, 0, 0.6) }
        .zoomed { zoom: 2; position: relative; height: 40px }
        .zband, .zbandaway { position: absolute; left: 0; top: 0; width: 300px; height: 25px }
        .zband::after { content: ""; position: absolute; left: 150px; top: 0; width: 150px; height: 25px; background: rgba(0, 0, 0, 0.6) }
        .zbandaway::after { content: ""; position: absolute; left: 0; top: 0; width: 60px; height: 25px; background: rgba(0, 0, 0, 0.6) }
        .deck { transform: scale(0.5); transform-origin: 0 0; width: 800px; height: 240px }
        .slide { position: relative; width: 800px; height: 240px; background: #fff }
        .caption::after { content: ""; position: absolute; left: 40px; top: 90px; width: 600px; height: 50px; background: rgba(0, 0, 0, 0.75); transform: rotate(-2deg) }
        .lazy { content-visibility: auto; margin-left: 300px; height: 60px }
        .flat3d { transform-style: preserve-3d; margin-left: 300px; height: 60px }
        .pinned::after { content: ""; position: fixed; left: 0; top: 0; width: 200px; height: 40px; background: rgba(0, 0, 0, 0.6) }
        .placed::after { content: ""; position: absolute; left: 0; top: 0; width: 200px; height: 40px; background: rgba(0, 0, 0, 0.6) }
        .card2 { position: relative; width: 200px; transform: scale(2); transform-origin: 0 0; background: #fff; padding: 6px }
        .stretched::after { content: ""; position: absolute; inset: 0; z-index: 1 }
        .slideup { display: inline-block; margin-top: 8px }
        .slideup::before { content: ""; display: inline-block; width: 180px; height: 0; border-top: 10px solid rgba(0, 0, 0, 0.6); transform: translateY(-26px) }
        .zmid { zoom: 2 }
        .zmid::after, .zown::after { content: ""; position: absolute; left: 100px; top: 0; width: 150px; height: 25px; background: rgba(0, 0, 0, 0.6) }
        .zown::after { zoom: 2 }
        .tilted { position: relative; width: 400px; height: 50px; transform: rotateY(60deg) }
        .tilted::after, .pathed::after { content: ""; position: absolute; left: 300px; top: 0; width: 100px; height: 50px; background: rgba(0, 0, 0, 0.6) }
        .pathed { position: relative; width: 400px; height: 50px; offset-path: path('M 200 25 L 400 25'); offset-distance: 0; offset-rotate: 0deg }
        .flipup { position: absolute; left: 0; top: 0; width: 400px; height: 60px; transform: scale(1, -1) }
        .flipup::after { content: ""; position: absolute; left: 0; top: 0; width: 400px; height: 20px; background: rgba(0, 0, 0, 0.6) }
        .calcmoved { position: absolute; left: 0; top: 0; width: 300px; height: 50px; translate: calc(10% - 30px) 0; scale: 2; transform-origin: 0 0 }
        .calcmoved::after { content: ""; position: absolute; left: 150px; top: 0; width: 150px; height: 50px; background: rgba(0, 0, 0, 0.6) }
      </style>
      <div class="row"><p data-id="twice" style="margin:0;padding-left:310px;color:#000">Under a scrim its layer doubles</p><div class="twice"></div></div>
      <div class="row"><p data-id="twiceaway" style="margin:0;padding-left:310px;color:#000">Beside a scrim its layer doubles</p><div class="twiceaway"></div></div>
      <div class="row"><p data-id="flipfar" style="margin:0;padding-left:410px;color:#000">Under a scrim its layer flips</p><div class="flip"></div></div>
      <div class="row"><p data-id="flipnear" style="margin:0;padding-left:10px;color:#000">Clear of a scrim its layer flips</p><div class="flip"></div></div>
      <div class="row"><p data-id="quarter" style="margin:0;color:#000">Clear of it</p><div class="quarter"></div></div>
      <div class="row"><div class="byscale"><p data-id="byscale" style="margin:0;padding-left:150px;color:#000">Under a scrim</p></div></div>
      <div class="row"><div class="zoomed"><p data-id="zoomed" style="margin:0;padding-left:155px;color:#000">Under</p><div class="zband"></div></div></div>
      <div class="row"><div class="zoomed"><p data-id="zoomedaway" style="margin:0;padding-left:155px;color:#000">Beside</p><div class="zbandaway"></div></div></div>
      <div style="height:130px;margin-top:10px"><div class="deck"><div class="slide"><p data-id="deck" style="position:absolute;left:60px;top:100px;margin:0;color:#000;font-size:28px">Revenue grew this quarter</p><i class="caption"></i></div></div></div>
      <div class="row"><div class="lazy"><p data-id="lazy" class="pinned" style="margin:0;color:#000">Under a fixed scrim lazily rendered</p></div></div>
      <div class="row"><div class="flat3d"><p data-id="flat3d" class="placed" style="margin:0;color:#000">Under a scrim in a 3D context</p></div></div>
      <div class="row" style="height:140px"><div class="card2"><h3 data-id="card2" style="margin:0;font-size:12px;color:#000">Title of a doubled card</h3><a class="stretched slideup" href="#">Go</a></div></div>
      <div class="row"><div class="zmid"></div><span data-id="zoommid" style="position:absolute;left:210px;top:5px;color:#000">Over a scrim a block between doubles</span></div>
      <div class="row"><div class="zown"></div><span data-id="zoomown" style="position:absolute;left:210px;top:5px;color:#000">Over a scrim its own zoom doubles</span></div>
      <div class="row"><div class="tilted"><p data-id="tilted" style="margin:0;padding-left:300px;color:#000">Tilted</p></div></div>
      <div class="row"><div class="pathed"><p data-id="pathed" style="margin:0;padding-left:300px;color:#000">On a path</p></div></div>
      <div class="row"><div class="flipup"></div><p data-id="flipup" style="position:absolute;left:10px;top:42px;margin:0;color:#000">Under a band its layer flips down</p></div>
      <div class="row"><p data-id="calcmoved" style="margin:0;padding-left:310px;color:#000">Under a scrim its layer doubles</p><div class="calcmoved"></div></div>
    `,
      { width: 800, height: 2450 }
    );
    // A content-visibility: auto block skips its content, which the hit test
    // then misses, until a rendered frame finds it on screen.
    await page.waitForFunction(() =>
      document.querySelector('[data-id="lazy"]')?.checkVisibility({ contentVisibilityAuto: true })
    );
    const ids = [
      'twice',
      'twiceaway',
      'flipfar',
      'flipnear',
      'quarter',
      'byscale',
      'zoomed',
      'zoomedaway',
      'deck',
      'lazy',
      'flat3d',
      'card2',
      'zoommid',
      'zoomown',
      'tilted',
      'pathed',
      'flipup',
      'calcmoved',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A positioned ::before / ::after is drawn by every transform and zoom
    // from its containing block up, so its box is read in that block's own
    // pixels and drawn into the viewport as they are. A scrim a layer at
    // scale(2) doubles onto the text, one a flipped layer draws across onto
    // it, and one a zoom: 2 doubles each cover it, where reading the box
    // unscaled passed them at 21:1; one in a layer the scale property alone
    // doubles covers it too, where that layer was not taken to hold it and
    // nothing was named over the text. The same scrims doubled, flipped or
    // zoomed away, and a band its layer's quarter turn moves off the text,
    // leave it at 21:1, where the flipped one and the turned one read as
    // covering it. A caption band on a slide scaled to fit (scale(0.5)),
    // itself turned 2deg, covers the slide's title: read unscaled it missed
    // the title, which passed at 21:1 where the page shows ~2.0:1. A lazily
    // rendered block (content-visibility: auto) and a 3D context
    // (transform-style: preserve-3d) hold their positioned descendants, fixed
    // ones too: a fixed scrim there is not pinned down and may cover the
    // text, and an absolute one there covers it, where each, placed against
    // the viewport or the row, passed at 21:1. A band a stretched link's own
    // transform slides up a doubled card reaches twice as far as that
    // transform says, so it may cover the card's title, which passed at 21:1.
    // A zoom draws a positioned one's own lengths wherever it lies above it:
    // a scrim whose static block (zoom: 2) lies between it and its
    // containing block, or that is at zoom: 2 itself, lies twice as far in
    // and twice as wide, under the text set over it, which passed at 21:1
    // where that block's scale alone placed the scrim short of it. A scrim
    // in a block turned in 3D, or moved along a motion path, is not pinned
    // down, and may cover the text: neither is read. A band a block flips
    // upside down lies at its foot, under the text set there, which passed
    // at 21:1 where the band was read at the block's top. A block moved by
    // a calc() translate is still read at the scale it is drawn at, so its
    // scrim covers the text, where splitting the calc() at its spaces left
    // the block unread and the scrim one that only may cover it.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
    ]);
    for (const i of [1, 3, 4, 7]) {
      expect(res.results[i].detail).toContain('contrast ratio 21.00:1');
    }
    const covers = 'with ::after generated content that covers it';
    for (const [i, layer] of [
      [0, '<div.twice>'],
      [2, '<div.flip>'],
      [5, '<div.byscale>'],
      [6, '<div.zband>'],
      [8, '<i.caption>'],
    ] as const) {
      expect(res.results[i].detail).toContain(`${layer} paints over the text at`);
      expect(res.results[i].detail).toContain(covers);
    }
    expect(res.results[9].detail).toContain(
      "'lazy'::after is a positioned box that covers the text's position"
    );
    expect(res.results[10].detail).toContain(
      "'flat3d'::after is a positioned box that covers the text's position"
    );
    expect(res.results[11].detail).toContain('<a.stretched.slideup> paints over the text at');
    expect(res.results[11].detail).toContain('with ::before generated content that may cover it');
    for (const [i, layer] of [
      [12, '<div.zmid>'],
      [13, '<div.zown>'],
      [16, '<div.flipup>'],
    ] as const) {
      expect(res.results[i].detail).toContain(
        `${layer}::after is a positioned box that covers the text's position`
      );
    }
    for (const [i, layer] of [
      [14, '<div.tilted>'],
      [15, '<div.pathed>'],
    ] as const) {
      expect(res.results[i].detail).toContain(`${layer} paints over the text at`);
      expect(res.results[i].detail).toContain('with ::after generated content that may cover it');
    }
    expect(res.results[17].detail).toContain('<div.calcmoved> paints over the text at');
    expect(res.results[17].detail).toContain(covers);
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a ::before / ::after a turned, bordered, nested or click-through block draws', async () => {
    const page = await openPage(
      `
      <style>
        .row { position: relative; height: 130px; margin-top: 10px; background: #fff }
        .fz::after { content: ""; position: fixed; left: 70px; top: 0; width: 80px; height: 30px; background: rgba(0, 0, 0, 0.6) }
        .turnr, .turnl { position: absolute; left: 0; top: 0; width: 100px; height: 100px; transform: rotate(90deg) }
        .turnl { transform: rotate(-90deg) }
        .turnr::after, .turnl::after { content: ""; position: absolute; left: 0; top: 0; width: 100px; height: 20px; background: rgba(0, 0, 0, 0.6) }
        .bordered { position: absolute; left: 0; top: 0; width: 300px; height: 50px; border-left: 50px solid transparent; transform: scale(2); transform-origin: 0 0 }
        .bordered::after { content: ""; position: absolute; left: 0; top: 0; width: 100px; height: 25px; background: rgba(0, 0, 0, 0.6) }
        .twicepe { position: absolute; left: 0; top: 0; width: 300px; height: 50px; transform: scale(2); transform-origin: 0 0; pointer-events: none }
        .twicepe::after { content: ""; position: absolute; left: 150px; top: 0; width: 150px; height: 50px; background: rgba(0, 0, 0, 0.6) }
        .rot { position: absolute; left: 0; top: 0; width: 100px; height: 100px; transform: rotate(90deg) }
        .flipx { position: absolute; left: 0; top: 0; width: 100px; height: 100px; transform: scale(-1, 1) }
        .flipx::after { content: ""; position: absolute; left: 0; top: 0; width: 30px; height: 20px; background: rgba(0, 0, 0, 0.6) }
        .willmove { position: absolute; left: 0; top: 0; width: 300px; height: 60px; will-change: translate }
        .willmove::after, .willcontain::after { content: ""; position: fixed; left: 0; top: 0; width: 100px; height: 60px; background: rgba(0, 0, 0, 0.6) }
        .willcontain { position: absolute; left: 0; top: 0; width: 300px; height: 60px; will-change: contain }
        .willorigin { margin-left: 300px; width: 200px; height: 60px; will-change: transform-origin }
        .willorigin::after { content: ""; position: absolute; left: 0; top: 0; width: 100px; height: 60px; background: rgba(0, 0, 0, 0.6) }
      </style>
      <div class="row"><div style="zoom:2"><i class="fz"></i></div><span data-id="fixedzoom" style="position:absolute;left:200px;top:5px;color:#000">Hi</span></div>
      <div class="row"><div class="turnr"></div><span data-id="turnedright" style="position:absolute;left:82px;top:40px;color:#000">Hi</span></div>
      <div class="row"><div class="turnl"></div><span data-id="turnedleft" style="position:absolute;left:2px;top:40px;color:#000">Hi</span></div>
      <div class="row"><div class="bordered"></div><span data-id="bordered" style="position:absolute;left:265px;top:10px;color:#000">Hi</span></div>
      <div class="row"><p data-id="twicepe" style="margin:0;padding-left:310px;color:#000">Under a click-through scrim</p><div class="twicepe"></div></div>
      <div class="row"><div class="rot"><div class="flipx"></div></div><span data-id="composed" style="position:absolute;left:82px;top:76px;color:#000">Hi</span></div>
      <div class="row"><div class="willmove"></div><span data-id="willmove" style="position:absolute;left:20px;top:20px;color:#000">Hi</span></div>
      <div class="row"><div class="willcontain"></div><span data-id="willcontain" style="position:absolute;left:20px;top:20px;color:#000">Hi</span></div>
      <div class="row"><div class="willorigin"></div><span data-id="willorigin" style="position:absolute;left:20px;top:20px;color:#000">Hi</span></div>
    `,
      { width: 800, height: 1300 }
    );
    const ids = [
      'fixedzoom',
      'turnedright',
      'turnedleft',
      'bordered',
      'twicepe',
      'composed',
      'willmove',
      'willcontain',
      'willorigin',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // Each text lies under a scrim (the page shows ~3.7:1), placed only by
    // reading its containing block as it is drawn. A fixed one is drawn at
    // the zoom above it (zoom: 2), twice as far in and twice as wide. A band
    // a block turned a quarter turn either way stands along one of its
    // sides, and one a flip nested in a quarter turn lands in its far
    // corner. One a bordered block at scale(2) lies past that border, which
    // the scale draws twice as wide too, and one in a doubled block that
    // computes pointer-events: none lies where the hit test cannot place it
    // against the text. A fixed one whose block's will-change names
    // translate or contain, which hold fixed boxes at some value, is not
    // pinned down (the latter passed at 21:1), and one whose static block's
    // will-change names transform-origin, which holds none, is placed
    // against the row and covers the text, where read against that block it
    // passed at 21:1. Each passed at 21:1 at 56b111b.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
    ]);
    for (const [i, layer] of [
      [0, '<i.fz>'],
      [1, '<div.turnr>'],
      [2, '<div.turnl>'],
      [3, '<div.bordered>'],
      [5, '<div.flipx>'],
      [8, '<div.willorigin>'],
    ] as const) {
      expect(res.results[i].detail).toContain(
        `${layer}::after is a positioned box that covers the text's position`
      );
    }
    expect(res.results[4].detail).toContain(
      "<div.twicepe>::after paints at the text's position but computes pointer-events: none"
    );
    // A fixed box inside an element that holds fixed boxes is laid out
    // against that element's padding box, so its box is known.
    for (const [i, layer] of [
      [6, '<div.willmove>'],
      [7, '<div.willcontain>'],
    ] as const) {
      expect(res.results[i].detail).toContain(
        `${layer}::after is a positioned box that covers the text's position`
      );
    }
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a box no transform reaches, the containing blocks an inline box makes, and a click-through ::before / ::after outside its element', async () => {
    const page = await openPage(
      `
      <style>
        .row { position: relative; height: 64px; margin-top: 6px; background: #fff; font: 16px/20px monospace }
        .hi { position: absolute; color: #000 }
        .scrim::after { content: ""; position: absolute; left: 0; top: 0; width: 100px; height: 60px; background: rgba(0, 0, 0, 0.6) }
        .ilink { position: relative; transform: scale(2); color: #000 }
        .ilink::after { content: ""; position: absolute; left: 60px; top: 0; width: 60px; height: 20px; background: rgba(0, 0, 0, 0.6) }
        .cturn { display: contents; rotate: 90deg }
        .box { position: relative; width: 300px; height: 40px }
        .box::after { content: ""; position: absolute; left: 150px; top: 0; width: 100px; height: 40px; background: rgba(0, 0, 0, 0.6) }
        .willpos { margin-left: 300px; width: 200px; height: 60px; will-change: position }
        .crel { display: contents; position: relative }
        .split { position: relative; color: #000 }
        .split::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6) }
        .pe::after { pointer-events: none }
        .card { width: 100px; height: 20px; margin-left: 300px }
        .card::after { content: ""; position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); pointer-events: none }
        .state { position: relative; color: #000; text-decoration: none }
        .state::before { content: ""; position: absolute; inset: 0; background: transparent }
        .arrow::after { content: " >"; transform: translateX(0) }
        .chev { font: 16px/20px monospace; border: 0; background: #fff; padding: 0 }
        .chev::after { content: ">"; display: inline-block; transform: rotate(90deg); margin-left: 4px }
        .hero { position: relative; height: 64px }
        .hero::before { content: ""; display: block; height: 64px; background: rgb(20, 30, 90) }
        .holder { position: relative; translate: 0; width: 400px; height: 60px }
        .dimmer::before { content: ""; position: fixed; inset: 0; background: rgba(0, 0, 0, 0.6); pointer-events: none }
        .fhero { height: 64px }
        .fhero::after { content: ""; display: block; height: 64px; background: rgb(20, 30, 90) }
        .zholder { position: relative; translate: 0; width: 400px; height: 60px }
        .zmid { zoom: 2 }
        .zscrim::before { content: ""; position: fixed; left: 100px; top: 0; width: 50px; height: 30px; background: rgba(0, 0, 0, 0.6) }
      </style>
      <div class="row"><a class="ilink" href="#">A link</a><span class="hi" data-id="inlinescaled" style="left:75px;top:2px">Hi</span></div>
      <div class="row"><div class="cturn"><div class="box"></div></div><span class="hi" data-id="contentsturned" style="left:170px;top:10px">Hi</span></div>
      <div class="row"><div class="willpos scrim"></div><span class="hi" data-id="willpos" style="left:320px;top:20px">Hi</span></div>
      <div class="row"><div class="willpos scrim"></div><span class="hi" data-id="willposaway" style="left:20px;top:20px">Hi</span></div>
      <div class="row"><div style="margin-left:300px"><div class="crel"><i class="scrim"></i></div></div><span class="hi" data-id="contentsrel" style="left:20px;top:20px">Hi</span></div>
      <div class="row"><div style="margin-left:300px"><div class="crel scrim"></div></div><span class="hi" data-id="contentsown" style="left:20px;top:20px">Hi</span></div>
      <div class="row"><div style="padding-left:300px"><span class="scrim" style="transform:translateX(0)">x</span></div><span class="hi" data-id="inlinexfcb" style="left:10px;top:10px">Hi</span></div>
      <div class="row"><div style="padding-left:300px"><span class="scrim" style="contain:paint">x</span></div><span class="hi" data-id="inlinecontaincb" style="left:10px;top:10px">Hi</span></div>
      <div class="row"><div style="padding-left:300px"><span class="scrim" style="will-change:transform">x</span></div><span class="hi" data-id="inlinewillcb" style="left:10px;top:10px">Hi</span></div>
      <div class="row"><div style="padding-left:300px"><span class="scrim pe" style="filter:blur(0)">x</span></div><span class="hi" data-id="inlinefiltercb" style="left:10px;top:10px">Hi</span></div>
      <div class="row"><div style="padding-left:300px"><span class="scrim pe" style="will-change:filter">x</span></div><span class="hi" data-id="inlinewillfilter" style="left:10px;top:10px">Hi</span></div>
      <div class="row"><p style="width:22.5ch;margin:0">aaaaaaaaaaaaaaaa <a class="split" href="#">bb cccccccccccccccccc dd</a></p><span class="hi" data-id="splitltr" style="left:18ch;top:3px">Hi</span></div>
      <div class="row"><p dir="rtl" style="width:22.5ch;margin:0">aaaaaaaaaaaaaaaa <a class="split" href="#">bb cccccccccccccccccc dd</a></p><span class="hi" data-id="splitrtl" style="left:17ch;top:23px">Hi</span></div>
      <div class="row"><p style="width:22.5ch;margin:0">aaaaaaaaaaaaaaaa <a class="split pe" href="#">bb cccccccccccccccccc dd</a></p><span class="hi" data-id="splitpe" style="left:18ch;top:3px">Hi</span></div>
      <div class="row"><div class="card"></div><span class="hi" data-id="cardout" style="left:10px;top:30px">Hi</span></div>
      <div class="row"><a class="state arrow" href="#"><span data-id="arrowlink">Read more</span></a></div>
      <div class="row"><button class="state chev"><span data-id="chevronbtn">Options</span></button></div>
      <div class="row hero"><h1 data-id="herohead" style="position:absolute;left:10px;top:20px;margin:0;font:16px/20px monospace;color:#fff">Title</h1></div>
      <div class="row"><div class="holder"><i class="dimmer" style="display:block;width:10px;height:10px;margin-left:380px"></i><span class="hi" data-id="dimholder" style="left:10px;top:20px">Hi</span></div></div>
      <div class="row fhero"><h1 data-id="floathead" style="float:left;margin:10px 0 0 10px;font:16px/20px monospace;color:#fff">Title</h1></div>
      <div class="row"><div class="zholder"><div class="zmid"><i class="zscrim"></i></div><span class="hi" data-id="zoomfixed" style="left:210px;top:20px">Hi</span></div></div>
    `,
      { width: 800, height: 1560 }
    );
    const ids = [
      'inlinescaled',
      'contentsturned',
      'willpos',
      'willposaway',
      'contentsrel',
      'contentsown',
      'inlinexfcb',
      'inlinecontaincb',
      'inlinewillcb',
      'inlinefiltercb',
      'inlinewillfilter',
      'splitltr',
      'splitrtl',
      'splitpe',
      'cardout',
      'arrowlink',
      'chevronbtn',
      'herohead',
      'dimholder',
      'floathead',
      'zoomfixed',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // Each "Hi" the 60% black scrim covers shows ~3.7:1 (measured), where a
    // read that misses the scrim passes it at 21:1: a transform that applies
    // to no box (an inline link's scale(2), a display: contents wrapper's
    // rotate), a static block will-change: position makes a containing block,
    // a display: contents element that makes none, an inline box's transform,
    // contain or will-change: transform, which hold nothing, a link split
    // over two lines, which holds its scrim from its first line's start (its
    // last line's under rtl), a click-through ::after outside its element's
    // box, and a fixed dimmer held by a translate: 0 block. A filter, or
    // will-change: filter, does make an inline box hold it, away from the
    // text. The split link's paragraph and its "Hi" are sized in ch, so the
    // link wraps onto exactly two lines, with the "Hi" inside its scrim,
    // whatever monospace font the platform resolves: in px, Linux's DejaVu
    // Sans Mono (9.63px a glyph, against Consolas' 8.8px) wraps it onto
    // three, where its containing block runs back from the first line's
    // start, so the scrim covers no "Hi" and the page shows 21:1.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
    ]);
    const covers = "is a positioned box that covers the text's position";
    for (const [i, layer] of [
      [0, '<a.ilink>'],
      [1, '<div.box>'],
      [2, '<div.willpos.scrim>'],
      [4, '<i.scrim>'],
      [5, '<div.crel.scrim>'],
      [6, '<span.scrim>'],
      [7, '<span.scrim>'],
      [8, '<span.scrim>'],
      [11, '<a.split>'],
      [12, '<a.split>'],
    ] as const) {
      expect(res.results[i].detail).toContain(`${layer}::after ${covers}`);
    }
    for (const i of [3, 9, 10, 15, 16]) {
      expect(res.results[i].detail).toContain('contrast ratio 21.00:1');
    }
    // A zoom between a fixed box and the block that holds it draws its
    // lengths: at zoom 2 its left: 100px lies 200px into the block.
    expect(res.results[20].detail).toContain(`<i.zscrim>::before ${covers}`);
    // A ::before / ::after can be click-through on its own, its element not.
    const blind = "at the text's position but computes pointer-events: none";
    expect(res.results[13].detail).toContain(`<a.split.pe>::after paints ${blind}`);
    expect(res.results[14].detail).toContain(`<div.card>::after paints ${blind}`);
    expect(res.results[18].detail).toContain(`<i.dimmer>::before paints ${blind}`);
    // A headline positioned over the hero its in-flow ::before colours (the
    // page shows white on navy) failed at 1.00:1 as white on white; so did
    // one floated over the hero its in-flow ::after colours.
    expect(res.results[17].detail).toContain(
      '<div.row.hero>::before is laid out in normal flow inside <div.row.hero>'
    );
    expect(res.results[19].detail).toContain(
      '<div.row.fhero>::after is laid out in normal flow inside <div.row.fhero>'
    );
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: text in a modal dialog, over its ::backdrop and the page it makes inert', async () => {
    // Each page shows a modal dialog's text at (20, 20). The page under a
    // modal dialog is inert, and the hit test lists none of it: white text
    // in a transparent dialog over navy page content failed at 1.00:1 as
    // white on white, and so did white text over a black ::backdrop. Text
    // over an opaque dialog background, or an opaque ::backdrop, is decided
    // there; text that the page shows through to is unknown. A body's fixed
    // ::before backdrop lies under the top layer, so the dialog's own
    // background decides (it was unknown, as a layer the tab cannot order).
    const css = (extra: string): string =>
      `<style>dialog { border: 0; padding: 0; margin: 0; left: 20px; top: 20px; position: fixed }
        .page { position: absolute; left: 0; top: 0; width: 400px; height: 200px } ${extra}</style>`;
    const pages: Array<[string, string]> = [
      [
        'cleardlg',
        'dialog { background: transparent; color: #fff } dialog::backdrop { background: transparent } .page { background: rgb(10, 10, 40) }',
      ],
      [
        'blackdrop',
        'dialog { background: transparent; color: #fff } dialog::backdrop { background: #000 } .page { background: #fff }',
      ],
      [
        'opaquedlg',
        'dialog { background: #fff; color: #000 } .page { background: rgb(10, 10, 40) }',
      ],
      [
        'bodydrop',
        'body { height: 40px } body::before { content: ""; position: fixed; inset: 0; background: rgb(20, 30, 60) } dialog { background: #fff; color: #000; top: 120px }',
      ],
    ];
    const outcomes: Array<Array<[string, string | null]>> = [];
    const details: string[] = [];
    for (const [id, extra] of pages) {
      const page = await openPage(
        `${css(extra)}<div class="page"></div><dialog id="dlg"><p data-id="${id}" style="margin:0">Dialog text on the page</p></dialog>`
      );
      await page.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).showModal());
      const res = await assertOn(page, [{ type: 'contrast_meets_wcag', element: id }]);
      outcomes.push(verdicts(res));
      details.push(res.results[0].detail ?? '');
      await page.close();
    }
    expect(outcomes).toEqual([
      [['unknown', 'input_missing']],
      [['passed', null]],
      [['passed', null]],
      [['passed', null]],
    ]);
    expect(details[0]).toContain(
      'the page under the modal dialog <dialog#dlg> (inert, so the hit test lists none of it)'
    );
    for (const detail of details.slice(1)) expect(detail).toContain('contrast ratio 21.00:1');
  }, 60_000);

  it('contrast_meets_wcag: an in-flow ::before / ::after is read where its place in the flow puts it', async () => {
    const page = await openPage(
      `
      <style>
        .row { position: relative; margin-top: 6px; background: #fff; font: 16px/20px sans-serif }
        .card { height: 120px }
        .card::before { content: ""; display: block; height: 4px; background: #06c }
        .panel { height: 90px; color: #000 }
        .panel::before { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #0a0; margin-right: 6px }
        .bar { display: flex; height: 40px; color: #000 }
        .bar::before { content: ""; width: 4px; background: #c00 }
        .head { height: 80px; color: #000; margin: 0 }
        .head::after { content: ""; display: block; width: 40px; height: 3px; background: #c00; margin-top: 8px }
      </style>
      <div class="row card"><span data-id="cardbadge" style="position:absolute;top:40px;right:12px;color:#000">NEW</span></div>
      <div class="row panel">Online<span data-id="dottip" style="position:absolute;left:10px;top:50px;color:#000">Last seen today</span></div>
      <div class="row bar"><span>Menu</span><span data-id="flexfloat" style="float:right;margin-left:auto">Settings</span></div>
      <div class="row head">Heading<span data-id="afterbar" style="position:absolute;right:10px;top:40px;color:#000">NEW</span></div>
    `,
      { width: 800, height: 600 }
    );
    const ids = ['cardbadge', 'dottip', 'flexfloat', 'afterbar'];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // Text positioned out of a block's flow may lie over the block's in-flow
    // ::before / ::after, but only where its place in the flow puts it: a
    // card's 4px top band, a status dot on the panel's first line and a
    // heading's underline bar after its text lie away from the badge and the
    // tooltip set elsewhere in the block, which were unknown when the whole
    // block bounded them. A float on a flex item does not apply: that text is
    // in the bar's flow, beside its accent.
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
    ]);
    for (const r of res.results) expect(r.detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: an in-flow ::before / ::after whose place in the flow is not read, and what the top layer is read over', async () => {
    // In each unknown row the page shows white on navy, where the row's own
    // white read beneath the badge would fail it: a block ::after after a
    // line an inline-block makes taller starts lower than the line's text; a
    // tile whose align-content centres it, and a button, lay their ::before
    // lower than the content box's top. A label's click-through asterisk
    // lies inside the label's box, not over the paragraph below it.
    const flow = await openPage(
      `
      <style>
        .row { position: relative; margin-top: 6px; background: #fff; font: 16px/20px sans-serif; color: #000 }
        .prof { height: 90px }
        .prof::after { content: ""; display: block; height: 24px; background: rgb(20, 30, 90) }
        .lead { height: 80px; font: 16px/40px sans-serif }
        .lead::after { content: ""; display: block; height: 24px; background: rgb(20, 30, 90) }
        .tile { height: 120px; align-content: center }
        .tile::before { content: ""; display: block; height: 40px; background: rgb(20, 30, 90) }
        .btile { display: block; position: relative; width: 300px; height: 120px; border: 0; padding: 0; background: #fff; font: 16px/20px sans-serif }
        .btile::before { content: ""; display: block; height: 40px; background: rgb(20, 30, 90) }
        .req { display: block }
        .req::after { content: " *"; color: #c00; pointer-events: none }
      </style>
      <div class="row prof"><span style="display:inline-block;width:48px;height:48px;background:#ccc;vertical-align:middle"></span> Jane Doe<span data-id="linebox" style="position:absolute;right:10px;bottom:4px;color:#fff">PRO</span></div>
      <div class="row lead">Name<span data-id="leading" style="position:absolute;right:10px;top:52px;color:#fff;line-height:16px">PRO</span></div>
      <div class="row tile"><span data-id="aligncenter" style="position:absolute;left:10px;top:56px;color:#fff">LIVE</span></div>
      <div class="row"><button class="btile"><span data-id="buttontile" style="position:absolute;left:10px;top:56px;color:#fff">LIVE</span></button></div>
      <div class="row"><label class="req">Name</label><p data-id="belowreq" style="margin:0">Paragraph below the label</p></div>
    `,
      { width: 800, height: 600 }
    );
    const ids = ['linebox', 'leading', 'aligncenter', 'buttontile', 'belowreq'];
    const res = await assertOn(
      flow,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A line at line-height 40px puts its block ::after half the leading
    // below the text: the band reaches that far, and the PRO badge sits low
    // enough in that ::after that only the half-leading reaches it.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
    ]);
    for (const [i, layer] of [
      [0, '<div.row.prof>::after'],
      [1, '<div.row.lead>::after'],
      [2, '<div.row.tile>::before'],
      [3, '<button.btile>::before'],
    ] as const) {
      expect(res.results[i].detail).toContain(`${layer} is laid out in normal flow inside`);
    }
    expect(res.results[4].detail).toContain('contrast ratio 21.00:1');
    await flow.close();

    // The top layer: a body's fixed scrim over a white card paints over the
    // card, so black text in a transparent popover above them shows ~2.4:1
    // (21:1 with the scrim read beneath the card); text in a transparent
    // popover inside a modal dialog lies over the dialog's black ::backdrop
    // (1.00:1 with the page's white read beneath it); an opaque menu popover
    // over a card's stretched-link ::after decides alone. A negative
    // z-index ::before of a card that is a stacking context paints just above
    // the card's background, so it is composited there (white on navy, as the
    // page shows); the same ::before of a card that is not one is read as
    // unreadable (the page shows white on white).
    const tops: Array<[string, string, string]> = [
      [
        'popscrim',
        `<style>body::before { content: ""; position: fixed; inset: 0; background: rgba(0, 0, 0, 0.7); pointer-events: none }
          .card { background: #fff; height: 120px; margin: 20px }
          #pop { margin: 0; padding: 0; border: 0; background: transparent; inset: auto; left: 40px; top: 40px; color: #000 }</style>
          <div class="card"></div><div id="pop" popover="manual"><p data-id="popscrim" style="margin:0">Popover text over the card</p></div>`,
        'pop',
      ],
      [
        'popindialog',
        `<style>dialog { border: 0; padding: 0; margin: 0; left: 20px; top: 20px; background: transparent; color: #fff; overflow: visible }
          dialog::backdrop { background: #000 }
          #pop { margin: 0; padding: 0; border: 0; background: transparent; inset: auto; left: 20px; top: 200px; color: #fff }</style>
          <dialog id="dlg"><p style="margin:0">Dialog</p><div id="pop" popover="manual"><p data-id="popindialog" style="margin:0">Popover text in the dialog</p></div></dialog>`,
        'dlg pop',
      ],
      [
        'portalmenu',
        `<style>.card { position: relative; background: #fff; height: 160px; margin: 20px }
          .card a::after { content: ""; position: absolute; inset: 0; z-index: 1; background: rgba(0, 0, 0, 0.6) }
          #pop { margin: 0; padding: 4px; border: 0; background: #fff; inset: auto; left: 40px; top: 40px; color: #000 }</style>
          <div class="card"><a href="#">Card link</a></div><div id="pop" popover="manual"><p data-id="portalmenu" style="margin:0">Menu item</p></div>`,
        'pop',
      ],
      [
        'negz',
        `<style>.card { position: relative; z-index: 0; background: #fff; height: 140px; margin: 20px }
          .card::before { content: ""; position: absolute; inset: 0; z-index: -1; background: rgb(20, 30, 90) }
          #pop { margin: 0; padding: 0; border: 0; background: transparent; inset: auto; left: 40px; top: 40px; color: #fff }</style>
          <div class="card"></div><div id="pop" popover="manual"><p data-id="negz" style="margin:0">Popover text over the card</p></div>`,
        'pop',
      ],
      [
        'negzflat',
        `<style>.card { position: relative; background: #fff; height: 140px; margin: 20px }
          .card::before { content: ""; position: absolute; inset: 0; z-index: -1; background: rgb(20, 30, 90) }
          #pop { margin: 0; padding: 0; border: 0; background: transparent; inset: auto; left: 40px; top: 40px; color: #fff }</style>
          <div class="card"></div><div id="pop" popover="manual"><p data-id="negzflat" style="margin:0">Popover text over the card</p></div>`,
        'pop',
      ],
    ];
    const outcomes: Array<Array<[string, string | null]>> = [];
    const details: string[] = [];
    for (const [id, body, open] of tops) {
      const page = await openPage(body, { width: 800, height: 700 });
      await page.evaluate((which) => {
        if (which.includes('dlg'))
          (document.getElementById('dlg') as HTMLDialogElement).showModal();
        (document.getElementById('pop') as HTMLElement).showPopover();
      }, open);
      const r = await assertOn(page, [{ type: 'contrast_meets_wcag', element: id }]);
      outcomes.push(verdicts(r));
      details.push(r.results[0].detail ?? '');
      await page.close();
    }
    expect(outcomes).toEqual([
      [['unknown', 'input_missing']],
      [['passed', null]],
      [['passed', null]],
      [['passed', null]],
      [['unknown', 'input_missing']],
    ]);
    expect(details[0]).toContain('<body>::before (on the page, under the top layer)');
    expect(details[1]).toContain('contrast ratio 21.00:1');
    expect(details[2]).toContain('contrast ratio 21.00:1');
    expect(details[3]).toContain('contrast ratio 15.41:1');
    expect(details[4]).toContain('<div.card>::before (on the page, under the top layer)');
  }, 90_000);

  it('contrast_meets_wcag: an in-flow ::after past a box that does not clip it, and a line taller than its container sets', async () => {
    // A block ::after overflows a 30px section that does not clip it, under a
    // badge positioned below the section's box; a span at line-height 80px,
    // an image three inline levels deep set middle, and a span set 30px
    // below the baseline before the line's last text make the last line
    // taller, so the block ::after after it lies lower than the container's
    // line-height puts it, under a badge there. The page shows black on navy
    // in each, where white read beneath it would pass at 21:1: unknown. A
    // block ::before band stays exact beside an inline-block: the badge far
    // below it is black on white.
    const svg =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='60'/%3E";
    const page = await openPage(
      `
      <style>
        .row { position: relative; margin-top: 6px; background: #fff; font: 16px/20px sans-serif; color: #000 }
        .spill { position: relative; height: 30px; margin: 6px 0 40px; font: 16px/20px sans-serif; color: #000 }
        .spill::after { content: ""; display: block; height: 40px; background: rgb(20, 30, 90) }
        .tall, .deep, .low { height: 120px }
        .tall::after, .deep::after, .low::after { content: ""; display: block; height: 24px; background: rgb(20, 30, 90) }
        .bb { height: 100px }
        .bb::before { content: ""; display: block; height: 4px; background: rgb(20, 30, 90) }
      </style>
      <section class="spill">Title<span data-id="spill" style="position:absolute;left:10px;top:40px;color:#000">PRO</span></section>
      <div class="row tall"><span style="line-height:80px">Name</span><span data-id="tallline" style="position:absolute;right:10px;top:84px;color:#000">PRO</span></div>
      <div class="row deep"><span><span><span><img alt="" src="${svg}" style="width:10px;height:60px;vertical-align:middle"></span></span></span> Name<span data-id="deepimg" style="position:absolute;right:10px;top:62px;color:#000">PRO</span></div>
      <div class="row low">Name<span style="vertical-align:-30px">x</span> more<span data-id="lowspan" style="position:absolute;right:10px;top:54px;color:#000">PRO</span></div>
      <div class="row bb"><span style="display:inline-block;width:20px;height:20px;background:#ccc"></span> Title<span data-id="beforeband" style="position:absolute;right:10px;top:60px;color:#000">PRO</span></div>
    `,
      { width: 800, height: 700 }
    );
    const ids = ['spill', 'tallline', 'deepimg', 'lowspan', 'beforeband'];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
    ]);
    for (const [i, layer] of [
      [0, '<section.spill>::after'],
      [1, '<div.row.tall>::after'],
      [2, '<div.row.deep>::after'],
      [3, '<div.row.low>::after'],
    ] as const) {
      expect(res.results[i].detail).toContain(`${layer} is laid out in normal flow inside`);
    }
    expect(res.results[4].detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a ::after past a box whose overflow is the viewport’s, and past boxes that really clip', async () => {
    // A block ::after overflows its box under a badge placed past it; the page
    // shows black on navy there, where white read beneath it would pass at
    // 21:1. A body whose `overflow: hidden` propagates to the viewport, and a
    // root with `overflow: hidden`, clip nothing of their own: unknown. A
    // plain div that clips, and one that scrolls, stay exact: the ::after is
    // cut off or reachable only by scrolling, the badge reads black on white.
    const navy = 'rgb(20, 30, 90)';
    const rows: Array<[string, string, string]> = [
      [
        'bodyhidden',
        `<style>body { height: 40px; overflow: hidden } body::after { content: ""; display: block; height: 40px; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="bodyhidden" style="position:absolute;left:10px;top:60px;color:#000">PRO</span>`,
        'unknown',
      ],
      [
        'roothidden',
        `<style>html { height: 60px; overflow: hidden } html::after { content: ""; display: block; height: 40px; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="roothidden" style="position:absolute;left:10px;top:60px;color:#000">PRO</span>`,
        'unknown',
      ],
      [
        // The root clips nothing and its ::after fits: the badge past the box
        // is exact. align-content bounds the ::after by the box (its place in
        // the flow is not read), so a spill that carried the viewport's size
        // past the box would reach the badge and read unknown.
        'rootfits',
        `<style>html { height: 100px; overflow: hidden; align-content: center } html::after { content: ""; display: block; height: 14px; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="rootfits" style="position:absolute;left:10px;top:110px;color:#000">PRO</span>`,
        'passed',
      ],
      [
        // The same, with the ::after placed by its flow: exact.
        'rootfits2',
        `<style>html { height: 100px; overflow: hidden } html::after { content: ""; display: block; height: 14px; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="rootfits2" style="position:absolute;left:10px;top:110px;color:#000">PRO</span>`,
        'passed',
      ],
      [
        'clipdiv',
        `<style>.c { height: 30px; overflow: hidden; margin-bottom: 60px } .c::after { content: ""; display: block; height: 40px; background: ${navy} }</style>
         <div class="c">Title</div>
         <span data-id="clipdiv" style="position:absolute;left:10px;top:50px;color:#000">PRO</span>`,
        'passed',
      ],
      [
        'scrolldiv',
        `<style>.c { height: 30px; overflow: auto; margin-bottom: 60px } .c::after { content: ""; display: block; height: 40px; background: ${navy} }</style>
         <div class="c">Title</div>
         <span data-id="scrolldiv" style="position:absolute;left:10px;top:50px;color:#000">PRO</span>`,
        'passed',
      ],
    ];
    const got: Array<[string, string, string | null, string]> = [];
    for (const [id, body] of rows) {
      const page = await openPage(body, { width: 800, height: 700 });
      // Precondition: the fixture really overflows (or clips) as described, so
      // a pass cannot come from a ::after that never reached the badge.
      const lay = await page.evaluate(() => ({
        body: document.body.scrollHeight - document.body.clientHeight,
        rootH: document.documentElement.offsetHeight,
      }));
      if (id === 'bodyhidden') expect(lay.body).toBeGreaterThanOrEqual(30);
      if (id === 'roothidden') expect(lay.rootH).toBe(60);
      if (id === 'rootfits' || id === 'rootfits2') expect(lay.rootH).toBe(100);
      const r = await assertOn(page, [{ type: 'contrast_meets_wcag', element: id }]);
      got.push([id, r.results[0].outcome, r.results[0].code ?? null, r.results[0].detail ?? '']);
      await page.close();
    }
    expect(got.map(([id, o]) => [id, o])).toEqual(rows.map(([id, , o]) => [id, o]));
    expect(got[0][2]).toBe('input_missing');
    expect(got[0][3]).toContain('<body>::after is laid out in normal flow inside');
    expect(got[1][2]).toBe('input_missing');
    expect(got[1][3]).toContain('<html>::after is laid out in normal flow inside');
    expect(got[2][3]).toContain('contrast ratio 21.00:1');
    expect(got[3][3]).toContain('contrast ratio 21.00:1');
    expect(got[4][3]).toContain('contrast ratio 21.00:1');
    expect(got[5][3]).toContain('contrast ratio 21.00:1');
  }, 60_000);

  it('contrast_meets_wcag: a root ::after whose extent the root’s children do not give is unknown', async () => {
    // Each page shows black on navy under the badge, which lies past the
    // root's box (overflow hidden on the root clips nothing of its own). What
    // the root's children say of its content cannot bound the ::after here:
    // padding and border add to its height, its own width can overflow, a
    // display: contents body has no box, an individual `translate` moves a
    // child's rect without moving its layout. The ::after is bounded by the
    // viewport, which holds the badge: unknown.
    const navy = 'rgb(20, 30, 90)';
    const rows: Array<[string, string, string | null]> = [
      [
        'padded',
        `<style>html { height: 100px; overflow: hidden } html::after { content: ""; display: block; height: 4px; padding: 40px 0; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="padded" style="position:absolute;left:10px;top:115px;color:#000">PRO</span>`,
        null,
      ],
      [
        'wide',
        `<style>html { width: 400px; height: 100px; overflow: hidden } html::after { content: ""; display: block; width: 700px; height: 20px; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="wide" style="position:absolute;left:500px;top:50px;color:#000">PRO</span>`,
        null,
      ],
      [
        'contents',
        `<style>html { height: 60px; overflow: hidden } body { display: contents } html::after { content: ""; display: block; height: 20px; background: ${navy} }</style>
         <div style="height:80px">Title</div>
         <span data-id="contents" style="position:absolute;left:10px;top:85px;color:#000">PRO</span>`,
        null,
      ],
      [
        'translated',
        `<style>html { height: 60px; overflow: hidden } html::after { content: ""; display: block; height: 40px; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="translated" style="position:absolute;left:10px;top:100px;color:#000">PRO</span>`,
        'translate: 0 -100px; height: 30px',
      ],
      [
        'relshift',
        `<style>html { height: 60px; overflow: hidden } html::after { content: ""; display: block; height: 40px; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="relshift" style="position:absolute;left:10px;top:100px;color:#000">PRO</span>`,
        'position: relative; top: -100px; height: 30px',
      ],
      [
        'inlinepseudo',
        `<style>html { height: 60px; overflow: hidden; line-height: 60px } html::after { content: ""; display: inline-block; width: 50px; height: 20px; background: ${navy} }</style>
         <div style="height:30px;line-height:20px">Title</div>
         <span data-id="inlinepseudo" style="position:absolute;left:10px;top:72px;font:4px/4px sans-serif;color:#000">PRO</span>`,
        null,
      ],
      [
        'zoomed',
        `<style>html { height: 100px; overflow: hidden } html::after { content: ""; display: block; height: 20px; zoom: 3; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="zoomed" style="position:absolute;left:10px;top:102px;font:4px/4px sans-serif;color:#000">PRO</span>`,
        null,
      ],
      [
        'rtl',
        `<style>html { direction: rtl; margin-left: 600px; width: 400px; height: 100px; overflow: hidden } html::after { content: ""; display: block; width: 700px; height: 20px; background: ${navy} }</style>
         <div style="height:30px">Title</div>
         <span data-id="rtl" style="position:absolute;left:350px;top:50px;color:#000">PRO</span>`,
        null,
      ],
    ];
    const got: Array<[string, string, string | null]> = [];
    for (const [id, body, translate] of rows) {
      const page = await openPage(body, { width: 1400, height: 700 });
      if (translate) {
        await page.evaluate((translate) => {
          const div = document.createElement('div');
          div.setAttribute('style', translate);
          document.documentElement.appendChild(div);
        }, translate);
      }
      const r = await assertOn(page, [{ type: 'contrast_meets_wcag', element: id }]);
      got.push([id, r.results[0].outcome, r.results[0].code ?? null]);
      await page.close();
    }
    expect(got).toEqual(rows.map(([id]) => [id, 'unknown', 'input_missing']));
  }, 90_000);

  it('contrast_meets_wcag: a ::after below a line another font makes taller, or a line-height of normal', async () => {
    // The fonts are `local()` faces with their metrics overridden, so the line
    // a face makes does not depend on which of the listed fonts the machine
    // has. RTall has an ascent of 2em: a span in it, at the same explicit
    // line-height, lifts its half of the line and makes the line box taller,
    // so a block ::after after it lies lower than the container's line-height
    // puts it. RGap has a normal line-height of 2.4em, not the 1.5em the
    // evaluator once assumed. Each badge is set in the last pixels of the
    // ::after the band would not reach (its true position read from a clone
    // with a real block in its place), the page showing black on navy there:
    // a passed was a false pass, and the verdict is unknown. A container all in
    // RTall at an explicit line-height is not made taller by it: exact.
    const face = (name: string, metrics: string): string =>
      `@font-face { font-family: ${name}; src: local("Liberation Sans"), local("DejaVu Sans"), local("Arial"); ${metrics} }`;
    const style = `<style>
      ${face('RTall', 'ascent-override: 200%; descent-override: 0%; line-gap-override: 0%')}
      ${face('RGap', 'ascent-override: 90%; descent-override: 30%; line-gap-override: 120%')}
      .c { width: 400px; height: 120px; color: #000 }
      .c::after { content: ""; display: block; height: 24px; background: rgb(20, 30, 90) }
      .probe::after { display: none }
    </style>`;
    type Row = {
      id: string;
      host: string; // the container's inline style
      content: string;
      plain: string; // the same content with the offending font taken out
      family: string;
      slice: boolean; // badge in the slice the band would miss, else far below the ::after
      outcome: string;
    };
    const rows: Row[] = [
      {
        id: 'tallspan',
        host: 'font: 16px/30px sans-serif',
        content: 'Some text <span style="font-family: RTall">Tall</span>',
        plain: 'Some text <span>Tall</span>',
        family: 'RTall',
        slice: true,
        outcome: 'unknown',
      },
      {
        id: 'normalgap',
        host: 'font: 16px/normal RGap',
        content: 'Some text here',
        plain: 'Some text here',
        family: 'RGap',
        slice: true,
        outcome: 'unknown',
      },
      ...(
        [
          ['weightspan', 'font-weight: 700'],
          ['italicspan', 'font-style: italic'],
          ['capsspan', 'font-variant: small-caps'],
          ['adjustspan', 'font-size-adjust: 0.6'],
          ['stretchspan', 'font-stretch: 150%'],
          ['variationspan', "font-variation-settings: 'wght' 700"],
          ['opticalspan', 'font-optical-sizing: none'],
          ['synthspan', 'font-synthesis: none'],
        ] as const
      ).map(
        ([id, css]): Row => ({
          id,
          host: 'font: 16px/30px RTall',
          content: `Some text <span style="${css}">more</span>`,
          plain: 'Some text <span>more</span>',
          family: 'RTall',
          slice: false,
          outcome: 'unknown',
        })
      ),
      {
        id: 'samefamily',
        host: 'font: 16px/30px RTall',
        content: 'Some text <span style="font-family: RTall">more</span>',
        plain: 'Some text <span>more</span>',
        family: 'RTall',
        slice: false,
        outcome: 'passed',
      },
    ];
    const got: Array<[string, string, string | null]> = [];
    for (const row of rows) {
      const page = await openPage(
        `${style}<div class="c" id="host" style="${row.host}">${row.content}</div>
         <span data-id="${row.id}" style="position:absolute;left:10px;top:0;font:4px/4px sans-serif;color:#000">PRO</span>`,
        { width: 800, height: 700 }
      );
      const read = await page.evaluate(
        async ({ family, plain, slice, content }) => {
          // Precondition: the face really loaded (`check` alone is not a load).
          const loaded = await document.fonts.load(`16px ${family}`);
          const ok = loaded.length > 0 && document.fonts.check(`16px ${family}`);
          const host = document.getElementById('host') as HTMLElement;
          // Where a real block put after this content lies, relative to the
          // container's top: with the content, and with the offender taken out.
          const blockTop = (html: string, hostStyle: string): number => {
            const probe = document.createElement('div');
            probe.className = 'c probe';
            probe.setAttribute('style', hostStyle);
            probe.innerHTML = `${html}<div style="height:24px"></div>`;
            document.body.appendChild(probe);
            const top = (probe.lastElementChild as HTMLElement).getBoundingClientRect().top;
            const rel = top - probe.getBoundingClientRect().top;
            probe.remove();
            return rel;
          };
          const style = host.getAttribute('style') as string;
          const real = blockTop(content, style);
          const control = blockTop(plain, style.replace(/RTall|RGap/, 'sans-serif'));
          const hostTop = host.getBoundingClientRect().top + window.scrollY;
          const badge = document.querySelector('[data-id]:not(#host)') as HTMLElement;
          badge.style.top = `${slice ? hostTop + real + 24 - 5 : hostTop + 100}px`;
          return { ok, differs: Math.abs(real - control), slice };
        },
        { family: row.family, plain: row.plain, slice: row.slice, content: row.content }
      );
      expect(read.ok).toBe(true);
      // Precondition: without the font, the block would not be where it is.
      if (row.slice) expect(read.differs).toBeGreaterThanOrEqual(1);
      const r = await assertOn(page, [{ type: 'contrast_meets_wcag', element: row.id }]);
      got.push([row.id, r.results[0].outcome, r.results[0].code ?? null]);
      await page.close();
    }
    expect(got).toEqual(
      rows.map((row) => [row.id, row.outcome, row.outcome === 'unknown' ? 'input_missing' : null])
    );
  }, 90_000);

  it('contrast_meets_wcag: a taller line is read only where it can reach the line a ::after sits on', async () => {
    // A paragraph wraps to six lines and ends in a block ::after (navy), under
    // which no badge sits: each badge is on the first line, inside the box and
    // far above the ::after. A `<code>` or `<sup>` on the FIRST line cannot
    // move the last line, so the ::after is where the band puts it, away from
    // the badge, and the badge reads exact (black on white 21:1; #ccc on white
    // fails). The same offenders on the LAST line, an unbounded shift (a
    // `vertical-align` length, a relative offset) and an atomic inline on the
    // last line can move it, and the ::after is bounded by the whole box,
    // which holds the badge: unknown.
    const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike ';
    const text = words.repeat(4);
    const rows: Array<[string, string, string, string]> = [
      ['codefirst', `<code>fn()</code> ${text}`, 'color:#000', 'passed'],
      ['codefirstfail', `<code>fn()</code> ${text}`, 'color:#ccc', 'failed'],
      ['supfirst', `x<sup>2</sup> ${text}`, 'color:#000', 'passed'],
      ['codelast', `${text}<code>fn()</code>`, 'color:#000', 'unknown'],
      ['suplast', `${text}x<sup>2</sup>`, 'color:#000', 'unknown'],
      ['valength', `<span style="vertical-align:-30px">x</span> ${text}`, 'color:#000', 'unknown'],
      [
        'relative',
        `<span style="position:relative;top:2px">x</span> ${text}`,
        'color:#000',
        'unknown',
      ],
      [
        'inlineblocklast',
        `${text}<span style="display:inline-block;width:10px;height:10px;background:#ccc"></span>`,
        'color:#000',
        'unknown',
      ],
    ];
    const got: Array<[string, string, string | null]> = [];
    for (const [id, content, badge] of rows) {
      const page = await openPage(
        `<style>
          .para { width: 200px; font: 16px/20px sans-serif; color: #000 }
          .para code { font: 13px monospace }
          .para::after { content: ""; display: block; height: 24px; background: rgb(20, 30, 90) }
        </style>
        <div class="para" id="host">${content}</div>
        <span data-id="${id}" style="position:absolute;left:10px;top:10px;${badge}">PRO</span>`,
        { width: 800, height: 700 }
      );
      // Precondition: the text wraps to at least five lines above the ::after,
      // so the offender and the ::after's line are far apart.
      const h = await page.evaluate(
        () => (document.getElementById('host') as HTMLElement).offsetHeight
      );
      expect(h - 24).toBeGreaterThanOrEqual(100);
      const r = await assertOn(page, [{ type: 'contrast_meets_wcag', element: id }]);
      got.push([id, r.results[0].outcome, r.results[0].code ?? null]);
      await page.close();
    }
    expect(got).toEqual(
      rows.map(([id, , , outcome]) => [id, outcome, outcome === 'unknown' ? 'input_missing' : null])
    );
  }, 90_000);

  it('contrast_meets_wcag: the 512-element walk of a ::after never copies a container’s children', async () => {
    // A container of 600 plain spans (past the walk's 512 budget) and one of
    // 200 each end in a block ::after; a black badge sits on the first line,
    // far above the ::after. The 600-span one is unknown (the budget is
    // spent, not all read, so the ::after is bounded by the whole box); the
    // 200-span one is exact: the band puts the ::after at the last line, away
    // from the badge, and the badge reads black on white. A spy on the `children` and `childNodes` getters records
    // the length of every collection read from inside the line walk
    // (`lineMayGrow`) or the edge read (`flowEdge`): the walk goes sibling by
    // sibling, and a collection sized to the child count is never built.
    const spans = (n: number): string => '<span>x </span>'.repeat(n);
    const fixture = `
      <style>
        .big { font: 16px/20px sans-serif; color: #000; width: 300px }
        .big::after { content: ""; display: block; height: 24px; background: rgb(20, 30, 90) }
      </style>
      <div class="big" id="host">${spans(600)}</div>
      <span data-id="badge" style="position:absolute;left:10px;top:0;color:#000">PRO</span>`;
    const results: Array<{
      n: number;
      outcome: string;
      code: string | null;
      children: number[];
      nodes: number[];
    }> = [];
    for (const n of [600, 200]) {
      const page = await openPage(fixture.replace(spans(600), spans(n)), {
        width: 800,
        height: 900,
      });
      const pre = await page.evaluate(() => {
        const host = document.getElementById('host') as HTMLElement;
        const r = host.getBoundingClientRect();
        // The badge sits on the first line, far above the ::after.
        (document.querySelector('[data-id="badge"]') as HTMLElement).style.top =
          `${r.top + 2 + window.scrollY}px`;
        return host.childNodes.length * (r.height > 150 ? 1 : 0);
      });
      // Precondition: the host really holds the children the row counts.
      expect(pre).toBe(n);
      await page.evaluate(() => {
        const seen: SeenReads = { children: [], nodes: [] };
        window.__seen = seen;
        const wrap = (proto: object, name: string, into: number[], tag: string): void => {
          const d = Object.getOwnPropertyDescriptor(proto, name) as PropertyDescriptor;
          Object.defineProperty(proto, name, {
            ...d,
            get(this: unknown) {
              const v = (d.get as () => { length: number }).call(this);
              if ((new Error().stack ?? '').includes(tag)) into.push(v.length);
              return v;
            },
          });
        };
        wrap(Element.prototype, 'children', seen.children, 'lineMayGrow');
        wrap(Node.prototype, 'childNodes', seen.nodes, 'flowEdge');
      });
      // Positive control: a read made from a frame named lineMayGrow / flowEdge
      // IS recorded, so the empty arrays below mean no such read, not a spy
      // that cannot see.
      const control = await page.evaluate(() => {
        const seen = window.__seen;
        const host = document.getElementById('host') as HTMLElement;
        const lineMayGrow = (): number => host.children.length;
        const flowEdge = (): number => host.childNodes.length;
        lineMayGrow();
        flowEdge();
        const recorded = { children: [...seen.children], nodes: [...seen.nodes] };
        seen.children.length = 0;
        seen.nodes.length = 0;
        return recorded;
      });
      expect(control).toEqual({ children: [n], nodes: [n] });
      const r = await assertOn(page, [{ type: 'contrast_meets_wcag', element: 'badge' }]);
      const seen = await page.evaluate(() => window.__seen);
      results.push({
        n,
        outcome: r.results[0].outcome,
        code: r.results[0].code ?? null,
        children: seen.children,
        nodes: seen.nodes,
      });
      await page.close();
    }
    expect(results).toEqual([
      { n: 600, outcome: 'unknown', code: 'input_missing', children: [], nodes: [] },
      { n: 200, outcome: 'passed', code: null, children: [], nodes: [] },
    ]);
  }, 60_000);

  it('contrast_meets_wcag: a page backdrop the body draws under a footer fixed below its box', async () => {
    // The body is 40px tall; its fixed ::before backdrop fills the viewport,
    // under a footer fixed at the bottom (the page shows white on navy). The
    // body's box misses the footer's text, and its background with it, but
    // its ::before does not: the footer failed at 1.00:1, as white on white.
    const page = await openPage(`
      <style>
        body { height: 40px }
        body::before { content: ""; position: fixed; inset: 0; background: rgb(20, 30, 60); pointer-events: none }
      </style>
      <footer data-id="footer" style="position:fixed;left:0;right:0;bottom:0;height:40px;color:#fff;font:16px/20px sans-serif">Fixed footer text</footer>
    `);
    const res = await assertOn(page, [{ type: 'contrast_meets_wcag', element: 'footer' }]);
    expect(verdicts(res)).toEqual([['unknown', 'input_missing']]);
    expect(res.results[0].detail).toContain(
      "<body>::before is a positioned box that covers the text's position"
    );
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a ::before / ::after in normal flow, as far as its offsets or its transform move it', async () => {
    const page = await openPage(
      `
      <style>
        .row { position: relative; margin-top: 10px; background: #fff; width: 500px }
        .hl::after { content: ""; display: block; height: 12px; background: rgba(0, 0, 0, 0.6); transform: translateY(-16px) }
        .hlrel::after { content: ""; display: block; height: 12px; background: rgba(0, 0, 0, 0.6); position: relative; top: -16px }
        .parentband::after { content: ""; display: block; height: 12px; background: rgba(0, 0, 0, 0.6); transform: translateY(-16px) }
        .nudge li { list-style: none }
        .nudge li::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 8px; background: #000; position: relative; top: -5px }
        .dot::after { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #d00; transform: translate(4px, -6px) }
        .acc { display: flex; align-items: center; width: 300px; padding: 12px; background: #fff; color: #111 }
        .acc::after { content: ""; flex-shrink: 0; width: 20px; height: 20px; margin-left: auto; background: #333; transform: rotate(45deg) }
        .hero { position: relative; height: 80px; background: #fff }
        .herobg { position: absolute; inset: 0 }
        .herobg::after { content: ""; display: block; height: 100%; background: rgba(0, 0, 0, 0.6) }
        .hlsmall::after { content: ""; display: block; height: 12px; background: rgba(0, 0, 0, 0.6); position: relative; top: -12px }
        .zoomnudge::after { content: ""; display: inline-block; width: 20px; height: 10px; background: rgba(0, 0, 0, 0.6); position: relative; left: -6px; zoom: 2 }
        .tiltnudge::after { content: ""; display: block; height: 12px; background: rgba(0, 0, 0, 0.6); position: relative; top: -16px; transform: rotateX(20deg) }
        .tiltaway::after { content: ""; display: block; height: 12px; background: rgba(0, 0, 0, 0.6); transform: rotateX(20deg) }
        .digitdot::after { content: ""; display: inline-block; width: 8px; height: 8px; background: rgba(0, 0, 0, 0.6); position: relative; left: -7px }
        .cardz { position: absolute; z-index: 0; left: 0; top: 0; width: 300px; height: 30px }
        .cardz::before { content: ""; position: absolute; z-index: -1; left: 0; top: 40px; width: 300px; height: 60px; background: #000 }
        .cardz::after { content: ""; display: block; height: 6px; background: #00f }
      </style>
      <div class="row"><p data-id="hl" class="hl" style="margin:0;color:#000;line-height:20px">Under its own band moved up</p></div>
      <div class="row"><p data-id="hlrel" class="hlrel" style="margin:0;color:#000;line-height:20px">Under its own band nudged up</p></div>
      <div class="row parentband" style="padding:4px"><p data-id="parentband" style="margin:0;color:#000;line-height:20px">Under its parent's band moved up</p></div>
      <div class="row"><ul class="nudge" style="margin:0;padding:0"><li><a data-id="nudge" href="#" style="color:#000">Beside a bullet nudged up</a></li></ul></div>
      <div class="row"><span data-id="dot" class="dot" style="color:#000">Inbox</span></div>
      <div class="row"><div data-id="acc" class="acc">Beside a square turned in its line</div></div>
      <div class="row"><div class="hero"><div class="herobg"></div><h1 data-id="hero" style="position:relative;margin:0;font-size:20px;color:#fff;padding:20px">Over a dim its layer draws</h1></div></div>
      <div class="row" style="height:90px"><div style="transform:scale(2);transform-origin:0 0"><p data-id="hlscaled" class="hlsmall" style="margin:0;color:#000;line-height:20px">Under its own band, doubled</p></div></div>
      <div class="row"><span data-id="nudgezoom" class="zoomnudge" style="color:#000">Ab</span></div>
      <div class="row"><p data-id="tiltnudge" class="tiltnudge" style="margin:0;color:#000;line-height:20px">Under its own band nudged up and tilted</p></div>
      <div class="row"><p data-id="tiltaway" class="tiltaway" style="margin:0;color:#000;line-height:20px">Over its own band tilted in its line</p></div>
      <div class="row"><span data-id="onedigit" class="digitdot" style="color:#000">1</span></div>
      <div class="row" style="height:110px"><div class="cardz"></div><span data-id="overbefore" style="position:absolute;left:20px;top:60px;color:#fff">Over a card's sunk ::before</span></div>
    `,
      { width: 800, height: 900 }
    );
    const ids = [
      'hl',
      'hlrel',
      'parentband',
      'nudge',
      'dot',
      'acc',
      'hero',
      'hlscaled',
      'nudgezoom',
      'tiltnudge',
      'tiltaway',
      'onedigit',
      'overbefore',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // A ::before / ::after in normal flow of the text's element, or of an
    // ancestor, is laid out beside the text, so it reaches the text only as
    // far as its relative offsets or its transform move it: a band moved up
    // 16px over its own paragraph, by a transform or by top, may cover it,
    // where the transformed one passed at 21:1; so does a parent's band its
    // transform moves up, where the parent was listed above with nothing
    // named there. A bullet nudged up 5px, a notification dot moved 6px and
    // a square turned in its flex line each move less than half the height
    // of the text's run, the least that reaches its middle, and leave it
    // readable, where the nudged bullet read as possibly covering it, and
    // then, its resolved top and bottom both counted, as moved 10px. One in
    // normal flow of a layer beneath the text lies wherever in that layer
    // its flow puts it: a dim a hero's background layer draws with its
    // ::after under white text is not resolved, where it read as white on
    // white, 1:1, and failed (the page shows ~5.7:1). How far one is moved
    // is measured as it is drawn: a band nudged up 12px in a block at
    // scale(2) is moved 24px, past half its doubled run, and a bullet at
    // zoom: 2 nudged 6px is moved 12px, past half its run, and each covers
    // the middle of the text, which passed at 21:1 where the move was read
    // in the CSS pixels its block or the bullet's zoom draws larger. Where a
    // 3D transform leaves its move unknown, it is read as far as its offsets
    // move it: a band nudged up 16px and tilted may cover its paragraph, and
    // the same band tilted in its own line leaves the text above it readable.
    // The least move that reaches the middle of the text is half its run's
    // lesser side: a dot nudged back 7px over a one-digit count (a run 8px
    // wide) may cover it. A layer the hit test lists beneath the text for
    // its negative-z ::before, while its own box misses the text, lays its
    // ::after out in that box, away from the text, which reads 21:1 over the
    // ::before.
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['passed', null],
    ]);
    for (const [i, id] of [
      [0, 'hl'],
      [1, 'hlrel'],
      [7, 'hlscaled'],
      [8, 'nudgezoom'],
      [9, 'tiltnudge'],
      [11, 'onedigit'],
    ] as const) {
      expect(res.results[i].detail).toContain(
        `'${id}'::after is laid out beside the text, and its relative offsets or its transform move it at least as far as the text's point lies inside its run, so it may reach that point`
      );
    }
    expect(res.results[2].detail).toContain('<div.row.parentband> paints over the text at');
    expect(res.results[2].detail).toContain('with ::after generated content that may cover it');
    for (const i of [3, 4, 10, 12]) {
      expect(res.results[i].detail).toContain('contrast ratio 21.00:1');
    }
    expect(res.results[5].detail).toContain('contrast ratio 18.88:1');
    expect(res.results[6].detail).toContain(
      '<div.herobg>::after is laid out in normal flow inside <div.herobg>, which lies beneath the text there'
    );
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a popover’s ::backdrop, which the hit test passes through', async () => {
    // A popover is in the top layer, above the page, and its ::backdrop is
    // click-through (the UA sheet's pointer-events: none) and does not make
    // the page inert, so the hit test lists the page's text with nothing
    // above it under a dimming backdrop.
    const popover = (backdrop: string) => `
      <style>
        #pop::backdrop { ${backdrop} }
        #pop { margin: 0; left: auto; right: 10px; top: 300px; width: 200px; height: 80px; background: #fff; border: 1px solid #ccc }
      </style>
      <p data-id="page" style="margin:0;color:#000;background:#fff">Page text beside a popover</p>
      <div id="pop" popover="manual"><span data-id="inside" style="color:#000">A popover</span></div>
    `;
    const outcomes: Array<Array<[string, string | null]>> = [];
    // A result's `detail` is optional; the toContain checks below fail on an absent one.
    const details: Array<Array<string | undefined>> = [];
    for (const backdrop of [
      'background: rgba(0, 0, 0, 0.6)',
      '',
      'background: rgba(0, 0, 0, 0.6); opacity: 0',
    ]) {
      const page = await openPage(popover(backdrop));
      await page.evaluate(() => document.getElementById('pop')?.showPopover());
      const res = await assertOn(
        page,
        ['page', 'inside'].map((element) => ({ type: 'contrast_meets_wcag', element }))
      );
      outcomes.push(verdicts(res));
      details.push(res.results.map((r) => r.detail));
      await page.close();
    }
    // The dimmed page text passed at 21:1 where the page shows ~3.7:1, under
    // the 4.5:1 it needs; the popover's own text lies above its backdrop. A
    // popover whose ::backdrop paints nothing (the UA default), or is at
    // opacity: 0, leaves the page as it was.
    expect(outcomes).toEqual([
      [
        ['unknown', 'input_missing'],
        ['passed', null],
      ],
      [
        ['passed', null],
        ['passed', null],
      ],
      [
        ['passed', null],
        ['passed', null],
      ],
    ]);
    expect(details[0][0]).toContain(
      "<div#pop>::backdrop lies over the text's position: an open popover's backdrop is drawn in the top layer, over the page"
    );
    for (const detail of [details[0][1], ...details[1], ...details[2]]) {
      expect(detail).toContain('contrast ratio 21.00:1');
    }
  }, 60_000);

  it('contrast_meets_wcag and no_clipping: what the top layer lifts out of its ancestors', async () => {
    // An open popover is drawn in the top layer: out of its ancestors'
    // transforms, opacity, filters and clips, at the zoom it inherits.
    const openWith = async (body: string, popovers: string[]): Promise<Page> => {
      const page = await openPage(body);
      await page.evaluate((ids) => {
        for (const id of ids) document.getElementById(id)?.showPopover();
      }, popovers);
      return page;
    };
    const lifted = await openWith(
      `
      <style>
        [popover] { margin: 0; padding: 0; border: 0; inset: auto; overflow: visible }
        #scaled { left: 20px; top: 20px; width: 400px; height: 40px; background: #fff }
        #scaled::after { content: ""; position: absolute; left: 200px; top: 0; width: 200px; height: 40px; background: rgba(0, 0, 0, 0.6); pointer-events: none }
        #zoomed { left: 20px; top: 50px; width: 200px; height: 20px; background: #fff }
        #zoomed::after { content: ""; position: absolute; left: 100px; top: 0; width: 100px; height: 20px; background: rgba(0, 0, 0, 0.6); pointer-events: none }
        #menu { left: 10px; top: 190px; width: 300px; height: 40px; background: #fff }
        #tint { left: 10px; top: 250px; width: 300px; height: 40px; background: rgba(0, 0, 0, 0.5) }
        #clear { left: 20px; top: 330px; width: 300px; height: 30px; background: #fff }
        #fixedin { left: 20px; top: 480px; width: 400px; height: 40px; background: #fff }
        .fscrim::after { content: ""; position: fixed; left: 220px; top: 480px; width: 200px; height: 40px; background: rgba(0, 0, 0, 0.6) }
      </style>
      <div style="transform:scale(0.5);transform-origin:0 0"><div id="scaled" popover="manual"><span data-id="liftedclear" style="position:absolute;left:120px;top:10px;color:#000">Item</span><span data-id="liftedunder" style="position:absolute;left:260px;top:10px;color:#000">Item</span></div></div>
      <div style="zoom:2"><div id="zoomed" popover="manual"><span data-id="zoomedunder" style="position:absolute;left:130px;top:0;color:#000;font-size:8px">Item</span></div></div>
      <p data-id="covered" style="position:absolute;left:20px;top:200px;margin:0;color:#000">Page text under a menu</p>
      <div style="opacity:0"><div id="menu" popover="manual">A menu</div></div>
      <p data-id="tinted" style="position:absolute;left:20px;top:260px;margin:0;color:#000">Page text under a tint</p>
      <div style="opacity:0.5"><div id="tint" popover="manual"></div></div>
      <div style="filter:grayscale(1) blur(0)"><div id="clear" popover="manual"><span data-id="unfiltered" style="color:#000">Out of a filter</span></div></div>
      <div style="position:absolute;left:20px;top:420px;width:40px;height:20px;background:#000"><span data-id="escaped" style="position:absolute;left:60px;top:0;color:#000;white-space:nowrap">Beside its parent's box</span></div>
      <div style="opacity:0;transform:translate(10px, 10px)"><div id="fixedin" popover="manual"><span class="fscrim" style="pointer-events:none"></span><span data-id="fixedclear" style="position:absolute;left:20px;top:10px;color:#000">Item</span><span data-id="fixedunder" style="position:absolute;left:260px;top:10px;color:#000">Item</span></div></div>
    `,
      ['scaled', 'zoomed', 'menu', 'tint', 'clear', 'fixedin']
    );
    const ids = [
      'liftedclear',
      'liftedunder',
      'zoomedunder',
      'covered',
      'tinted',
      'unfiltered',
      'escaped',
      'fixedclear',
      'fixedunder',
    ];
    const res = await assertOn(
      lifted,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    await lifted.close();
    // A popover in a block at scale(0.5) is drawn at full size, so its
    // click-through scrim lies over its right half: one item there is
    // covered and the other clear, where drawing the scrim at half size
    // put it over the clear one and passed the covered one at 21:1. One in
    // a block at zoom: 2 is drawn at twice its size, its scrim too, over
    // its item. A menu whose block is at opacity: 0 still covers the page
    // text under it, which passed at 21:1, and a half-black tint whose
    // block is at opacity: 0.5 tints it at its own half (5.32:1, where it
    // read 11.42:1); a block's filter does not reach a popover's text. A
    // span positioned out of its parent's black box lies on the white page,
    // where the parent's black read beneath it failed at 1:1. A fixed scrim
    // in a popover a faded, transformed block holds is placed against the
    // viewport and painted, as neither the transform nor the opacity above
    // the top layer reaches it: it covers one item and clears the other,
    // where it was taken as not pinned down and, click-through, not seen,
    // which passed both at 21:1.
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
    ]);
    for (const i of [0, 5, 6, 7]) {
      expect(res.results[i].detail).toContain('contrast ratio 21.00:1');
    }
    for (const [i, id] of [
      [1, 'scaled'],
      [2, 'zoomed'],
    ] as const) {
      expect(res.results[i].detail).toContain(
        `<div#${id}>::after is a positioned box that covers the text's position`
      );
    }
    expect(res.results[3].detail).toContain('<div#menu> paints over the text at');
    expect(res.results[3].detail).toContain('with an opaque background (rgb(255, 255, 255))');
    expect(res.results[4].detail).toContain('contrast ratio 5.32:1');
    expect(res.results[8].detail).toContain(
      "<span.fscrim>::after paints at the text's position but computes pointer-events: none"
    );

    // A popover's ::backdrop lies beneath it, out of its opacity: a popover
    // at opacity: 0, or one whose block is, still dims the page.
    const dims: Array<string | undefined> = []; // `detail` is optional; toContain fails on undefined
    for (const [where, holder] of [
      ['#dim { opacity: 0 }', '<div id="dim" popover="manual">A popover</div>'],
      ['', '<div style="opacity:0"><div id="dim" popover="manual">A popover</div></div>'],
    ]) {
      const page = await openWith(
        `<style>#dim::backdrop { background: rgba(0, 0, 0, 0.6) } ${where}</style>
        <p data-id="dimmed" style="margin:0;color:#000">Page text under a popover's backdrop</p>${holder}`,
        ['dim']
      );
      const dimmed = await assertOn(page, [{ type: 'contrast_meets_wcag', element: 'dimmed' }]);
      expect(verdicts(dimmed)).toEqual([['unknown', 'input_missing']]);
      dims.push(dimmed.results[0].detail);
      await page.close();
    }
    for (const detail of dims) {
      expect(detail).toContain(
        "<div#dim>::backdrop lies over the text's position: an open popover's backdrop is drawn in the top layer, over the page"
      );
    }

    // A modal dialog is in the top layer too: its text is read out of a
    // faded, transformed block, where that block's opacity: 0 was taken to
    // blend it away.
    const modal = await openPage(
      `<div style="opacity:0;transform:translate(10px, 10px)"><dialog id="dlg" style="padding:10px;border:0;background:#fff"><p data-id="modal" style="margin:0;color:#000">Text in a modal dialog</p></dialog></div>`
    );
    await modal.evaluate(() => (document.getElementById('dlg') as HTMLDialogElement).showModal());
    const inModal = await assertOn(modal, [{ type: 'contrast_meets_wcag', element: 'modal' }]);
    expect(verdicts(inModal)).toEqual([['passed', null]]);
    expect(inModal.results[0].detail).toContain('contrast ratio 21.00:1');
    await modal.close();

    // Nothing above the top layer clips it: an item in a popover whose
    // block clips to 10px tall is not cut off, where it failed.
    const clips = await openWith(
      `
      <style>#lifted { margin: 0; inset: auto; left: 20px; top: 100px; width: 200px; height: 60px; overflow: visible }</style>
      <div style="overflow:hidden;height:10px;transform:translate(0)"><div id="lifted" popover="manual"><span data-id="popitem">Item in a popover</span></div></div>
      <div style="overflow:hidden;width:300px;height:40px;margin-top:20px"><span data-id="boxed">Inside its box</span></div>
    `,
      ['lifted']
    );
    expect(verdicts(await assertOn(clips, [{ type: 'no_clipping' }]))).toEqual([['passed', null]]);
    await clips.close();
  }, 60_000);

  it('contrast_meets_wcag: the viewport scrollbar is not a frame of the root that scrolls it', async () => {
    // The root's client sizes are the viewport's, so read as a box of its
    // own they would put a "scrollbar" the height of the page beside the
    // viewport, over every text once the page is scrolled.
    const page = await openPage(`
      <style>html { overflow-y: scroll }</style>
      <div style="height:3000px"></div>
      <p data-id="deep" style="margin:0;color:#000">Deep in a scrolled page</p>
      <div style="height:600px"></div>
    `);
    await page.evaluate(() => window.scrollTo(0, 2900));
    const res = await assertOn(page, [{ type: 'contrast_meets_wcag', element: 'deep' }]);
    expect(verdicts(res)).toEqual([['passed', null]]);
    expect(res.results[0].detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: an ancestor of the text the hit test lists above it', async () => {
    // The hit test lists an ancestor above its own text for what it draws
    // over that text: a positioned ::after, an open shadow tree's overlay, a
    // closed one's. Its own background still paints beneath the text, unless
    // a negative z-index sinks the text past it.
    const page = await openPage(`
      <style>
        .stretch::before { content: "> " }
        .stretch::after { content: ""; position: absolute; inset: 0 }
        .ring::after { content: ""; position: absolute; inset: 0; background: rgba(255, 0, 0, 0.5) }
        .closedhost::before { content: ""; position: absolute; inset: 0; z-index: -1 }
        .stretchonly::after { content: ""; position: absolute; inset: 0 }
      </style>
      <div style="height:40px"><button class="stretch" style="position:relative;background:rgba(0,0,0,0.2);border:0"><span data-id="stretched" style="color:#595959">Stretched link</span></button></div>
      <div style="height:40px"><a class="ring" href="#" style="position:relative;display:inline-block"><span data-id="ringed" style="color:#000">Under a tinted ::after</span></a></div>
      <div style="height:40px"><x-veiled style="display:block;position:relative"><span data-id="slotveiled" style="color:#333">Slotted under a veil</span></x-veiled></div>
      <div style="height:40px"><div class="closedhost" style="position:relative"><span data-id="closedveiled" style="color:#000">Slotted under a closed veil</span></div></div>
      <div style="height:40px"><div class="stretch" style="position:relative;z-index:0;background:rgba(0,0,0,0.2)"><span data-id="sunkinctx" style="position:relative;z-index:-1;color:#595959">Sunk in its own card's context</span></div></div>
      <div style="position:relative;z-index:0;height:40px;background:#000"><div style="display:flex;height:40px;background:rgba(255,255,255,0.5)"><p data-id="sunkflex" style="z-index:-1;margin:0;color:#fff">A flex item beneath its card</p></div></div>
      <div style="position:relative;height:40px"><div class="stretchonly" style="height:40px;background:rgba(0,0,0,0.2)"></div><p data-id="pulled" style="margin:-30px 0 0;color:#595959">Pulled over a sibling card</p></div>
    `);
    await page.evaluate(() => {
      document.querySelector('x-veiled')!.attachShadow({ mode: 'open' }).innerHTML =
        '<div style="background:rgba(0,0,0,0.1);padding:4px"><slot></slot></div>' +
        '<div style="position:absolute;inset:0;background:rgba(0,0,0,0.3)"></div>';
      document.querySelector('.closedhost')!.attachShadow({ mode: 'closed' }).innerHTML =
        '<slot></slot><div style="position:absolute;inset:0;background:rgba(0,0,0,0.5)"></div>';
    });
    const ids = [
      'stretched',
      'ringed',
      'slotveiled',
      'closedveiled',
      'sunkinctx',
      'sunkflex',
      'pulled',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    expect(verdicts(res)).toEqual([
      // #595959 on the button's 20% black over white (#ccc): ~4.36:1. The
      // empty ::after paints nothing, and the "> " in normal flow lies beside
      // the text. Composited over the text as well, the button's tint would
      // read ~3.68:1.
      ['failed', null],
      ['unknown', 'input_missing'], // a tinted ::after over the text
      // #333 on the slot's 10% black, both under the veil's 30% black:
      // ~6.0:1. Counted above the text as well, the slot's tint would read
      // ~5.1:1.
      ['passed', null],
      // What a closed shadow tree paints is not read. The host's empty
      // ::before with a negative z-index lies beneath the text, so it does
      // not account for the host being listed above it.
      ['unknown', 'input_missing'],
      // z-index: -1 inside a card that starts its own stacking context sinks
      // the text only beneath the card's other content, never beneath the
      // card's background: #595959 on #ccc, ~4.36:1. Composited over the
      // text, the card's tint would read ~5.77:1, a pass.
      ['failed', null],
      // A flex item takes its z-index unpositioned, so it sinks beneath its
      // card's 50% white, as the positioned text in the case above does:
      // #fff on #808080, ~3.95:1.
      ['failed', null],
      // Not an ancestor: a sibling card the text is pulled over, listed
      // beneath the text for its own box and above it for its empty
      // stretched ::after. Its tint is the backdrop only: ~4.36:1.
      ['failed', null],
    ]);
    expect(res.results[0].detail).toContain('contrast ratio 4.36:1');
    expect(res.results[1].detail).toContain('<a.ring> paints over the text at');
    expect(res.results[1].detail).toContain('with ::after generated content that covers it');
    expect(res.results[2].detail).toMatch(/contrast ratio 6\.0\d:1/);
    expect(res.results[3].detail).toContain('the hit test lists <div.closedhost> above the text');
    expect(res.results[3].detail).toContain('a closed shadow tree may');
    expect(res.results[4].detail).toContain('contrast ratio 4.36:1');
    expect(res.results[5].detail).toMatch(/contrast ratio 3\.9\d:1/);
    expect(res.results[6].detail).toContain('contrast ratio 4.36:1');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: an element the hit test lists both above the text and beneath it', async () => {
    // The hit test lists a ::before / ::after as the element it belongs to.
    // A stretched link's ::after on z-index 1 lists the link above a veil,
    // and its text beneath that veil, the link again: which listing is the
    // text's is not known, so neither is whether the veil lies over it. A
    // veil whose negative-z ::before escapes beneath the text is listed
    // above the text for its own box and beneath it for that ::before.
    const page = await openPage(`
      <style>
        .stretched-link::after { content: ""; position: absolute; inset: 0; z-index: 1 }
        .glass::before { content: ""; position: absolute; inset: 0; z-index: -1; background: #ddd }
      </style>
      <div style="position:relative;height:40px;background:#fff"><a data-id="veiled" class="stretched-link" href="#" style="color:#000">A stretched link under a veil</a><div class="veil" style="position:absolute;inset:0;background:rgba(255,255,255,0.6)"></div></div>
      <div style="position:relative;height:40px;background:#fff"><a data-id="unveiled" class="stretched-link" href="#" style="color:#000">A stretched link</a></div>
      <div style="position:relative;height:40px;background:#fff"><p data-id="glazed" style="margin:0;color:#000">Under a glass pane</p><div class="glass" style="position:absolute;inset:0;background:rgba(255,255,255,0.6)"></div></div>
    `);
    const ids = ['veiled', 'unveiled', 'glazed'];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    // Read from its first listing, the veiled link put the veil beneath its
    // text and passed at 21:1, where the page shows ~2.85:1.
    expect(verdicts(res)).toEqual([
      ['unknown', 'hit_test_unmeasurable'],
      ['passed', null],
      ['unknown', 'input_missing'],
    ]);
    expect(res.results[0].detail).toContain("the hit test lists 'veiled' more than once at");
    expect(res.results[0].detail).toContain('with <div.veil> between');
    expect(res.results[1].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[2].detail).toContain(
      'the hit test lists <div.glass> both above the text and beneath it'
    );
    await page.close();
  }, 60_000);

  it('text_fits_container: layout sizes under a transform, and redacted text is never echoed', async () => {
    const page = await openPage(`
      <div style="transform:scale(2);transform-origin:0 0;width:100px">
        <div data-id="up" style="width:100px;white-space:nowrap;overflow:hidden"><span style="display:inline-block;width:150px">x</span></div>
      </div>
      <div style="transform:scale(0.5);transform-origin:0 0;width:100px;margin-top:80px">
        <div data-id="down" style="width:100px;white-space:nowrap;overflow:hidden">Short</div>
      </div>
      <div data-id="row" style="width:60px;white-space:nowrap;overflow:hidden">Order total: <span data-bridge-redact="true">4111 1111 1111 1111</span> card</div>
      <div data-id="scripted" style="width:80px;white-space:nowrap;overflow:hidden">Total <span data-bridge-redact="true">4111 1111</span> due<script type="application/json">{"session":"s3cr3t-token"}</script><span style="display:none">hidden note</span></div>
      <div style="transform:scale(0.4);transform-origin:0 0;width:100px">
        <div data-id="tiny" style="width:100px;white-space:nowrap;overflow:hidden"><span style="display:inline-block;width:101px">x</span></div>
        <div data-id="tinyfit" style="width:100px;white-space:nowrap;overflow:hidden"><span style="display:inline-block;width:100px">x</span></div>
        <p style="width:100px;white-space:nowrap;overflow:hidden;margin:0"><span data-id="tinyinl"><span style="display:inline-block;width:101px">x</span></span></p>
      </div>
    `);
    const res = await assertOn(
      page,
      ['up', 'down', 'row', 'tiny', 'tinyfit', 'tinyinl', 'scripted'].map((element) => ({
        type: 'text_fits_container',
        element,
      }))
    );
    expect(verdicts(res)).toEqual([
      ['failed', null], // 150px of content in a 100px box, drawn at scale(2)
      ['passed', null], // fitting text drawn at scale(0.5)
      ['failed', null],
      // One pixel past a 100px box drawn at scale(0.4) is 0.4px on the page,
      // which compared in the drawn box would round away: both sides are
      // layout pixels, for a block and for an inline element's fragments.
      ['failed', null],
      ['passed', null], // exactly 100px of content
      ['failed', null],
      ['failed', null],
    ]);
    // An element that holds a boundary is echoed as the bare sentinel: read
    // with the boundary in place, its text would come from its text content,
    // a <script>'s JSON and display: none text included.
    expect(res.results[2].detail).not.toContain('4111');
    expect(res.results[2].detail).toContain('Text: "[REDACTED]"');
    expect(res.results[6].detail).toContain('Text: "[REDACTED]"');
    for (const hidden of ['4111', 's3cr3t', 'hidden note']) {
      expect(res.results[6].detail).not.toContain(hidden);
    }
    expect(res.results[3].detail).toContain('content is 101px wide but the box is only 100px');
    expect(res.results[5].detail).toContain('content is 101px wide but the box is only 100px');
    await page.close();
  }, 60_000);

  it('contrast_meets_wcag: a pointer-events: none layer the hit test cannot order', async () => {
    // Each case is one row; a row's layer reaches only its own text.
    const at = (top: number) => `position:absolute;left:8px;top:${top}px;margin:0;color:#000`;
    const veil = (top: number, rgba: string, left = 0) =>
      `position:fixed;left:${left}px;top:${top}px;width:400px;height:30px;background:${rgba}`;
    const page = await openPage(`
      <div style="position:absolute;left:0;top:0;width:400px;height:40px;background:#fff">
        <p data-id="carded" style="${at(10)}">Under a veil in its card</p>
        <div style="position:absolute;inset:0;background:rgba(0,0,0,0.3);pointer-events:none"></div>
      </div>
      <p data-id="portaled" style="${at(60)}">Under a veil mounted on the body</p>
      <div style="${veil(55, 'rgba(255,0,0,0.2)')};pointer-events:none"></div>
      <p data-id="rooted" style="${at(110)}">Under a veil in a zero-size portal root</p>
      <div style="position:absolute;left:0;top:0;width:0;height:0">
        <div style="${veil(105, 'rgba(0,128,0,0.2)')};pointer-events:none"></div>
      </div>
      <p data-id="wrapped" style="${at(160)}">Under a veil inside a pointer-events: none wrapper</p>
      <div style="position:absolute;left:500px;top:150px;width:50px;height:50px;pointer-events:none">
        <div style="${veil(155, 'rgba(0,0,255,0.2)')}"></div>
      </div>
      <p data-id="elsewhere" style="${at(210)}">A veil elsewhere on the page</p>
      <div style="${veil(205, 'rgba(0,0,0,0.5)', 600)};width:50px;pointer-events:none"></div>
      <div style="position:absolute;left:0;top:250px;width:400px;height:40px;background:#fff;pointer-events:none">
        <p data-id="held" style="margin:0;color:#000;pointer-events:auto">Inside a pointer-events: none card</p>
      </div>
      <p data-id="headered" style="${at(310)}">Under a scrim inside a header that misses the text</p>
      <div style="position:absolute;left:0;top:296px;width:400px;height:8px;background:#eee">
        <div style="${veil(305, 'rgba(0,0,0,0.6)')};pointer-events:none"></div>
      </div>
      <p data-id="shadowed" style="${at(360)}">Under a scrim in a shadow tree</p>
      <div class="scrimhost" style="position:absolute;left:0;top:346px;width:400px;height:8px"></div>
      <p data-id="fadedveil" style="${at(410)}">A veil inside a layer at opacity 0</p>
      <div style="opacity:0">
        <div style="${veil(405, 'rgba(0,0,0,0.6)')};pointer-events:none"></div>
      </div>
    `);
    await page.evaluate(
      (style) => {
        document.querySelector('.scrimhost')!.attachShadow({ mode: 'open' }).innerHTML =
          `<div style="${style};pointer-events:none"></div>`;
      },
      veil(355, 'rgba(0,0,0,0.6)')
    );
    const ids = [
      'carded',
      'portaled',
      'rooted',
      'wrapped',
      'elsewhere',
      'held',
      'headered',
      'shadowed',
      'fadedveil',
    ];
    const res = await assertOn(
      page,
      ids.map((element) => ({ type: 'contrast_meets_wcag', element }))
    );
    expect(verdicts(res)).toEqual([
      ['unknown', 'input_missing'], // found below the card the hit test returned
      ['unknown', 'input_missing'], // found below the body
      ['unknown', 'input_missing'], // found through a wrapper with no area
      ['unknown', 'input_missing'], // found through a wrapper the hit test cannot see
      ['passed', null], // a veil that does not reach the text
      ['passed', null], // a pointer-events: none ancestor holds the text: it is the backdrop
      // A fixed scrim inside a header the hit test can see, whose own box
      // misses the text: 60% black over #000 on white would really be about
      // 3.7:1 (#000 on #666), not the 21:1 of the text alone.
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'], // the same scrim inside an open shadow tree
      ['passed', null], // a layer at opacity 0 paints nothing, its veil included
    ]);
    for (const i of [0, 1, 2, 3, 6, 7]) {
      expect(res.results[i].detail).toContain(
        "paints a background at the text's position but computes pointer-events: none"
      );
    }
    expect(res.results[5].detail).toContain('contrast ratio 21.00:1');
    expect(res.results[8].detail).toContain('contrast ratio 21.00:1');
    await page.close();
  }, 60_000);

  it('text_fits_container: a block-level element’s own box, borders and scrollbars excluded', async () => {
    const page = await openPage(`
      <div data-id="fits" style="width:300px">Short</div>
      <div data-id="trunc" style="width:60px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">A very long label that cannot fit</div>
      <div data-id="tall" style="width:80px;height:20px;overflow:hidden">Line one line two line three line four</div>
      <div data-id="bordered" style="width:100px;border:12px solid #000;overflow:hidden;white-space:nowrap"><span style="display:inline-block;width:106px">x</span></div>
      <p style="width:50px;white-space:nowrap;overflow:hidden"><span data-id="inl">long long long text</span></p>
      <div data-id="gone" style="display:none">Hidden text</div>
      <div data-id="empty" style="width:50px;height:20px"></div>
    `);
    const res = await assertOn(
      page,
      ['fits', 'trunc', 'tall', 'bordered', 'inl', 'gone', 'empty', 'absent'].map((element) => ({
        type: 'text_fits_container',
        element,
      }))
    );
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['failed', null], // horizontal: ellipsised
      ['failed', null], // vertical: wrapped lines taller than the box
      // Overflows its 100px client box by 6px — inside its 124px border box,
      // so comparing the raw scrollWidth with the border box would pass it.
      ['failed', null],
      ['failed', null], // an inline span whose own fragments overflow its block
      ['unknown', 'input_missing'], // display: none: no geometry
      ['unknown', 'input_missing'], // no text: nothing to fit
      ['unknown', 'input_missing'], // not registered
    ]);
    expect(res.results[1].detail).toContain('text is ellipsised');
    expect(res.results[2].detail).toContain('text overflows vertically');
    expect(res.results[2].detail).not.toContain('Line one'); // its size, never its text
    // In border-box terms: 106px of content + 24px of borders against a 124px box.
    expect(res.results[3].detail).toContain(
      'content is 130px wide but the box is only 124px (6px hidden)'
    );
    expect(res.results[5].detail).toContain('carries no geometry (bbox)');
    await page.close();
  }, 60_000);

  it('text_fits_container: an inline element by its own fragments, and fractional boxes', async () => {
    const page = await openPage(`
      <p style="width:80px;white-space:nowrap;overflow:hidden"><span data-id="shortinl">Hi</span> <span>a long sibling that overflows the line</span></p>
      <p style="width:120px;height:20px;line-height:20px;overflow:hidden"><span data-id="firstline">First</span> then a sibling that wraps onto lines the box hides</p>
      <p style="width:120px;height:20px;line-height:20px;overflow:hidden">Lead text that wraps <span data-id="wrapped">onto a hidden line</span></p>
      <p style="width:300px"><span data-id="zeroinl" style="font-size:0">gone</span> visible sibling text</p>
      <p style="width:300px"><b>Lead <span data-id="zeronested" style="font-size:0">gone</span></b></p>
      <p style="width:200px;font-size:16px;line-height:10px;padding:6px 0;overflow:hidden"><span data-id="padded">Tight lines</span></p>
      <div data-id="fractional" style="width:100.4px;white-space:nowrap;overflow:hidden"><span style="display:inline-block;width:100.9px">x</span></div>
      <div data-id="fractionalover" style="width:100.4px;white-space:nowrap;overflow:hidden"><span style="display:inline-block;width:101.6px">x</span></div>
    `);
    const res = await assertOn(
      page,
      [
        'shortinl',
        'firstline',
        'wrapped',
        'zeroinl',
        'zeronested',
        'padded',
        'fractional',
        'fractionalover',
      ].map((element) => ({ type: 'text_fits_container', element }))
    );
    expect(verdicts(res)).toEqual([
      ['passed', null], // the long sibling overflows the line, this label does not
      ['passed', null], // the block overflows vertically, but on later lines
      ['failed', null], // this span's text is on the lines the box hides
      ['unknown', 'input_missing'], // no fragment of its own, and the block holds more
      ['unknown', 'input_missing'], // the same, with the other text inside its wrapper
      // Its 16px font's content area reaches 3-4px past the 10px line, above
      // and below, into padding the block does not overflow: the block cuts
      // nothing, as measuring the <p> itself would also say.
      ['passed', null],
      // The 100.4px box reaches the evaluator unrounded and is 101px to the
      // fit, as the DOM's integer scrollWidth of 100.9px of content is.
      // offsetWidth would have handed it over as 100px, already rounded.
      ['passed', null],
      ['failed', null], // 101.6px of content is a scrollWidth of 102px
    ]);
    expect(res.results[2].detail).toContain('text overflows vertically');
    expect(res.results[3].detail).toContain("inline element 'zeroinl' exposes no box of its own");
    expect(res.results[4].detail).toContain(
      "inline element 'zeronested' exposes no box of its own"
    );
    expect(res.results[7].detail).toContain('content is 102px wide but the box is only 101px');
    await page.close();
  }, 60_000);

  it('no_overlap: border boxes, with the tolerance inset', async () => {
    const page = await openPage(`
      <div data-id="a" style="position:absolute;left:0;top:0;width:100px;height:100px"></div>
      <div data-id="b" style="position:absolute;left:96px;top:0;width:100px;height:100px"></div>
      <div data-id="c" style="position:absolute;left:300px;top:0;width:50px;height:50px"></div>
      <div data-id="hidden" style="display:none"></div>
      <div style="position:absolute;left:0;top:200px;width:100px;display:flex">
        <div data-id="third1" style="flex:1;height:20px"></div>
        <div data-id="third2" style="flex:1;height:20px"></div>
        <div data-id="third3" style="flex:1;height:20px"></div>
      </div>
      <div data-id="sub1" style="position:absolute;left:0;top:300px;width:50.25px;height:10px"></div>
      <div data-id="sub2" style="position:absolute;left:50px;top:300px;width:50px;height:10px"></div>
      <div data-id="edge1" style="position:absolute;left:0.625px;top:320px;width:10.625px;height:10px"></div>
      <div data-id="edge2" style="position:absolute;left:11.25px;top:320px;width:5px;height:10px"></div>
    `);
    const res = await assertOn(page, [
      { type: 'no_overlap', elements: ['a', 'b'] },
      { type: 'no_overlap', elements: ['a', 'c'] },
      { type: 'no_overlap', elements: ['a', 'b'], tolerance_px: 5 },
      // Three 33.333px flex items only touch: geometry rounds to the nearest
      // pixel, never up.
      { type: 'no_overlap', elements: ['third1', 'third2'] },
      { type: 'no_overlap', elements: ['third2', 'third3'] },
      { type: 'no_overlap', elements: ['a', 'hidden'] },
      { type: 'no_overlap', elements: ['a', 'absent'] },
      // A quarter pixel of overlap rounds away: [0, 50) and [50, 100).
      { type: 'no_overlap', elements: ['sub1', 'sub2'] },
      // A shared fractional edge, 11.25, stays shared: each edge is rounded,
      // [1, 11) and [11, 16). Rounding the width on its own would end edge1
      // at 1 + 11 = 12, a pixel into edge2.
      { type: 'no_overlap', elements: ['edge1', 'edge2'] },
    ]);
    expect(verdicts(res)).toEqual([
      ['failed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['passed', null],
      ['unknown', 'input_missing'],
      ['unknown', 'input_missing'],
      ['passed', null],
      ['passed', null],
    ]);
    expect(res.results[0].detail).toBe('a and b overlap by 400 px² (tolerance 0 px)');
    await page.close();
  }, 60_000);

  it('element_above: paint order from the hit test, never a CSS z-index', async () => {
    const page = await openPage(`
      <div data-id="panel" style="position:absolute;left:0;top:0;width:200px;height:200px;background:#eee;z-index:1"></div>
      <div data-id="menu" style="position:absolute;left:50px;top:50px;width:100px;height:100px;background:#333;z-index:5"></div>
      <div data-id="far" style="position:absolute;left:400px;top:0;width:50px;height:50px;background:#ccc"></div>
      <div data-id="ghostmenu" style="position:absolute;left:60px;top:60px;width:50px;height:50px;background:#f00;z-index:9;pointer-events:none"></div>
      <div data-id="deep" style="position:absolute;left:0;top:1000px;width:100px;height:100px;background:#0f0"></div>
      <div data-id="deeper" style="position:absolute;left:20px;top:1020px;width:100px;height:100px;background:#00f"></div>
      <div style="position:absolute;left:0;top:250px;width:400px">
        <div data-id="titlebar" style="position:relative;z-index:10;height:40px;background:#ddd">
          <div data-id="dropdown" style="position:absolute;top:30px;left:0;width:150px;height:120px;z-index:50;background:#fff"></div>
        </div>
        <div data-id="sidepanel" style="position:relative;z-index:20;height:200px;margin-top:-10px;background:#999"></div>
      </div>
    `);
    const res = await assertOn(page, [
      { type: 'element_above', elements: ['menu', 'panel'] },
      { type: 'element_above', elements: ['panel', 'menu'] },
      // The z-50 dropdown inside a z-10 title bar paints BELOW the z-20
      // panel: a CSS z-index comparison (50 > 20) would have said the opposite.
      { type: 'element_above', elements: ['dropdown', 'sidepanel'] },
      { type: 'element_above', elements: ['menu', 'far'] },
      { type: 'element_above', elements: ['menu', 'far'], require_overlap: false },
      { type: 'element_above', elements: ['ghostmenu', 'panel'] },
      { type: 'element_above', elements: ['deeper', 'deep'] },
      { type: 'element_above', elements: ['menu', 'absent'] },
    ]);
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['failed', null],
      ['failed', null],
      ['failed', null], // disjoint, and require_overlap defaults true
      ['unknown', 'hit_test_unmeasurable'], // disjoint: no point shows both
      ['unknown', 'hit_test_unmeasurable'], // pointer-events: none
      ['unknown', 'hit_test_unmeasurable'], // shared area below the viewport
      ['unknown', 'input_missing'],
    ]);
    expect(res.results[0].detail).toContain("'menu' paints above 'panel' at all 9 sample point(s)");
    expect(res.results[2].detail).toContain("finds 'sidepanel' painted above 'dropdown'");
    expect(res.results[5].detail).toContain('pointer-events: none');
    expect(res.results[6].detail).toContain('outside the viewport');
    await page.close();
  }, 60_000);

  it('no_clipping: the registry, against each element’s nearest clipping ancestor', async () => {
    const spilling = await openPage(`
      <div data-id="frame" style="position:relative;width:200px;height:100px;overflow:hidden;margin:20px">
        <div data-id="inside" style="width:100px;height:50px"></div>
        <div data-id="spill" style="width:300px;height:20px"></div>
      </div>
    `);
    const spill = await assertOn(spilling, [
      { type: 'no_clipping' },
      // A region touching only 'inside': its pair is compared, and it fits.
      { type: 'no_clipping', region: { x: 30, y: 30, w: 10, h: 10 } },
      { type: 'no_clipping', region: { x: 0, y: 0, w: 400, h: 400 } },
      // A region touching no element: no pair was compared.
      { type: 'no_clipping', region: { x: 500, y: 500, w: 50, h: 50 } },
    ]);
    expect(verdicts(spill)).toEqual([
      ['failed', null],
      ['passed', null], // the region scopes the offender out
      ['failed', null],
      ['unknown', 'input_missing'],
    ]);
    expect(spill.results[0].detail).toContain(
      "element 'spill' extends past the horizontal clip of 'frame'"
    );
    expect(spill.snapshotAttribution.state).toBe('attributed');
    expect(spill.provenance.producer).toEqual({ id: 'sdk/vision-assertions', version: 'smoke' });
    await spilling.close();

    const clean = await openPage(`
      <div data-id="card" style="width:200px;height:100px;overflow:hidden;margin:20px">
        <div data-id="row" style="width:150px;height:40px"></div>
        <div data-id="popover" style="position:absolute;left:150px;top:80px;width:200px;height:100px;background:#fff"></div>
      </div>
      <div style="width:50px;overflow:hidden"><div style="width:100px;height:5px"></div></div>
      <span style="overflow:hidden"><span data-id="inlinechild" style="display:inline-block;width:900px;height:5px"></span></span>
      <div data-id="contained" style="contain:paint;width:100px;height:100px;margin-top:150px">
        <div data-id="wide" style="width:150px;height:10px"></div>
      </div>
    `);
    const cleanRes = await assertOn(clean, [
      // The popover's containing block is the viewport, so the overflow:hidden
      // card does not clip it; the unregistered spill is not in the registry;
      // and overflow does not apply to an inline box, so the inline span
      // clips nothing.
      { type: 'no_clipping', region: { x: 0, y: 0, w: 800, h: 160 } },
      // contain: paint clips like overflow.
      { type: 'no_clipping' },
    ]);
    expect(verdicts(cleanRes)).toEqual([
      ['passed', null],
      ['failed', null],
    ]);
    expect(cleanRes.results[1].detail).toContain("element 'wide' extends past");
    expect(cleanRes.results[1].detail).toContain('contain: paint');
    await clean.close();

    // A scroll container does not clip what is scrolled out past its far
    // side: rows scrolled out of the list, below it and (scrolled by 40px)
    // above it, are reachable, so neither the list nor the hidden sheet
    // around it clips them; the sheet is compared with the list's own box,
    // which fits.
    const scrolled = await openPage(`
      <div data-id="sheet" style="width:240px;height:120px;overflow:hidden">
        <div data-id="list" style="height:100px;overflow-y:auto">
          <div data-id="row1" style="height:40px">Row 1</div>
          <div data-id="row2" style="height:40px">Row 2</div>
          <div data-id="row3" style="height:40px">Row 3</div>
          <div data-id="row4" style="height:40px">Row 4</div>
        </div>
      </div>
      <div data-id="short" style="width:240px;height:80px;overflow:hidden;margin-top:100px">
        <div data-id="tall" style="height:100px;overflow-y:auto"><div style="height:300px"></div></div>
      </div>
    `);
    await scrolled.evaluate(() => {
      document.querySelector('[data-id="list"]')!.scrollTop = 40;
    });
    const scrolledRes = await assertOn(scrolled, [
      { type: 'no_clipping', region: { x: 0, y: 0, w: 800, h: 130 } },
      { type: 'no_clipping' },
    ]);
    expect(verdicts(scrolledRes)).toEqual([
      ['passed', null],
      ['failed', null], // the outer clip still cuts the scroll container's own box
    ]);
    expect(scrolledRes.results[1].detail).toContain(
      "element 'tall' extends past the vertical clip of 'short'"
    );
    await scrolled.close();

    // What overflows the edge a scroll container scrolls from is out of reach
    // at every scroll position, so it is clipped: a badge pulled above the top
    // of a wrapper that scrolls for its width (overflow-y computes to auto),
    // and, right to left, one pulled past the right edge. The far side stays
    // reachable: a right-to-left row overflows to the left, and a reversed
    // column (a chat log) to the top.
    const origins = await openPage(`
      <div data-id="wrap" style="overflow-x:auto;width:300px;margin-top:40px">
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
      </div>
    `);
    // The first margin collapses with the body's: wrap 40-70 (badge 30-46),
    // rtl 130-170, rtlbox 230-270, chat 390-490 with msg3 overflowing above
    // it at 370-410. Each region holds one container.
    const originsRes = await assertOn(origins, [
      { type: 'no_clipping', region: { x: 0, y: 30, w: 800, h: 50 } },
      { type: 'no_clipping', region: { x: 0, y: 130, w: 800, h: 50 } },
      { type: 'no_clipping', region: { x: 0, y: 230, w: 800, h: 50 } },
      { type: 'no_clipping', region: { x: 0, y: 370, w: 800, h: 130 } },
    ]);
    expect(verdicts(originsRes)).toEqual([
      ['failed', null],
      ['passed', null],
      ['failed', null],
      ['passed', null],
    ]);
    expect(originsRes.results[0].detail).toContain(
      "element 'badge' extends past the scrollable area of 'wrap' " +
        '(overflow-y: auto), whose top edge no scroll position reaches past'
    );
    expect(originsRes.results[2].detail).toContain(
      "element 'rtlbadge' extends past the scrollable area of 'rtlbox' (overflow-x: auto), whose right edge"
    );
    await origins.close();

    // One pixel past the clip is clipped: the clip is the padding box itself,
    // with no slack, and the evaluator rounds both boxes to the nearest pixel.
    const edge = await openPage(`
      <div data-id="edge" style="width:200px;height:50px;overflow:hidden">
        <div data-id="onepx" style="width:201px;height:10px"></div>
      </div>
      <div data-id="edge2" style="width:200px;height:50px;overflow:hidden">
        <div data-id="exact" style="width:200px;height:10px"></div>
      </div>
    `);
    const edgeRes = await assertOn(edge, [
      { type: 'no_clipping', region: { x: 0, y: 0, w: 800, h: 50 } },
      { type: 'no_clipping', region: { x: 0, y: 60, w: 800, h: 50 } },
    ]);
    expect(verdicts(edgeRes)).toEqual([
      ['failed', null],
      ['passed', null], // exactly as wide as the clip
    ]);
    expect(edgeRes.results[0].detail).toContain("element 'onepx' extends past");
    await edge.close();

    // Under a transform the clip is the FRACTIONAL padding box, scaled. A
    // 100.4px by 20.4px box at scale(2) is 200.8px by 40.8px, and a child
    // exactly its size fits it. Its integer client size (100px by 20px, so
    // 200px by 40px) would read as clipping that child by a pixel each way.
    const scaled = await openPage(`
      <div style="transform:scale(2);transform-origin:0 0;width:300px">
        <div data-id="scaledclip" style="width:100.4px;height:20.4px;overflow:hidden">
          <div data-id="scaledfill" style="width:100.4px;height:20.4px"></div>
        </div>
        <div data-id="scaledclip2" style="width:100.4px;height:20.4px;overflow:hidden;margin-top:10px">
          <div data-id="scaledover" style="width:101px;height:10px"></div>
        </div>
      </div>
    `);
    const scaledRes = await assertOn(scaled, [
      { type: 'no_clipping', region: { x: 0, y: 0, w: 800, h: 50 } },
      { type: 'no_clipping', region: { x: 0, y: 60, w: 800, h: 60 } },
    ]);
    expect(verdicts(scaledRes)).toEqual([
      ['passed', null],
      ['failed', null], // 101px at scale(2) is 202px, past the 200.8px clip
    ]);
    expect(scaledRes.results[1].detail).toContain(
      "element 'scaledover' extends past the horizontal clip of 'scaledclip2'"
    );
    await scaled.close();

    const unmeasured = await openPage(`<div data-id="gone" style="display:none"></div>`);
    expect(verdicts(await assertOn(unmeasured, [{ type: 'no_clipping' }]))).toEqual([
      ['unknown', 'input_missing'],
    ]);
    await unmeasured.close();
  }, 60_000);

  it('no_clipping: a scrollbar or a reserved gutter on the left or the top', async () => {
    // Playwright's Chromium hides scrollbars, so every other case here lays
    // out without one. A user's tab draws them, and under direction: rtl
    // Chromium draws the vertical one on the LEFT, where it pushes the
    // padding box right by its width. The right edge is the one this
    // container scrolls from, so a badge flush with it fits and one 5px past
    // it is cut off at every scroll position. Left to right, the scrollbar
    // is on the right, and a badge flush with the left edge fits. Under
    // scrollbar-gutter: stable both-edges a gutter as wide is reserved on
    // the left too, and clientLeft counts that one alone: a badge flush with
    // it fits, one 5px past it is cut off. In a vertical writing mode the
    // gutters are above and below, and clientTop counts the top one.
    const shown = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
    try {
      const page = await shown.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(
        `<!doctype html><html><body style="margin:8px">
          <div data-id="rtlv" style="direction:rtl;overflow-y:auto;width:200px;height:100px">
            <div style="position:relative;height:300px">
              <span data-id="flush" style="position:absolute;right:0;top:0;width:20px;height:10px"></span>
              <span data-id="past" style="position:absolute;right:-5px;top:20px;width:20px;height:10px"></span>
            </div>
          </div>
          <div data-id="ltrv" style="overflow-y:auto;width:200px;height:100px">
            <div style="position:relative;height:300px">
              <span data-id="flushleft" style="position:absolute;left:0;top:0;width:20px;height:10px"></span>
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
          </div>
        </body></html>`
      );
      await page.addScriptTag({ content: bundle });
      // The scrollbars are drawn: on the left of the first container (with
      // no border, its clientLeft is the scrollbar), on the right of the
      // second; the third reserves a gutter on both sides, the fourth above
      // and below.
      const bars = await page.evaluate(() =>
        ['rtlv', 'ltrv', 'gutters', 'guttersv'].map((id) => {
          const el = document.querySelector(`[data-id="${id}"]`) as HTMLElement;
          return {
            left: el.clientLeft,
            top: el.clientTop,
            width: el.offsetWidth - el.clientWidth,
            height: el.offsetHeight - el.clientHeight,
          };
        })
      );
      const bar = bars[0].width;
      expect(bar).toBeGreaterThan(0);
      expect(bars).toEqual([
        { left: bar, top: 0, width: bar, height: 0 },
        { left: 0, top: 0, width: bar, height: 0 },
        { left: bar, top: 0, width: 2 * bar, height: 0 },
        { left: 0, top: bar, width: 0, height: 2 * bar },
      ]);
      const res = await assertOn(page, [
        { type: 'no_clipping', region: { x: 0, y: 8, w: 800, h: 10 } },
        { type: 'no_clipping', region: { x: 0, y: 28, w: 800, h: 10 } },
        { type: 'no_clipping', region: { x: 0, y: 108, w: 800, h: 10 } },
        { type: 'no_clipping', region: { x: 0, y: 208, w: 800, h: 10 } },
        { type: 'no_clipping', region: { x: 0, y: 228, w: 800, h: 10 } },
        { type: 'no_clipping', region: { x: 0, y: 308 + bar, w: 800, h: 10 } },
      ]);
      expect(verdicts(res)).toEqual([
        ['passed', null],
        ['failed', null],
        ['passed', null],
        ['passed', null],
        ['failed', null],
        ['passed', null],
      ]);
      expect(res.results[1].detail).toContain(
        "element 'past' extends past the scrollable area of 'rtlv' (overflow-x: auto), whose right edge"
      );
      expect(res.results[4].detail).toContain(
        "element 'pastgutter' extends past the scrollable area of 'gutters' (overflow-x: auto), whose left edge"
      );
    } finally {
      await shown.close();
    }
  }, 60_000);

  it(`times ${MAX_VISION_ASSERTIONS} assertions on a 3200-node page against the relay's 8 s`, async () => {
    // About 3200 nodes: 400 small cards, every one on screen, each a card, a
    // title, a price, a badge, an icon and three click-through tags
    // (pointer-events: none) — one with text, one framed, one with a ::after
    // — that every contrast measurement's search for such layers passes
    // over; the card, the title, the price and the badge are registered.
    const cards = Array.from(
      { length: 400 },
      (_, i) =>
        `<div data-id="card${i}" class="card"><span data-id="title${i}" class="title">Item ${i}</span>` +
        `<span data-id="price${i}" class="price">$${i}.00</span>` +
        `<b data-id="badge${i}" class="badge">${i % 7 ? 'New' : 'Sale'}</b><i class="icon"></i>` +
        '<span class="tag">Tag</span><span class="tag framed">Tag</span><span class="tag mark"></span></div>'
    );
    const page = await openPage(
      `<style>
        .grid { display: grid; grid-template-columns: repeat(20, 60px); gap: 2px }
        .card { position: relative; height: 34px; background: #fff; border: 1px solid #ccc;
                overflow: hidden; font: 9px/11px sans-serif }
        .title, .price { display: block; color: #222 }
        .badge { position: absolute; right: 1px; bottom: 1px; background: #b00; color: #fff;
                 font-size: 8px }
        .icon { position: absolute; left: 1px; bottom: 1px; width: 6px; height: 6px;
                background: #08c }
        .tag { position: absolute; right: 1px; top: 1px; pointer-events: none; color: #555;
               font-size: 7px }
        .tag.framed { top: 12px; border: 1px solid #999 }
        .tag.mark::after { content: "*" }
      </style><div class="grid">${cards.join('')}</div>`,
      { width: 1280, height: 800 }
    );
    expect(await page.evaluate(() => document.getElementsByTagName('*').length)).toBeGreaterThan(
      3200
    );

    const n = (k: number): number[] => Array.from({ length: k }, (_, i) => i);
    const mixed = [
      ...n(200).map((i) => ({ type: 'contrast_meets_wcag', element: `title${i}` })),
      ...n(40).map((i) => ({ type: 'contrast_meets_wcag', element: `badge${i}` })),
      ...n(100).map((i) => ({ type: 'text_fits_container', element: `price${i}` })),
      ...n(100).map((i) => ({ type: 'no_overlap', elements: [`card${i}`, `card${i + 1}`] })),
      ...n(50).map((i) => ({ type: 'element_above', elements: [`badge${i}`, `card${i}`] })),
      ...n(5).map(() => ({ type: 'no_clipping' })),
      ...n(5).map(() => ({ type: 'animation_settled' })),
    ];
    // The costliest kind alone, each on a different element: no (kind, element)
    // pair repeats.
    const contrast = [
      ...n(400).map((i) => ({ type: 'contrast_meets_wcag', element: `title${i}` })),
      ...n(100).map((i) => ({ type: 'contrast_meets_wcag', element: `price${i}` })),
    ];
    // The worst batch the validator admits: MAX_VISION_ASSERTIONS of the
    // costliest kind, every one on a different registered element.
    const largestBatch = [
      ...n(400).map((i) => ({ type: 'contrast_meets_wcag', element: `title${i}` })),
      ...n(400).map((i) => ({ type: 'contrast_meets_wcag', element: `price${i}` })),
      ...n(200).map((i) => ({ type: 'contrast_meets_wcag', element: `badge${i}` })),
    ];
    expect(mixed).toHaveLength(500);
    expect(contrast).toHaveLength(500);
    expect(largestBatch).toHaveLength(MAX_VISION_ASSERTIONS);
    const timed = (assertions: unknown[]) =>
      page.evaluate(
        (request) => {
          const t0 = performance.now();
          const res = window.VA.run(request);
          return { res, ms: performance.now() - t0 };
        },
        { assertions }
      );

    // Cold, as a tab's first request is. An empty request times what every
    // request pays once whatever its size: the registry snapshot that
    // attributes it, and the envelope. These three are logged, not gated, so
    // a regression in either part of a request's cost is visible.
    const fixedRun = await timed([]);
    const mixedRun = await timed(mixed);
    const contrastRun = await timed(contrast);

    // The claim itself is timed AS A REQUEST of the largest batch, three times,
    // and its median is what the budget below checks. That check runs only
    // when UIB_MEASURE_VISION_BUDGET=1 (see the end of this test); by default
    // every number here is measured and logged, and none of it gates. It used
    // to be extrapolated from two empty
    // requests and two 500-batches (max empty + 2 x (slower 500-batch - min
    // empty)). An empty request alone costs 3-5.5 s on the self-hosted pool and
    // its two samples differed by over a second, and that formula counts the
    // spread about three times: it read 8570 and 8912 ms on main (CI runs
    // 45197745153, 45199987736) when neither run's 500-batches cost more than
    // about 1.8 s over its faster empty request. The median rejects one
    // sample caught by a load spike on a shared host; with the flag set, a
    // host on which a typical request of the largest batch misses the budget
    // still fails.
    //
    // The median does not reject SUSTAINED contention. CI run 45537056336
    // (main at 75c84e5cf, runner actions-runner-org-7) read 7926/9009/10252 ms,
    // every part of the request about twice its usual cost, while the same
    // commit read 3723/3775/3894 ms on its merge candidate (run 45535827946)
    // and passing runs that day sat at medians of 4217-5283 ms with the
    // settle. So each sample is bracketed by a fixed, code-independent CPU
    // workload run on the same renderer thread, immediately before and after
    // it. The median of the three samples' calibration times against
    // CALIBRATION_QUIET_MS is how much slower than a quiet host this thread
    // ran. CALIBRATION_QUIET_MS is what that workload read on an idle core of
    // the self-hosted pool's host (nawa, Playwright chromium-1254,
    // 2026-11-25: 129-135 ms); every run logs its own, so a drift is visible.
    //
    // When UIB_MEASURE_VISION_BUDGET=1, the raw median is the gate, and on a
    // quiet host it is the only one. Only when it misses AND that median
    // factor is at least CONTENDED is the raw median divided by the factor,
    // capped at MAX_CONTENTION, and gated instead. That is a deliberate
    // narrowing: on a contended host the opted-in run certifies the code
    // against the 8 s budget on a quiet host, not the wall clock a contended
    // tab would see. A regression in the vision code slows the batch and not
    // the calibration, so with the flag set it fails on a quiet host, and on
    // a contended one once it exceeds the contention slack; by default it
    // shows only in the logged timing. The loop is integer-only, so it
    // under-reads memory-bound contention: the rescale errs toward failing.
    const CALIBRATION_QUIET_MS = 130;
    const CONTENDED = 1.5;
    const MAX_CONTENTION = 2;
    const calibratedTimed = (assertions: unknown[]) =>
      page.evaluate(
        (request) => {
          const calibrate = (): number => {
            const t0 = performance.now();
            let h = 0;
            for (let i = 0; i < 20_000_000; i++) h = (h * 31 + i) | 0;
            // Kept live so the loop cannot be elided.
            window.__calibration = h;
            return performance.now() - t0;
          };
          const before = calibrate();
          const t0 = performance.now();
          const res = window.VA.run(request);
          const ms = performance.now() - t0;
          const after = calibrate();
          return { res, ms, calibrationMs: (before + after) / 2 };
        },
        { assertions }
      );
    const largestRuns: Awaited<ReturnType<typeof calibratedTimed>>[] = [];
    for (let i = 0; i < 3; i++) largestRuns.push(await calibratedTimed(largestBatch));
    const byMs = [...largestRuns].sort((a, b) => a.ms - b.ms);
    const samples = byMs.map((r) => r.ms);
    const median = samples[1];
    const calibrations = largestRuns.map((r) => r.calibrationMs).sort((a, b) => a - b);
    const factor = Math.min(MAX_CONTENTION, Math.max(1, calibrations[1] / CALIBRATION_QUIET_MS));
    const contended = factor >= CONTENDED;

    // Every result is a verdict but the five kinds the tab does not implement:
    // the time is the time to measure, not to give up.
    expect(mixedRun.res.outcomeCounts.unknown).toBe(5);
    expect(contrastRun.res.outcomeCounts.unknown).toBe(0);
    for (const run of largestRuns) {
      expect(run.res.outcomeCounts.unknown).toBe(0);
      expect(run.res.snapshotAttribution.state).toBe('attributed');
    }
    expect(fixedRun.res.snapshotAttribution.state).toBe('attributed');

    const largest = median + 500;
    const largestQuiet = median / factor + 500;
    const rescale = largest >= 8_000 && contended;
    const gated = rescale ? largestQuiet : largest;
    // Printed on every run, gated or not, so an ungated run that misses the
    // budget still says so in a greppable word rather than only as a number.
    const overBudget = gated >= 8_000;
    console.info(
      `[vision timing] fixed ${fixedRun.ms.toFixed(0)} ms, 500 mixed ${mixedRun.ms.toFixed(0)} ms, ` +
        `500 contrast ${contrastRun.ms.toFixed(0)} ms; ${MAX_VISION_ASSERTIONS} contrast ` +
        `${samples.map((ms) => ms.toFixed(0)).join('/')} ms, median ${largest.toFixed(0)} ms ` +
        `with the 500 ms settle; calibration ` +
        `${calibrations.map((ms) => ms.toFixed(0)).join('/')} ms against ` +
        `${CALIBRATION_QUIET_MS} ms quiet, factor ${factor.toFixed(2)}; ` +
        `${MEASURE_VISION_BUDGET ? 'gated' : 'not gated (UIB_MEASURE_VISION_BUDGET!=1)'} ` +
        `${rescale ? 'rescaled' : 'raw'} ${gated.toFixed(0)} ms` +
        (overBudget ? ' OVER BUDGET (8000 ms)' : '')
    );
    // The largest batch the validator admits, at its costliest kind, plus the
    // tab's 500 ms settle wait, inside the relay's 8 s: as measured, or, when
    // that misses on a host the calibration shows contended, rescaled to a
    // quiet one. A wall-clock ceiling with no mechanism to count behind it,
    // so it gates only when opted in (UIB_MEASURE_VISION_BUDGET=1): on a
    // shared, loaded box it goes red with no code error. The timing above is
    // logged on every run either way. Only this line is opt-in — the test
    // itself is never skipped, so `test:smoke` still runs every assertion
    // above it.
    if (MEASURE_VISION_BUDGET) expect(gated).toBeLessThan(8_000);
    await page.close();
  }, 120_000);

  it('answers a mixed batch per result, with the envelope vision/wire.ts declares', async () => {
    const page = await openPage(`<p data-id="ok" style="color:#000">Readable</p>`);
    const res = await assertOn(page, [
      { type: 'contrast_meets_wcag', element: 'ok' },
      { type: 'animation_settled' },
    ]);
    expect(verdicts(res)).toEqual([
      ['passed', null],
      ['unknown', 'capability_unavailable_in_build'],
    ]);
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['capability_unavailable_in_build']);
    expect(res.frame.status).toBe('unknown');
    expect(res.coverage).toMatchObject({ elements: 1, withGeometry: 1 });
    await page.close();
  }, 60_000);
});
