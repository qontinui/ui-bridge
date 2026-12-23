// @vitest-environment node
/**
 * Real-Chromium proof of the covered-click refusal (plan
 * `2026-11-06-a-ui-action-counts-as-user-evidence-only-when-a-user-could-have-performed-it`,
 * Phase 4). jsdom has no layout, no hit-test and no `:hover`, so only a real
 * browser shows that the refusal fires on a cover a user would meet, and on
 * nothing else. The executor is bundled from source and injected.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';
import type { ActionRequest } from '../core/types';
import type { GatedClickOutcome } from './gated-click';
import type { ControlActionResponse } from './types';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const ENTRY = `
  import { UIBridgeRegistry } from './core/registry';
  import { DefaultActionExecutor } from './control/action-executor';
  import { gatedPrimaryClick } from './control/gated-click';
  const registry = new UIBridgeRegistry();
  const executor = new DefaultActionExecutor(registry);
  window.presses = 0;
  window.act = (selector, request) => {
    const root = document.querySelector('#host')?.shadowRoot;
    const el = document.querySelector(selector) ?? root?.querySelector(selector);
    registry.registerElement('target', el, { type: 'button' });
    el.addEventListener('click', () => { window.presses += 1; });
    return executor.executeAction('target', request);
  };
  window.clickBy = (selector) => gatedPrimaryClick(document.querySelector(selector));
`;

declare global {
  interface Window {
    presses: number;
    act(selector: string, request: ActionRequest): Promise<ControlActionResponse>;
    clickBy(selector: string): Promise<GatedClickOutcome>;
  }
}

let browser: Browser;
let bundle: string;

async function openPage(html: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.setContent(`<!doctype html><html><body>${html}</body></html>`);
  await page.addScriptTag({ content: bundle });
  return page;
}

/** Drive `action` on `selector`: the outcome a caller reads, and how many clicks the page saw. */
async function drive(
  page: Page | Frame,
  selector: string,
  action: string,
  params?: Record<string, unknown>
) {
  return page.evaluate(
    async ([s, a, p]) => {
      const res = await window.act(s, { action: a, params: p });
      return {
        success: res.success,
        code: res.failureDetails?.errorCode,
        occludedBy: res.failureDetails?.occludedBy,
        presses: window.presses,
      };
    },
    [selector, action, params] as const
  );
}

const OVERLAY = '<div id="overlay" style="position:fixed;inset:0;background:#0008"></div>';

