// @vitest-environment node
/**
 * Real-Chromium proof that the bridge's own click fires a React Three Fiber
 * canvas handler at the point it was aimed at (plan
 * 2026-12-06-ui-bridge-positioned-click-never-reaches-a-canvas-handler,
 * Phase 2).
 *
 * jsdom has no layout, no WebGL and no pointer capture, so the unit tests of
 * the shared primary-click sequence (`pointer-input.ts`) show where the events
 * go, never which handler a canvas library runs for them. R3F casts its ray
 * from the event's `offsetX` / `offsetY`; only a real browser computes those.
 *
 * The page ports the experiment's scene and driver (qontinui-dev-notes
 * `spikes/archipolis/game-bridge-research/r3f-click-experiment/scene.jsx` and
 * `run.cjs`): an 800x600 R3F canvas at viewport (40, 30); the camera at z 6
 * with a 50 degree fov; boxA at (-1.5, 0.5, 0), or at the origin for the
 * centre case; boxB at (1.6, -0.8, 0); optionally a 200x200 ground plane at
 * z -2, a pointerdown handler on boxA that calls `setPointerCapture`, or
 * three r187 `OrbitControls`; and a React 19 DOM button beside the canvas.
 * The scene, React, three, R3F and the bridge's modules are bundled from source
 * with esbuild, as in `forced-hover.smoke.test.ts`.
 *
 * Every case is driven through the bridge's OWN two doors,
 * `DefaultActionExecutor.executeAction` and the relay's
 * `executeCommand('executeElementAction')`, and compared with trusted
 * `page.mouse` input on a fresh page of the same scene. Playwright is only the
 * browser and that trusted-input oracle
 * [policy: testing/the-ui-bridge-is-the-instrument]. A case compares the mesh
 * a handler reached, its world point and the absence of page errors. It never
 * compares the full event list or `onPointerOver`: the headless shell records
 * `onPointerOver` for trusted input and full Chromium builds do not. The
 * trusted side is also held to the experiment's measured literals, so an empty
 * scene cannot pass by agreeing with an empty oracle.
 *
 * The aimed point is boxA's projected centre rounded to a whole CSS pixel,
 * (279, 276): Chromium carries a fractional point on pointer events but a
 * whole one on `click`, so a whole pixel puts every event at the same place.
 *
 * The OrbitControls case (E6) has no committed baseline, so its trusted-input
 * baseline is recorded here, and the case prints the one it measures on every
 * run. Measured 2026-12-06 with Playwright 1.65.0 (chromium-headless-shell
 * revision 1254, Chrome 158.0.8127.18): a trusted click at the aimed pixel on a
 * canvas carrying three r187 OrbitControls records, in order,
 * onPointerMove(boxA), OrbitControls 'start', onPointerDown(boxA),
 * onPointerUp(boxA), OrbitControls 'end' and onClick(boxA), every R3F one at
 * (-1.376, 0.462, 0.5); it leaves the camera at (0, 0, 6) and raises no page
 * error. OrbitControls runs first because it listens on the canvas itself and
 * R3F on the Canvas component's outer div, two levels up. The case asserts the
 * onClick, the start/end pair, the camera and the absence of errors, on both
 * doors and on trusted input.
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

/** A per-test ceiling: each case loads two or three fresh pages of a WebGL scene. */
const CASE_TIMEOUT = 90_000;

/**
 * The tolerance, in world units on each axis, between a handler's world point
 * and the point it is compared with. It is about 2 CSS px at the depths in this
 * scene: one pixel is 0.0086 units on boxA's front face (z 0.5) and 0.0124 on
 * the ground (z -2). The canvas-corner point that a lost click used to reach is
 * more than 3 units from the aimed one.
 */
const TOLERANCE = 0.02;

type Vec3 = [number, number, number];

