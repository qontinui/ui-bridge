/**
 * The GPU half of the readback: which renderers it can drive, the offscreen
 * render targets it draws into, how it reads a region of one back, and how it
 * knows that a context or device can no longer be read.
 *
 * Three three.js r187 renderers are driven:
 * - `WebGLRenderer` (React Three Fiber's default): a `WebGLRenderTarget`, read
 *   with the synchronous `readRenderTargetPixels`; rows come back bottom to top.
 * - `WebGPURenderer` on its WebGPU backend: a `RenderTarget`, read with
 *   `readRenderTargetPixelsAsync`; rows come back top to bottom.
 * - `WebGPURenderer` fallen back to its WebGL2 backend: a `RenderTarget`, read
 *   with `readRenderTargetPixelsAsync`, which is a `readPixels` underneath;
 *   rows come back bottom to top.
 *
 * A renderer is recognised by its flags, never by importing `three/webgpu`, so
 * an app that never uses WebGPU carries none of it.
 *
 * A lost WebGL context, or a lost or destroyed WebGPU device, draws nothing
 * and reads back nothing: three.js skips the render and leaves the read buffer
 * as it was (all zero), and three equal hashes would then read as an entity
 * that drew nothing. So {@link ReadbackDriver.unreadable} is asked before the
 * renders and again after the reads, and a read that fails is a failure,
 * never an empty region — a WebGL read three.js returned from without reading
 * included (`webglDriver`).
 */
import {
  RenderTarget,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type Object3D,
} from 'three';
import type { SceneReadbackRegion } from '../types';

/** Samples per pixel of each offscreen target: S1 measured exact hashes at 4x MSAA. */
export const READBACK_SAMPLES = 4;

interface WebGLContextLike {
  isContextLost(): boolean;
}

/** What every driven renderer offers, read structurally. */
interface RendererCore {
  autoClear: boolean;
  getRenderTarget(): unknown;
  setRenderTarget(target: RenderTarget | null): void;
  render(scene: Object3D, camera: Camera): unknown;
  getDrawingBufferSize(target: Vector2): Vector2;
}

interface WebGLRendererLike extends RendererCore {
  isWebGLRenderer: true;
  getContext(): WebGLContextLike;
  readRenderTargetPixels(
    target: WebGLRenderTarget,
    x: number,
    y: number,
    width: number,
    height: number,
    buffer: Uint8Array
  ): void;
}

/** The part of a `GPUDevice` the readback reads: its `lost` promise. */
interface GPUDeviceLike {
  lost: Promise<{ reason?: string; message?: string } | undefined>;
}

interface WebGPURendererLike extends RendererCore {
  isWebGPURenderer: true;
  /** three.js's own flag, set by its device-lost handler (never for `destroy()`). */
  _isDeviceLost?: boolean;
  backend: {
    isWebGPUBackend?: boolean;
    isWebGLBackend?: boolean;
    device?: GPUDeviceLike;
    gl?: WebGLContextLike;
  };
  readRenderTargetPixelsAsync(
    target: RenderTarget,
    x: number,
    y: number,
    width: number,
    height: number
  ): Promise<ArrayBufferView>;
}

/** How one renderer is driven. */
export interface ReadbackDriver {
  /** Which renderer and backend: `webgpu-webgl2` is a WebGPURenderer on its WebGL2 fallback. */
  kind: 'webgl' | 'webgpu' | 'webgpu-webgl2';
  backend: 'webgl2' | 'webgpu';
  /** The row order of what {@link read} returns. */
  origin: 'top-left' | 'bottom-left';
  renderer: RendererCore;
  /**
   * Why the context or device cannot be read now, or `null`. A WebGPU device
   * whose `lost` promise has not settled yet still reads as readable: ask
   * again after the reads (`settledLoss`).
   */
  unreadable(): string | null;
  /** {@link unreadable}, after every already-settled `lost` promise has been seen. */
  settledLoss(): Promise<string | null>;
  /** The drawing buffer, in device pixels. */
  drawingBuffer(): { width: number; height: number };
  /** A new offscreen target: RGBA8, sRGB, 4x MSAA, with depth. */
  target(width: number, height: number): RenderTarget;
  /** The RGBA bytes of `region` (top-left origin) of `target`, rows in {@link origin} order. */
  read(target: RenderTarget, region: SceneReadbackRegion): Promise<Uint8Array>;
}