const GROUP = `
  <style>
    .group { position: relative; width: 200px; height: 40px; }
    #header { position: absolute; inset: 0; }
    #tool { position: absolute; inset: 0; opacity: 0; pointer-events: none; }
    .group:hover #tool { opacity: 1; pointer-events: auto; }
  </style>
  <div class="group"><button id="tool">Close</button><span id="header">Zone</span></div>
  <style>.group:hover #tool { z-index: 1; }</style>`;

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('covered click, real Chromium', () => {
  beforeAll(async () => {
    const out = await build({
      stdin: { contents: ENTRY, resolveDir: SRC, loader: 'ts' },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    bundle = out.outputFiles[0].text;
    browser = await chromium.launch();
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  it('refuses under a fixed overlay, naming it, and clicks once it is gone', async () => {
    const page = await openPage(`<button id="save">Save</button>${OVERLAY}`);
    expect(await drive(page, '#save', 'click')).toEqual({
      success: false,
      code: 'UB-ELEM-BLOCKED',
      occludedBy: 'div#overlay',
      presses: 0,
    });
    expect(await page.evaluate(() => window.clickBy('#save'))).toMatchObject({
      code: 'UB-ELEM-BLOCKED',
      occludedBy: 'div#overlay',
    });
    await page.evaluate(() => document.querySelector('#overlay')!.remove());
    expect(await drive(page, '#save', 'click')).toMatchObject({ success: true });
  });

  it('waits out an overlay that is animating away', async () => {
    const page = await openPage(`
      <style>@keyframes away { to { transform: translateX(-900px); } }
        #overlay { animation: away 300ms forwards; }</style>
      <button id="save">Save</button>${OVERLAY}`);
    expect(await drive(page, '#save', 'click')).toMatchObject({ success: true, presses: 1 });
  });

  it.each(['queueMicrotask', 'setTimeout', 'MessageChannel'])(
    'waits for an app that removes a faded overlay later, by %s',
    async (how) => {
      const page = await openPage(`
        <style>@keyframes fade { to { opacity: 0; } } </style>
        <button id="save">Save</button>${OVERLAY}`);
      await page.evaluate((by) => {
        const overlay = document.querySelector<HTMLElement>('#overlay')!;
        overlay.addEventListener('animationend', () => {
          const remove = () => overlay.remove();
          if (by === 'queueMicrotask') return queueMicrotask(remove);
          if (by === 'setTimeout') return void setTimeout(remove, 0);
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = remove;
          port2.postMessage(null);
        });
        overlay.style.animation = 'fade 300ms forwards';
      }, how);
      expect(await drive(page, '#save', 'click')).toMatchObject({ success: true, presses: 1 });
    }
  );

  const STICKY = `<style>body { margin: 0; height: 3000px; scroll-behavior: smooth }</style>
    <header id="bar" style="position:fixed;top:0;left:0;right:0;height:80px;z-index:5;background:#ddd"></header>
    <button id="save" style="position:absolute;top:320px;left:10px">Save</button>`;

  /** Scroll the button under the header, and prove the header is what a press would hit. */
  const slideUnderHeader = (view: Page | Frame) =>
    view.evaluate(() => {
      window.scrollTo({ top: 300, behavior: 'instant' });
      const box = document.querySelector('#save')!.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { hit: hit?.id, scrollY: window.scrollY };
    });

  it('a button scrolled under a sticky header is scrolled clear and clicked', async () => {
    const page = await openPage(STICKY);
    expect(await slideUnderHeader(page)).toEqual({ hit: 'bar', scrollY: 300 });
    expect(await drive(page, '#save', 'click')).toMatchObject({ success: true, presses: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBeLessThan(300);
  });

  it('a button in a shadow root under a sticky header is scrolled clear and clicked', async () => {
    const page = await openPage(
      STICKY.replace(
        /<button.*<\/button>/,
        '<div id="host" style="position:absolute;top:320px"></div>'
      )
    );
    await page.evaluate(() => {
      document.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML =
        '<button id="deep">Go</button>';
      window.scrollTo({ top: 300, behavior: 'instant' });
    });
    expect(await page.evaluate(() => document.elementFromPoint(12, 30)?.id)).toBe('bar');
    expect(await drive(page, '#deep', 'click')).toMatchObject({ success: true, presses: 1 });
  });

  it('an aimed point under a fixed footer is itself scrolled clear', async () => {
    const page = await openPage(`<style>body { margin: 0; height: 3000px }</style>
      <button id="tall" style="position:absolute;top:400px;width:200px;height:1000px">Tall</button>
      <footer id="bar" style="position:fixed;bottom:0;left:0;right:0;height:80px;z-index:5"></footer>`);
    expect(await page.evaluate(() => document.elementFromPoint(20, 580)?.id)).toBe('bar');
    expect(await drive(page, '#tall', 'click', { position: { x: 20, y: 180 } })).toMatchObject({
      success: true,
      presses: 1,
    });
  });

  it('a refusal leaves the page scrolled where it was', async () => {
    const page = await openPage(STICKY + OVERLAY.replace('inset:0', 'inset:0;z-index:9'));
    expect(await slideUnderHeader(page)).toEqual({ hit: 'overlay', scrollY: 300 });
    expect(await drive(page, '#save', 'click')).toMatchObject({ code: 'UB-ELEM-BLOCKED' });
    expect(await page.evaluate(() => window.scrollY)).toBe(300);
  });

  it.each([
    ['a box', '#box', ''],
    ['the page', 'html', 'html { overflow: hidden }'],
    ['the body', 'html', 'body { overflow: hidden }'],
  ])('%s no user can scroll is not scrolled to clear a cover', async (what, scroller, lock) => {
    const box = what === 'a box' ? 'position:relative;overflow:hidden;height:500px' : '';
    const page = await openPage(`<style>body { margin: 0; } ${lock}</style>
      <div id="box" style="${box}"><div style="height:2000px">
        <button id="save" style="position:absolute;top:350px;height:30px">Save</button></div></div>
      <div id="panel" style="position:fixed;top:320px;left:0;width:400px;height:100px"></div>`);
    expect(await drive(page, '#save', 'click')).toMatchObject({ occludedBy: 'div#panel' });
    expect(await page.evaluate((s) => document.querySelector(s)!.scrollTop, scroller)).toBe(0);
  });

  /** `html` in a same-origin iframe, 500px down a page that itself scrolls. */
  async function openFramed(html: string): Promise<{ page: Page; frame: Frame }> {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(`<!doctype html><html><body style="margin:0;height:4000px">
      <iframe id="f" style="margin-top:500px;width:600px;height:400px"></iframe></body></html>`);
    const frame = page.frames()[1];
    await frame.setContent(`<!doctype html><html><body>${html}</body></html>`);
    await frame.addScriptTag({ content: bundle });
    return { page, frame };
  }

  it('inside an iframe a button under a sticky header is scrolled clear and clicked', async () => {
    const { frame } = await openFramed(STICKY);
    expect(await slideUnderHeader(frame)).toEqual({ hit: 'bar', scrollY: 300 });
    expect(await drive(frame, '#save', 'click')).toMatchObject({ success: true, presses: 1 });
  });

  it('a refusal inside an iframe leaves the embedding page where it was', async () => {
    const { page, frame } = await openFramed(
      `${STICKY}${OVERLAY.replace('inset:0', 'inset:0;z-index:9')}`
    );
    expect(await drive(frame, '#save', 'click')).toMatchObject({ code: 'UB-ELEM-BLOCKED' });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  it('a pointer-events:none tooltip does not block', async () => {
    const page = await openPage(
      `<button id="save">Save</button>
       <div style="position:fixed;inset:0;pointer-events:none">tip</div>`
    );
    expect(await drive(page, '#save', 'click')).toMatchObject({ success: true, presses: 1 });
  });

  it('hoverClick reaches a hover-revealed button over a sibling', async () => {
    const page = await openPage(GROUP);
    expect(await drive(page, '#tool', 'hoverClick')).toMatchObject({ success: true, presses: 1 });
  });

  it('hoverClick is refused after its hover when an overlay covers the button', async () => {
    const page = await openPage(`${GROUP}${OVERLAY.replace('inset:0', 'inset:0;z-index:9')}`);
    expect(await drive(page, '#tool', 'hoverClick')).toEqual({
      success: false,
      code: 'UB-ELEM-BLOCKED',
      occludedBy: 'div#overlay',
      presses: 0,
    });
  });

  it('an unobstructed button inside an open shadow root is clicked', async () => {
    const page = await openPage('<div id="host"></div>');
    await page.evaluate(() => {
      document.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML =
        '<button id="deep">Go</button>';
    });
    expect(await drive(page, '#deep', 'click')).toMatchObject({ success: true, presses: 1 });
  });

  it('an sr-only checkbox is checked through its styled label', async () => {
    const page = await openPage(`
      <label style="position:relative;display:inline-block;width:120px;height:24px">
        <input id="agree" type="checkbox" style="position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0)">
        <span style="position:absolute;inset:0;background:#eee">I agree</span>
      </label>`);
    expect(await drive(page, '#agree', 'check')).toMatchObject({ success: true });
    expect(await page.isChecked('#agree')).toBe(true);
  });

  const SEGMENTED = `
    <style>.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
      overflow: hidden; clip: rect(0,0,0,0); border-width: 0 }</style>
    <div style="display:flex">
      <input class="sr-only" type="radio" name="g" id="a"><label for="a">Alpha</label>
      <input class="sr-only" type="radio" name="g" id="b"><label for="b">Beta</label></div>`;

  it.each(['check', 'click'])('%s selects a segmented radio by its own label', async (action) => {
    const page = await openPage(SEGMENTED);
    // Its hidden pixel lies on the neighbour's label.
    const hit = await page.evaluate(() => {
      const box = document.querySelector('#b')!.getBoundingClientRect();
      return document.elementFromPoint(box.x + 0.5, box.y + 0.5)?.getAttribute('for');
    });
    expect(hit).toBe('a');
    expect(await drive(page, '#b', action)).toMatchObject({ success: true });
    expect(await page.isChecked('#b')).toBe(true);
  });

  it('a segmented radio under an overlay is refused', async () => {
    const page = await openPage(SEGMENTED + OVERLAY);
    expect(await drive(page, '#b', 'check')).toMatchObject({ occludedBy: 'div#overlay' });
  });

  it.each(['pointer-events: none', 'display: none'])(
    'a field under an overlay is refused though its label is %s',
    async (style) => {
      const page = await openPage(
        `<label for="name" style="${style}">Name</label><input id="name">${OVERLAY}`
      );
      expect(await drive(page, '#name', 'click')).toMatchObject({ occludedBy: 'div#overlay' });
    }
  );

  it('an item scrolled out of an inner scroller is not refused for the footer under it', async () => {
    const page = await openPage(`
      <div style="height:60px;overflow:auto"><div style="height:200px"></div>
        <button id="item">Item</button></div>
      <footer style="height:400px;background:#ccc">footer</footer>`);
    expect(await drive(page, '#item', 'click')).toMatchObject({ success: true, presses: 1 });
  });
});
