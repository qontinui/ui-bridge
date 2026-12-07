/**
 * The GPU half of the readback: which renderers it can drive, the offscreen
 * render target it draws into, how it reads a region of it back, and how it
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
 * included (`webglDriver`). After a failure, a WebGPU device's loss is waited
 * for, up to {@link LOSS_SETTLE_MS}, before the failure is named anything else.
 *
 * {@link watchGpu} is the scene health's passive watch on the same GPU,
 * installed at mount and retried on each health read until it binds: the canvas's WebGL context events, and the WebGPU
 * device's `lost` promise through the loss record the readback reads.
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
import type { SceneGpuHealth, SceneGpuReason, SceneReadbackRegion } from '../types';

/** Samples per pixel of the offscreen target: S1 measured exact hashes at 4x MSAA. */
export const READBACK_SAMPLES = 4;

/**
 * How long a failed WebGPU readback waits for its device's `lost` promise
 * before naming the failure `render-failed` or `read-failed`: one second.
 *
 * A read on a device being destroyed rejects BEFORE the device reads lost:
 * `lost` resolves on the content timeline, after `destroy()` returns. Under
 * lane c (WebGPU on SwiftShader-Vulkan, Chromium 158), a `mapAsync` issued
 * just before `destroy()` rejected first in 20 runs of 20, and `lost` resolved
 * 0.3 ms or less after `destroy()`; the round-2 review's probe saw it pending
 * after one task and resolved by 200 ms. The bound is five times that 200 ms.
 * The wait is paid only after a render threw or a read failed, and ends as
 * soon as `lost` settles: a loss inside the bound reads `context-lost`, and a
 * failure with no loss by then reads as itself once the bound has passed.
 */
export const LOSS_SETTLE_MS = 1000;

interface WebGLContextLike {
  isContextLost(): boolean;
  /** `null` once the context is lost. */
  getContextAttributes?(): { depth?: boolean; stencil?: boolean } | null;
}