/** Why each device the readback has seen was lost, once its `lost` promise settled. */
const deviceLoss = new WeakMap<object, string>();
const watchedDevices = new WeakSet<object>();

/**
 * Note when `device` is lost. Three.js ignores a `destroy()`ed device (its
 * handler returns on `reason: 'destroyed'`), and a destroyed device reads
 * back nothing just as a lost one does, so every reason is recorded here.
 */
function watchDevice(device: GPUDeviceLike): void {
  if (watchedDevices.has(device)) return;
  watchedDevices.add(device);
  void device.lost.then(
    (info) => {
      const reason = info?.reason ?? 'unknown';
      const message = info?.message ? `: ${info.message}` : '';
      deviceLoss.set(device, `the WebGPU device is lost (${reason}${message})`);
    },
    () => {
      deviceLoss.set(device, 'the WebGPU device is lost');
    }
  );
}

function asRgbaBytes(view: ArrayBufferView, region: SceneReadbackRegion): Uint8Array {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const expected = region.width * region.height * 4;
  if (bytes.length !== expected) {
    throw new Error(
      `the read returned ${bytes.length} bytes; a ${region.width} x ${region.height} RGBA region holds ${expected}`
    );
  }
  return bytes;
}

function targetOptions() {
  return {
    samples: READBACK_SAMPLES,
    colorSpace: SRGBColorSpace,
    type: UnsignedByteType,
    depthBuffer: true,
  };
}

