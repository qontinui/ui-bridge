/**
 * The readback's GPU half (`gpu.ts`) and verdict (`readback.ts`) against fake
 * renderers that draw known pixels: one shaped like three.js's
 * `WebGLRenderer`, one like `WebGPURenderer` on its WebGPU backend, and one
 * like `WebGPURenderer` fallen back to WebGL2. Each fake stores what each
 * render drew in the target it drew into, rows in the order its real
 * counterpart reads them back, so a region read from the wrong rows, or hashed
 * in the wrong order, hashes differently from the region drawn. A read copies
 * the target's pixels when it is ISSUED, as three.js r187's reads put their
 * copy on the GPU's command stream before their first await (`gpu.ts`,
 * `renderAblation`), so a read issued after a later render reads that render.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  type Camera,
  type Vector2,
} from 'three';
import { UIBridgeRegistry, createActionExecutor, hashPixelRegion } from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge/server/handlers';
import { SceneRuntime } from '../registry/scene-runtime';
import type {
  SceneEntityEntry,
  SceneHealth,
  SceneProvenance,
  SceneReadback,
  ScreenRect,
} from '../types';
import { readbackDriver } from './gpu';
import { drawnHealth } from './health';
import { readback, readbackAvailable, type ReadbackRequest } from './readback';

/** The drawing buffer, in device pixels. */
const W = 40;
const H = 30;
/** The device pixels per CSS pixel the fakes' drawing buffer is sized at. */
const DPR = 2;
/** The canvas: its top-left corner in viewport CSS pixels, and its CSS size. */
const CANVAS = { left: 10, top: 20, width: W / DPR, height: H / DPR };
/** Where the entity draws, in device pixels from the top-left corner. */
const BOX = { x: 8, y: 6, width: 10, height: 8 };
/** The entity's projected bounds, in viewport CSS pixels. */
const BOUNDS = {
  x: CANVAS.left + BOX.x / DPR,
  y: CANVAS.top + BOX.y / DPR,
  width: BOX.width / DPR,
  height: BOX.height / DPR,
};
const BACKGROUND = [20, 40, 60, 255];
const RED = [200, 10, 10, 255];
const UNMASKED_RENDERER_WEBGL = 0x9246;

/**
 * A W x H image, rows top to bottom: the background, and `box` filled with
 * `color` shaded by row (green rises down the box), so the same rows in
 * another order hash differently.
 */
function image(color: number[] | null, box = BOX): Uint8Array {
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const inside =
        color !== null &&
        x >= box.x &&
        x < box.x + box.width &&
        y >= box.y &&
        y < box.y + box.height;
      const pixel = inside ? [color[0], (color[1] + 20 * y) % 256, color[2], 255] : BACKGROUND;
      out.set(pixel, (y * W + x) * 4);
    }
  }
  return out;
}

/** The rows of `region` of a top-to-bottom image, top to bottom. */
function crop(img: Uint8Array, region: { x: number; y: number; width: number; height: number }) {
  const out = new Uint8Array(region.width * region.height * 4);
  for (let row = 0; row < region.height; row++) {
    const start = ((region.y + row) * W + region.x) * 4;
    out.set(img.subarray(start, start + region.width * 4), row * region.width * 4);
  }
  return out;
}

/** `top` drawn over `under` without clearing: every pixel `top` drew, over what was there. */
function overlay(under: Uint8Array, top: Uint8Array): Uint8Array {
  const out = under.slice();
  for (let i = 0; i < top.length; i += 4) {
    const drawn = BACKGROUND.some((v, c) => top[i + c] !== v);
    if (drawn) out.set(top.subarray(i, i + 4), i);
  }
  return out;
}

async function sha(img: Uint8Array, region = BOX): Promise<string> {
  const data = crop(img, region);
  const { sha256 } = await hashPixelRegion(
    { width: region.width, height: region.height, data, origin: 'top-left' },
    { x: 0, y: 0, width: region.width, height: region.height }
  );
  return sha256;
}

/** What the entity looks like on render `index` (0-based), given its visibility. */
type Painter = (entityVisible: boolean, index: number) => Uint8Array;
const drawsInItsBox: Painter = (visible) => image(visible ? RED : null);

interface RenderRecord {
  target: RenderTarget | null;
  entityVisible: boolean;
  /** `autoClear`, `autoClearColor`, `autoClearDepth`, `autoClearStencil`. */
  clears: [boolean, boolean, boolean, boolean];
}

/** What every fake shares: render-target bookkeeping, the painter and an event log. */
class FakeRenderer {
  // The app's own settings, every one off, so that the readback forcing them
  // on and restoring them both show.
  autoClear = false;
  autoClearColor = false;
  autoClearDepth = false;
  autoClearStencil = false;
  lost = false;
  current: RenderTarget | null = null;
  readonly drawn = new Map<RenderTarget, Uint8Array>();
  readonly renders: RenderRecord[] = [];
  /**
   * What happened, in order: `set <target>`, `render <i>`, `read <i>` (a read
   * of render i's pixels, issued) and `settled <i>` (that read's answer
   * settling: a task later for the asynchronous reads; for the synchronous
   * WebGL read, a microtask queued when it was issued, so it too can only
   * come after the synchronous block).
   */
  readonly log: string[] = [];
  /** Called inside each render, before it draws (the place a GPU can be lost). */
  onRender?: (index: number) => void;
  /** Throw from render `index`. */
  throwOnRender?: number;

  constructor(
    readonly entity: Object3D,
    readonly paint: Painter = drawsInItsBox
  ) {}

  getRenderTarget(): RenderTarget | null {
    return this.current;
  }

  setRenderTarget(target: RenderTarget | null): void {
    this.log.push(`set ${target === null ? 'null' : 'offscreen'}`);
    this.current = target;
  }

  getDrawingBufferSize(target: Vector2): Vector2 {
    return target.set(W, H);
  }

  render(_scene: Object3D, _camera: Camera): void {
    const index = this.renders.length;
    this.renders.push({
      target: this.current,
      entityVisible: this.entity.visible,
      clears: [this.autoClear, this.autoClearColor, this.autoClearDepth, this.autoClearStencil],
    });
    this.log.push(`render ${index}`);
    this.onRender?.(index);
    if (this.throwOnRender === index) throw new Error(`render ${index} failed`);
    if (this.lost || this.current === null) return;
    // Without a colour clear, a render draws over what the target held.
    this.draw(
      this.current,
      this.paint(this.entity.visible, index),
      this.autoClear && this.autoClearColor
    );
  }

  /** Draw `painted` into `target`, over what it held unless the colour is cleared. */
  protected draw(target: RenderTarget, painted: Uint8Array, clearsColor: boolean): void {
    const before = this.drawn.get(target);
    this.drawn.set(target, clearsColor || !before ? painted : overlay(before, painted));
  }

  /** Log a read of the latest render's pixels, issued now; its index. */
  protected issued(): number {
    const index = this.renders.length - 1;
    this.log.push(`read ${index}`);
    return index;
  }

