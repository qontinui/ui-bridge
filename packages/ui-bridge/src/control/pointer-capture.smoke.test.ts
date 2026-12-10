// @vitest-environment node
/**
 * Real-Chromium proof that a pointer capture a page handler takes on the
 * SDK's dispatched press does not outlive the action (plan
 * 2026-12-07-ui-bridge-633-follow-ups-pointer-capture-release-and-server-clicks,
 * Phase 2).
 *
 * Every pointer event the SDK builds carries pointerId 1 (`MOUSE_POINTER_ID`,
 * `pointer-input.ts`), so a `pointerdown` handler's
 * `setPointerCapture(e.pointerId)` is accepted. On trusted input the browser
 * releases that capture implicitly after `pointerup`; a dispatched, untrusted
 * `pointerup` gets no implicit release. jsdom has no pointer capture at all,
 * so only a real browser can show whether one is left behind.
 *
 * The page is three nested divs (`#outer` > `#mid` > `#target`) and a
 * separate `#elsewhere`. One variant per case: `target` captures on
 * `e.target` in a `pointerdown` listener on the target; `ancestor` captures on
 * `e.currentTarget` in a listener on `#outer`, two levels up (R3F's listener
 * sits on the Canvas wrapper the same distance above the canvas);
 * `self-release` captures on the target and releases in its own `pointerup`
 * listener. After the action the case reads which of the three hold pointer 1
 * (`hasPointerCapture(1)`), right away and after two animation frames, and
 * then moves the TRUSTED mouse onto `#elsewhere` and records which element the
 * `pointermove` reached: a leaked capture retargets it to the holder.
 *
 * Every case runs through the bridge's own two doors,
 * `DefaultActionExecutor.executeAction` and the relay's
 * `executeCommand('executeElementAction')`, and through trusted `page.mouse`
 * input on a fresh page. Trusted input is held to literals (no holder, the
 * probe move lands on `#elsewhere`, one `gotpointercapture` and one
 * `lostpointercapture` per press), so an empty page cannot pass by agreeing
 * with an empty oracle [policy: testing/a-test-must-be-able-to-fail].
 *
 * MEASURED 2026-12-07 with Playwright 1.65.0 (chromium-headless-shell
 * revision 1254) on main 97e61629, BEFORE any SDK-side release existed: NO
 * door leaks a capture. On every case below, through both doors and in both
 * variants, `hasPointerCapture(1)` read false on all three elements right
 * after the action and two frames later, the trusted probe move landed on
 * `#elsewhere`, and the page recorded no `gotpointercapture` and no
 * `lostpointercapture` at all. Inside the handler, straight after its
 * `setPointerCapture(1)`, `hasPointerCapture(1)` already reads false
 * (`held-in-handler=false` in the log, where trusted input reads true):
 * Chromium accepts the call (no throw) but takes no capture for a dispatched
 * press while the real mouse has no button down. So the follow-up's premise (the plan's A1) is falsified for
 * Chromium and no release was added; these cases stay as the regression guard
 * that fails the day a browser starts honouring that capture. Firefox and
 * WebKit are unmeasured.
 *
 * Trusted event order measured on the same run (both variants):
 *   click:       pointerdown mousedown gotpointercapture pointerup mouseup
 *                lostpointercapture click
 *   clickCount 2 / dblclick: that, twice, then dblclick
 *   drag:        pointerdown mousedown gotpointercapture pointerup mouseup
 *                lostpointercapture click (the moves are not logged)
 *   rightClick:  pointerdown mousedown contextmenu gotpointercapture pointerup
 *                mouseup lostpointercapture auxclick
 *   middleClick: pointerdown mousedown gotpointercapture pointerup mouseup
 *                lostpointercapture auxclick
 * The capture is granted before the next pointer event and released after
 * `mouseup`, before `click` / `auxclick`. A handler that releases its own
 * capture in `pointerup` gets exactly one `lostpointercapture` there.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');

const CASE_TIMEOUT = 60_000;

type Variant = 'target' | 'ancestor' | 'self-release';
type Door = 'executor' | 'relay';

interface ActionRequest {
  action: string;
  params?: Record<string, unknown>;
}

interface BridgeResponse {
  success: boolean;
  error?: unknown;
}

interface Point {
  x: number;
  y: number;
}

interface Geometry {
  target: Point;
  drop: Point;
  elsewhere: Point;
}

/** What the bundle exposes on `window.PC`. */
interface PointerCapturePage {
  mount(variant: Variant): Geometry;
  drive(door: Door, request: ActionRequest): Promise<BridgeResponse>;
  holders(): string[];
  startProbe(): void;
  snapshot(): { log: string[]; probe: string[]; errors: string[] };
}

