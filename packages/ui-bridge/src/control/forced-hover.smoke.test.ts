// @vitest-environment node
/**
 * Real-Chromium proof of the forced pseudo-state primitive (plan
 * 2026-10-22-ui-bridge-hover-forces-the-css-hover-state, Phases 1-2).
 *
 * jsdom cannot parse CSS nesting or `@layer`, and has no `:hover` and no
 * transitions, so a jsdom-only test of the selector rewrite would be green
 * with the feature broken. Every case here reads COMPUTED STYLE in a real
 * Chromium: the rewrite either makes the browser draw the hovered appearance or
 * the case fails.
 *
 * The module under test is bundled from source with esbuild (the same module
 * `action-executor.ts` and `react/commandHandlers.ts` import) and injected
 * into each page. The Tailwind fixture CSS is real Tailwind v4.2.4 output in
 * both shapes it ships: see `__fixtures__/tailwind-v4-hover.ts`.
 *
 * Phase 5a: the bundle also carries real React, `UIBridgeProvider` and
 * `AutoRegisterProvider`, so the last block proves the rescan handshake end to
 * end — a control hidden by its OWN `opacity-0`, which discovery never
 * registers at rest, is registered by the hover, reported as `appeared`, and
 * clickable by its new id. jsdom has no `:hover` and no transitions, so there is
 * no jsdom stand-in for this block.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';
import { TAILWIND_V4_BUILD_CSS, TAILWIND_V4_DEV_CSS } from './__fixtures__/tailwind-v4-hover';
import type * as ForcedHover from './forced-hover';
import type { UIBridgeRegistry, getGlobalRegistry } from '../core/registry';
import type { DefaultActionExecutor } from './action-executor';
import type { getElementState } from '../core/element-state';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');

/** Files served by the same-origin server, by path. */
const files = new Map<string, { type: string; body: string }>();
/** Files served by the second (cross-origin) server. */
const foreignFiles = new Map<string, { type: string; body: string }>();

let server: Server;
let foreign: Server;
let origin: string;
let foreignOrigin: string;
let browser: Browser;
let bundle: string;

function serve(map: Map<string, { type: string; body: string }>): Server {
  return createServer((req, res) => {
    const file = map.get((req.url ?? '/').split('?')[0]);
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' });
    res.end(file.body);
  });
}

async function listen(s: Server): Promise<string> {
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

let pageSeq = 0;

/** Serve `html` (with `css` as /<name>.css when given) and open it with the module injected as `window.FH`. */
async function openPage(html: string, css: Record<string, string> = {}): Promise<Page> {
  pageSeq += 1;
  const name = `/p${pageSeq}`;
  for (const [file, body] of Object.entries(css)) {
    files.set(`/${file}`, { type: 'text/css', body });
  }
  files.set(name, {
    type: 'text/html; charset=utf-8',
    body: `<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`,
  });
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.goto(`${origin}${name}`);
  await page.addScriptTag({ content: bundle });
  return page;
}

/** The fixture body: a `.group` row with a hover-revealed button, as in ZoneHoverActions. */
const GROUP_HTML = `
  <div class="group" id="g" data-id="cell">
    <span id="header" data-id="header">zone header</span>
    <button id="tool" data-id="tool"
      class="opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto hover:bg-[#ff0000] bg-[#0000ff] [&:hover]:underline">tool</button>
  </div>`;

const read = (page: Page, sel: string): Promise<{ opacity: string; pe: string }> =>
  page.evaluate((s) => {
    const cs = getComputedStyle(document.querySelector(s)!);
    return { opacity: cs.opacity, pe: cs.pointerEvents };
  }, sel);

/** Every rule in every readable sheet (adopted and shadow included) whose text names the attribute. */
const rewritesLeft = (page: Page): Promise<number> =>
  page.evaluate(() => {
    let n = 0;
    const walk = (list: CSSRuleList): void => {
      for (const r of Array.from(list)) {
        if (r.cssText.includes('data-ui-bridge-pseudo-')) n += 1;
        // Only grouping and (nested) style rules carry `cssRules`; read it off any rule.
        const nested: unknown = Reflect.get(r, 'cssRules');
        if (nested instanceof CSSRuleList) walk(nested);
        const imported = (r as CSSImportRule).styleSheet;
        if (imported) walk(imported.cssRules);
      }
    };
    const sheets: CSSStyleSheet[] = [
      ...(Array.from(document.styleSheets) as CSSStyleSheet[]),
      ...document.adoptedStyleSheets,
    ];
    for (const host of Array.from(document.querySelectorAll('*'))) {
      if (host.shadowRoot) {
        sheets.push(...(Array.from(host.shadowRoot.styleSheets) as CSSStyleSheet[]));
        sheets.push(...host.shadowRoot.adoptedStyleSheets);
      }
    }
    for (const s of sheets) {
      try {
        walk(s.cssRules);
      } catch {
        // cross-origin
      }
    }
    return n;
  });

const marksLeft = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      document.querySelectorAll('[data-ui-bridge-pseudo-hover],[data-ui-bridge-pseudo-active]')
        .length
  );

/** The bundle's exports, as the esbuild entry below defines them. */
type ForcedHoverBundle = typeof ForcedHover & {
  UIBridgeRegistry: typeof UIBridgeRegistry;
  getGlobalRegistry: typeof getGlobalRegistry;
  DefaultActionExecutor: typeof DefaultActionExecutor;
  getElementState: typeof getElementState;
  // Every row it lists carries `data-id`: the entry selects `[data-id]`.
  registryOf(): ForcedHover.ForcedPseudoElementSource;
  scheduleClickCount(): number;
  mountQueueRow(container: Element, transition: boolean, wrapped?: boolean): void;
  mountDiscovery(container: Element): void;
};