function drawingBufferOf(renderer: RendererCore): { width: number; height: number } {
  const size = renderer.getDrawingBufferSize(new Vector2());
  return { width: Math.floor(size.x), height: Math.floor(size.y) };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function webglDriver(renderer: WebGLRendererLike): ReadbackDriver {
  const unreadable = () =>
    renderer.getContext().isContextLost() ? 'the WebGL context is lost' : null;
  return {
    kind: 'webgl',
    backend: 'webgl2',
    origin: 'bottom-left',
    renderer,
    unreadable,
    settledLoss: async () => unreadable(),
    drawingBuffer: () => drawingBufferOf(renderer),
    target: (width, height) => new WebGLRenderTarget(width, height, targetOptions()),
    read: async (target, region) => {
      // WebGL counts rows from the bottom.
      const y = target.height - region.y - region.height;
      const size = region.width * region.height * 4;
      // `readRenderTargetPixels` returns WITHOUT reading when the framebuffer
      // is incomplete, its format cannot be read or the context is lost, and
      // a buffer it never wrote would hash as pixels. So the region is read
      // into two buffers filled with different bytes: a read that happened
      // leaves them equal, one that did not leaves each its own fill.
      const reads = [new Uint8Array(size), new Uint8Array(size).fill(0xff)];
      for (const data of reads) {
        renderer.readRenderTargetPixels(
          target as WebGLRenderTarget,
          region.x,
          y,
          region.width,
          region.height,
          data
        );
      }
      if (!sameBytes(reads[0], reads[1])) {
        throw new Error(
          'three.js read nothing from the render target (its framebuffer is incomplete or unreadable, or the context is lost)'
        );
      }
      return reads[0];
    },
  };
}

function webgpuDriver(renderer: WebGPURendererLike): ReadbackDriver | null {
  const backend = renderer.backend;
  if (backend.isWebGLBackend) {
    const gl = backend.gl;
    if (!gl || typeof gl.isContextLost !== 'function') return null;
    const unreadable = () => {
      if (renderer._isDeviceLost === true) return 'three.js reports the WebGL2 context lost';
      return gl.isContextLost() ? 'the WebGL2 context is lost' : null;
    };
    return {
      kind: 'webgpu-webgl2',
      backend: 'webgl2',
      origin: 'bottom-left',
      renderer,
      unreadable,
      settledLoss: async () => unreadable(),
      drawingBuffer: () => drawingBufferOf(renderer),
      target: (width, height) => new RenderTarget(width, height, targetOptions()),
      read: async (target, region) => {
        // The WebGL2 backend reads with `readPixels`: rows counted from the bottom.
        const y = target.height - region.y - region.height;
        const view = await renderer.readRenderTargetPixelsAsync(
          target,
          region.x,
          y,
          region.width,
          region.height
        );
        return asRgbaBytes(view, region);
      },
    };
  }
  if (!backend.isWebGPUBackend) return null;
  const device = backend.device;
  if (device && typeof device.lost?.then === 'function') watchDevice(device);
  const unreadable = () => {
    if (!device) return 'the WebGPU backend has no device';
    if (renderer._isDeviceLost === true) return 'three.js reports the WebGPU device lost';
    return deviceLoss.get(device) ?? null;
  };
  return {
    kind: 'webgpu',
    backend: 'webgpu',
    origin: 'top-left',
    renderer,
    unreadable,
    settledLoss: async () => {
      // A `lost` promise that had already settled when it was first watched
      // runs its handler on the next microtask turn: let it.
      await Promise.resolve();
      await Promise.resolve();
      return unreadable();
    },
    drawingBuffer: () => drawingBufferOf(renderer),
    target: (width, height) => new RenderTarget(width, height, targetOptions()),
    read: async (target, region) => {
      const view = await renderer.readRenderTargetPixelsAsync(
        target,
        region.x,
        region.y,
        region.width,
        region.height
      );
      return asRgbaBytes(view, region);
    },
  };
}

/** The driver for `gl`, or `null` when it is not a renderer the readback can drive. */
export function readbackDriver(gl: unknown): ReadbackDriver | null {
  if (!gl || typeof gl !== 'object') return null;
  const renderer = gl as Partial<WebGLRendererLike> & Partial<WebGPURendererLike>;
  if (
    renderer.isWebGPURenderer === true &&
    renderer.backend &&
    typeof renderer.readRenderTargetPixelsAsync === 'function'
  ) {
    return webgpuDriver(renderer as WebGPURendererLike);
  }
  if (
    renderer.isWebGLRenderer === true &&
    typeof renderer.getContext === 'function' &&
    typeof renderer.readRenderTargetPixels === 'function'
  ) {
    return webglDriver(renderer as WebGLRendererLike);
  }
  return null;
}

/**
 * The three renders, in ONE synchronous block: the scene with the entity, the
 * scene with only the entity hidden (the ablation), and the scene with the
 * entity again (the stability control). The entity is restored before this
 * returns, and nothing here awaits, so no frame the page displays ever lacks
 * it. The renderer's own target and `autoClear` are restored too.
 */
export function renderAblation(
  driver: ReadbackDriver,
  targets: readonly [RenderTarget, RenderTarget, RenderTarget],
  scene: Object3D,
  camera: Camera,
  entity: Object3D
): void {
  const renderer = driver.renderer;
  const previousTarget = renderer.getRenderTarget() as RenderTarget | null;
  const previousAutoClear = renderer.autoClear;
  const wasVisible = entity.visible;
  renderer.autoClear = true;
  try {
    renderer.setRenderTarget(targets[0]);
    renderer.render(scene, camera);
    entity.visible = false; // MUTATION-SITE: readback-ablation
    try {
      renderer.setRenderTarget(targets[1]);
      renderer.render(scene, camera);
    } finally {
      entity.visible = wasVisible;
    }
    renderer.setRenderTarget(targets[2]);
    renderer.render(scene, camera);
  } finally {
    renderer.setRenderTarget(previousTarget);
    renderer.autoClear = previousAutoClear;
  }
}