declare global {
  interface Window {
    PC: PointerCapturePage;
  }
}

const PAGE_SOURCE = `
  import { getGlobalRegistry } from './core/registry';
  import { DefaultActionExecutor } from './control/action-executor';
  import { executeCommand } from './react/commandHandlers';
  import { bridgeAccessOver } from './injected/bridge-access';

  const TYPES = [
    'pointerdown', 'mousedown', 'gotpointercapture', 'pointerup', 'lostpointercapture',
    'mouseup', 'click', 'dblclick', 'contextmenu', 'auxclick',
  ];
  const IDS = ['outer', 'mid', 'target'];
  const log = [];
  const probe = [];
  const errors = [];
  let probing = false;
  window.addEventListener('error', (e) => errors.push('error: ' + String(e.message)));
  window.addEventListener('unhandledrejection', (e) =>
    errors.push('unhandledrejection: ' + String((e.reason && e.reason.message) || e.reason))
  );

  export function mount(variant) {
    document.body.innerHTML =
      '<div id="outer"><div id="mid"><div id="target">target</div></div></div>' +
      '<div id="drop">drop</div><div id="elsewhere">elsewhere</div>';
    const el = (id) => document.getElementById(id);
    for (const type of TYPES) {
      window.addEventListener(
        type,
        (e) => {
          if (probing) return;
          log.push(type.endsWith('capture') ? type + '@' + e.target.id : type);
        },
        true
      );
    }
    window.addEventListener('pointermove', (e) => { if (probing) probe.push(e.target.id); }, true);
    const capture = (node) => {
      try {
        node.setPointerCapture(1);
        log.push('held-in-handler=' + node.hasPointerCapture(1));
      } catch (err) {
        errors.push('setPointerCapture threw: ' + err.name);
      }
    };
    if (variant === 'ancestor') {
      el('outer').addEventListener('pointerdown', (e) => capture(e.currentTarget));
    } else {
      el('target').addEventListener('pointerdown', (e) => capture(e.target));
    }
    if (variant === 'self-release') {
      el('target').addEventListener('pointerup', (e) => {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch (err) {
          errors.push('releasePointerCapture threw: ' + err.name);
        }
      });
    }
    getGlobalRegistry().registerElement('target', el('target'), { type: 'button', label: 'target' });
    const centre = (id) => {
      const r = el(id).getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    };
    return { target: centre('target'), drop: centre('drop'), elsewhere: centre('elsewhere') };
  }

  export async function drive(door, request) {
    const registry = getGlobalRegistry();
    const response =
      door === 'executor'
        ? await new DefaultActionExecutor(registry).executeAction('target', request)
        : await executeCommand('executeElementAction', { id: 'target', request }, bridgeAccessOver(registry));
    return { success: !!response && response.success === true, error: response && response.error };
  }

  export function holders() {
    return IDS.filter((id) => document.getElementById(id).hasPointerCapture(1));
  }

  export function startProbe() {
    probing = true;
  }

  export function snapshot() {
    return { log: log.slice(), probe: probe.slice(), errors: errors.slice() };
  }
`;

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; padding: 0; }
  #outer { position: absolute; left: 40px; top: 40px; width: 400px; height: 300px; background: #ddd; }
  #mid { position: absolute; left: 50px; top: 50px; width: 300px; height: 200px; background: #bbb; }
  #target { position: absolute; left: 50px; top: 50px; width: 200px; height: 100px; background: #999; cursor: grab; }
  #drop { position: absolute; left: 500px; top: 40px; width: 150px; height: 150px; background: #9c9; }
  #elsewhere { position: absolute; left: 500px; top: 300px; width: 150px; height: 150px; background: #c99; }