declare global {
  interface Window {
    FH: ForcedHoverBundle;
  }
}

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import { UIBridgeProvider } from './react/UIBridgeProvider';
        import { AutoRegisterProvider } from './react/AutoRegisterProvider';
        export * from './control/forced-hover';
        export { UIBridgeRegistry, getGlobalRegistry } from './core/registry';
        export { DefaultActionExecutor } from './control/action-executor';
        export { getElementState } from './core/element-state';
        export const registryOf = () => ({
          getAllElements: () => Array.from(document.querySelectorAll('[data-id]')).map((element) => ({
            id: element.getAttribute('data-id'),
            element,
          })),
        });

        let scheduleClicks = 0;
        export const scheduleClickCount = () => scheduleClicks;

        // A queue row as qontinui-web's SortableQueueItem draws it: a visible
        // drag handle, and an own-opacity-0 group-hover:opacity-100 button.
        // wrapped: the reveal classes sit on a WRAPPER (#reveal) around the
        // button instead, whose own opacity stays 1.
        function QueueRow({ transition, wrapped }) {
          const reveal = 'opacity-0 group-hover:opacity-100' +
            (transition ? ' transition-opacity duration-150' : '');
          const schedule = (
            <button type="button" id="schedule" aria-label="Schedule"
              className={wrapped ? undefined : reveal}
              onClick={() => { scheduleClicks += 1; }}>schedule</button>
          );
          return (
            <div className="group" id="row">
              <button type="button" id="handle" aria-label="Drag to reorder">drag</button>
              <span>Nightly build</span>
              {wrapped ? <span id="reveal" className={reveal}>{schedule}</span> : schedule}
            </div>
          );
        }

        /** Mount the row under the real providers: discovery is useAutoRegister's own. */
        export function mountQueueRow(container, transition, wrapped = false) {
          scheduleClicks = 0;
          createRoot(container).render(
            <UIBridgeProvider>
              <AutoRegisterProvider enabled>
                <QueueRow transition={transition} wrapped={wrapped} />
              </AutoRegisterProvider>
            </UIBridgeProvider>
          );
        }

        /**
         * Mount the real providers around one visible button, #sentinel, for a
         * fixture in the page's own HTML: discovery observes document.body, so
         * its mount scan registers or refuses the fixture in the pass that
         * registers the sentinel.
         */
        export function mountDiscovery(container) {
          createRoot(container).render(
            <UIBridgeProvider>
              <AutoRegisterProvider enabled>
                <button type="button" id="sentinel">ready</button>
              </AutoRegisterProvider>
            </UIBridgeProvider>
          );
        }
      `,
      resolveDir: SRC,
      loader: 'tsx',
    },
    bundle: true,
    format: 'iife',
    globalName: 'FH',
    platform: 'browser',
    target: 'chrome120',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  bundle = out.outputFiles[0].text;
  server = serve(files);
  foreign = serve(foreignFiles);
  origin = await listen(server);
  foreignOrigin = await listen(foreign);
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  for (const s of [server, foreign]) {
    if (!s) continue;
    s.closeAllConnections();
    await new Promise<void>((done) => s.close(() => done()));
  }
}, 120_000);

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('forcePseudoState (real Chromium)', () => {
  for (const [shape, css] of [
    ['dev (nested rule, @media nested inside, @layer utilities)', TAILWIND_V4_DEV_CSS],
    ['build (flattened @media (hover:hover) inside @layer utilities)', TAILWIND_V4_BUILD_CSS],
  ] as const) {
    it(`Tailwind v4 ${shape}: group-hover flips opacity and pointer-events on apply, and back on release`, async () => {
      const page = await openPage(GROUP_HTML);
      await page.addStyleTag({ content: css });
      expect(await read(page, '#tool')).toEqual({ opacity: '0', pe: 'none' });

      const report = await page.evaluate(async () =>
        window.FH.forcePseudoState(document.getElementById('header')!, 'hover', {
          registry: window.FH.registryOf(),
        })
      );
      expect(await read(page, '#tool')).toEqual({ opacity: '1', pe: 'auto' });
      // group-hover:opacity-100, group-hover:pointer-events-auto, hover:bg-*, [&:hover]:underline
      expect(report.rulesRewritten).toBe(4);
      expect(report.unreadableSheets).toBe(0);
      expect(report.complete).toBe(true);
      expect(report.settled).toBe(true);
      // The scan cost the plan's Risks section asked to have recorded: a
      // fixture this size walks in well under a frame.
      expect(report.scanMs).toBeLessThan(250);
      expect(report.markedElements).toBeGreaterThanOrEqual(3); // header, .group, body, html
      const tool = report.revealed.find((r: { id: string }) => r.id === 'tool');
      expect(tool?.changes).toEqual(
        expect.arrayContaining([
          { property: 'opacity', before: '0', after: '1' },
          { property: 'pointer-events', before: 'none', after: 'auto' },
        ])
      );
      expect(tool?.rect.width).toBeGreaterThan(0);

      const release = await page.evaluate(() => window.FH.releaseForcedPseudoState('explicit'));
      expect(release).toMatchObject({ released: true, restore: 'verified', rulesRestored: 4 });
      expect(await read(page, '#tool')).toEqual({ opacity: '0', pe: 'none' });
      expect(await rewritesLeft(page)).toBe(0);
      expect(await marksLeft(page)).toBe(0);
      await page.close();
    }, 30_000);
  }

  it('the hovered target itself takes its hover:* and [&:hover]:* styles; escaped class names are untouched', async () => {
    const page = await openPage(GROUP_HTML);
    await page.addStyleTag({ content: TAILWIND_V4_BUILD_CSS });
    // A rule whose class NAME contains an escaped ":hover" but no real pseudo-class.
    await page.addStyleTag({
      content: String.raw`.hover\:only-a-name { color: rgb(1, 2, 3); } .\[\&\:hover\]\:also-a-name { color: rgb(4, 5, 6); }`,
    });
    const report = await page.evaluate(async () =>
      window.FH.forcePseudoState(document.getElementById('tool')!, 'hover')
    );
    expect(report.rulesRewritten).toBe(4); // the two name-only rules are not rewritten
    const s = await page.evaluate(() => {
      const cs = getComputedStyle(document.getElementById('tool')!);
      return { bg: cs.backgroundColor, deco: cs.textDecorationLine };
    });
    expect(s).toEqual({ bg: 'rgb(255, 0, 0)', deco: 'underline' });
    const rewritten = await page.evaluate(() => {
      const out: string[] = [];
      const walk = (list: CSSRuleList): void => {
        for (const r of Array.from(list)) {
          const st = (r as CSSStyleRule).selectorText;
          if (st && st.includes('data-ui-bridge-pseudo-hover')) out.push(st);
          const nested: unknown = Reflect.get(r, 'cssRules');
          if (nested instanceof CSSRuleList) walk(nested);
        }
      };
      for (const sheet of Array.from(document.styleSheets)) walk(sheet.cssRules);
      return out;
    });
    // The escaped class names survive byte for byte; only the real pseudo-class
    // after them became `:is(:hover, [attr])`.
    const norm = (sel: string): string => sel.replace(/\s+/g, '');
    expect(rewritten.map(norm)).toEqual(
      expect.arrayContaining([
        String.raw`.\[\&\:hover\]\:underline:is(:hover,[data-ui-bridge-pseudo-hover])`,
        String.raw`.hover\:bg-\[\#ff0000\]:is(:hover,[data-ui-bridge-pseudo-hover])`,
      ])
    );
    expect(rewritten.map(norm).join(' ')).not.toContain('only-a-name');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    await page.close();
  }, 30_000);

  it('a top-level `.a:hover .b` rule', async () => {
    const page = await openPage(
      `<div class="a"><span id="t">t</span><i class="b" id="b">b</i></div>`
    );
    await page.addStyleTag({ content: `.b{opacity:0}.a:hover .b{opacity:1}` });
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('t')!, 'hover')
    );
    expect(r.rulesRewritten).toBe(1);
    expect((await read(page, '#b')).opacity).toBe('1');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect((await read(page, '#b')).opacity).toBe('0');
    await page.close();
  }, 30_000);

  it('a nested :hover rule whose own child also contains :hover: both rewritten in place, once each', async () => {
    const page = await openPage(`<div class="p" id="p"><i class="c" id="c">c</i></div>`);
    await page.addStyleTag({
      content: `.c{opacity:0;pointer-events:none} .p { &:hover { .c { opacity: 1; } &:hover .c { pointer-events: auto; } } }`,
    });
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('p')!, 'hover')
    );
    expect(r.rulesRewritten).toBe(2);
    expect(await read(page, '#c')).toEqual({ opacity: '1', pe: 'auto' });
    // No rule was inserted: `.p` still holds exactly one child rule.
    const shape = await page.evaluate(() => {
      const outer = document.styleSheets[0].cssRules[1];
      if (!(outer instanceof CSSStyleRule)) throw new Error('expected `.p` as a style rule');
      const inner = outer.cssRules[0];
      if (!(inner instanceof CSSStyleRule)) throw new Error('expected `&:hover` as a style rule');
      return {
        outerChildren: outer.cssRules.length,
        hover: inner.selectorText.replace(/\s+/g, ''),
        nested: Array.from(inner.cssRules).map((x) =>
          (x as CSSStyleRule).selectorText.replace(/\s+/g, '')
        ),
      };
    });
    expect(shape).toEqual({
      outerChildren: 1,
      hover: '&:is(:hover,[data-ui-bridge-pseudo-hover])',
      // Whitespace is stripped for comparison: Chromium serializes `.c` as `& .c`.
      nested: ['&.c', '&:is(:hover,[data-ui-bridge-pseudo-hover]).c'],
    });
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(await read(page, '#c')).toEqual({ opacity: '0', pe: 'none' });
    expect(await rewritesLeft(page)).toBe(0);
    await page.close();
  }, 30_000);

  it(':active via forcePseudoState(target, "active")', async () => {
    const page = await openPage(`<button id="btn">b</button>`);
    await page.addStyleTag({
      content: `#btn{opacity:.5} #btn:active{opacity:1} #btn:hover{opacity:.25}`,
    });
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('btn')!, 'active')
    );
    expect(r.rulesRewritten).toBe(1);
    expect(r.attribute).toBe('data-ui-bridge-pseudo-active');
    expect((await read(page, '#btn')).opacity).toBe('1');
    const rel = await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(rel.restore).toBe('verified');
    expect((await read(page, '#btn')).opacity).toBe('0.5');
    await page.close();
  }, 30_000);

  it('@supports', async () => {
    const page = await openPage(`<div class="a" id="a"><i class="b" id="b">b</i></div>`);
    await page.addStyleTag({
      content: `.b{opacity:0} @supports (display: grid) { .a:hover .b { opacity: 1 } }`,
    });
    await page.evaluate(() => window.FH.forcePseudoState(document.getElementById('a')!, 'hover'));
    expect((await read(page, '#b')).opacity).toBe('1');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect((await read(page, '#b')).opacity).toBe('0');
    await page.close();
  }, 30_000);

  it('an @import-ed sheet', async () => {
    const page = await openPage(
      `<link rel="stylesheet" href="/outer.css"><div class="a" id="a"><i class="b" id="b">b</i></div>`,
      {
        'outer.css': `@import url("/inner.css");`,
        'inner.css': `.b{opacity:0}.a:hover .b{opacity:1}`,
      }
    );
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('b')!).opacity === '0'
    );
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('a')!, 'hover')
    );
    expect(r.rulesRewritten).toBe(1);
    expect(r.sheetsScanned).toBe(2);
    expect((await read(page, '#b')).opacity).toBe('1');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect((await read(page, '#b')).opacity).toBe('0');
    expect(await rewritesLeft(page)).toBe(0);
    await page.close();
  }, 30_000);

  it('an adoptedStyleSheets rule', async () => {
    const page = await openPage(`<div class="a" id="a"><i class="b" id="b">b</i></div>`);
    await page.evaluate(() => {
      const s = new CSSStyleSheet();
      s.replaceSync('.b{opacity:0}.a:hover .b{opacity:1}');
      document.adoptedStyleSheets = [s];
    });
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('a')!, 'hover')
    );
    expect(r.rulesRewritten).toBe(1);
    expect((await read(page, '#b')).opacity).toBe('1');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect((await read(page, '#b')).opacity).toBe('0');
    expect(await rewritesLeft(page)).toBe(0);
    await page.close();
  }, 30_000);

  it('a shadow-root rule (:host(:hover) and an inner :hover), with the chain marked across the boundary', async () => {
    const page = await openPage(`<div id="host"></div>`);
    await page.evaluate(() => {
      const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>.x{opacity:0}.y{opacity:0}:host(:hover) .x{opacity:1}.w:hover .y{opacity:1}</style><div class="w"><span id="in">in</span><i class="x">x</i><i class="y">y</i></div>`;
    });
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(
        document.getElementById('host')!.shadowRoot!.getElementById('in')!,
        'hover'
      )
    );
    expect(r.rulesRewritten).toBe(2);
    const shadowOpacity = (): Promise<string[]> =>
      page.evaluate(() => {
        const root = document.getElementById('host')!.shadowRoot!;
        return ['.x', '.y'].map((s) => getComputedStyle(root.querySelector(s)!).opacity);
      });
    expect(await shadowOpacity()).toEqual(['1', '1']);
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(await shadowOpacity()).toEqual(['0', '0']);
    expect(await rewritesLeft(page)).toBe(0);
    await page.close();
  }, 30_000);

  it(':not(:hover) is inverted correctly: the rest style stops applying while forced', async () => {
    const page = await openPage(`<div class="c" id="c">c</div>`);
    await page.addStyleTag({ content: `.c{opacity:1}.c:not(:hover){opacity:.5}` });
    expect((await read(page, '#c')).opacity).toBe('0.5');
    await page.evaluate(() => window.FH.forcePseudoState(document.getElementById('c')!, 'hover'));
    const sel = await page.evaluate(() =>
      (document.styleSheets[0].cssRules[1] as CSSStyleRule).selectorText.replace(/\s+/g, '')
    );
    expect(sel).toBe('.c:not(:is(:hover,[data-ui-bridge-pseudo-hover]))');
    // A real hover's reading: `:not(:hover)` no longer matches the hovered element.
    expect((await read(page, '#c')).opacity).toBe('1');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect((await read(page, '#c')).opacity).toBe('0.5');
    await page.close();
  }, 30_000);

  it('the target is a shadow HOST: its own :host(:hover) rule is forced', async () => {
    const page = await openPage(`<div id="host"></div>`);
    await page.evaluate(() => {
      const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>.x{opacity:0}:host(:hover) .x{opacity:1}</style><i class="x">x</i>`;
    });
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('host')!, 'hover')
    );
    expect(r.rulesRewritten).toBe(1);
    const x = (): Promise<string> =>
      page.evaluate(
        () =>
          getComputedStyle(document.getElementById('host')!.shadowRoot!.querySelector('.x')!)
            .opacity
      );
    expect(await x()).toBe('1');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(await x()).toBe('0');
    await page.close();
  }, 30_000);

  it('a SLOTTED target: the chain runs through its slot, so a hover rule on the slot wrapper fires', async () => {
    const page = await openPage(`<div id="host"><span id="light">light</span></div>`);
    await page.evaluate(() => {
      const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>.badge{opacity:0}.wrap:hover .badge{opacity:1}</style><div class="wrap"><slot></slot><i class="badge">b</i></div>`;
    });
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('light')!, 'hover')
    );
    expect(r.rulesRewritten).toBe(1);
    const marked = await page.evaluate(() =>
      document
        .getElementById('host')!
        .shadowRoot!.querySelector('.wrap')!
        .hasAttribute('data-ui-bridge-pseudo-hover')
    );
    expect(marked).toBe(true);
    const badge = (): Promise<string> =>
      page.evaluate(
        () =>
          getComputedStyle(document.getElementById('host')!.shadowRoot!.querySelector('.badge')!)
            .opacity
      );
    expect(await badge()).toBe('1');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(await badge()).toBe('0');
    await page.close();
  }, 30_000);

  it('a pseudo-element-scoped :hover is not applicable and leaves the report complete', async () => {
    const page = await openPage(`<div class="a" id="a"><i class="b" id="b">b</i></div>`);
    await page.addStyleTag({
      content: `::-webkit-scrollbar-thumb:hover{background:red}.b{opacity:0}.a:hover .b{opacity:1}`,
    });
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('a')!, 'hover')
    );
    expect(r).toMatchObject({
      rulesRewritten: 1,
      rulesNotApplicable: 1,
      rulesFailed: 0,
      complete: true,
    });
    expect((await read(page, '#b')).opacity).toBe('1');
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    await page.close();
  }, 30_000);

  it('an index-addressed CSS-in-JS insert during the hold lands where the app meant it', async () => {
    const page = await openPage(`<div class="a" id="a"><i class="b" id="b">b</i></div>`);
    await page.addStyleTag({ content: `.b{opacity:0}.a:hover .b{opacity:1}` });
    await page.evaluate(() => window.FH.forcePseudoState(document.getElementById('a')!, 'hover'));
    const order = await page.evaluate(() => {
      const sheet = document.styleSheets[0];
      // The app believes its sheet has 2 rules and appends at the end.
      sheet.insertRule('.appended{color:red}', 2);
      return Array.from(sheet.cssRules).map((r) => (r as CSSStyleRule).selectorText);
    });
    expect(order[2]).toBe('.appended');
    expect(order).toHaveLength(3);
    const rel = await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(rel).toMatchObject({ rulesRestored: 1, restore: 'verified' });
    await page.close();
  }, 30_000);

  it('a sheet removed or un-adopted during the hold counts its rewritten rules as already gone', async () => {
    const page = await openPage(`<div class="a" id="a"><i class="b" id="b">b</i></div>`);
    const rel = await page.evaluate(async () => {
      const style = document.createElement('style');
      style.textContent = '.a:hover .b{opacity:1}';
      document.head.appendChild(style);
      const adopted = new CSSStyleSheet();
      adopted.replaceSync('.a:hover .b{color:red}');
      document.adoptedStyleSheets = [adopted];
      await window.FH.forcePseudoState(document.getElementById('a')!, 'hover');
      // A removed <style> keeps its rule objects and their parent pointers;
      // an un-adopted sheet keeps all of them. Neither draws any more.
      const styleRule = style.sheet!.cssRules[0] as CSSStyleRule;
      style.remove();
      document.adoptedStyleSheets = [];
      const release = await window.FH.releaseForcedPseudoState();
      // Both were written back anyway: a sheet the app re-adopts (or a rule
      // object it re-inserts) must not come back forced.
      const styleSelector = styleRule.selectorText.replace(/\s+/g, '');
      const adoptedSelector = (adopted.cssRules[0] as CSSStyleRule).selectorText.replace(
        /\s+/g,
        ''
      );
      document.adoptedStyleSheets = [adopted];
      const readopted = getComputedStyle(document.getElementById('b')!).color;
      return { release, styleSelector, adoptedSelector, readopted };
    });
    expect(rel.release).toMatchObject({
      rulesRestored: 0,
      rulesAlreadyGone: 2,
      restore: 'verified',
    });
    expect(rel.styleSelector).toBe('.a:hover.b');
    expect(rel.adoptedSelector).toBe('.a:hover.b');
    // Re-adopted after the release: not red, because it is not forced.
    expect(rel.readopted).not.toBe('rgb(255, 0, 0)');
    await page.close();
  }, 30_000);

  it('a cross-origin sheet is counted in unreadableSheets and makes the report incomplete', async () => {
    foreignFiles.set('/x.css', { type: 'text/css', body: `.zz:hover{color:red}` });
    const page = await openPage(
      `<link rel="stylesheet" href="${foreignOrigin}/x.css"><div class="a" id="a"><i class="b" id="b">b</i></div>`
    );
    await page.waitForFunction(() => document.styleSheets.length === 1);
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('a')!, 'hover')
    );
    expect(r.unreadableSheets).toBe(1);
    expect(r.unreadableSheetHrefs).toEqual([`${foreignOrigin}/x.css`]);
    expect(r.complete).toBe(false);
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    await page.close();
  }, 30_000);

  it('a second apply releases the first', async () => {
    const page = await openPage(
      `<div class="a" id="a1"><i class="b" id="b1">b</i></div><div class="a" id="a2"><i class="b" id="b2">b</i></div>`
    );
    await page.addStyleTag({ content: `.b{opacity:0}.a:hover .b{opacity:1}` });
    await page.evaluate(() => window.FH.forcePseudoState(document.getElementById('a1')!, 'hover'));
    expect((await read(page, '#b1')).opacity).toBe('1');
    const second = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('a2')!, 'hover')
    );
    expect(second.replaced).toMatchObject({ released: true, reason: 'replaced' });
    expect((await read(page, '#b1')).opacity).toBe('0');
    expect((await read(page, '#b2')).opacity).toBe('1');
    expect(await rewritesLeft(page)).toBe(1);
    await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(await rewritesLeft(page)).toBe(0);
    await page.close();
  }, 30_000);

  it('the TTL releases the hold by itself', async () => {
    const page = await openPage(`<div class="a" id="a"><i class="b" id="b">b</i></div>`);
    await page.addStyleTag({ content: `.b{opacity:0}.a:hover .b{opacity:1}` });
    // The TTL is armed before the settle wait, so a slow host can release the
    // hold before a second `evaluate` runs. `afterMark` runs in the same task
    // that arms it, so it always reads the held state.
    const { holdMs, held } = await page.evaluate(async () => {
      let held = '';
      const r = await window.FH.forcePseudoState(document.getElementById('a')!, 'hover', {
        holdMs: 300,
        afterMark: () => {
          held = getComputedStyle(document.getElementById('b')!).opacity;
        },
      });
      return { holdMs: r.holdMs, held };
    });
    expect(holdMs).toBe(300);
    expect(held).toBe('1');
    await page.waitForFunction(() => window.FH.getForcedPseudoState() === null, null, {
      timeout: 5_000,
    });
    expect((await read(page, '#b')).opacity).toBe('0');
    expect(await rewritesLeft(page)).toBe(0);
    expect(await marksLeft(page)).toBe(0);
    await page.close();
  }, 30_000);

  it('a page rule changed during the hold reports restored_with_drift, naming the element', async () => {
    const page = await openPage(
      `<div class="a" id="a" data-id="a"><i class="b" id="b" data-id="b">b</i></div>`
    );
    await page.addStyleTag({ content: `.b{opacity:0}.a:hover .b{opacity:1}` });
    await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('a')!, 'hover', {
        registry: window.FH.registryOf(),
      })
    );
    await page.addStyleTag({ content: `.b{opacity:.5}` });
    const rel = await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(rel.restore).toBe('restored_with_drift');
    expect(rel.drift).toEqual([
      { id: 'b', property: 'opacity', before: '0', after: '0.5' },
      { id: 'b', property: 'effective-opacity', before: '0', after: '0.5' },
    ]);
    await page.close();
  }, 30_000);

  it('settle waits out a delayed transition (transition-opacity duration-200 delay-150)', async () => {
    const page = await openPage(
      `<div class="group" id="g"><span id="h">h</span><i id="t" data-id="t" class="opacity-0 group-hover:opacity-100 transition-opacity duration-200 delay-150">t</i></div>`
    );
    await page.addStyleTag({ content: TAILWIND_V4_BUILD_CSS });
    // Adding the sheet after first paint starts a 1 -> 0 fade on the rest
    // state; let it finish so the apply starts from rest.
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const r = await page.evaluate(() =>
      window.FH.forcePseudoState(document.getElementById('h')!, 'hover', {
        registry: window.FH.registryOf(),
      })
    );
    expect(r.settled).toBe(true);
    expect(r.settleMs).toBeGreaterThanOrEqual(300);
    expect(r.revealed).toEqual([
      expect.objectContaining({
        id: 't',
        changes: [
          { property: 'opacity', before: '0', after: '1' },
          { property: 'effective-opacity', before: '0', after: '1' },
        ],
      }),
    ]);
    const rel = await page.evaluate(() => window.FH.releaseForcedPseudoState());
    expect(rel).toMatchObject({ settled: true, restore: 'verified' });
    await page.close();
  }, 30_000);

  it('executeAction("hover") end to end: the registry flips the revealed control visible, and a write-class click releases it', async () => {
    const page = await openPage(GROUP_HTML);
    await page.addStyleTag({ content: TAILWIND_V4_DEV_CSS });
    const out = await page.evaluate(async () => {
      const registry = new window.FH.UIBridgeRegistry();
      registry.registerElement('header', document.getElementById('header')!, { type: 'generic' });
      registry.registerElement('tool', document.getElementById('tool')!, { type: 'button' });
      const executor = new window.FH.DefaultActionExecutor(registry);
      const visible = (): boolean => registry.getElement('tool')!.getState().visible;
      const beforeVisible = visible();
      const refused = await executor.executeAction('tool', { action: 'click' });
      const hover = await executor.executeAction('header', { action: 'hover' });
      const hoveredVisible = visible();
      let clicked = 0;
      document.getElementById('tool')!.addEventListener('click', () => (clicked += 1));
      const click = await executor.executeAction('tool', { action: 'click' });
      return {
        beforeVisible,
        refusedSuccess: refused.success,
        hoverSuccess: hover.success,
        revealed: hover.forcedHover?.applied?.revealed?.map((r: { id: string }) => r.id),
        hoveredVisible,
        clickSuccess: click.success,
        clicked,
        clickRelease: click.forcedHover?.released,
        afterVisible: visible(),
        held: window.FH.getForcedPseudoState(),
      };
    });
    expect(out.beforeVisible).toBe(false);
    expect(out.refusedSuccess).toBe(false);
    expect(out.hoverSuccess).toBe(true);
    expect(out.revealed).toContain('tool');
    expect(out.hoveredVisible).toBe(true);
    expect(out.clickSuccess).toBe(true);
    expect(out.clicked).toBe(1);
    expect(out.clickRelease).toMatchObject({
      released: true,
      reason: 'next-action',
      restore: 'verified',
    });
    expect(out.afterVisible).toBe(false);
    expect(out.held).toBeNull();
    await page.close();
  }, 30_000);
});

/** `transition-opacity duration-150`: the fixture CSS ships `duration-200` only. */
const DURATION_150_CSS = `.duration-150 { --tw-duration: 150ms; transition-duration: 150ms; }`;

/**
 * Open a page with the Tailwind build CSS, mount the queue row under real React
 * providers, and wait until discovery has registered the drag handle. The CSS
 * is in place BEFORE the mount, so the schedule button's first style is
 * opacity 0 and no rest-state fade runs.
 */
async function openQueueRow(transition: boolean, wrapped = false): Promise<Page> {
  const page = await openPage(`<div id="app"></div>`);
  await page.addStyleTag({ content: TAILWIND_V4_BUILD_CSS });
  await page.addStyleTag({ content: DURATION_150_CSS });
  await page.evaluate(([t, w]) => window.FH.mountQueueRow(document.getElementById('app')!, t, w), [
    transition,
    wrapped,
  ] as const);
  await page.waitForFunction(
    () => document.getElementById('handle')?.hasAttribute('data-ui-bridge-id') === true,
    null,
    { timeout: 10_000 }
  );
  await page.waitForFunction(() => document.getAnimations().length === 0);
  return page;
}

/** The fixture's premise: at rest discovery has NOT registered the own-hidden button. */
const scheduleRegistered = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const schedule = document.getElementById('schedule')!;
    return window.FH.getGlobalRegistry()
      .getAllElements()
      .some((entry: { element?: Element }) => entry.element === schedule);
  });

describe.skipIf(!PLAYWRIGHT_AVAILABLE)(
  'a forced hover registers the controls it reveals (real Chromium, real React)',
  () => {
    for (const [variant, transition] of [
      ['instant', false],
      ['transition-opacity duration-150', true],
    ] as const) {
      it(`${variant}: hover reports the own-opacity-0 button with appeared: true`, async () => {
        const page = await openQueueRow(transition);
        expect(await scheduleRegistered(page)).toBe(false);
        expect(await read(page, '#schedule')).toEqual({ opacity: '0', pe: 'auto' });

        const out = await page.evaluate(async () => {
          const executor = new window.FH.DefaultActionExecutor(window.FH.getGlobalRegistry());
          const handleId = document.getElementById('handle')!.getAttribute('data-ui-bridge-id');
          const hover = await executor.executeAction(handleId ?? '', { action: 'hover' });
          return {
            success: hover.success,
            applied: hover.forcedHover?.applied,
            scheduleId: document.getElementById('schedule')!.getAttribute('data-ui-bridge-id'),
          };
        });
        expect(out.success).toBe(true);
        expect(out.scheduleId).toBeTruthy();
        expect(out.applied).toMatchObject({
          complete: true,
          unreadableSheets: 0,
          settled: true,
          revealedComplete: true,
        });
        expect(out.applied?.rescanners).toBeGreaterThanOrEqual(1);
        expect(out.applied?.revealedIncompleteReason).toBeUndefined();
        // The rescan cost, recorded as Phase 1 recorded the sheet walk's
        // `scanMs`: both discovery rescans on a real React page, synchronous
        // scan included. `revealedComplete: true` above already says each call
        // came in under RESCAN_TIMEOUT_MS.
        console.info(
          `[forced-hover smoke] ${variant}: rescanMs=${out.applied?.rescanMs} scanMs=${out.applied?.scanMs}`
        );
        expect(Number.isFinite(out.applied?.rescanMs)).toBe(true);
        expect(out.applied?.rescanMs).toBeGreaterThanOrEqual(0);
        const entry = out.applied?.revealed.find((r: { id: string }) => r.id === out.scheduleId);
        expect(entry).toMatchObject({ appeared: true });
        expect(entry?.changes).toEqual(
          expect.arrayContaining([{ property: 'opacity', before: null, after: '1' }])
        );
        expect(entry?.rect.width).toBeGreaterThan(0);
        // Only the control the hover revealed: the handle was registered at rest.
        expect(out.applied?.revealed.map((r: { id: string }) => r.id)).toEqual([out.scheduleId]);
        expect(await read(page, '#schedule')).toEqual({ opacity: '1', pe: 'auto' });
        await page.evaluate(() => window.FH.releaseForcedPseudoState());
        await page.close();
      }, 30_000);

      it(`${variant}: hover, then click the revealed button by its new id: dispatched, released, verified`, async () => {
        const page = await openQueueRow(transition);
        expect(await scheduleRegistered(page)).toBe(false);
        const out = await page.evaluate(async () => {
          const executor = new window.FH.DefaultActionExecutor(window.FH.getGlobalRegistry());
          const handleId = document.getElementById('handle')!.getAttribute('data-ui-bridge-id');
          const hover = await executor.executeAction(handleId ?? '', { action: 'hover' });
          const scheduleId = hover.forcedHover?.applied?.revealed?.[0]?.id;
          const click = await executor.executeAction(scheduleId ?? '', { action: 'click' });
          return {
            scheduleId,
            clickSuccess: click.success,
            clickError: click.error,
            clicks: window.FH.scheduleClickCount(),
            released: click.forcedHover?.released,
            held: window.FH.getForcedPseudoState(),
            opacity: getComputedStyle(document.getElementById('schedule')!).opacity,
          };
        });
        expect(out.scheduleId).toBeTruthy();
        expect(out.clickError).toBeUndefined();
        expect(out.clickSuccess).toBe(true);
        expect(out.clicks).toBe(1);
        expect(out.released).toMatchObject({
          released: true,
          reason: 'next-action',
          restore: 'verified',
          drift: [],
        });
        expect(out.released?.checked).toEqual(
          expect.arrayContaining([{ id: out.scheduleId, appeared: true, verdict: 'pass' }])
        );
        expect(out.held).toBeNull();
        expect(out.opacity).toBe('0');
        await page.close();
      }, 30_000);

      it(`${variant}: hover, then unhover: verified, and checked names the button`, async () => {
        const page = await openQueueRow(transition);
        expect(await scheduleRegistered(page)).toBe(false);
        const out = await page.evaluate(async () => {
          const registry = window.FH.getGlobalRegistry();
          const executor = new window.FH.DefaultActionExecutor(registry);
          const handleId = document.getElementById('handle')!.getAttribute('data-ui-bridge-id');
          const hover = await executor.executeAction(handleId ?? '', { action: 'hover' });
          const scheduleId = hover.forcedHover?.applied?.revealed?.[0]?.id;
          const hoveredVisible = registry.getElement(scheduleId ?? '')?.getState().visible;
          const unhover = await executor.executeAction(handleId ?? '', { action: 'unhover' });
          return {
            scheduleId,
            hoveredVisible,
            released: unhover.forcedHover?.released,
            // It stays registered after release, reporting itself not visible.
            stillRegistered: registry.getElement(scheduleId ?? '') !== undefined,
            restVisible: registry.getElement(scheduleId ?? '')?.getState().visible,
            held: window.FH.getForcedPseudoState(),
          };
        });
        expect(out.scheduleId).toBeTruthy();
        expect(out.hoveredVisible).toBe(true);
        expect(out.released).toMatchObject({
          released: true,
          reason: 'explicit',
          restore: 'verified',
          drift: [],
        });
        expect(out.released?.checked).toEqual(
          expect.arrayContaining([{ id: out.scheduleId, appeared: true, verdict: 'pass' }])
        );
        expect(out.stillRegistered).toBe(true);
        expect(out.restVisible).toBe(false);
        expect(out.held).toBeNull();
        expect(await read(page, '#schedule')).toEqual({ opacity: '0', pe: 'auto' });
        await page.close();
      }, 30_000);
    }
  }
);

/** Whether discovery has registered the element `selector` names (any row, any id). */
const registered = (page: Page, selector: string): Promise<boolean> =>
  page.evaluate((sel) => {
    const element = document.querySelector(sel);
    return window.FH.getGlobalRegistry()
      .getAllElements()
      .some((entry: { element?: Element }) => entry.element === element);
  }, selector);

/**
 * Open `html` beside #app with `css` in place, mount the real providers into
 * #app, and wait until discovery has registered #sentinel: the mount scan's one
 * pass, which registers or refuses the fixture in `html` with it. `beforeMount`
 * runs in the page first (e.g. a `showModal()` the scan must find open).
 */
async function openWithDiscovery(
  html: string,
  css: string,
  beforeMount: () => void = () => undefined
): Promise<Page> {
  const page = await openPage(`<div id="app"></div>${html}`);
  if (css) await page.addStyleTag({ content: css });
  await page.waitForFunction(() => document.getAnimations().length === 0);
  await page.evaluate(beforeMount);
  await page.evaluate(() => window.FH.mountDiscovery(document.getElementById('app')!));
  await page.waitForFunction(
    () => document.getElementById('sentinel')?.hasAttribute('data-ui-bridge-id') === true,
    null,
    { timeout: 10_000 }
  );
  return page;
}

/**
 * Plan 2026-12-07-ui-bridge-auto-register-gate-admits-a-control-under-an-opacity-0-ancestor,
 * Phase 2 (e): discovery refuses a control an ANCESTOR's opacity 0 paints away,
 * admits it once the fade lands, and exempts a top-layer element. jsdom has no
 * `:hover`, no transitions and no top layer: Chromium only.
 */
describe.skipIf(!PLAYWRIGHT_AVAILABLE)(
  'discovery refuses a control under an opacity-0 ancestor (real Chromium, real React)',
  () => {
    it('(e1) a button inside an opacity-0 group-hover:opacity-100 WRAPPER: not registered at rest; hover reports it appeared, a click by its new id dispatches, release verifies pass', async () => {
      const page = await openQueueRow(false, true);
      // The premise: the button's OWN opacity is 1; only its wrapper's is 0.
      expect((await read(page, '#schedule')).opacity).toBe('1');
      expect((await read(page, '#reveal')).opacity).toBe('0');
      expect(await scheduleRegistered(page)).toBe(false);

      const out = await page.evaluate(async () => {
        const executor = new window.FH.DefaultActionExecutor(window.FH.getGlobalRegistry());
        const handleId = document.getElementById('handle')!.getAttribute('data-ui-bridge-id');
        const hover = await executor.executeAction(handleId ?? '', { action: 'hover' });
        const scheduleId = document.getElementById('schedule')!.getAttribute('data-ui-bridge-id');
        const entry = hover.forcedHover?.applied?.revealed?.find(
          (r: { id: string }) => r.id === scheduleId
        );
        const click = await executor.executeAction(scheduleId ?? '', { action: 'click' });
        return {
          hoverSuccess: hover.success,
          scheduleId,
          entry,
          clickSuccess: click.success,
          clickError: click.error,
          clicks: window.FH.scheduleClickCount(),
          released: click.forcedHover?.released,
          held: window.FH.getForcedPseudoState(),
        };
      });
      expect(out.hoverSuccess).toBe(true);
      expect(out.scheduleId).toBeTruthy();
      expect(out.entry).toMatchObject({ appeared: true });
      expect(out.clickError).toBeUndefined();
      expect(out.clickSuccess).toBe(true);
      expect(out.clicks).toBe(1);
      expect(out.released).toMatchObject({
        released: true,
        reason: 'next-action',
        restore: 'verified',
        drift: [],
      });
      expect(out.released?.checked).toEqual(
        expect.arrayContaining([{ id: out.scheduleId, appeared: true, verdict: 'pass' }])
      );
      expect(out.held).toBeNull();
      expect((await read(page, '#reveal')).opacity).toBe('0');
      await page.close();
    }, 30_000);

    it('(e2) a wrapper with transition: opacity 150ms, revealed by a class change, registers its child once the fade ends', async () => {
      const page = await openWithDiscovery(
        `<div class="fade" id="fade"><button type="button" id="kid">kid</button></div>`,
        `.fade { opacity: 0; transition: opacity 150ms; } .fade.shown { opacity: 1; }`
      );
      expect(await registered(page, '#kid')).toBe(false);

      // The class change is the only mutation, and at mutation time the
      // transitioned wrapper still reads opacity 0: the attribute arm refuses
      // the child, and only the end-of-fade rescan can register it.
      const atMutation = await page.evaluate(() => {
        const fade = document.getElementById('fade')!;
        fade.classList.add('shown');
        return getComputedStyle(fade).opacity;
      });
      expect(atMutation).toBe('0');

      await page.waitForFunction(
        () => document.getElementById('kid')?.hasAttribute('data-ui-bridge-id') === true,
        null,
        { timeout: 5_000 }
      );
      expect(await registered(page, '#kid')).toBe(true);
      expect((await read(page, '#fade')).opacity).toBe('1');
      await page.close();
    }, 30_000);

    it('(e3) a button in a showModal() dialog inside an opacity-0 container IS registered; its sibling outside the dialog is not', async () => {
      const page = await openWithDiscovery(
        `<div id="faded" style="opacity: 0">` +
          `<button type="button" id="outside">outside</button>` +
          `<dialog id="dlg"><button type="button" id="inside">inside</button></dialog>` +
          `</div>`,
        '',
        () => (document.getElementById('dlg')! as HTMLDialogElement).showModal()
      );
      // The premise: the dialog is in the top layer, so the container's opacity
      // does not fade it; the core verdict already reads its button visible.
      const premise = await page.evaluate(() => ({
        modal: document.getElementById('dlg')!.matches(':modal'),
        insideVisible: window.FH.getElementState(document.getElementById('inside')!).visible,
        outsideVisible: window.FH.getElementState(document.getElementById('outside')!).visible,
      }));
      expect(premise).toEqual({ modal: true, insideVisible: true, outsideVisible: false });

      // Both were scanned in the pass that registered the sentinel.
      expect(await registered(page, '#inside')).toBe(true);
      expect(await registered(page, '#outside')).toBe(false);
      await page.close();
    }, 30_000);

    it('(e4) a button under a display: contents; opacity: 0 wrapper IS registered: the wrapper has no box, so its opacity fades nothing', async () => {
      const page = await openWithDiscovery(
        `<div id="contents" style="display: contents; opacity: 0">` +
          `<button type="button" id="kid">kid</button>` +
          `</div>`,
        ''
      );
      const premise = await page.evaluate(() => {
        const wrapper = getComputedStyle(document.getElementById('contents')!);
        return { display: wrapper.display, opacity: wrapper.opacity };
      });
      expect(premise).toEqual({ display: 'contents', opacity: '0' });

      // Scanned in the pass that registered the sentinel.
      expect(await registered(page, '#kid')).toBe(true);
      expect(
        await page.evaluate(
          () => window.FH.getElementState(document.getElementById('kid')!).visible
        )
      ).toBe(true);
      await page.close();
    }, 30_000);

    it('(e5) a button slotted under a faded shadow-internal wrapper registers once the wrapper fade ends inside the shadow tree', async () => {
      const page = await openWithDiscovery(
        `<div id="host"><button type="button" id="slotted">slotted</button></div>`,
        '',
        () => {
          const shadow = document.getElementById('host')!.attachShadow({ mode: 'open' });
          // The transition waits 1500 ms: the watcher's rescan on the class
          // change (one debounce later) still reads 0, so only the
          // transitionend in the shadow tree can register the button.
          shadow.innerHTML =
            '<style>.wrap { transition: opacity 150ms 1500ms; } .wrap.faded { opacity: 0; }</style>' +
            '<div class="wrap faded" id="wrap"><slot></slot></div>';
        }
      );
      expect(await registered(page, '#slotted')).toBe(false);

      const atReveal = await page.evaluate(() => {
        const wrap = document.getElementById('host')!.shadowRoot!.getElementById('wrap')!;
        wrap.addEventListener('transitionend', (event) => {
          Reflect.set(window, 'wrapFadeComposed', event.composed);
        });
        wrap.classList.remove('faded');
        return getComputedStyle(wrap).opacity;
      });
      expect(atReveal).toBe('0');

      await page.waitForFunction(
        () => document.getElementById('slotted')?.hasAttribute('data-ui-bridge-id') === true,
        null,
        { timeout: 8_000 }
      );
      // Why the root cannot hear it: the fade end is not composed.
      expect(await page.evaluate((): unknown => Reflect.get(window, 'wrapFadeComposed'))).toBe(
        false
      );
      await page.close();
    }, 30_000);

    it('(e6) a button slotted under a shadow-internal wrapper a :host([open]) rule reveals registers once the host gains open', async () => {
      const page = await openWithDiscovery(
        `<div id="host"><button type="button" id="slotted">slotted</button></div>`,
        '',
        () => {
          const shadow = document.getElementById('host')!.attachShadow({ mode: 'open' });
          // No transition, and `open` is outside the root observer's filter:
          // only the shadow watcher's observation of its HOST hears the reveal.
          shadow.innerHTML =
            '<style>.wrap { opacity: 0; } :host([open]) .wrap { opacity: 1; }</style>' +
            '<div class="wrap" id="wrap"><slot></slot></div>';
        }
      );
      expect(await registered(page, '#slotted')).toBe(false);

      const atReveal = await page.evaluate(() => {
        const host = document.getElementById('host')!;
        host.setAttribute('open', '');
        return getComputedStyle(host.shadowRoot!.getElementById('wrap')!).opacity;
      });
      expect(atReveal).toBe('1');

      await page.waitForFunction(
        () => document.getElementById('slotted')?.hasAttribute('data-ui-bridge-id') === true,
        null,
        { timeout: 8_000 }
      );
      await page.close();
    }, 30_000);
  }
);

/**
 * Phase 5d: a reveal through an ANCESTOR's opacity. The control's own four
 * computed values never change, so before the fifth `effective-opacity` key
 * `revealed` stayed empty while the control went from drawing nothing to
 * drawing. jsdom has no `:hover` and no transitions: Chromium only.
 */
const FADE_CSS = `
  .fade { opacity: 0; }
  .fade.tx { transition: opacity 150ms; }
  .group:hover .fade { opacity: 1; }
  .own { opacity: 0; }
  .group:hover .own { opacity: 1; }
  .stuck { opacity: 0; }
`;

describe.skipIf(!PLAYWRIGHT_AVAILABLE)(
  'a reveal through an ancestor opacity (effective-opacity, real Chromium)',
  () => {
    for (const [variant, tx] of [
      ['instant', ''],
      ['transitioned (transition: opacity 150ms)', ' tx'],
    ] as const) {
      it(`${variant}: a registered child in an opacity-0 container is revealed with effective-opacity 0 -> 1, state.visible flips, release verifies`, async () => {
        const page = await openPage(
          `<div class="group" id="g"><span id="header" data-id="header">h</span>` +
            `<div class="fade${tx}" id="fade"><button id="kid" data-id="kid">kid</button></div></div>`
        );
        await page.addStyleTag({ content: FADE_CSS });
        await page.waitForFunction(() => document.getAnimations().length === 0);
        const visible = (): Promise<boolean> =>
          page.evaluate(() => window.FH.getElementState(document.getElementById('kid')!).visible);
        expect(await visible()).toBe(false);

        const r = await page.evaluate(() =>
          window.FH.forcePseudoState(document.getElementById('header')!, 'hover', {
            registry: window.FH.registryOf(),
          })
        );
        expect(r.settled).toBe(true);
        expect(r.revealed).toEqual([
          expect.objectContaining({
            id: 'kid',
            appeared: false,
            // Its own opacity, visibility, display and pointer-events never change.
            changes: [{ property: 'effective-opacity', before: '0', after: '1' }],
          }),
        ]);
        expect(await visible()).toBe(true);

        const rel = await page.evaluate(() => window.FH.releaseForcedPseudoState());
        expect(rel).toMatchObject({ released: true, restore: 'verified', drift: [] });
        expect(rel.checked).toEqual(
          expect.arrayContaining([{ id: 'kid', appeared: false, verdict: 'pass' }])
        );
        expect(await visible()).toBe(false);
        await page.close();
      }, 30_000);
    }

    it('own-hidden control inside an opacity-0 container: appeared, with opacity and effective-opacity both null -> 1; one under a container the hover never reveals is dropped', async () => {
      const page = await openPage(
        `<div class="group" id="g"><span id="header" data-id="header">h</span>` +
          `<div class="fade" id="fade"><button id="own" class="own">own</button></div>` +
          `<div class="stuck" id="stuck"><button id="stuckKid">s</button></div></div>`
      );
      await page.addStyleTag({ content: FADE_CSS });
      const r = await page.evaluate(() => {
        const registered = new Map<string, Element>([
          ['header', document.getElementById('header')!],
        ]);
        let calls = 0;
        return window.FH.forcePseudoState(document.getElementById('header')!, 'hover', {
          registry: {
            getAllElements: () => Array.from(registered, ([id, element]) => ({ id, element })),
            rescan: () => {
              calls += 1;
              // A discovery that admits hidden elements: it registers both on the post-settle call.
              if (calls === 2) {
                registered.set('own', document.getElementById('own')!);
                registered.set('stuckKid', document.getElementById('stuckKid')!);
              }
              return { rescanners: 1 };
            },
          },
        });
      });
      expect(r.revealed.map((x: { id: string }) => x.id)).toEqual(['own']);
      expect(r.revealed[0]).toMatchObject({ appeared: true });
      expect(r.revealed[0].changes).toEqual(
        expect.arrayContaining([
          { property: 'opacity', before: null, after: '1' },
          { property: 'effective-opacity', before: null, after: '1' },
        ])
      );
      const rel = await page.evaluate(() => window.FH.releaseForcedPseudoState());
      expect(rel).toMatchObject({ restore: 'verified', drift: [] });
      expect(rel.checked).toEqual(
        expect.arrayContaining([{ id: 'own', appeared: true, verdict: 'pass' }])
      );
      await page.close();
    }, 30_000);
  }
);
