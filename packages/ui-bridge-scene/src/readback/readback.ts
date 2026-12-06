/**
 * Readback (plan D2): did this entity put pixels in its screen region? Read
 * from the GPU, never from the canvas.
 *
 * The scene is drawn three times into offscreen render targets the size of
 * the drawing buffer, with the scene's own camera (`gpu.ts`,
 * `renderAblation`): with the entity, with ONLY the entity hidden (the
 * ablation), and with the entity again (the stability control). The region —
 * the entity's projected bounds relative to the canvas, times the `dpr`
 * (`region.ts`) — is read back from each and hashed with core's
 * `hashPixelRegion` (SHA-256 of the RGBA rows, top to bottom).
 *
 * - The two with-entity hashes differ: the same state did not render the same
 *   twice. The reading is UNKNOWN (`differs: null`) and carries both hashes.
 * - Otherwise `differs` is whether the with-entity hash differs from the
 *   ablation's: `true` when the entity drew in its region, `false` when it
 *   did not (an entity fully behind a wall).
 *
 * Nothing the page displays changes: the entity is hidden and restored inside
 * one synchronous block, the asynchronous reads are awaited only after it, the
 * app's renderer is never asked for `preserveDrawingBuffer`, and the canvas is
 * never read (`toDataURL` and core's media snapshot are not used).
 *
 * Refusals, in the order a caller can act on them; a refusal never carries a
 * hash:
 * - `entity_not_found`: no such entity in the scene;
 * - `entity_offscreen`: the entity has no region on screen (`offscreen`,
 *   `hidden`, or no whole render-target pixel inside its bounds);
 * - `readback_redacted`: the scene's host is inside a `data-bridge-redact`
 *   boundary;
 * - `readback_requires_renderer`: no GPU renderer that identifies itself (L0:
 *   the test renderer's mock context, jsdom), or one the readback cannot drive;
 * - `readback_unavailable`: an identified renderer whose context or device
 *   cannot be read. Its `reason` says why: `context-lost` (a lost WebGL
 *   context, a lost or destroyed WebGPU device, before or during the
 *   readback), `render-failed` (the renderer threw drawing a target),
 *   `read-failed` (a read rejected, came back the wrong size, or read
 *   nothing), `no-drawing-buffer`, or the hash's own refusal
 *   (`sha256_unavailable` where there is no `crypto.subtle`). A lost context
 *   reads back zeros, and zeros would read as `differs: false`.
 *
 * `capabilities.readback` (`readbackAvailable`) is `true` wherever a WebGL2 or
 * WebGPU renderer that identifies itself is present.
 */
import { PixelRegionHashError, hashPixelRegion, verdictOf } from '@qontinui/ui-bridge';
import type { Camera, Object3D, RenderTarget } from 'three';
import type { RendererIdentity } from '../provenance/provenance';
import { SceneActionRefusal } from '../registry/refusal';
import type {
  SceneEntityEntry,
  SceneProvenance,
  SceneReadback,
  SceneReadbackReading,
  SceneReadbackRegion,
} from '../types';
import { readbackDriver, renderAblation, type ReadbackDriver } from './gpu';
import { targetRegion } from './region';

/** Whether readback can run on `gl`: a WebGL2 or WebGPU renderer that identifies itself. */
export function readbackAvailable(gl: unknown, identity: RendererIdentity): boolean {
  return identity.renderer !== null && identity.backend !== 'none' && readbackDriver(gl) !== null;
}

/** What one readback reads: the entity, its scene, and where the canvas sits. */
export interface ReadbackRequest {
  entityId: string;
  /** The entity's row in this read's scene entry. */
  entity: SceneEntityEntry | undefined;
  /** The entity's three.js object: the one the ablation hides. */
  object: Object3D | undefined;
  /** The element whose redaction verdict covers the scene. */
  host: HTMLElement;
  provenance: SceneProvenance;
  scene: Object3D;
  camera: Camera;
  /** The renderer. */
  gl: unknown;
  /** The viewport's device pixel ratio, as the scene entry reports it. */
  dpr: number;
  /** The canvas's top-left corner, in viewport CSS pixels. */
  canvas: { left: number; top: number };
}

/**
 * Refuse `readback_unavailable`. The machine-readable why is `reason`, never
 * `cause`: core keeps an error's `cause` as plumbing and drops it from the
 * refusal's fields.
 */
function unavailable(entityId: string, renderer: string, reason: string, message: string): never {
  throw new SceneActionRefusal('readback_unavailable', message, { entityId, renderer, reason });
}

/**
 * Refuse what can be refused before any GPU work, in the order a caller can
 * act on it: the entity, its place on screen, the redaction boundary, then the
 * renderer. Returns the renderer's driver when nothing is refused.
 */