// World points and camera positions the experiment recorded
// (results/run6-final.json, HeadlessChrome 159.0.8154.6), each re-measured by
// the trusted-input side of the case that uses it.
/** onClick(boxA) for a trusted click at the aimed pixel (C_trusted_click, C_trusted_ground). */
const BOX_A_AT_AIM: Vec3 = [-1.376, 0.462, 0.5];
/** onClick(ground) for that click, behind boxA (C_trusted_ground). */
const GROUND_AT_AIM: Vec3 = [-2.002, 0.671, -2];
/** The centre of boxA's front face when boxA sits at the origin (A_relay_real_centre). */
const BOX_A_AT_CENTRE: Vec3 = [0, 0, 0.5];
/** Where the executor's click reached the ground before the fix: the canvas's top-left corner (A_exec_real_ground). */
const GROUND_AT_CORNER: Vec3 = [-4.974, 3.73, -2];
const CAMERA_AT_REST: Vec3 = [0, 0, 6];
/** The camera after the experiment's drag, trusted (E5_drag_trusted) and executor (E1_drag_exec_real_pid1) alike. */
const CAMERA_AFTER_DRAG: Vec3 = [-4.5, 3, -2.5981];

interface Point {
  x: number;
  y: number;
}

interface PickedPoint extends Point {
  /** The meshes a ray through this point hits, nearest first, each once. */
  pick: string[];
}

interface Geometry {
  rect: { left: number; top: number; width: number; height: number };
  size: { width: number; height: number };
  boxA: PickedPoint;
  centre: PickedPoint;
  empty: PickedPoint;
  domButton: Point;
}

/** One handler call, as the page recorded it. */
interface HandlerRecord {
  h: string;
  mesh?: string;
  point?: Vec3;
  pointerId?: number;
  offset?: [number, number];
  result?: string;
  error?: string;
}

interface SceneOptions {
  /** boxA at the world origin, under the canvas centre. */
  center?: boolean;
  /** A 200x200 ground plane behind everything, as a district terrain is. */
  ground?: boolean;
  /** boxA's onPointerDown calls `e.target.setPointerCapture(e.pointerId)`. */
  capture?: boolean;
  /** three r187 OrbitControls on the canvas. */
  orbit?: boolean;
}

type Door = 'executor' | 'relay';

interface ActionRequest {
  action: string;
  params?: Record<string, unknown>;
}

interface BridgeResponse {
  success: boolean;
  error?: unknown;
}

/** What the bundle exposes on `window.CC`. */
interface CanvasClickPage {
  mountScene(options: SceneOptions): void;
  isReady(): boolean;
  geometry(): Geometry;
  drive(door: Door, id: string, request: ActionRequest): Promise<BridgeResponse>;
  clearRecords(): void;
  snapshot(): { records: HandlerRecord[]; errors: string[]; camera: Vec3 };
}

declare global {
  interface Window {
    CC: CanvasClickPage;
  }
}

/**
 * The page bundle: the experiment's scene (`scene.jsx`) with an onPointerMove
 * recorder added for the hover case, plus the bridge's two doors. Every handler
 * call is recorded with its mesh and world point; `window` errors and
 * unhandled rejections are recorded beside them.
 */
