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
import { chromium, type Browser, type Page } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';
import type { ActionRequest } from '../core/types';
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
    clickBy(selector: string): Promise<{ code: string; occludedBy?: string } | null>;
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
async function drive(page: Page, selector: string, action: string) {
  return page.evaluate(
    async ([s, a]) => {
      const res = await window.act(s, { action: a });
      return {
        success: res.success,
        code: res.failureDetails?.errorCode,
        occludedBy: res.failureDetails?.occludedBy,
        presses: window.presses,
      };
    },
    [selector, action] as const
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

  const STICKY = `<style>body { margin: 0; height: 3000px; scroll-behavior: smooth }</style>
    <header id="bar" style="position:fixed;top:0;left:0;right:0;height:80px;background:#ddd"></header>
    <button id="save" style="position:absolute;top:320px;left:10px">Save</button>`;

  it('a button scrolled under a sticky header is scrolled clear and clicked', async () => {
    const page = await openPage(STICKY);
    await page.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }));
    expect(await drive(page, '#save', 'click')).toMatchObject({ success: true, presses: 1 });
  });

  it('a refusal leaves the page scrolled where it was', async () => {
    const page = await openPage(STICKY + OVERLAY);
    await page.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }));
    expect(await drive(page, '#save', 'click')).toMatchObject({ code: 'UB-ELEM-BLOCKED' });
    expect(await page.evaluate(() => window.scrollY)).toBe(300);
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

  it('an item scrolled out of an inner scroller is not refused for the footer under it', async () => {
    const page = await openPage(`
      <div style="height:60px;overflow:auto"><div style="height:200px"></div>
        <button id="item">Item</button></div>
      <footer style="height:400px;background:#ccc">footer</footer>`);
    expect(await drive(page, '#item', 'click')).toMatchObject({ success: true, presses: 1 });
  });
});