  /**
   * An asynchronous read's answer, settled a task after it was issued, as a
   * GPU read's is. `answer` was copied when the read was issued.
   */
  protected settleLater(index: number, answer: ArrayBufferView | Error): Promise<ArrayBufferView> {
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        this.log.push(`settled ${index}`);
        if (answer instanceof Error) reject(answer);
        else resolve(answer);
      }, 0);
    });
  }

  /** The drawn rows of `region` in GL order: bottom to top, `y` counted from the bottom. */
  protected glRows(target: RenderTarget, x: number, y: number, w: number, h: number) {
    const img = this.drawn.get(target);
    if (!img) return null;
    const out = new Uint8Array(w * h * 4);
    for (let row = 0; row < h; row++) {
      const top = H - 1 - (y + row);
      out.set(img.subarray((top * W + x) * 4, (top * W + x + w) * 4), row * w * 4);
    }
    return out;
  }
}

/**
 * Shaped like three.js's `WebGLRenderer`, naming its GPU `Fake GPU`, and
 * multisampled as r187 draws a target with `samples`: a render draws into the
 * target's multisampled buffer, and ends by resolving (blitting) that buffer
 * into the texture a read reads (`drawn`). A read leaves the current target's
 * resolve framebuffer bound, not its multisampled one
 * (WebGLRenderer.js:3220), so a render after a read, with no
 * `setRenderTarget` between, draws into the texture and then has the
 * multisampled buffer, still holding the render before, resolved over it.
 */
class FakeWebGL extends FakeRenderer {
  readonly isWebGLRenderer = true;
  /** Whether a read writes the buffer (three.js returns without reading on an incomplete framebuffer). */
  writes = true;
  /** The context's `depth` attribute (three.js's default). */
  contextDepth = true;
  /** The context's `stencil` attribute. */
  contextStencil = false;
  /** Each target's multisampled buffer. */
  private readonly multisampled = new Map<RenderTarget, Uint8Array>();
  /** Whether the current target's resolve framebuffer is bound, as a read leaves it. */
  private resolveBound = false;

  override setRenderTarget(target: RenderTarget | null): void {
    super.setRenderTarget(target);
    this.resolveBound = false;
  }

  protected override draw(target: RenderTarget, painted: Uint8Array, clearsColor: boolean): void {
    if (!this.resolveBound) {
      const before = this.multisampled.get(target);
      this.multisampled.set(target, clearsColor || !before ? painted : overlay(before, painted));
    }
    const resolved = this.multisampled.get(target);
    if (resolved) this.drawn.set(target, resolved);
  }

  getContext() {
    return {
      isContextLost: () => this.lost,
      getContextAttributes: () =>
        this.lost ? null : { depth: this.contextDepth, stencil: this.contextStencil },
      getExtension: (name: string) =>
        !this.lost && name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL } : null,
      getParameter: (id: number) =>
        !this.lost && id === UNMASKED_RENDERER_WEBGL ? 'Fake GPU' : null,
    };
  }

  readRenderTargetPixels(
    target: RenderTarget,
    x: number,
    y: number,
    w: number,
    h: number,
    buffer: Uint8Array
  ): void {
    const index = this.issued();
    queueMicrotask(() => this.log.push(`settled ${index}`));
    this.resolveBound = this.current !== null;
    if (this.lost || !this.writes) return;
    const rows = this.glRows(target, x, y, w, h);
    if (rows) buffer.set(rows);
  }
}

/** Shaped like three.js's `WebGPURenderer` on its WebGPU backend. */
class FakeWebGPU extends FakeRenderer {
  readonly isWebGPURenderer = true;
  depth = true;
  stencil = false;
  _isDeviceLost = false;
  loseDevice: (info: { reason: string; message: string }) => void = () => {};
  readonly device = {
    lost: new Promise<{ reason: string; message: string }>((resolve) => {
      this.loseDevice = resolve;
    }),
  };
  readonly backend = { isWebGPUBackend: true, device: this.device };
  /** What a read answers: the region, nothing (zeros), a wrong length, or a rejection. */
  reads: 'region' | 'zeros' | 'short' | 'reject' = 'region';

  // The pixels are copied when the read is issued, as r187's
  // `copyTextureToBuffer` submits its copy before its first await.
  readRenderTargetPixelsAsync(
    target: RenderTarget,
    x: number,
    y: number,
    w: number,
    h: number
  ): Promise<ArrayBufferView> {
    const index = this.issued();
    const img = this.drawn.get(target) ?? new Uint8Array(W * H * 4);
    const answers = {
      region: () => crop(img, { x, y, width: w, height: h }),
      zeros: () => new Uint8Array(w * h * 4),
      short: () => new Uint8Array(w * h * 4 - 4),
      reject: () => new Error('mapAsync: the device is lost'),
    };
    return this.settleLater(index, answers[this.reads]());
  }
}

/** Shaped like three.js's `WebGPURenderer` fallen back to its WebGL2 backend. */
class FakeWebGPUOnWebGL extends FakeRenderer {
  readonly isWebGPURenderer = true;
  depth = true;
  stencil = false;
  readonly backend = { isWebGLBackend: true, gl: { isContextLost: () => this.lost } };

  // Copied when issued, as the WebGL2 backend's pixel-pack `readPixels` is.
  readRenderTargetPixelsAsync(
    target: RenderTarget,
    x: number,
    y: number,
    w: number,
    h: number
  ): Promise<ArrayBufferView> {
    const index = this.issued();
    return this.settleLater(index, this.glRows(target, x, y, w, h) ?? new Uint8Array(w * h * 4));
  }
}

function request(gl: FakeRenderer, overrides: Partial<ReadbackRequest> = {}): ReadbackRequest {
  const entity: SceneEntityEntry = {
    id: 'box',
    elementId: 'scene:test:box',
    kind: 'box',
    label: 'Box',
    transform: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
    projectedBounds: { ...BOUNDS },
    visibility: 'visible',
    domOcclusion: 'not-measured',
    visibilityMethod: 'raycast-grid',
    registration: 'declared',
  };
  const provenance: SceneProvenance = {
    renderer: 'Fake GPU',
    backend: 'webgl2',
    frame: 3,
    camera: {
      type: 'PerspectiveCamera',
      position: [0, 0, 5],
      quaternion: [0, 0, 0, 1],
      near: 0.1,
      far: 100,
      zoom: 1,
      fov: 50,
    },
    worldTick: null,
    sunPosition: null,
    worldClockReason: 'no-world-clock',
    token: '0000000000000000',
    kernelHash: null,
    kernelHashReason: 'no-kernel-hash',
    frozen: false,
    sceneTime: 0,
    capturedAt: 0,
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  return {
    entityId: 'box',
    entity,
    object: gl.entity,
    host,
    provenance,
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    gl,
    canvas: { ...CANVAS },
    ...overrides,
  };
}

/** Lose `gl`'s context or device now. */
function lose(gl: FakeRenderer): void {
  if (gl instanceof FakeWebGPU) gl.loseDevice({ reason: 'unknown', message: 'gone' });
  else gl.lost = true;
}

/** `log` with each run of equal entries kept once (a WebGL read reads twice). */
function runs(log: readonly string[]): string[] {
  return log.filter((entry, i) => entry !== log[i - 1]);
}

/** How many `abort` listeners are on `signal` now, counted from here on. */
function abortListeners(signal: AbortSignal): () => number {
  let count = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  const counted = new Set<unknown>();
  signal.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
    if (type === 'abort' && !counted.has(listener)) {
      counted.add(listener);
      count++;
    }
    add(type, listener as EventListener, options as AddEventListenerOptions);
  }) as AbortSignal['addEventListener'];
  signal.removeEventListener = ((type: string, listener: unknown, options?: unknown) => {
    if (type === 'abort' && counted.delete(listener)) count--;
    remove(type, listener as EventListener, options as EventListenerOptions);
  }) as AbortSignal['removeEventListener'];
  return () => count;
}