const PAGE_SOURCE = `
  import * as THREE from 'three';
  import { useEffect, useRef } from 'react';
  import { flushSync } from 'react-dom';
  import { createRoot } from 'react-dom/client';
  import { Canvas, useFrame, useThree } from '@react-three/fiber';
  import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
  import { getGlobalRegistry } from './core/registry';
  import { DefaultActionExecutor } from './control/action-executor';
  import { executeCommand } from './react/commandHandlers';
  import { bridgeAccessOver } from './injected/bridge-access';

  const records = [];
  const errors = [];
  window.addEventListener('error', (e) => errors.push('error: ' + String(e.message)));
  window.addEventListener('unhandledrejection', (e) =>
    errors.push('unhandledrejection: ' + String((e.reason && e.reason.message) || e.reason))
  );

  const meshes = {};
  let three = null;
  let frames = 0;

  const round3 = (n) => Math.round(n * 1000) / 1000;

  function record(h, mesh, event) {
    const entry = { h };
    if (mesh) entry.mesh = mesh;
    if (event && event.point) entry.point = event.point.toArray().map(round3);
    const native = event && (event.nativeEvent || event);
    if (native && typeof native.pointerId === 'number') entry.pointerId = native.pointerId;
    if (native && typeof native.offsetX === 'number') entry.offset = [native.offsetX, native.offsetY];
    records.push(entry);
  }

  function Box({ name, position, color, size, plane, capture }) {
    const ref = useRef(null);
    useEffect(() => {
      meshes[name] = ref.current;
    }, [name]);
    const onPointerDown = (e) => {
      record('onPointerDown', name, e);
      if (!capture) return;
      // R3F's documented drag pattern.
      try {
        e.target.setPointerCapture(e.pointerId);
        records.push({ h: 'capture', mesh: name, pointerId: e.pointerId, result: 'ok' });
      } catch (err) {
        records.push({
          h: 'capture', mesh: name, pointerId: e.pointerId, result: 'threw',
          error: err.name + ': ' + err.message,
        });
      }
    };
    return (
      <mesh
        ref={ref}
        name={name}
        position={position}
        onClick={(e) => record('onClick', name, e)}
        onDoubleClick={(e) => record('onDoubleClick', name, e)}
        onPointerDown={onPointerDown}
        onPointerUp={(e) => record('onPointerUp', name, e)}
        onPointerMove={(e) => record('onPointerMove', name, e)}
      >
        {plane ? <planeGeometry args={size} /> : <boxGeometry args={[1, 1, 1]} />}
        <meshBasicMaterial color={color} />
      </mesh>
    );
  }

  function Expose({ orbit }) {
    const { camera, gl, scene, get } = useThree();
    useFrame(() => {
      frames += 1;
    });
    useEffect(() => {
      three = { camera, gl, scene, get };
      getGlobalRegistry().registerElement('scene-canvas', gl.domElement, { label: 'scene canvas' });
      let controls = null;
      if (orbit) {
        controls = new OrbitControls(camera, gl.domElement);
        controls.addEventListener('start', () => records.push({ h: 'orbit:start' }));
        controls.addEventListener('end', () => records.push({ h: 'orbit:end' }));
      }
      return () => {
        if (controls) controls.dispose();
      };
    }, [camera, gl, scene, get, orbit]);
    return null;
  }

  export function mountScene(options) {
    createRoot(document.getElementById('root')).render(
      <Canvas
        camera={{ position: [0, 0, 6], fov: 50 }}
        gl={{ antialias: false }}
        onPointerMissed={(e) => record('onPointerMissed', undefined, e)}
      >
        <color attach="background" args={['#202020']} />
        <Box
          name="boxA"
          position={options.center ? [0, 0, 0] : [-1.5, 0.5, 0]}
          color="orange"
          capture={!!options.capture}
        />
        <Box name="boxB" position={[1.6, -0.8, 0]} color="hotpink" />
        {options.ground ? (
          <Box name="ground" plane position={[0, 0, -2]} size={[200, 200]} color="#2e4d2e" />
        ) : null}
        <Expose orbit={!!options.orbit} />
      </Canvas>
    );
    // A plain React 19 DOM control outside the canvas: the F controls.
    const domRoot = createRoot(document.getElementById('dom'));
    flushSync(() => {
      domRoot.render(
        <button id="dom-btn" type="button" onClick={(e) => record('domButton:onClick', undefined, e)}>
          DOM button
        </button>
      );
    });
    getGlobalRegistry().registerElement('dom-btn', document.getElementById('dom-btn'), {
      type: 'button',
      label: 'DOM button',
    });
  }

  export function isReady() {
    if (!three || frames < 5 || !meshes.boxA || !meshes.boxB) return false;
    const size = three.get().size;
    return size.width > 0 && size.height > 0;
  }

  export function geometry() {
    const { camera, gl, scene, get } = three;
    const rect = gl.domElement.getBoundingClientRect();
    const pick = (p) => {
      const ndc = new THREE.Vector2(
        ((p.x - rect.left) / rect.width) * 2 - 1,
        -((p.y - rect.top) / rect.height) * 2 + 1
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(ndc, camera);
      // Once per object, as R3F counts them: a ray through the exact centre of
      // a box face crosses the diagonal its two triangles share, and three
      // reports both.
      const names = raycaster.intersectObjects(scene.children, true).map((hit) => hit.object.name);
      return Array.from(new Set(names));
    };
    const at = (p) => ({ x: p.x, y: p.y, pick: pick(p) });
    const projected = (mesh) => {
      const v = mesh.getWorldPosition(new THREE.Vector3()).project(camera);
      return {
        x: Math.round(rect.left + ((v.x + 1) / 2) * rect.width),
        y: Math.round(rect.top + ((1 - v.y) / 2) * rect.height),
      };
    };
    const button = document.getElementById('dom-btn').getBoundingClientRect();
    const size = get().size;
    return {
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      size: { width: size.width, height: size.height },
      boxA: at(projected(meshes.boxA)),
      centre: at({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }),
      empty: at({ x: rect.left + 60, y: rect.top + rect.height - 60 }),
      domButton: {
        x: Math.round(button.left + button.width / 2),
        y: Math.round(button.top + button.height / 2),
      },
    };
  }

  /** One action through one of the bridge's own doors, on the page's global registry. */
  export async function drive(door, id, request) {
    const registry = getGlobalRegistry();
    const response =
      door === 'executor'
        ? await new DefaultActionExecutor(registry).executeAction(id, request)
        : await executeCommand('executeElementAction', { id, request }, bridgeAccessOver(registry));
    return { success: !!response && response.success === true, error: response && response.error };
  }

  export function clearRecords() {
    records.length = 0;
  }

  export function snapshot() {
    return {
      records: records.slice(),
      errors: errors.slice(),
      camera: three.camera.position.toArray().map((n) => Math.round(n * 10000) / 10000),
    };
  }
`;

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; padding: 0; background: #111; }
  #root { position: absolute; left: 40px; top: 30px; width: 800px; height: 600px; }
  #dom { position: absolute; left: 860px; top: 30px; }
