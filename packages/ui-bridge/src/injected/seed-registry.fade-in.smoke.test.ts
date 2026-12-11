// @vitest-environment node
/**
 * Real-Chromium proof that the injected seeder registers a heading with a
 * delayed CSS fade-in of its own (`observeAndSeed`'s `handleRootFadeEnd`,
 * review-8 A1). The animation's fill-mode backwards holds the heading at
 * `opacity: 0` through its delay, so the seed refuses it for its own opacity,
 * and the fade ends with no DOM mutation, so only the fade-end listener can
 * register it. jsdom runs no CSS animation: its stand-ins in
 * `seed-registry.visibility-pass.test.ts` dispatch the end by hand, and here the
 * browser fires it.
 *
 * The modules under test are bundled from source with esbuild. The page
 * carries the bundle and seeds while it parses, so the seed runs inside the
 * animation's delay however slow the box is.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let browser: Browser;
let bundle: string;

/** What the page records as it seeds, and a read of the registry after. */
interface Probe {
  atSeed: { seeded: boolean; opacity: string };
  seeded: () => boolean;
}

/** The page script below publishes its probe as `window.__probe`. */
declare global {
  interface Window {
    __probe: Probe;
  }
}

const page = (script: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
  @keyframes fadein { from { opacity: 0; } to { opacity: 1; } }
  #delayed { animation: fadein 200ms 600ms backwards; }
</style><script>${script}</script></head><body>
  <h2 id="delayed">Delayed heading</h2>
  <script>
    (() => {
      const registry = new UB.UIBridgeRegistry();
      const heading = document.getElementById('delayed');
      UB.observeAndSeed(registry, document.body, { debounceMs: 50 });
      const seeded = () => registry.getAllElements().some((e) => e.element === heading);
      window.__probe = {
        atSeed: { seeded: seeded(), opacity: getComputedStyle(heading).opacity },
        seeded,
      };
    })();
  </script>
</body></html>`;

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: {
      contents: `
        export { observeAndSeed } from './injected/seed-registry';
        export { UIBridgeRegistry } from './core/registry';
      `,
      resolveDir: SRC,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    globalName: 'UB',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  // Inlined into a <script> element: no `</script>` may end it early.
  bundle = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, 120_000);

describe.skipIf(!PLAYWRIGHT_AVAILABLE)(
  "observeAndSeed in Chromium: a delayed CSS fade-in of a heading's own",
  () => {
    it('the heading the seed refused at opacity 0 is registered when its fade-in ends', async () => {
      const tab = await browser.newPage({ viewport: { width: 800, height: 600 } });
      try {
        await tab.setContent(page(bundle));
        const atSeed = await tab.evaluate(() => window.__probe.atSeed);
        expect(atSeed).toEqual({ seeded: false, opacity: '0' });

        await tab.waitForFunction(() => window.__probe.seeded(), null, { timeout: 5_000 });
        const heading = tab.locator('#delayed');
        expect(await heading.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
      } finally {
        await tab.close();
      }
    });
  }
);