/**
 * `run()` to its end under fake timers, the clock advanced 10 000 ms, the
 * ceiling on the wait (`gpu.ts`, LOSS_REPORT_CEILING_MS): a WebGPU readback
 * whose render or read failed waits that long for its device's `lost` before
 * answering `loss-unsettled`, and a test of its answer need not wait in real
 * time. The literal, not the constant, so a changed ceiling fails here.
 */
async function pastLossWait<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const outcome = run();
    // Handled here, so a rejection during the advance is not reported
    // unhandled; the caller still receives it below.
    outcome.catch(() => {});
    await vi.advanceTimersByTimeAsync(10_000);
    return await outcome;
  } finally {
    vi.useRealTimers();
  }
}

const LEGS = [
  ['WebGLRenderer', (e: Object3D, p?: Painter) => new FakeWebGL(e, p)],
  ['WebGPURenderer (WebGPU)', (e: Object3D, p?: Painter) => new FakeWebGPU(e, p)],
  ['WebGPURenderer (WebGL2)', (e: Object3D, p?: Painter) => new FakeWebGPUOnWebGL(e, p)],
] as const;

describe.each(LEGS)('readback on a %s', (_name, make) => {
  it('reads differs: true, hashing exactly the rows the entity drew, top to bottom', async () => {
    const gl = make(new Object3D());
    const reading = await readback(request(gl));
    expect(reading).toMatchObject({
      entityId: 'box',
      verdict: 'differs',
      differs: true,
      region: BOX,
      target: { width: W, height: H },
      renderer: 'Fake GPU',
      frame: 3,
      stability: { stable: true },
    });
    expect(reading.sha256).toBe(await sha(image(RED)));
    expect(reading.backgroundSha256).toBe(await sha(image(null)));
    expect(reading.stability.repeatSha256).toBe(reading.sha256);
  });

  it('renders three times into ONE target, hiding the entity in the second only, and restores the renderer and the entity', async () => {
    const entity = new Object3D();
    const gl = make(entity);
    // The app's own target, set before the readback: it must be restored after.
    const appTarget = new RenderTarget(W, H);
    gl.setRenderTarget(appTarget);
    await readback(request(gl));
    expect(gl.renders.map((r) => r.entityVisible)).toEqual([true, false, true]);
    // Every clear forced on for each render, the app's own flags all off.
    expect(gl.renders.map((r) => r.clears)).toEqual([
      [true, true, true, true],
      [true, true, true, true],
      [true, true, true, true],
    ]);
    const targets = gl.renders.map((r) => r.target);
    expect(new Set(targets).size).toBe(1);
    expect(targets[0]).not.toBe(appTarget);
    expect([entity.visible, gl.getRenderTarget()]).toEqual([true, appTarget]);
    expect([gl.autoClear, gl.autoClearColor, gl.autoClearDepth, gl.autoClearStencil]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('sets the target before each render, issues each read right after it, and nothing settles before the restore', async () => {
    const gl = make(new Object3D());
    await readback(request(gl));
    expect(runs(gl.log)).toEqual([
      'set offscreen',
      'render 0',
      'read 0',
      'set offscreen',
      'render 1',
      'read 1',
      'set offscreen',
      'render 2',
      'read 2',
      'set null',
      'settled 0',
      'settled 1',
      'settled 2',
    ]);
  });

  it('starts each render from a cleared target, so an app with autoClearColor off still reads the entity', async () => {
    // A fake that, like three.js, draws over the target when colour clearing is off.
    const gl = make(new Object3D());
    gl.autoClear = true;
    const reading = await readback(request(gl));
    expect([reading.verdict, reading.differs]).toEqual(['differs', true]);
    expect(reading.backgroundSha256).toBe(await sha(image(null)));
    expect([gl.autoClear, gl.autoClearColor]).toEqual([true, false]);
  });

  it('gives the target a depth buffer and a stencil buffer, each exactly when the renderer has one', async () => {
    // A renderer made with `depth: false` draws in painter's order on screen:
    // a target with a depth buffer would depth-test what the screen does not.
    const made: Array<[depth: boolean, stencil: boolean]> = [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ];
    const buffers: Array<[boolean, boolean]> = [];
    for (const [depth, stencil] of made) {
      const gl = make(new Object3D());
      if (gl instanceof FakeWebGL) {
        gl.contextDepth = depth;
        gl.contextStencil = stencil;
      } else {
        gl.depth = depth;
        gl.stencil = stencil;
      }
      await readback(request(gl));
      const target = gl.renders[0].target as RenderTarget;
      buffers.push([target.depthBuffer, target.stencilBuffer]);
    }
    expect(buffers).toEqual(made);
  });

  it('reads equal when the entity draws nothing in its region', async () => {
    // It draws, but outside the region its bounds give.
    const elsewhere = { x: 30, y: 20, width: 5, height: 5 };
    const gl = make(new Object3D(), (visible) => image(visible ? RED : null, elsewhere));
    const reading = await readback(request(gl));
    expect([reading.verdict, reading.differs, reading.stability.stable]).toEqual([
      'equal',
      false,
      true,
    ]);
    expect(reading.sha256).toBe(reading.backgroundSha256);
  });

  it('reads UNKNOWN with both hashes when the same state does not render the same twice', async () => {
    const hues = [RED, [10, 200, 10, 255], [10, 10, 200, 255]];
    const gl = make(new Object3D(), (visible, index) => image(visible ? hues[index % 3] : null));
    const reading = await readback(request(gl));
    expect([reading.verdict, reading.differs]).toEqual(['unknown', null]);
    expect(reading.verdict === 'unknown' && reading.unknownReason).toBe('unstable');
    expect(reading.stability).toEqual({
      stable: false,
      repeatSha256: await sha(image(hues[2])),
    });
    expect(reading.sha256).toBe(await sha(image(hues[0])));
  });

  it('refuses render-failed (on WebGPU, loss-unsettled at the ceiling) when a render throws, restoring the entity and the renderer', async () => {
    const entity = new Object3D();
    const gl = make(entity);
    gl.throwOnRender = 1;
    await expect(pastLossWait(() => readback(request(gl)))).rejects.toMatchObject(
      gl instanceof FakeWebGPU
        ? {
            code: 'readback_unavailable',
            reason: 'loss-unsettled',
            failure: 'render',
            waitedMs: 10000,
            ended: 'ceiling',
            message: expect.stringContaining("the readback's render failed: render 1 failed"),
          }
        : {
            code: 'readback_unavailable',
            reason: 'render-failed',
            message: "the readback's render failed: render 1 failed",
          }
    );
    expect([entity.visible, gl.getRenderTarget(), gl.autoClear, gl.autoClearColor]).toEqual([
      true,
      null,
      false,
      false,
    ]);
  });

  it('refuses readback_unavailable for a GPU lost before the request, and renders nothing', async () => {
    const gl = make(new Object3D());
    gl.lost = true;
    if (gl instanceof FakeWebGPU) {
      gl.lost = false;
      gl._isDeviceLost = true;
    }
    await expect(readback(request(gl))).rejects.toMatchObject({
      code: 'readback_unavailable',
      entityId: 'box',
      renderer: 'Fake GPU',
      reason: 'context-lost',
    });
    expect(gl.renders).toHaveLength(0);
  });

  it('refuses readback_unavailable for a GPU lost during its renders, never answering hashes', async () => {
    const gl = make(new Object3D());
    gl.onRender = (index) => {
      if (index !== 0) return;
      if (gl instanceof FakeWebGPU) {
        gl.loseDevice({ reason: 'destroyed', message: 'gone' });
        gl.reads = 'zeros';
      } else {
        gl.lost = true;
      }
    };
    await expect(readback(request(gl))).rejects.toMatchObject({
      code: 'readback_unavailable',
      renderer: 'Fake GPU',
      reason: 'context-lost',
    });
  });

  it('refuses entity_offscreen when the bounds lie wholly outside the buffer', async () => {
    const gl = make(new Object3D());
    const req = request(gl);
    (req.entity as SceneEntityEntry).projectedBounds = { x: 500, y: 20, width: 5, height: 5 };
    await expect(readback(req)).rejects.toMatchObject({ code: 'entity_offscreen' });
    expect(gl.renders).toHaveLength(0);
  });

  it('refuses scale-mismatch when no one pixel ratio sizes the buffer from the canvas, and renders nothing', async () => {
    const gl = make(new Object3D());
    // A 40 x 30 buffer is a 20 x 15 CSS canvas at ratio 2, never a 20 x 20 one.
    const req = request(gl, { canvas: { ...CANVAS, height: 20 } });
    await expect(readback(req)).rejects.toMatchObject({
      code: 'readback_unavailable',
      entityId: 'box',
      renderer: 'Fake GPU',
      reason: 'scale-mismatch',
      message:
        'the drawing buffer (40 x 30 device px) is not the canvas (20 x 20 CSS px) at any one pixel ratio, so where the entity falls in it is not known',
    });
    expect(gl.renders).toHaveLength(0);
  });
});

/** One way a readback ends: on which renderer, set up how, refused with which reason. */
type Ending = [
  name: string,
  make: (e: Object3D) => FakeRenderer,
  arrange: (gl: FakeRenderer) => void,
  reason: 'none' | 'render-failed' | 'context-lost' | 'read-failed' | 'loss-unsettled',
];

/** Every way a readback ends, each on the renderers it applies to. */
const ENDINGS: Ending[] = [
  ...LEGS.flatMap(([leg, make]): Ending[] => [
    [`${leg}, a reading`, make, () => {}, 'none'],
    [
      leg === 'WebGPURenderer (WebGPU)'
        ? `${leg}, loss-unsettled: a render that throws`
        : `${leg}, render-failed`,
      make,
      (gl) => {
        gl.throwOnRender = 1;
      },
      leg === 'WebGPURenderer (WebGPU)' ? 'loss-unsettled' : 'render-failed',
    ],
    [
      `${leg}, context-lost after the reads were issued`,
      make,
      (gl) => {
        // Lost once the synchronous block has issued every read.
        gl.onRender = (index) => {
          if (index === 2) queueMicrotask(() => lose(gl));
        };
      },
      'context-lost',
    ],
  ]),
  [
    'WebGLRenderer, read-failed: a read three.js returned from without writing',
    (e) => new FakeWebGL(e),
    (gl) => {
      (gl as FakeWebGL).writes = false;
    },
    'read-failed',
  ],
  [
    'WebGPURenderer (WebGPU), loss-unsettled: a read that rejects',
    (e) => new FakeWebGPU(e),
    (gl) => {
      (gl as FakeWebGPU).reads = 'reject';
    },
    'loss-unsettled',
  ],
];

describe('the offscreen target', () => {
  it.each(ENDINGS)(
    'is disposed exactly once, after every read issued settled: %s',
    async (_name, make, arrange, reason) => {
      const gl = make(new Object3D());
      arrange(gl);
      const disposals = new Map<RenderTarget, boolean[]>();
      const onRender = gl.onRender;
      gl.onRender = (index) => {
        const target = gl.current as RenderTarget;
        if (!disposals.has(target)) {
          const seen: boolean[] = [];
          disposals.set(target, seen);
          // Whether every read issued so far had settled when it was disposed:
          // each `read <i>` has its `settled <i>`.
          target.addEventListener('dispose', () => {
            const issued = gl.log.filter((e) => e.startsWith('read ')).length;
            const settled = gl.log.filter((e) => e.startsWith('settled ')).length;
            seen.push(issued === settled);
          });
        }
        onRender?.(index);
      };
      const outcome = pastLossWait(() => readback(request(gl)));
      if (reason === 'none') await expect(outcome).resolves.toMatchObject({ differs: true });
      else await expect(outcome).rejects.toMatchObject({ code: 'readback_unavailable', reason });
      expect([...disposals.values()]).toEqual([[true]]);
    }
  );
});

describe('readback refusals before any GPU work', () => {
  it('refuses entity_not_found, entity_offscreen, readback_redacted, then readback_requires_renderer', async () => {
    const gl = new FakeWebGL(new Object3D());
    const missing = request(gl, { entity: undefined });
    await expect(readback(missing)).rejects.toMatchObject({ code: 'entity_not_found' });

    for (const visibility of ['offscreen', 'hidden'] as const) {
      const req = request(gl);
      (req.entity as SceneEntityEntry).visibility = visibility;
      await expect(readback(req)).rejects.toMatchObject({ code: 'entity_offscreen', visibility });
    }
    // An `unmeasured` entity with no box has no projected bounds (visibility.ts).
    const unmeasured = request(gl);
    Object.assign(unmeasured.entity as SceneEntityEntry, {
      visibility: 'unmeasured',
      projectedBounds: null,
    });
    await expect(readback(unmeasured)).rejects.toMatchObject({
      code: 'entity_offscreen',
      visibility: 'unmeasured',
    });

    const redacted = request(gl);
    redacted.host.setAttribute('data-bridge-redact', 'true');
    await expect(readback(redacted)).rejects.toMatchObject({ code: 'readback_redacted' });

    const unnamed = request(gl);
    unnamed.provenance = {
      ...unnamed.provenance,
      renderer: null,
      rendererReason: 'webgl-debug-renderer-info-unavailable',
    };
    await expect(readback(unnamed)).rejects.toMatchObject({
      code: 'readback_requires_renderer',
      rendererReason: 'webgl-debug-renderer-info-unavailable',
    });

    // `ReadbackRequest.gl` is `unknown`: an object with no renderer surface is a legal input.
    const undrivable = request(gl, { gl: { render() {} } });
    await expect(readback(undrivable)).rejects.toMatchObject({
      code: 'readback_requires_renderer',
      rendererReason: 'unsupported-renderer',
    });
    expect(gl.renders).toHaveLength(0);
  });
});

describe('reads that come back empty or wrong', () => {
  it('refuses a WebGL read three.js returned from without writing (read-failed), never hashing zeros', async () => {
    const gl = new FakeWebGL(new Object3D());
    gl.writes = false;
    await expect(readback(request(gl))).rejects.toMatchObject({
      code: 'readback_unavailable',
      reason: 'read-failed',
    });
  });

  it('refuses a WebGPU read that rejects (loss-unsettled at the ceiling, failure read)', async () => {
    const gl = new FakeWebGPU(new Object3D());
    gl.reads = 'reject';
    await expect(pastLossWait(() => readback(request(gl)))).rejects.toMatchObject({
      code: 'readback_unavailable',
      reason: 'loss-unsettled',
      failure: 'read',
      waitedMs: 10000,
      ended: 'ceiling',
    });
  });

  it('refuses a WebGPU read of the wrong length (loss-unsettled at the ceiling, failure read)', async () => {
    const gl = new FakeWebGPU(new Object3D());
    gl.reads = 'short';
    await expect(pastLossWait(() => readback(request(gl)))).rejects.toMatchObject({
      code: 'readback_unavailable',
      reason: 'loss-unsettled',
      failure: 'read',
      waitedMs: 10000,
      ended: 'ceiling',
    });
  });

  it('sees a destroyed WebGPU device, which three.js does not flag, before the next readback', async () => {
    const gl = new FakeWebGPU(new Object3D());
    // The snapshot reads the capability first, which starts watching the device.
    expect(readbackAvailable(gl, { renderer: 'Fake GPU', backend: 'webgpu' })).toBe(true);
    gl.loseDevice({ reason: 'destroyed', message: 'gone' });
    await Promise.resolve();
    await expect(readback(request(gl))).rejects.toMatchObject({
      code: 'readback_unavailable',
      reason: 'context-lost',
    });
    expect([gl._isDeviceLost, gl.renders.length]).toEqual([false, 0]);
  });
});

describe('a WebGPU render or read that fails before its device reads lost', () => {
  // On a device being destroyed, a read rejects before the device's `lost`
  // promise settles (gpu.ts, LOSS_REPORT_CEILING_MS). The fake's reads settle
  // a task after they are issued, at fake time 0; the readback then waits,
  // until the loss is reported, the caller aborts, or 10 000 ms pass. Times
  // are literal, so a changed ceiling fails here.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Start a readback on `gl`; `state()` is `pending` until it ends, then what it answered or threw. */
  function start(gl: FakeRenderer, signal?: AbortSignal) {
    let state: unknown = 'pending';
    const done = readback(request(gl, { signal })).then(
      (value) => {
        state = value;
      },
      (error: unknown) => {
        state = error;
      }
    );
    return { done, state: () => state };
  }

  const FAILURES = [
    [
      'a read that rejects',
      (gl: FakeWebGPU) => {
        gl.reads = 'reject';
      },
      'the pixel read failed: mapAsync: the device is lost',
    ],
    [
      'a render that throws',
      (gl: FakeWebGPU) => {
        gl.throwOnRender = 1;
      },
      "the readback's render failed: render 1 failed",
    ],
  ] as const;

  it.each(FAILURES)(
    '(a) reads context-lost when, after %s, the device reports lost at 5125 ms',
    async (_name, arrange) => {
      const gl = new FakeWebGPU(new Object3D());
      arrange(gl);
      const run = start(gl);
      // 5125 ms: the loss report measured on a starved host (finding 69c8d879).
      await vi.advanceTimersByTimeAsync(5125);
      expect(run.state()).toBe('pending');
      gl.loseDevice({ reason: 'destroyed', message: 'gone' });
      await run.done;
      expect(run.state()).toMatchObject({
        code: 'readback_unavailable',
        reason: 'context-lost',
        message: 'the WebGPU device is lost (destroyed: gone): its pixels cannot be read',
      });
      // The ceiling's timer was cleared when `lost` won.
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(FAILURES)(
    '(b) is still waiting at 9999 ms when, after %s, the device never reports lost',
    async (_name, arrange) => {
      const gl = new FakeWebGPU(new Object3D());
      arrange(gl);
      const run = start(gl);
      await vi.advanceTimersByTimeAsync(9999);
      expect(run.state()).toBe('pending');
      // The ceiling's timer is the one still armed.
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await run.done;
    }
  );

  it.each(FAILURES)(
    '(c) refuses loss-unsettled at 10000 ms when, after %s, the device never reports lost',
    async (_name, arrange, failureText) => {
      const gl = new FakeWebGPU(new Object3D());
      arrange(gl);
      const run = start(gl);
      await vi.advanceTimersByTimeAsync(9999);
      expect(run.state()).toBe('pending');
      await vi.advanceTimersByTimeAsync(1);
      await run.done;
      expect(run.state()).toMatchObject({
        code: 'readback_unavailable',
        reason: 'loss-unsettled',
        failure: gl.throwOnRender === 1 ? 'render' : 'read',
        waitedMs: 10000,
        ended: 'ceiling',
        message: expect.stringContaining(failureText),
      });
      expect((run.state() as Error).message).toContain('10000 ms');
      expect((run.state() as Error).message).toContain('is unknown');
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(FAILURES)(
    '(d) ends the wait at once with ended aborted when the caller aborts at 3000 ms after %s',
    async (_name, arrange, failureText) => {
      const gl = new FakeWebGPU(new Object3D());
      arrange(gl);
      const caller = new AbortController();
      const listeners = abortListeners(caller.signal);
      const run = start(gl, caller.signal);
      await vi.advanceTimersByTimeAsync(3000);
      expect(run.state()).toBe('pending');
      expect(listeners()).toBe(1);
      caller.abort();
      await run.done;
      expect(run.state()).toMatchObject({
        code: 'readback_unavailable',
        reason: 'loss-unsettled',
        failure: gl.throwOnRender === 1 ? 'render' : 'read',
        waitedMs: 3000,
        ended: 'aborted',
        message: expect.stringContaining(failureText),
      });
      // No ceiling timer and no abort listener is left behind.
      expect(vi.getTimerCount()).toBe(0);
      expect(listeners()).toBe(0);
    }
  );

  it.each(FAILURES)(
    "(d') ends at once with ended aborted and waitedMs 0 when the caller aborted before %s was seen",
    async (_name, arrange) => {
      const gl = new FakeWebGPU(new Object3D());
      arrange(gl);
      const caller = new AbortController();
      const listeners = abortListeners(caller.signal);
      // The abort fires during the readback's first render, before any
      // failure is seen: its event will not fire again.
      gl.onRender = (index) => {
        if (index === 0) caller.abort();
      };
      const run = start(gl, caller.signal);
      // The fake's reads settle at fake time 0; nothing is waited for after.
      await vi.advanceTimersByTimeAsync(0);
      await run.done;
      expect(run.state()).toMatchObject({
        code: 'readback_unavailable',
        reason: 'loss-unsettled',
        failure: gl.throwOnRender === 1 ? 'render' : 'read',
        waitedMs: 0,
        ended: 'aborted',
      });
      expect(vi.getTimerCount()).toBe(0);
      expect(listeners()).toBe(0);
    }
  );

  it.each(FAILURES)(
    '(e) reads context-lost with no wait when the device reported lost before %s was seen',
    async (_name, arrange) => {
      const gl = new FakeWebGPU(new Object3D());
      arrange(gl);
      gl.onRender = (index) => {
        if (index === 0) gl.loseDevice({ reason: 'destroyed', message: 'gone' });
      };
      const run = start(gl);
      await vi.advanceTimersByTimeAsync(0);
      await run.done;
      expect(run.state()).toMatchObject({
        code: 'readback_unavailable',
        reason: 'context-lost',
        message: 'the WebGPU device is lost (destroyed: gone): its pixels cannot be read',
      });
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  const WEBGL_FAILURES = [
    [
      'WebGLRenderer',
      'a read three.js returned from without writing',
      () => {
        const gl = new FakeWebGL(new Object3D());
        gl.writes = false;
        return gl;
      },
      'read-failed',
    ],
    [
      'WebGLRenderer',
      'a render that throws',
      () => {
        const gl = new FakeWebGL(new Object3D());
        gl.throwOnRender = 1;
        return gl;
      },
      'render-failed',
    ],
    [
      'WebGPURenderer (WebGL2)',
      'a read that rejects',
      () => {
        const gl = new FakeWebGPUOnWebGL(new Object3D());
        gl.readRenderTargetPixelsAsync = () => Promise.reject(new Error('readPixels failed'));
        return gl;
      },
      'read-failed',
    ],
    [
      'WebGPURenderer (WebGL2)',
      'a render that throws',
      () => {
        const gl = new FakeWebGPUOnWebGL(new Object3D());
        gl.throwOnRender = 1;
        return gl;
      },
      'render-failed',
    ],
  ] as const;

  it.each(WEBGL_FAILURES)(
    '(f) on a %s, names %s as itself with no wait: a WebGL context reads lost at once',
    async (_leg, _name, make, reason) => {
      const gl = make();
      const run = start(gl);
      await vi.advanceTimersByTimeAsync(0);
      await run.done;
      expect(run.state()).toMatchObject({ code: 'readback_unavailable', reason });
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('waits for nothing when every render and read succeeded', async () => {
    const gl = new FakeWebGPU(new Object3D());
    const run = start(gl);
    // The reads settle at fake time 0; the readback goes on to hash them
    // without starting the bound.
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    await run.done;
    expect(run.state()).toMatchObject({ verdict: 'differs', differs: true });
  });
});

describe("the scene's readback action", () => {
  it("reads the region off the drawing buffer when the app set the pixel ratio itself and the framework's dpr is stale", async () => {
    // A 20 x 15 CSS canvas whose renderer the app set to pixel ratio 2 (the
    // fakes' 40 x 30 buffer) while the framework still reports dpr 1.
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, CANVAS.width / CANVAS.height, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    scene.add(box);
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const registry = new UIBridgeRegistry();
    /** Where the box really is in the buffer: its CSS bounds at ratio 2. */
    let real: { x: number; y: number; width: number; height: number } | null = null;
    const gl = new FakeWebGL(box, (visible) => image(visible ? RED : null, real ?? BOX));
    const runtime = new SceneRuntime({
      sceneId: 'stale',
      registry,
      host: canvas,
      view: () => ({
        scene,
        camera,
        size: { width: CANVAS.width, height: CANVAS.height },
        dpr: 1,
        gl,
        controls: null,
        canvas,
      }),
      loop: {
        frameloop: () => 'always',
        setFrameloop: () => {},
        advance: () => {},
        elapsed: () => 0,
        invalidate: () => {},
      },
      world: () => undefined,
    });
    runtime.mount();
    runtime.registerEntity({ id: 'box', kind: 'box', label: 'Box', object: box });
    try {
      const bounds = runtime.measure('box')?.projectedBounds as ScreenRect;
      const x0 = Math.floor(bounds.x * DPR);
      const y0 = Math.floor(bounds.y * DPR);
      real = {
        x: x0,
        y: y0,
        width: Math.ceil((bounds.x + bounds.width) * DPR) - x0,
        height: Math.ceil((bounds.y + bounds.height) * DPR) - y0,
      };
      // Read at the stale dpr, the region would not reach the box at all.
      expect(Math.ceil(bounds.x + bounds.width)).toBeLessThanOrEqual(real.x);
      const handlers = createHandlers(registry, createActionExecutor(registry));
      const response = (await handlers.invokeComponentAction('scene:stale', 'readback', {
        entityId: 'box',
      })) as { success: boolean; data?: { success: boolean; result?: SceneReadback } };
      expect(response.data?.success).toBe(true);
      const reading = response.data?.result as SceneReadback;
      expect([reading.verdict, reading.differs, reading.region]).toEqual(['differs', true, real]);
    } finally {
      runtime.unmount();
    }
  });
});

describe("the scene's readback action, abandoned by its caller's timeoutMs", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ends its wait for a WebGPU loss report and disposes its target when timeoutMs elapses, through executeComponentAction', async () => {
    vi.useFakeTimers();
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, CANVAS.width / CANVAS.height, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    scene.add(box);
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const registry = new UIBridgeRegistry();
    const gl = new FakeWebGPU(box);
    // The adapter info provenance names a WebGPU renderer by.
    Object.assign(gl.device, { adapterInfo: { vendor: 'fake', description: 'Fake GPU' } });
    // Every read rejects, and the device never reports lost: the readback
    // waits for the report until something ends the wait.
    gl.reads = 'reject';
    const disposed: RenderTarget[] = [];
    gl.onRender = (index) => {
      if (index !== 0) return;
      const target = gl.current as RenderTarget;
      target.addEventListener('dispose', () => disposed.push(target));
    };
    const runtime = new SceneRuntime({
      sceneId: 'abandoned',
      registry,
      host: canvas,
      view: () => ({
        scene,
        camera,
        size: { width: CANVAS.width, height: CANVAS.height },
        dpr: DPR,
        gl,
        controls: null,
        canvas,
      }),
      loop: {
        frameloop: () => 'always',
        setFrameloop: () => {},
        advance: () => {},
        elapsed: () => 0,
        invalidate: () => {},
      },
      world: () => undefined,
    });
    runtime.mount();
    runtime.registerEntity({ id: 'box', kind: 'box', label: 'Box', object: box });
    try {
      const executor = createActionExecutor(registry);
      const response = executor.executeComponentAction('scene:abandoned', {
        action: 'readback',
        params: { entityId: 'box' },
        timeoutMs: 3000,
      });
      await vi.advanceTimersByTimeAsync(3000);
      expect(await response).toMatchObject({
        success: false,
        failureDetails: { errorCode: 'UB-ACTION-TIMEOUT' },
      });
      // Right after timeoutMs: the readback holds no ceiling timer, and its
      // offscreen target is disposed. With the handler's signal not reaching
      // the readback, the 10 000 ms ceiling would still be pending here.
      expect(vi.getTimerCount()).toBe(0);
      expect(gl.renders.length).toBeGreaterThan(0);
      expect(disposed).toHaveLength(1);
    } finally {
      runtime.unmount();
    }
  });
});

describe('readbackDriver and readbackAvailable', () => {
  it('drives the three renderer shapes, with the row order each reads back in', () => {
    const e = new Object3D();
    expect(
      [new FakeWebGL(e), new FakeWebGPU(e), new FakeWebGPUOnWebGL(e)].map((gl) => {
        const d = readbackDriver(gl);
        return d && [d.kind, d.backend, d.origin];
      })
    ).toEqual([
      ['webgl', 'webgl2', 'bottom-left'],
      ['webgpu', 'webgpu', 'top-left'],
      ['webgpu-webgl2', 'webgl2', 'bottom-left'],
    ]);
  });

  it('drives nothing else', () => {
    expect([readbackDriver(null), readbackDriver({}), readbackDriver({ render() {} })]).toEqual([
      null,
      null,
      null,
    ]);
    const neither = { isWebGPURenderer: true, backend: {}, readRenderTargetPixelsAsync() {} };
    expect(readbackDriver(neither)).toBeNull();
  });

  it('is available for an identified renderer it can drive, and only then', () => {
    const gl = new FakeWebGL(new Object3D());
    expect(readbackAvailable(gl, { renderer: 'Fake GPU', backend: 'webgl2' })).toBe(true);
    expect(
      readbackAvailable(gl, {
        renderer: null,
        rendererReason: 'no-webgl-context',
        backend: 'webgl2',
      })
    ).toBe(false);
    expect(readbackAvailable({}, { renderer: 'Fake GPU', backend: 'webgl2' })).toBe(false);
    expect(readbackAvailable(gl, { renderer: 'Fake GPU', backend: 'none' })).toBe(false);
  });
});

/**
 * Scene health (plan 2026-12-06-game-bridge-followups-scene-adapter Phase 9,
 * D14), against the same fakes: the GPU watchers are passive and installed at
 * mount, so a lost WebGL context (the canvas's own `webglcontextlost` event,
 * dispatched by jsdom here) or a lost WebGPU device (its `lost` promise,
 * settled by hand) reads `gpu: 'lost'` with no readback and no render; and
 * each completed readback is kept as `drawn`, whose agreement with the
 * snapshot is never `disagrees` for an unstable reading.
 */
describe('scene health', () => {
  type Make = (entity: Object3D, paint: Painter) => FakeRenderer;
  type BoxPainter = (visible: boolean, index: number, box: typeof BOX) => Uint8Array;

  interface HealthScene {
    gl: FakeRenderer;
    canvas: HTMLCanvasElement;
    runtime: SceneRuntime;
    health(): SceneHealth;
    readback(): Promise<{ success: boolean; code?: string; result?: SceneReadback }>;
  }

  const opened: Array<() => void> = [];
  afterEach(() => {
    for (const close of opened.splice(0)) close();
  });

  /**
   * A 20 x 15 CSS canvas drawn at ratio 2 (the fakes' 40 x 30 buffer) holding
   * one box in front of the camera, mounted as scene `health`. The painter
   * draws into the box's real region, found once the box is measured.
   */
  function healthScene(
    make: Make,
    paint: BoxPainter = (visible, _index, box) => image(visible ? RED : null, box)
  ): HealthScene {
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, CANVAS.width / CANVAS.height, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    scene.add(box);
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const registry = new UIBridgeRegistry();
    let real = BOX;
    const gl = make(box, (visible, index) => paint(visible, index, real));
    const runtime = new SceneRuntime({
      sceneId: 'health',
      registry,
      host: canvas,
      view: () => ({
        scene,
        camera,
        size: { width: CANVAS.width, height: CANVAS.height },
        dpr: DPR,
        gl,
        controls: null,
        canvas,
      }),
      loop: {
        frameloop: () => 'always',
        setFrameloop: () => {},
        advance: () => {},
        elapsed: () => 0,
        invalidate: () => {},
      },
      world: () => undefined,
    });
    runtime.mount();
    runtime.registerEntity({ id: 'box', kind: 'box', label: 'Box', object: box });
    opened.push(() => {
      runtime.unmount();
      canvas.remove();
    });
    const bounds = runtime.measure('box')?.projectedBounds as ScreenRect;
    const x0 = Math.floor(bounds.x * DPR);
    const y0 = Math.floor(bounds.y * DPR);
    real = {
      x: x0,
      y: y0,
      width: Math.ceil((bounds.x + bounds.width) * DPR) - x0,
      height: Math.ceil((bounds.y + bounds.height) * DPR) - y0,
    };
    const handlers = createHandlers(registry, createActionExecutor(registry));
    return {
      gl,
      canvas,
      runtime,
      health: () => runtime.entry().health,
      readback: async () => {
        const response = (await handlers.invokeComponentAction('scene:health', 'readback', {
          entityId: 'box',
        })) as {
          data?: { success: boolean; code?: string; result?: SceneReadback };
        };
        if (!response.data) throw new Error('the readback route answered no data');
        return response.data;
      },
    };
  }

  const NO_READBACK = { agreement: 'unknown', unknownReason: 'no-readback' };

  it.each([
    ['WebGLRenderer', (e: Object3D, p: Painter) => new FakeWebGL(e, p)],
    ['WebGPURenderer (WebGL2)', (e: Object3D, p: Painter) => new FakeWebGPUOnWebGL(e, p)],
  ] as Array<[string, Make]>)(
    '%s: webglcontextlost reads gpu lost (context-lost) with no readback, and a restore reads ok',
    (_name, make) => {
      const s = healthScene(make);
      expect(s.health()).toEqual({ gpu: 'ok', drawn: NO_READBACK });
      s.canvas.dispatchEvent(new Event('webglcontextlost'));
      expect(s.health()).toEqual({ gpu: 'lost', gpuReason: 'context-lost', drawn: NO_READBACK });
      // Passive: nothing rendered, nothing read.
      expect(s.gl.renders).toHaveLength(0);
      expect(s.gl.log.filter((e) => e.startsWith('read'))).toEqual([]);
      s.canvas.dispatchEvent(new Event('webglcontextrestored'));
      expect(s.health()).toEqual({ gpu: 'ok', drawn: NO_READBACK });
    }
  );

  it('WebGPURenderer (WebGPU): a device loss reads gpu lost (device-lost) with no readback', async () => {
    const s = healthScene((e, p) => new FakeWebGPU(e, p));
    const gl = s.gl as FakeWebGPU;
    expect(s.health()).toEqual({ gpu: 'ok', drawn: NO_READBACK });
    gl.loseDevice({ reason: 'unknown', message: 'gone' });
    // The `lost` handler runs on the microtask turn after the promise settles.
    await Promise.resolve();
    await Promise.resolve();
    expect(s.health()).toEqual({ gpu: 'lost', gpuReason: 'device-lost', drawn: NO_READBACK });
    expect(gl.renders).toHaveLength(0);
    // The readback's own loss record is the same one: it refuses at once.
    const driver = readbackDriver(gl);
    expect(driver?.unreadable()).toMatch(/the WebGPU device is lost \(unknown: gone\)/);
  });

  it('a renderer it does not watch reads gpu unknown', () => {
    const s = healthScene((e, p) => {
      const gl = new FakeWebGL(e, p);
      Object.defineProperty(gl, 'isWebGLRenderer', { value: false });
      return gl;
    });
    expect(s.health()).toEqual({
      gpu: 'unknown',
      gpuReason: 'unwatched-renderer',
      drawn: NO_READBACK,
    });
  });

  it('a WebGPU device that appears after mount is watched from the next health read', async () => {
    let device: unknown;
    const s = healthScene((e, p) => {
      const gl = new FakeWebGPU(e, p);
      const backend = gl.backend as { device: unknown };
      device = backend.device;
      backend.device = undefined;
      return gl;
    });
    expect(s.health()).toEqual({
      gpu: 'unknown',
      gpuReason: 'unwatched-renderer',
      drawn: NO_READBACK,
    });
    const gl = s.gl as FakeWebGPU;
    (gl.backend as { device: unknown }).device = device;
    expect(s.health()).toEqual({ gpu: 'ok', drawn: NO_READBACK });
    gl.loseDevice({ reason: 'unknown', message: 'gone' });
    await Promise.resolve();
    await Promise.resolve();
    expect(s.health()).toEqual({ gpu: 'lost', gpuReason: 'device-lost', drawn: NO_READBACK });
    expect(gl.renders).toHaveLength(0);
  });

  it('an entity unregistered after its readback leaves drawn unknown', async () => {
    const s = healthScene((e, p) => new FakeWebGL(e, p));
    const answer = await s.readback();
    expect(answer.success).toBe(true);
    expect(s.health().drawn).toMatchObject({ entityId: 'box' });
    const object = s.runtime.entityInfo('box')?.object;
    expect(object).toBeDefined();
    s.runtime.unregisterEntity('box');
    expect(s.health().drawn).toEqual(NO_READBACK);
    s.runtime.registerEntity({ id: 'box', kind: 'box', label: 'Box', object: object as Object3D });
    expect(s.health().drawn).toEqual(NO_READBACK);
  });

  it('a readback whose entity is re-registered while it runs does not record', async () => {
    const s = healthScene((e, p) => new FakeWebGL(e, p));
    const object = s.runtime.entityInfo('box')?.object;
    expect(object).toBeDefined();
    const pending = s.readback();
    s.runtime.unregisterEntity('box');
    s.runtime.registerEntity({ id: 'box', kind: 'box', label: 'Box', object: object as Object3D });
    await pending;
    expect(s.health().drawn).toEqual(NO_READBACK);
  });

  it('a readback of a visible entity that drew reads agrees, naming it', async () => {
    const s = healthScene((e, p) => new FakeWebGL(e, p));
    const answer = await s.readback();
    expect([answer.success, answer.result?.verdict]).toEqual([true, 'differs']);
    expect(s.health().drawn).toEqual({
      agreement: 'agrees',
      entityId: 'box',
      frame: 0,
      visibility: 'visible',
      differs: true,
    });
  });

  it('a readback of a visible entity that drew nothing reads disagrees, naming it', async () => {
    const s = healthScene(
      (e, p) => new FakeWebGL(e, p),
      () => image(null)
    );
    expect(s.runtime.entry().entities[0].visibility).toBe('visible');
    const answer = await s.readback();
    expect([answer.success, answer.result?.verdict]).toEqual([true, 'equal']);
    expect(s.health().drawn).toEqual({
      agreement: 'disagrees',
      entityId: 'box',
      frame: 0,
      visibility: 'visible',
      differs: false,
    });
  });

  it('an unstable readback reads unknown, never disagrees', async () => {
    // Every render draws its own colour: the repeat never hashes as the first.
    const s = healthScene(
      (e, p) => new FakeWebGL(e, p),
      (_visible, index, box) => image([index * 60, 10, 10, 255], box)
    );
    const answer = await s.readback();
    expect([answer.success, answer.result?.verdict]).toEqual([true, 'unknown']);
    expect(s.health().drawn).toEqual({
      agreement: 'unknown',
      unknownReason: 'unstable',
      entityId: 'box',
      frame: 0,
      visibility: 'visible',
      differs: null,
    });
  });

  it('a refused readback leaves drawn as it was', async () => {
    const s = healthScene((e, p) => new FakeWebGL(e, p));
    await s.readback();
    const before = s.health().drawn;
    s.gl.lost = true;
    const answer = await s.readback();
    expect([answer.success, answer.code]).toEqual([false, 'readback_unavailable']);
    expect(s.health().drawn).toEqual(before);
  });

  it('maps every readback outcome, and never reads an unstable one as disagrees', () => {
    const at = { entityId: 'e', frame: 7 };
    const visibilities = ['visible', 'occluded', 'unmeasured', 'sub-pixel'] as const;
    const table = visibilities.flatMap((visibility) =>
      ([true, false, null] as const).map((differs) => {
        const d = drawnHealth({ ...at, visibility, differs });
        return [visibility, differs, d.agreement, d.unknownReason ?? null];
      })
    );
    expect(table).toEqual([
      ['visible', true, 'agrees', null],
      ['visible', false, 'disagrees', null],
      ['visible', null, 'unknown', 'unstable'],
      ['occluded', true, 'unknown', 'occlusion-is-sampled'],
      ['occluded', false, 'agrees', null],
      ['occluded', null, 'unknown', 'unstable'],
      ['unmeasured', true, 'unknown', 'no-visibility-claim'],
      ['unmeasured', false, 'unknown', 'no-visibility-claim'],
      ['unmeasured', null, 'unknown', 'unstable'],
      ['sub-pixel', true, 'unknown', 'no-visibility-claim'],
      ['sub-pixel', false, 'unknown', 'no-visibility-claim'],
      ['sub-pixel', null, 'unknown', 'unstable'],
    ]);
    expect(drawnHealth(null)).toEqual(NO_READBACK);
  });
});