</style></head><body><div id="root"></div><div id="dom"></div><script src="/canvas-click.js"></script></body></html>`;

let server: Server;
let origin: string;
let browser: Browser;
let bundle: string;

interface Run {
  geometry: Geometry;
  response?: BridgeResponse;
  records: HandlerRecord[];
  /** In-page `error` / `unhandledrejection` events and Playwright's `pageerror`s. */
  errors: string[];
  camera: Vec3;
}

type Driver = (page: Page, geometry: Geometry) => Promise<BridgeResponse | void>;

const nextFrames = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );

/** The scene's layout, checked on every page so a failing case cannot be blamed on the fixture. */
function expectFixture(g: Geometry, scene: SceneOptions): void {
  expect(g.rect).toEqual({ left: 40, top: 30, width: 800, height: 600 });
  expect(g.size).toEqual({ width: 800, height: 600 });
  if (scene.center) {
    expect(g.centre.pick).toEqual(['boxA']);
    return;
  }
  expect({ x: g.boxA.x, y: g.boxA.y }).toEqual({ x: 279, y: 276 });
  expect(g.boxA.pick).toEqual(scene.ground ? ['boxA', 'ground'] : ['boxA']);
  expect(g.empty.pick).toEqual(scene.ground ? ['ground'] : []);
}

/** Open a fresh page of `scene`, run `driver` on it, and read back what the scene recorded. */
async function runScene(scene: SceneOptions, driver: Driver): Promise<Run> {
  const context = await browser.newContext({
    viewport: { width: 1000, height: 700 },
    deviceScaleFactor: 1,
  });
  try {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
    await page.goto(`${origin}/scene`);
    await page.evaluate((options) => window.CC.mountScene(options), scene);
    await page.waitForFunction(() => window.CC.isReady(), null, { timeout: 30_000 });
    await nextFrames(page);
    const geometry = await page.evaluate(() => window.CC.geometry());
    expectFixture(geometry, scene);
    await page.evaluate(() => window.CC.clearRecords());
    const response = (await driver(page, geometry)) ?? undefined;
    await nextFrames(page);
    const snap = await page.evaluate(() => window.CC.snapshot());
    return {
      geometry,
      response,
      records: snap.records,
      errors: [...snap.errors, ...pageErrors],
      camera: snap.camera,
    };
  } finally {
    await context.close();
  }
}

/** `point` as `params.position`: CSS px from the canvas's border-box top-left. */
const positionOf = (g: Geometry, point: Point): Point => ({
  x: point.x - g.rect.left,
  y: point.y - g.rect.top,
});

type Aim = (g: Geometry) => Point;
const atBoxA: Aim = (g) => g.boxA;
const atCentre: Aim = (g) => g.centre;
const atEmpty: Aim = (g) => g.empty;

/** `action` at `aim` (no `params` at all when `aim` and `extra` are absent: an unpositioned action). */
const request =
  (action: string, aim?: Aim, extra?: Record<string, unknown>) =>
  (g: Geometry): ActionRequest => {
    const params = { ...(aim ? { position: positionOf(g, aim(g)) } : {}), ...extra };
    return Object.keys(params).length > 0 ? { action, params } : { action };
  };

/** One action through one of the bridge's doors. */
const bridge =
  (door: Door, requestFor: (g: Geometry) => ActionRequest, id = 'scene-canvas'): Driver =>
  (page, g) =>
    page.evaluate((args) => window.CC.drive(args.door, args.id, args.request), {
      door,
      id,
      request: requestFor(g),
    });

/** Trusted input, through CDP. */
const trusted = {
  click:
    (aim: Aim): Driver =>
    async (page, g) => {
      const p = aim(g);
      await page.mouse.click(p.x, p.y);
    },
  dblclick:
    (aim: Aim): Driver =>
    async (page, g) => {
      const p = aim(g);
      await page.mouse.dblclick(p.x, p.y);
    },
  move:
    (aim: Aim): Driver =>
    async (page, g) => {
      const p = aim(g);
      await page.mouse.move(p.x, p.y);
    },
};

/** What a case compares of one handler call: the handler, its mesh and its world point. */
interface Hit {
  h: string;
  mesh?: string;
  point?: Vec3;
}

const hit = (h: string, mesh?: string, point?: Vec3): Hit => ({ h, mesh, point });

/** The calls of `handlers`, in order. */
const hitsOf = (run: Run, handlers: string[]): Hit[] =>
  run.records
    .filter((r) => handlers.includes(r.h))
    .map(({ h, mesh, point }) => ({ h, mesh, point }));

const near = (a: Vec3 | undefined, b: Vec3 | undefined): boolean =>
  a !== undefined && b !== undefined && a.every((v, i) => Math.abs(v - b[i]) <= TOLERANCE);

/**
 * `actual`, with each hit that agrees with `reference`'s hit at the same index
 * (same handler, same mesh, world point within TOLERANCE) replaced by that
 * reference hit. `expect(asSeen(actual, reference)).toEqual(reference)` then
 * passes exactly when the two agree, and its diff shows only what differs.
 */
function asSeen(actual: Hit[], reference: Hit[]): Hit[] {
  return actual.map((h, i) => {
    const ref = reference[i];
    const agrees =
      ref !== undefined &&
      ref.h === h.h &&
      ref.mesh === h.mesh &&
      (ref.point === undefined ? h.point === undefined : near(h.point, ref.point));
    return agrees ? ref : h;
  });
}

/** Everything a run recorded, one line, for a failure message. */
function describeRun(name: string, run: Run): string {
  const calls = run.records
    .map((r) => {
      const where = r.point ? `@[${r.point.join(', ')}]` : '';
      const extra = r.result ? ` ${r.result} pointerId=${r.pointerId}` : '';
      return `${r.h}${r.mesh ? `(${r.mesh})` : ''}${where}${extra}`;
    })
    .join(' ');
  return `${name}: ${calls || '(nothing)'} | errors ${JSON.stringify(run.errors)} | response ${JSON.stringify(run.response ?? null)} | camera ${JSON.stringify(run.camera)}`;
}

/**
 * Trusted input's calls of `handlers` match `expected`, it raised no page
 * error, and each door's calls match trusted input's, with no page error and a
 * successful response.
 */
function expectDoorsLikeTrusted(
  trustedRun: Run,
  doors: Partial<Record<Door, Run>>,
  handlers: string[],
  expected: Hit[]
): void {
  const all = [
    describeRun('trusted', trustedRun),
    ...Object.entries(doors).map(([door, run]) => describeRun(door, run)),
  ].join('\n');
  // The oracle, against the measured literals.
  expect(asSeen(hitsOf(trustedRun, handlers), expected), all).toEqual(expected);
  expect(trustedRun.errors, all).toEqual([]);

  const reference = hitsOf(trustedRun, handlers);
  const seen: Record<string, Hit[]> = {};
  const want: Record<string, Hit[]> = {};
  const errors: Record<string, string[]> = {};
  const none: Record<string, string[]> = {};
  const responses: Record<string, boolean | undefined> = {};
  const succeeded: Record<string, boolean> = {};
  for (const [door, run] of Object.entries(doors)) {
    seen[door] = asSeen(hitsOf(run, handlers), reference);
    want[door] = reference;
    errors[door] = run.errors;
    none[door] = [];
    responses[door] = run.response?.success;
    succeeded[door] = true;
  }
  expect(seen, all).toEqual(want);
  expect(errors, all).toEqual(none);
  expect(responses, all).toEqual(succeeded);
}

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: { contents: PAGE_SOURCE, resolveDir: SRC, loader: 'tsx' },
    bundle: true,
    format: 'iife',
    globalName: 'CC',
    platform: 'browser',
    target: 'chrome120',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  bundle = out.outputFiles[0].text;
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const file =
      path === '/scene'
        ? { type: 'text/html; charset=utf-8', body: PAGE_HTML }
        : path === '/canvas-click.js'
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
  // The experiment's flags: WebGL on SwiftShader, so a headless box with no GPU
  // (CI) draws the scene the same way as one with a GPU.
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}, 120_000);

describe.skipIf(!PLAYWRIGHT_AVAILABLE)(
  'a click on a React Three Fiber canvas (real Chromium)',
  () => {
    it(
      'a positioned click fires onClick on the aimed mesh at the trusted-input point',
      async () => {
        // Case A: boxA off-centre, clicked at its projected centre through each door.
        const trustedRun = await runScene({}, trusted.click(atBoxA));
        const executor = await runScene({}, bridge('executor', request('click', atBoxA)));
        const relay = await runScene({}, bridge('relay', request('click', atBoxA)));
        expectDoorsLikeTrusted(
          trustedRun,
          { executor, relay },
          ['onClick'],
          [hit('onClick', 'boxA', BOX_A_AT_AIM)]
        );
      },
      CASE_TIMEOUT
    );

    it(
      'A-centre: an unpositioned click fires onClick on the mesh under the canvas centre, as trusted input does',
      async () => {
        const scene = { center: true };
        const trustedRun = await runScene(scene, trusted.click(atCentre));
        const executor = await runScene(scene, bridge('executor', request('click')));
        const relay = await runScene(scene, bridge('relay', request('click')));
        expectDoorsLikeTrusted(
          trustedRun,
          { executor, relay },
          ['onClick'],
          [hit('onClick', 'boxA', BOX_A_AT_CENTRE)]
        );
      },
      CASE_TIMEOUT
    );

    it(
      'A-ground: with a full-canvas ground plane, onClick reaches boxA and then the ground at the aimed point, never the ground at the canvas corner',
      async () => {
        const scene = { ground: true };
        const trustedRun = await runScene(scene, trusted.click(atBoxA));
        const executor = await runScene(scene, bridge('executor', request('click', atBoxA)));
        const relay = await runScene(scene, bridge('relay', request('click', atBoxA)));
        // R3F delivers onClick to every intersected object, nearest first.
        expectDoorsLikeTrusted(
          trustedRun,
          { executor, relay },
          ['onClick'],
          [hit('onClick', 'boxA', BOX_A_AT_AIM), hit('onClick', 'ground', GROUND_AT_AIM)]
        );
        const atCorner = (run: Run): Hit[] =>
          hitsOf(run, ['onClick']).filter((h) => near(h.point, GROUND_AT_CORNER));
        expect({ executor: atCorner(executor), relay: atCorner(relay) }).toEqual({
          executor: [],
          relay: [],
        });
      },
      CASE_TIMEOUT
    );

    it(
      'D1-D3: a background click fires onPointerMissed and no onClick, through the relay (D1), trusted input (D2) and the executor (D3)',
      async () => {
        const d2 = await runScene({}, trusted.click(atEmpty));
        const d1 = await runScene({}, bridge('relay', request('click', atEmpty)));
        const d3 = await runScene({}, bridge('executor', request('click', atEmpty)));
        expectDoorsLikeTrusted(
          d2,
          { relay: d1, executor: d3 },
          ['onClick', 'onPointerMissed'],
          [hit('onPointerMissed')]
        );
      },
      CASE_TIMEOUT
    );

    it(
      'a pointerdown handler calling setPointerCapture(e.pointerId) does not throw on either door, and onClick still reaches boxA',
      async () => {
        const scene = { capture: true };
        const trustedRun = await runScene(scene, trusted.click(atBoxA));
        const executor = await runScene(scene, bridge('executor', request('click', atBoxA)));
        const relay = await runScene(scene, bridge('relay', request('click', atBoxA)));
        expectDoorsLikeTrusted(
          trustedRun,
          { executor, relay },
          ['onClick'],
          [hit('onClick', 'boxA', BOX_A_AT_AIM)]
        );
        const captures = (run: Run) =>
          run.records
            .filter((r) => r.h === 'capture')
            .map(({ result, pointerId, error }) => ({ result, pointerId, error }));
        const ok = [{ result: 'ok', pointerId: 1, error: undefined }];
        expect({
          trusted: captures(trustedRun),
          executor: captures(executor),
          relay: captures(relay),
        }).toEqual({ trusted: ok, executor: ok, relay: ok });
      },
      CASE_TIMEOUT
    );

    it(
      'E6: a click on a canvas carrying three r187 OrbitControls raises no page error, fires onClick and leaves the camera where trusted input does',
      async () => {
        const scene = { orbit: true };
        const trustedRun = await runScene(scene, trusted.click(atBoxA));
        // The baseline this case has no committed copy of, recorded on every run.
        console.info(
          `[canvas-click smoke] E6 trusted-input baseline (Chromium ${browser.version()}): ${describeRun('trusted', trustedRun)}`
        );
        const executor = await runScene(scene, bridge('executor', request('click', atBoxA)));
        const relay = await runScene(scene, bridge('relay', request('click', atBoxA)));
        expectDoorsLikeTrusted(
          trustedRun,
          { executor, relay },
          ['onClick'],
          [hit('onClick', 'boxA', BOX_A_AT_AIM)]
        );
        // OrbitControls saw one whole press and release on every path: its
        // pointerdown handler calls setPointerCapture(e.pointerId) first, so a
        // throw there would have stopped it before 'start'.
        const orbit = (run: Run) =>
          run.records.filter((r) => r.h.startsWith('orbit:')).map((r) => r.h);
        const pressAndRelease = ['orbit:start', 'orbit:end'];
        expect({
          trusted: orbit(trustedRun),
          executor: orbit(executor),
          relay: orbit(relay),
        }).toEqual({ trusted: pressAndRelease, executor: pressAndRelease, relay: pressAndRelease });
        // A click turns nothing.
        expect(near(trustedRun.camera, CAMERA_AT_REST), describeRun('trusted', trustedRun)).toBe(
          true
        );
        expect({
          executor: near(executor.camera, trustedRun.camera),
          relay: near(relay.camera, trustedRun.camera),
        }).toEqual({ executor: true, relay: true });
      },
      CASE_TIMEOUT
    );

    it(
      'G1: a doubleClick fires onClick twice and then onDoubleClick on the aimed mesh, as trusted input does',
      async () => {
        const trustedRun = await runScene({}, trusted.dblclick(atBoxA));
        const executor = await runScene({}, bridge('executor', request('doubleClick', atBoxA)));
        const relay = await runScene({}, bridge('relay', request('doubleClick', atBoxA)));
        expectDoorsLikeTrusted(
          trustedRun,
          { executor, relay },
          ['onClick', 'onDoubleClick'],
          [
            hit('onClick', 'boxA', BOX_A_AT_AIM),
            hit('onClick', 'boxA', BOX_A_AT_AIM),
            hit('onDoubleClick', 'boxA', BOX_A_AT_AIM),
          ]
        );
      },
      CASE_TIMEOUT
    );

    it(
      "G3: a hover reaches R3F's pointer-move handler on the aimed mesh, as trusted input does",
      async () => {
        const trustedRun = await runScene({}, trusted.move(atBoxA));
        const executor = await runScene({}, bridge('executor', request('hover', atBoxA)));
        const relay = await runScene({}, bridge('relay', request('hover', atBoxA)));
        expectDoorsLikeTrusted(
          trustedRun,
          { executor, relay },
          ['onPointerMove'],
          [hit('onPointerMove', 'boxA', BOX_A_AT_AIM)]
        );
      },
      CASE_TIMEOUT
    );

    it(
      'F: a click on a React 19 DOM button fires its onClick exactly once on both doors, as trusted input does',
      async () => {
        const trustedRun = await runScene(
          {},
          trusted.click((g) => g.domButton)
        );
        const executor = await runScene({}, bridge('executor', request('click'), 'dom-btn'));
        const relay = await runScene({}, bridge('relay', request('click'), 'dom-btn'));
        expectDoorsLikeTrusted(
          trustedRun,
          { executor, relay },
          ['domButton:onClick'],
          [hit('domButton:onClick')]
        );
      },
      CASE_TIMEOUT
    );

    // The experiment's E1 sends no stepDelay (the executor's default) and E1c sends 20 ms.
    for (const [name, stepDelay] of [
      ['E1', undefined],
      ['E1c', 20],
    ] as const) {
      it(
        `${name}: an executor drag across an OrbitControls canvas turns the camera where a trusted drag does (${stepDelay === undefined ? 'default stepDelay' : `stepDelay ${stepDelay} ms`})`,
        async () => {
          const scene = { orbit: true };
          const target = (g: Geometry): Point => ({ x: g.centre.x + 200, y: g.centre.y + 50 });
          const trustedRun = await runScene(scene, async (page, g) => {
            await page.mouse.move(g.centre.x, g.centre.y);
            await page.mouse.down();
            const to = target(g);
            await page.mouse.move(to.x, to.y, { steps: 10 });
            await page.mouse.up();
          });
          const executor = await runScene(
            scene,
            bridge('executor', (g) => ({
              action: 'drag',
              params: {
                targetPosition: target(g),
                ...(stepDelay === undefined ? {} : { stepDelay }),
              },
            }))
          );
          const all = [describeRun('trusted', trustedRun), describeRun('executor', executor)].join(
            '\n'
          );
          expect(near(trustedRun.camera, CAMERA_AFTER_DRAG), all).toBe(true);
          expect(trustedRun.errors, all).toEqual([]);
          expect(near(executor.camera, trustedRun.camera), all).toBe(true);
          expect(executor.errors, all).toEqual([]);
          expect(executor.response?.success, all).toBe(true);
        },
        CASE_TIMEOUT
      );
    }
  }
);