/** What every driven renderer offers, read structurally. */
interface RendererCore {
  autoClear: boolean;
  autoClearColor: boolean;
  autoClearDepth: boolean;
  autoClearStencil: boolean;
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
  /** Whether the renderer was made with a depth buffer (three.js's `depth` parameter, Renderer.js:296). */
  depth?: boolean;
  /** Whether the renderer was made with a stencil buffer (three.js's `stencil` parameter). */
  stencil?: boolean;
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
  /**
   * {@link unreadable}, after every already-settled `lost` promise has been
   * seen. When `failed` (a render threw or a read failed), a WebGPU driver
   * whose device does not read lost yet first waits for the device's `lost`
   * promise, up to {@link LOSS_SETTLE_MS}: a read on a device being lost can
   * reject before `lost` settles. A WebGL context reads lost at once.
   */
  settledLoss(failed: boolean): Promise<string | null>;
  /** The drawing buffer, in device pixels. */
  drawingBuffer(): { width: number; height: number };
  /**
   * A new offscreen target: RGBA8, sRGB, 4x MSAA, with a depth buffer exactly
   * when the renderer has one and a stencil buffer exactly when the renderer
   * has one, so the target draws as the renderer's own framebuffer does: an app
   * made with `depth: false` draws in painter's order offscreen as on screen,
   * and an entity a stencil masks on screen is masked offscreen too.
   */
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

/** What {@link watchGpu} reads: health's `gpu` and `gpuReason`. */
export interface GpuHealthReading {
  gpu: SceneGpuHealth;
  gpuReason?: SceneGpuReason;
}

/** A passive watch on one renderer's GPU, installed when a scene mounts. */
export interface GpuWatch {
  /** The GPU's state as the watchers last saw it. Reads nothing from the GPU. */
  read(): GpuHealthReading;
  /** Remove the canvas listeners. A device's `lost` handler cannot be removed and needs no removal. */
  dispose(): void;
}

const UNWATCHED: GpuHealthReading = { gpu: 'unknown', gpuReason: 'unwatched-renderer' };

/**
 * Watch `gl`'s GPU from now on, passively (plan D14): no render, no read, no
 * error scope on any of the app's GPU calls.
 *
 * - A `WebGPURenderer` on its WebGPU backend: its device's `lost` promise,
 *   through the same {@link watchDevice} record the readback refuses
 *   `readback_unavailable` from, so health and the readback name one loss.
 * - A `WebGLRenderer`, or a `WebGPURenderer` on its WebGL2 backend: the
 *   canvas's `webglcontextlost` and `webglcontextrestored` events. A context
 *   already lost when the watch starts reads lost.
 * - Anything else reads `unknown`.
 *
 * Installed at mount, so a snapshot over a lost context or device says so
 * without any readback having been asked for; a watch that could not bind
 * then (no WebGPU device yet) is retried on each health read.
 */
export function watchGpu(gl: unknown, canvas: unknown): GpuWatch {
  if (!gl || typeof gl !== 'object') return { read: () => UNWATCHED, dispose: () => {} };
  const renderer = gl as Partial<WebGLRendererLike> & Partial<WebGPURendererLike>;
  if (renderer.isWebGPURenderer === true && renderer.backend?.isWebGPUBackend) {
    const device = renderer.backend.device;
    if (!device || typeof device.lost?.then !== 'function') {
      return { read: () => UNWATCHED, dispose: () => {} };
    }
    watchDevice(device);
    return {
      read: () =>
        deviceLoss.has(device) ? { gpu: 'lost', gpuReason: 'device-lost' } : { gpu: 'ok' },
      dispose: () => {},
    };
  }
  let context: WebGLContextLike | undefined;
  if (renderer.isWebGPURenderer === true && renderer.backend?.isWebGLBackend) {
    context = renderer.backend.gl;
  } else if (renderer.isWebGLRenderer === true && typeof renderer.getContext === 'function') {
    context = renderer.getContext();
  } else {
    return { read: () => UNWATCHED, dispose: () => {} };
  }
  const target = canvas as Partial<EventTarget> | null;
  if (
    !target ||
    typeof target.addEventListener !== 'function' ||
    typeof target.removeEventListener !== 'function'
  ) {
    return { read: () => UNWATCHED, dispose: () => {} };
  }
  let lost = typeof context?.isContextLost === 'function' && context.isContextLost() === true;
  const onLost = () => {
    lost = true;
  };
  const onRestored = () => {
    lost = false;
  };
  target.addEventListener('webglcontextlost', onLost);
  target.addEventListener('webglcontextrestored', onRestored);
  return {
    read: () => (lost ? { gpu: 'lost', gpuReason: 'context-lost' } : { gpu: 'ok' }),
    dispose: () => {
      target.removeEventListener?.('webglcontextlost', onLost);
      target.removeEventListener?.('webglcontextrestored', onRestored);
    },
  };
}

/** Settles when `device`'s `lost` promise settles, or after `ms`, whichever is first. */
function lostWithin(device: GPUDeviceLike, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const settle = () => {
      clearTimeout(timer);
      resolve();
    };
    device.lost.then(settle, settle);
  });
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

/** The renderer's own framebuffer: whether it has a depth buffer and a stencil buffer. */
interface FramebufferBuffers {
  depth: boolean;
  stencil: boolean;
}

function targetOptions({ depth, stencil }: FramebufferBuffers) {
  return {
    samples: READBACK_SAMPLES,
    colorSpace: SRGBColorSpace,
    type: UnsignedByteType,
    depthBuffer: depth,
    stencilBuffer: stencil,
  };
}

/**
 * Whether a WebGL context was made with a depth buffer and with a stencil
 * buffer (its `depth` and `stencil` attributes). A lost one answers `null`:
 * neither.
 */
function contextBuffers(gl: WebGLContextLike): FramebufferBuffers {
  const attributes =
    typeof gl.getContextAttributes === 'function' ? gl.getContextAttributes() : null;
  return { depth: attributes?.depth === true, stencil: attributes?.stencil === true };
}

