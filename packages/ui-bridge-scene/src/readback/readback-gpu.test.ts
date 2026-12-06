/**
 * The readback's GPU half (`gpu.ts`) and verdict (`readback.ts`) against fake
 * renderers that draw known pixels: one shaped like three.js's
 * `WebGLRenderer`, one like `WebGPURenderer` on its WebGPU backend, and one
 * like `WebGPURenderer` fallen back to WebGL2. Each fake stores what each
 * render drew in the target it drew into, rows in the order its real
 * counterpart reads them back, so a region read from the wrong rows, or hashed
 * in the wrong order, hashes differently from the region drawn.
 */
import { describe, expect, it } from 'vitest';
import {
  Object3D,
  PerspectiveCamera,
  Scene,
  type Camera,
  type RenderTarget,
  type Vector2,
} from 'three';
import { hashPixelRegion } from '@qontinui/ui-bridge';
import type { SceneEntityEntry, SceneProvenance } from '../types';
import { readbackDriver } from './gpu';
import { readback, readbackAvailable, type ReadbackRequest } from './readback';

/** The drawing buffer, in device pixels. */
const W = 40;
const H = 30;
const DPR = 2;
const CANVAS = { left: 10, top: 20 };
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
  autoClear: boolean;
}

/** What every fake shares: render-target bookkeeping and the painter. */
class FakeRenderer {
  autoClear = false;
  lost = false;
  current: RenderTarget | null = null;
  readonly drawn = new Map<RenderTarget, Uint8Array>();
  readonly renders: RenderRecord[] = [];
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
      autoClear: this.autoClear,
    });
    this.onRender?.(index);
    if (this.throwOnRender === index) throw new Error(`render ${index} failed`);
    if (this.lost || this.current === null) return;
    this.drawn.set(this.current, this.paint(this.entity.visible, index));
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

/** Shaped like three.js's `WebGLRenderer`. */
class FakeWebGL extends FakeRenderer {
  readonly isWebGLRenderer = true;
  /** Whether a read writes the buffer (three.js returns without reading on an incomplete framebuffer). */
  writes = true;

  getContext() {
    return { isContextLost: () => this.lost };
  }

  readRenderTargetPixels(
    target: RenderTarget,
    x: number,
    y: number,
    w: number,
    h: number,
    buffer: Uint8Array
  ): void {
    if (this.lost || !this.writes) return;
    const rows = this.glRows(target, x, y, w, h);
    if (rows) buffer.set(rows);
  }
}

/** Shaped like three.js's `WebGPURenderer` on its WebGPU backend. */
class FakeWebGPU extends FakeRenderer {
  readonly isWebGPURenderer = true;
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

  async readRenderTargetPixelsAsync(
    target: RenderTarget,
    x: number,
    y: number,
    w: number,
    h: number
  ): Promise<ArrayBufferView> {
    if (this.reads === 'reject') throw new Error('mapAsync: the device is lost');
    if (this.reads === 'zeros') return new Uint8Array(w * h * 4);
    if (this.reads === 'short') return new Uint8Array(w * h * 4 - 4);
    const img = this.drawn.get(target) ?? new Uint8Array(W * H * 4);
    return crop(img, { x, y, width: w, height: h });
  }
}

/** Shaped like three.js's `WebGPURenderer` fallen back to its WebGL2 backend. */
class FakeWebGPUOnWebGL extends FakeRenderer {
  readonly isWebGPURenderer = true;
  readonly backend = { isWebGLBackend: true, gl: { isContextLost: () => this.lost } };

  async readRenderTargetPixelsAsync(
    target: RenderTarget,
    x: number,
    y: number,
    w: number,
    h: number
  ): Promise<ArrayBufferView> {
    return this.glRows(target, x, y, w, h) ?? new Uint8Array(w * h * 4);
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
    dpr: DPR,
    canvas: CANVAS,
    ...overrides,
  };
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

  it('hides the entity in the second render only, and restores the renderer and the entity', async () => {
    const entity = new Object3D();
    const gl = make(entity);
    const pageTarget = { isRenderTarget: true } as unknown as RenderTarget;
    gl.setRenderTarget(pageTarget);
    await readback(request(gl));
    expect(gl.renders.map((r) => r.entityVisible)).toEqual([true, false, true]);
    expect(gl.renders.map((r) => r.autoClear)).toEqual([true, true, true]);
    const targets = gl.renders.map((r) => r.target);
    expect(new Set(targets).size).toBe(3);
    expect(targets).not.toContain(pageTarget);
    expect([entity.visible, gl.getRenderTarget(), gl.autoClear]).toEqual([true, pageTarget, false]);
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

  it('refuses render-failed when a render throws, restoring the entity and the renderer', async () => {
    const entity = new Object3D();
    const gl = make(entity);
    gl.throwOnRender = 1;
    await expect(readback(request(gl))).rejects.toMatchObject({
      code: 'readback_unavailable',
      reason: 'render-failed',
      message: "the readback's render failed: render 1 failed",
    });
    expect([entity.visible, gl.getRenderTarget(), gl.autoClear]).toEqual([true, null, false]);
  });

  it('disposes every offscreen target it made', async () => {
    const gl = make(new Object3D());
    const disposed: unknown[] = [];
    gl.onRender = () => {
      gl.current?.addEventListener('dispose', (e) => disposed.push(e.target));
    };
    await readback(request(gl));
    expect(disposed).toHaveLength(3);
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

  it('refuses entity_offscreen when the bounds cover no whole pixel of the buffer', async () => {
    const gl = make(new Object3D());
    const req = request(gl);
    (req.entity as SceneEntityEntry).projectedBounds = { x: 500, y: 20, width: 5, height: 5 };
    await expect(readback(req)).rejects.toMatchObject({ code: 'entity_offscreen' });
    expect(gl.renders).toHaveLength(0);
  });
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

    const undrivable = request(gl, { gl: { render() {} } as unknown as FakeRenderer });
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

  it('refuses a WebGPU read that rejects (read-failed)', async () => {
    const gl = new FakeWebGPU(new Object3D());
    gl.reads = 'reject';
    await expect(readback(request(gl))).rejects.toMatchObject({
      code: 'readback_unavailable',
      reason: 'read-failed',
    });
  });

  it('refuses a WebGPU read of the wrong length (read-failed)', async () => {
    const gl = new FakeWebGPU(new Object3D());
    gl.reads = 'short';
    await expect(readback(request(gl))).rejects.toMatchObject({
      code: 'readback_unavailable',
      reason: 'read-failed',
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