function admit(request: ReadbackRequest): {
  entity: SceneEntityEntry;
  object: Object3D;
  driver: ReadbackDriver;
  renderer: string;
} {
  const { entityId, entity, object, host, provenance } = request;
  if (!entity || !object) {
    throw new SceneActionRefusal('entity_not_found', `no entity "${entityId}" in this scene`, {
      entityId,
    });
  }
  if (
    entity.projectedBounds === null ||
    entity.visibility === 'offscreen' ||
    entity.visibility === 'hidden'
  ) {
    throw new SceneActionRefusal(
      'entity_offscreen',
      `entity "${entityId}" has no screen region (${entity.visibility})`,
      { entityId, visibility: entity.visibility }
    );
  }
  const verdict = verdictOf(host);
  if (verdict.value || verdict.content) {
    throw new SceneActionRefusal(
      'readback_redacted',
      `the scene's host is inside a data-bridge-redact boundary`,
      { entityId }
    );
  }
  if (provenance.renderer === null) {
    throw new SceneActionRefusal(
      'readback_requires_renderer',
      `pixel readback needs a GPU renderer that identifies itself (${provenance.rendererReason ?? 'unknown'})`,
      { entityId, rendererReason: provenance.rendererReason }
    );
  }
  const driver = provenance.backend === 'none' ? null : readbackDriver(request.gl);
  if (!driver) {
    throw new SceneActionRefusal(
      'readback_requires_renderer',
      `the scene's renderer (${provenance.renderer}) is not one the readback can drive: a three.js WebGLRenderer or WebGPURenderer`,
      { entityId, rendererReason: 'unsupported-renderer' }
    );
  }
  return { entity, object, driver, renderer: provenance.renderer };
}

async function hashRegion(
  data: Uint8Array,
  region: SceneReadbackRegion,
  origin: 'top-left' | 'bottom-left'
): Promise<string> {
  const { sha256 } = await hashPixelRegion(
    { width: region.width, height: region.height, data, origin },
    { x: 0, y: 0, width: region.width, height: region.height }
  );
  return sha256;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Read entity `request.entityId` back: see the module note. */
export async function readback(request: ReadbackRequest): Promise<SceneReadback> {
  const { entityId, provenance } = request;
  const { entity, object, driver, renderer } = admit(request);
  const refuse = (reason: string, message: string): never =>
    unavailable(entityId, renderer, reason, message);

  const lostBefore = driver.unreadable(); // MUTATION-SITE: readback-loss-before
  if (lostBefore !== null) refuse('context-lost', `${lostBefore}: its pixels cannot be read`);
  const buffer = driver.drawingBuffer();
  if (!(buffer.width > 0 && buffer.height > 0)) {
    refuse('no-drawing-buffer', 'the drawing buffer has no pixels');
  }
  const region = targetRegion(
    entity.projectedBounds as NonNullable<SceneEntityEntry['projectedBounds']>,
    request.canvas,
    request.dpr,
    buffer
  );
  if (region === null) {
    throw new SceneActionRefusal(
      'entity_offscreen',
      `entity "${entityId}" covers no whole pixel of the drawing buffer`,
      { entityId, visibility: entity.visibility }
    );
  }

  const targets: [RenderTarget, RenderTarget, RenderTarget] = [
    driver.target(buffer.width, buffer.height),
    driver.target(buffer.width, buffer.height),
    driver.target(buffer.width, buffer.height),
  ];
  try {
    try {
      renderAblation(driver, targets, request.scene, request.camera, object);
    } catch (error) {
      // A render that threw drew nothing to read. A context lost on the way
      // is named as such.
      const lost = driver.unreadable();
      if (lost !== null) refuse('context-lost', `${lost}: its pixels cannot be read`);
      refuse('render-failed', `the readback's render failed: ${messageOf(error)}`);
    }
    // Every read settles before the targets are disposed in `finally`.
    const reads = await Promise.allSettled(targets.map((t) => driver.read(t, region)));
    const lostAfter = await driver.settledLoss(); // MUTATION-SITE: readback-loss-after
    if (lostAfter !== null) refuse('context-lost', `${lostAfter}: its pixels cannot be read`);
    const failed = reads.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) refuse('read-failed', `the pixel read failed: ${messageOf(failed.reason)}`);
    const pixels = (reads as PromiseFulfilledResult<Uint8Array>[]).map((r) => r.value);
    let hashes: string[];
    try {
      hashes = await Promise.all(pixels.map((data) => hashRegion(data, region, driver.origin)));
    } catch (error) {
      if (error instanceof PixelRegionHashError) {
        refuse(error.code, `the region was not hashed: ${error.message}`);
      }
      throw error;
    }
    const [withEntity, ablation, repeat] = hashes;
    const stable = withEntity === repeat; // MUTATION-SITE: readback-stability
    const reading: SceneReadbackReading = {
      entityId,
      sha256: withEntity,
      backgroundSha256: ablation,
      region,
      target: buffer,
      renderer,
      backend: driver.backend,
      frame: provenance.frame,
      stability: { stable, repeatSha256: repeat },
    };
    if (!stable)
      return { ...reading, verdict: 'unknown', differs: null, unknownReason: 'unstable' };
    return withEntity !== ablation
      ? { ...reading, verdict: 'differs', differs: true }
      : { ...reading, verdict: 'equal', differs: false };
  } finally {
    for (const target of targets) target.dispose();
  }
}
