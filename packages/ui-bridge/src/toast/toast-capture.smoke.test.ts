// @vitest-environment node
/**
 * Real-Chromium proof that toast capture's visibility walk honours the top
 * layer (plan
 * `2026-12-07-ui-bridge-discovery-gates-refuse-visibility-collapse-and-toast-capture-honours-the-top-layer`,
 * Phase 2).
 *
 * jsdom has no top layer, so a jsdom test of it would be green with the walk
 * broken. A `showModal()` dialog is painted outside its ancestors' opacity but
 * NOT outside their `display: none` (it then has no box): the walk restarts
 * its opacity product at the top-layer element and keeps the `display: none`
 * arm over the whole ancestry. Each case reads what ToastCapture captures in a
 * real Chromium; the module under test is bundled from source with esbuild and
 * injected as `window.TC`.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';
import type { ToastCapture } from './toast-capture';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');

let server: Server;
let origin: string;
let browser: Browser;
let bundle: string;
let pageSeq = 0;
const pages = new Map<string, string>();

declare global {
  interface Window {
    /** The bundle below, as its esbuild IIFE publishes it (`globalName: 'TC'`). */
    TC: { ToastCapture: typeof ToastCapture };
    /** The capture `openPage` installs in the page. */
    capture: ToastCapture;
  }
}

/** Serve `html`, inject the bundle, install a ToastCapture as `window.capture`, and run `setup` in the page first. */
async function openPage(html: string, setup: string = ''): Promise<Page> {
  pageSeq += 1;
  const name = `/p${pageSeq}`;
  pages.set(
    name,
    `<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`
  );
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.goto(`${origin}${name}`);
  await page.addScriptTag({ content: bundle });
  await page.evaluate(`(() => {
    ${setup}
    window.capture = new window.TC.ToastCapture({ pollInterval: 50 });
    window.capture.install();
  })()`);
  return page;
}

/**
 * The messages captured once the scan has demonstrably run: `#sentinel` is a
 * plain visible toast outside every fixture, so waiting for it proves the
 * pass that would have captured (or refused) the fixture's toast has run.
 */
async function capturedMessages(page: Page): Promise<string[]> {
  await page.waitForFunction(() =>
    window.capture.getSnapshot().active.some((t: { message: string }) => t.message === 'sentinel')
  );
  return page.evaluate(() =>
    window.capture
      .getSnapshot()
      .active.map((t: { message: string }) => t.message)
      .filter((m: string) => m !== 'sentinel')
  );
}

const SENTINEL = `<div role="alert" id="sentinel">sentinel</div>`;
const OPEN_DIALOG = `document.getElementById('dlg').showModal();`;

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: {
      contents: `export { ToastCapture } from './toast/toast-capture';`,
      resolveDir: SRC,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    globalName: 'TC',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  bundle = out.outputFiles[0].text;
  server = createServer((req, res) => {
    const body = pages.get((req.url ?? '/').split('?')[0]);
    if (body === undefined) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}, 120_000);

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('ToastCapture visibility walk (real Chromium)', () => {
  it('captures a toast in a showModal() dialog inside an opacity-0 container', async () => {
    const page = await openPage(
      `${SENTINEL}<div id="faded" style="opacity: 0">` +
        `<dialog id="dlg"><div role="alert" id="toast">Saved</div></dialog></div>`,
      OPEN_DIALOG
    );
    // The premise: the dialog is in the top layer and its toast reads opacity 1
    // itself (opacity is not inherited), so only the container could hide it.
    const premise = await page.evaluate(() => ({
      modal: document.getElementById('dlg')!.matches(':modal'),
      containerOpacity: getComputedStyle(document.getElementById('faded')!).opacity,
    }));
    expect(premise).toEqual({ modal: true, containerOpacity: '0' });

    expect(await capturedMessages(page)).toEqual(['Saved']);
    await page.close();
  });

  it('does not capture the same toast without the dialog', async () => {
    const page = await openPage(
      `${SENTINEL}<div id="faded" style="opacity: 0"><div role="alert" id="toast">Saved</div></div>`
    );

    expect(await capturedMessages(page)).toEqual([]);
    await page.close();
  });

  it('does not capture a toast in a showModal() dialog inside a display:none container', async () => {
    const page = await openPage(
      `${SENTINEL}<div id="gone" style="display: none">` +
        `<dialog id="dlg"><div role="alert" id="toast">Saved</div></dialog></div>`,
      OPEN_DIALOG
    );
    // The premise: the dialog is modal, yet has no box (nothing is painted).
    const premise = await page.evaluate(() => ({
      modal: document.getElementById('dlg')!.matches(':modal'),
      painted: document.getElementById('dlg')!.getClientRects().length > 0,
    }));
    expect(premise).toEqual({ modal: true, painted: false });

    expect(await capturedMessages(page)).toEqual([]);
    await page.close();
  });
});