/** Whether a WebGPURenderer was made with a depth buffer and with a stencil buffer. */
function rendererBuffers(renderer: WebGPURendererLike): FramebufferBuffers {
  return { depth: renderer.depth === true, stencil: renderer.stencil === true };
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
    target: (width, height) =>
      new WebGLRenderTarget(width, height, targetOptions(contextBuffers(renderer.getContext()))),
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
      target: (width, height) =>
        new RenderTarget(width, height, targetOptions(rendererBuffers(renderer))),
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
    settledLoss: async (failed) => {
      // A `lost` promise that had already settled when it was first watched
      // runs its handler on the next microtask turn: let it.
      await Promise.resolve();
      await Promise.resolve();
      const lost = unreadable();
      if (lost !== null || !failed || !device || typeof device.lost?.then !== 'function') {
        return lost;
      }
      // The failure may be the loss, ahead of it: `watchDevice`'s handler,
      // attached first, has recorded it by the time this wait ends.
      await lostWithin(device, LOSS_SETTLE_MS);
      return unreadable();
    },
    drawingBuffer: () => drawingBufferOf(renderer),
    target: (width, height) =>
      new RenderTarget(width, height, targetOptions(rendererBuffers(renderer))),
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

/** What {@link renderAblation} hands back. */
export interface AblationReads {
  /**
   * One read per render that completed, in render order: with the entity, the
   * ablation, then the repeat. Each was issued right after its own render.
   */
  reads: Promise<Uint8Array>[];
  /** What a render threw, or `null` when all three completed. */
  failure: { error: unknown } | null;
}

/**
 * The three renders and their reads, in ONE synchronous block and into ONE
 * reused target: the scene with the entity, the scene with only the entity
 * hidden (the ablation), and the scene with the entity again (the stability
 * control). Each read is ISSUED right after its render, before the next render
 * draws over the target; the caller awaits the reads only after this returns.
 * The entity, the renderer's own target and its clear flags are restored
 * before this returns, and nothing here awaits, so no frame the page displays
 * ever lacks the entity. A render that throws ends the block: the reads issued
 * before it are returned with the error, for the caller to settle.
 *
 * Every clear flag is forced on, so each render starts from a cleared target:
 * an app that turned `autoClearColor` off would otherwise leave one render's
 * pixels under the next.
 */
export function renderAblation(
  driver: ReadbackDriver,
  target: RenderTarget,
  scene: Object3D,
  camera: Camera,
  entity: Object3D,
  region: SceneReadbackRegion
): AblationReads {
  const renderer = driver.renderer;
  const previousTarget = renderer.getRenderTarget() as RenderTarget | null;
  const { autoClear, autoClearColor, autoClearDepth, autoClearStencil } = renderer;
  const wasVisible = entity.visible;
  const reads: Promise<Uint8Array>[] = [];
  let failure: AblationReads['failure'] = null;
  // An issued read holds its own render's pixels although the next render
  // draws over the same target: every three.js r187 read path puts its copy on
  // the GPU's command stream synchronously, before its first await, and the
  // GPU runs that stream in order.
  // - WebGLRenderer: `readRenderTargetPixels` (WebGLRenderer.js:3158) is
  //   synchronous; its `readPixels` returns with the bytes.
  // - WebGPURenderer on WebGPU: `readRenderTargetPixelsAsync` (Renderer.js:3576)
  //   calls `WebGPUBackend.copyTextureToBuffer` (WebGPUBackend.js:2609), and
  //   `WebGPUTextureUtils.copyTextureToBuffer` submits the copy
  //   (WebGPUTextureUtils.js:855) before its first await, `mapAsync` (:857).
  // - WebGPURenderer on WebGL2: `WebGLBackend.copyTextureToBuffer`
  //   (WebGLBackend.js:1486) reads into a pixel-pack buffer (`readPixels`,
  //   WebGLTextureUtils.js:1336) before its first await, the fence (:1339).
  // The smokes are what catch a three.js upgrade that breaks this ordering: a
  // read that ran after the next render would hash that render, and a visible
  // entity would read `differs: false` (S-2, S-3; the readback-read-order
  // mutant, scripts/mutation-check.mjs, shows they do).
  //
  // The target is set before EVERY render, not once. WebGLRenderer's read
  // leaves the target's single-sample (resolve) framebuffer bound when it
  // returns (WebGLRenderer.js:3220), not the multisampled one
  // `setRenderTarget` binds (:3051). A render after it would draw into the
  // resolve texture, and the resolve that ends the render (:1811) would then
  // blit the multisampled buffer, still holding the render before, over it:
  // every read would hash the first render, and S-2 and S-3 read `equal` on
  // the WebGL leg.
  const renderAndRead = () => {
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    reads.push(driver.read(target, region)); // MUTATION-SITE: readback-read-order
  };
  renderer.autoClear = true;
  renderer.autoClearColor = true;
  renderer.autoClearDepth = true;
  renderer.autoClearStencil = true;
  try {
    renderAndRead();
    entity.visible = false; // MUTATION-SITE: readback-ablation
    try {
      renderAndRead();
    } finally {
      entity.visible = wasVisible;
    }
    renderAndRead();
  } catch (error) {
    failure = { error };
  } finally {
    renderer.setRenderTarget(previousTarget);
    renderer.autoClear = autoClear;
    renderer.autoClearColor = autoClearColor;
    renderer.autoClearDepth = autoClearDepth;
    renderer.autoClearStencil = autoClearStencil;
  }
  return { reads, failure };
}