</style></head><body><script src="/pointer-capture.js"></script></body></html>`;

let server: Server;
let origin: string;
let browser: Browser;
let bundle: string;

interface Run {
  response?: BridgeResponse;
  /** The holders of pointer 1 right after the action returned. */
  heldAfter: string[];
  /** ...and two animation frames later. */
  heldLater: string[];
  /** Where a trusted pointermove onto #elsewhere was delivered. */
  probe: string[];
  log: string[];
  errors: string[];
}

type Driver = (page: Page, g: Geometry) => Promise<BridgeResponse | void>;

const nextFrames = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );

async function runPage(variant: Variant, driver: Driver): Promise<Run> {
  const context = await browser.newContext({
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: 1,
  });
  try {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
    await page.goto(`${origin}/page`);
    const g = await page.evaluate((v) => window.PC.mount(v), variant);
    const response = (await driver(page, g)) ?? undefined;
    const heldAfter = await page.evaluate(() => window.PC.holders());
    await nextFrames(page);
    const heldLater = await page.evaluate(() => window.PC.holders());
    await page.evaluate(() => window.PC.startProbe());
    await page.mouse.move(g.elsewhere.x, g.elsewhere.y);
    await nextFrames(page);
    const snap = await page.evaluate(() => window.PC.snapshot());
    return {
      response,
      heldAfter,
      heldLater,
      probe: snap.probe,
      log: snap.log,
      errors: [...snap.errors, ...pageErrors],
    };
  } finally {
    await context.close();
  }
}

const bridge =
  (door: Door, requestFor: (g: Geometry) => ActionRequest): Driver =>
  (page, g) =>
    page.evaluate((args) => window.PC.drive(args.door, args.request), {
      door,
      request: requestFor(g),
    });

interface Case {
  name: string;
  /** How many presses the action makes: one capture granted and released per press. */
  presses: number;
  request: (g: Geometry) => ActionRequest;
  trusted: Driver;
}

const CASES: Case[] = [
  {
    name: 'click',
    presses: 1,
    request: () => ({ action: 'click' }),
    trusted: async (page, g) => page.mouse.click(g.target.x, g.target.y),
  },
  {
    name: 'drag',
    presses: 1,
    request: (g) => ({
      action: 'drag',
      params: { targetPosition: g.drop, holdDelay: 0, releaseDelay: 0, html5: false },
    }),
    trusted: async (page, g) => {
      await page.mouse.move(g.target.x, g.target.y);
      await page.mouse.down();
      await page.mouse.move(g.drop.x, g.drop.y, { steps: 10 });
      await page.mouse.up();
    },
  },
  {
    name: 'click clickCount 2 holdDuration 50',
    presses: 2,
    request: () => ({ action: 'click', params: { clickCount: 2, holdDuration: 50 } }),
    trusted: async (page, g) =>
      page.mouse.click(g.target.x, g.target.y, { clickCount: 2, delay: 50 }),
  },
  {
    name: 'doubleClick',
    presses: 2,
    request: () => ({ action: 'doubleClick' }),
    trusted: async (page, g) => page.mouse.dblclick(g.target.x, g.target.y),
  },
  {
    name: 'rightClick',
    presses: 1,
    request: () => ({ action: 'rightClick' }),
    trusted: async (page, g) => page.mouse.click(g.target.x, g.target.y, { button: 'right' }),
  },
  {
    name: 'middleClick',
    presses: 1,
    request: () => ({ action: 'middleClick' }),
    trusted: async (page, g) => page.mouse.click(g.target.x, g.target.y, { button: 'middle' }),
  },
];

const count = (log: string[], prefix: string): number =>
  log.filter((entry) => entry.startsWith(prefix)).length;

/** What a run says about capture, the part every door must share with trusted input. */
const captureState = (run: Run) => ({
  heldAfter: run.heldAfter,
  heldLater: run.heldLater,
  probe: run.probe,
  errors: run.errors,
});

function describeRun(name: string, run: Run): string {
  return `${name}: held ${JSON.stringify(run.heldAfter)} -> ${JSON.stringify(run.heldLater)} | probe ${JSON.stringify(run.probe)} | log ${run.log.join(' ')} | errors ${JSON.stringify(run.errors)} | response ${JSON.stringify(run.response ?? null)}`;
}

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: { contents: PAGE_SOURCE, resolveDir: SRC, loader: 'ts' },
    bundle: true,
    format: 'iife',
    globalName: 'PC',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  bundle = out.outputFiles[0].text;
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const file =
      path === '/page'
        ? { type: 'text/html; charset=utf-8', body: PAGE_HTML }
        : path === '/pointer-capture.js'
          ? { type: 'text/javascript; charset=utf-8', body: bundle }
          : null;
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' });
    res.end(file.body);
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

describe.skipIf(!PLAYWRIGHT_AVAILABLE)(
  'a pointer capture taken on the SDK press does not outlive the action (real Chromium)',
  () => {
    const VARIANTS: Variant[] = ['target', 'ancestor'];
    for (const variant of VARIANTS) {
      for (const c of CASES) {
        it(
          `${c.name}, capture on the ${variant === 'target' ? 'target' : 'ancestor listener'}: no element holds pointer 1 afterwards, as on trusted input`,
          async () => {
            const trustedRun = await runPage(variant, c.trusted);
            const executor = await runPage(variant, bridge('executor', c.request));
            const relay = await runPage(variant, bridge('relay', c.request));
            const all = [
              describeRun('trusted', trustedRun),
              describeRun('executor', executor),
              describeRun('relay', relay),
            ].join('\n');
            console.info(`[pointer-capture smoke] ${c.name} / ${variant}\n${all}`);
            const holder = variant === 'target' ? 'target' : 'outer';
            // The oracle, against literals.
            expect(captureState(trustedRun), all).toEqual({
              heldAfter: [],
              heldLater: [],
              probe: ['elsewhere'],
              errors: [],
            });
            expect(
              {
                got: count(trustedRun.log, `gotpointercapture@${holder}`),
                lost: count(trustedRun.log, `lostpointercapture@${holder}`),
              },
              all
            ).toEqual({ got: c.presses, lost: c.presses });
            // Each door leaves what trusted input leaves.
            expect({ executor: captureState(executor), relay: captureState(relay) }, all).toEqual({
              executor: captureState(trustedRun),
              relay: captureState(trustedRun),
            });
            expect(
              { executor: executor.response?.success, relay: relay.response?.success },
              all
            ).toEqual({ executor: true, relay: true });
          },
          CASE_TIMEOUT
        );
      }
    }

    it(
      'a handler that releases its own capture in pointerup: nothing throws, trusted input gets one lostpointercapture and no door gets two, nothing is left held',
      async () => {
        const c = CASES[0];
        const trustedRun = await runPage('self-release', c.trusted);
        const executor = await runPage('self-release', bridge('executor', c.request));
        const relay = await runPage('self-release', bridge('relay', c.request));
        const all = [
          describeRun('trusted', trustedRun),
          describeRun('executor', executor),
          describeRun('relay', relay),
        ].join('\n');
        console.info(`[pointer-capture smoke] self-release\n${all}`);
        const lost = (run: Run) => count(run.log, 'lostpointercapture@');
        expect(captureState(trustedRun), all).toEqual({
          heldAfter: [],
          heldLater: [],
          probe: ['elsewhere'],
          errors: [],
        });
        expect(lost(trustedRun), all).toBe(1);
        // Never a second lostpointercapture for one press.
        expect({ executor: lost(executor) <= 1, relay: lost(relay) <= 1 }, all).toEqual({
          executor: true,
          relay: true,
        });
        expect({ executor: captureState(executor), relay: captureState(relay) }, all).toEqual({
          executor: captureState(trustedRun),
          relay: captureState(trustedRun),
        });
      },
      CASE_TIMEOUT
    );
  }
);
