/**
 * Readback (plan D2): did this entity put pixels in its screen region? Read
 * from the GPU, never from the canvas.
 *
 * The scene is drawn three times into one offscreen render target the size of
 * the drawing buffer, with the scene's own camera (`gpu.ts`,
 * `renderAblation`): with the entity, with ONLY the entity hidden (the
 * ablation), and with the entity again (the stability control), the region
 * read back right after each render. The region is the entity's projected
 * bounds relative to the canvas, times the drawing buffer's own device pixels
 * per CSS pixel (`region.ts`), never the dpr the app's framework reports, which
 * an app that sets its renderer's pixel ratio itself leaves stale. Each read is
 * hashed with core's `hashPixelRegion` (SHA-256 of the RGBA rows, top to
 * bottom).
 *
 * - The two with-entity hashes differ: the same state did not render the same
 *   twice. The reading is UNKNOWN (`differs: null`) and carries both hashes.
 * - Otherwise `differs` is whether the with-entity hash differs from the
 *   ablation's: `true` when the entity drew in its region, `false` when it
 *   did not (an entity fully behind a wall).
 *
 * Nothing the page displays changes: the entity is hidden and restored inside
 * one synchronous block, the reads issued there are awaited only after it, the
 * app's renderer is never asked for `preserveDrawingBuffer`, and the canvas is
 * never read (`toDataURL` and core's media snapshot are not used).
 *
 * Refusals, in the order a caller can act on them; a refusal never carries a
 * hash:
 * - `entity_not_found`: no such entity in the scene;
 * - `entity_offscreen`: the entity has no region on screen. It is
 *   `offscreen` or `hidden`; it has no projected bounds, as an `unmeasured`
 *   entity with no box has none; or its bounds have no render-target region
 *   (`targetRegion`): none of them inside the target, or the part inside
 *   within 1e-6 device px of one line along pixel edges;
 * - `readback_redacted`: the scene's host is inside a `data-bridge-redact`
 *   boundary;
 * - `readback_requires_renderer`: no GPU renderer that identifies itself (L0:
 *   the test renderer's mock context, jsdom), or one the readback cannot drive;
 * - `readback_unavailable`: an identified renderer whose context or device
 *   cannot be read. Its `reason` (`SceneReadbackUnavailableReason`) says
 *   why: `context-lost` (a lost WebGL context, a lost or destroyed WebGPU
 *   device, before or during the readback; after a render or read failed, a
 *   WebGPU device's loss is waited for, because a read can fail before the
 *   device reads lost), `loss-unsettled` (a WebGPU render or read failed and
 *   the wait for the device's loss report ended with none: at the caller's
 *   abort, a component action's `timeoutMs`, or at `LOSS_REPORT_CEILING_MS`,
 *   10 000 ms, when there is no `timeoutMs`; whether the device is lost is not
 *   known, and `failure`, `waitedMs` and `ended` say what failed, how long the
 *   loss was waited for in ms, and which end came first), `render-failed`
 *   (the WebGL renderer threw drawing the target, its context not lost),
 *   `read-failed` (a WebGL read rejected, came back the wrong size, or read
 *   nothing, its context not lost), `no-drawing-buffer`,
 *   `scale-mismatch` (no one pixel ratio sizes the drawing buffer from the
 *   canvas's CSS size, so where the bounds fall in it is not known), or the
 *   hash's own refusal (`sha256_unavailable` where there is no
 *   `crypto.subtle`). A lost context reads back zeros, and zeros would read as
 *   `differs: false`.
 *
 * Each completed readback, `unknown` included, is told to `request.record`:
 * the scene's health keeps the last one (`health.ts`). A refusal is not.
 *
 * `capabilities.readback` (`readbackAvailable`) is `true` wherever a WebGL2 or
 * WebGPU renderer that identifies itself is present.
 */
import { PixelRegionHashError, hashPixelRegion, verdictOf } from '@qontinui/ui-bridge';
import type { Camera, Object3D } from 'three';
import type { RendererIdentity } from '../provenance/provenance';
import { SceneActionRefusal } from '../registry/refusal';
import type {
  SceneEntityEntry,
  SceneProvenance,
  SceneReadback,
  SceneReadbackReading,
  SceneReadbackRegion,
  SceneReadbackUnavailableReason,
} from '../types';
import { readbackDriver, renderAblation, type ReadbackDriver, type SettledLoss } from './gpu';
import type { ReadbackOutcome } from './health';
import { bufferScale, targetRegion } from './region';

/** Whether readback can run on `gl`: a WebGL2 or WebGPU renderer that identifies itself. */
export function readbackAvailable(gl: unknown, identity: RendererIdentity): boolean {
  return identity.renderer !== null && identity.backend !== 'none' && readbackDriver(gl) !== null;
}

/** What one readback reads: the entity, its scene, and where the canvas sits. */
export interface ReadbackRequest {
  entityId: string;
  /**
   * Where the entity is on screen, as this read measured it (its scene-entry
   * row carries the same two fields); `undefined` when there is no such entity.
   */
  entity: Pick<SceneEntityEntry, 'projectedBounds' | 'visibility'> | undefined;
  /** The entity's three.js object: the one the ablation hides. */
  object: Object3D | undefined;
  /** The element whose redaction verdict covers the scene. */
  host: HTMLElement;
  /** The renderer's identity and the scene's frame, as provenance reports them. */
  provenance: RendererIdentity & Pick<SceneProvenance, 'frame'>;
  scene: Object3D;
  camera: Camera;
  /** The renderer. */
  gl: unknown;
  /** The canvas: its top-left corner in viewport CSS pixels, and its CSS size. */
  canvas: { left: number; top: number; width: number; height: number };
  /**
   * Told each COMPLETED readback (a verdict, `unknown` included; never a
   * refusal), for the scene's health (`health.ts`).
   */
  record?: (outcome: ReadbackOutcome) => void;
  /**
   * The caller's abandonment: a component action's handler signal, which
   * aborts at the caller's `timeoutMs`. It ends the wait for a WebGPU loss
   * report after a failure (`loss-unsettled`, `ended: 'aborted'`), so the
   * readback, and the render target it holds, end when the caller stops
   * waiting. Omitted: that wait ends at `LOSS_REPORT_CEILING_MS`.
   */
  signal?: AbortSignal;
}

/** What `loss-unsettled` adds to a `readback_unavailable` refusal. */
interface LossUnsettledFields {
  /** What failed: a render threw, or a read failed. */
  failure: 'render' | 'read';
  /** How long the device's loss report was waited for, in milliseconds. */
  waitedMs: number;
  /** Which end of the wait came first: the ceiling, or the caller's abort. */
  ended: 'ceiling' | 'aborted';
}

/**
 * Refuse `readback_unavailable`. The machine-readable why is `reason`, never
 * `cause`: core keeps an error's `cause` as plumbing and drops it from the
 * refusal's fields.
 */
function unavailable(
  entityId: string,
  renderer: string,
  reason: SceneReadbackUnavailableReason,
  message: string,
  fields?: LossUnsettledFields
): never {
  throw new SceneActionRefusal('readback_unavailable', message, {
    entityId,
    renderer,
    reason,
    ...fields,
  });
}

/**
 * Refuse what can be refused before any GPU work, in the order a caller can
 * act on it: the entity, its place on screen, the redaction boundary, then the
 * renderer. Returns the renderer's driver when nothing is refused.
 */
function admit(request: ReadbackRequest): {
  entity: NonNullable<ReadbackRequest['entity']>;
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
  const { entityId, provenance, canvas } = request;
  const { entity, object, driver, renderer } = admit(request);
  const refuse = (
    reason: SceneReadbackUnavailableReason,
    message: string,
    fields?: LossUnsettledFields
  ): never => unavailable(entityId, renderer, reason, message, fields);

  const lostBefore = driver.unreadable(); // MUTATION-SITE: readback-loss-before
  if (lostBefore !== null) refuse('context-lost', `${lostBefore}: its pixels cannot be read`);
  const buffer = driver.drawingBuffer();
  if (!(buffer.width > 0 && buffer.height > 0)) {
    refuse('no-drawing-buffer', 'the drawing buffer has no pixels');
  }
  const scale = bufferScale(canvas, buffer);
  if (scale === null) {
    refuse(
      'scale-mismatch',
      `the drawing buffer (${buffer.width} x ${buffer.height} device px) is not the canvas (${canvas.width} x ${canvas.height} CSS px) at any one pixel ratio, so where the entity falls in it is not known`
    );
  }
  const region = targetRegion(
    entity.projectedBounds as NonNullable<SceneEntityEntry['projectedBounds']>,
    canvas,
    scale as NonNullable<typeof scale>,
    buffer
  );
  if (region === null) {
    throw new SceneActionRefusal(
      'entity_offscreen',
      `entity "${entityId}" has no region in the drawing buffer`,
      { entityId, visibility: entity.visibility }
    );
  }

  const target = driver.target(buffer.width, buffer.height);
  try {
    const { reads, failure } = renderAblation(
      driver,
      target,
      request.scene,
      request.camera,
      object,
      region
    );
    // Every read issued settles before the target is disposed in `finally`,
    // the reads a failed render left behind included.
    const settled = await Promise.allSettled(reads);
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    // A context lost before or during the renders is named as such, whatever
    // else failed with it: a render that threw drew nothing more to read, and
    // a read on a lost device fails. After a failure the driver waits for a
    // WebGPU loss report, since a read can reject before its device reads
    // lost: until it comes, the caller aborts, or LOSS_REPORT_CEILING_MS
    // passes (`gpu.ts`). A wait that ended with no report is UNKNOWN
    // (`loss-unsettled`), never the failure's own name: no report yet is not
    // no loss.
    const afterFailure = failure !== null || failed !== undefined;
    const loss: SettledLoss = await driver.settledLoss(afterFailure, request.signal); // MUTATION-SITE: readback-loss-after
    if (loss.state === 'lost') refuse('context-lost', `${loss.why}: its pixels cannot be read`);
    const failureText = failure
      ? `the readback's render failed: ${messageOf(failure.error)}`
      : failed
        ? `the pixel read failed: ${messageOf(failed.reason)}`
        : null;
    if (loss.state === 'unsettled' && failureText !== null) {
      const { waitedMs, ended } = loss;
      const end = ended === 'ceiling' ? 'the wait reached its ceiling' : 'the caller abandoned it';
      const why = `${failureText}; no device loss was reported in the ${waitedMs} ms the readback waited (${end}), so whether the WebGPU device is lost is unknown`;
      const fields = { failure: failure ? 'render' : 'read', waitedMs, ended } as const;
      refuse('loss-unsettled', why, fields); // MUTATION-SITE: readback-loss-unsettled
    }
    if (failure) refuse('render-failed', failureText as string);
    if (failed) refuse('read-failed', failureText as string);
    const pixels = (settled as PromiseFulfilledResult<Uint8Array>[]).map((r) => r.value);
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
    const answer: SceneReadback = !stable
      ? { ...reading, verdict: 'unknown', differs: null, unknownReason: 'unstable' }
      : withEntity !== ablation
        ? { ...reading, verdict: 'differs', differs: true }
        : { ...reading, verdict: 'equal', differs: false };
    request.record?.({
      entityId,
      frame: provenance.frame,
      visibility: entity.visibility,
      differs: answer.differs,
    });
    return answer;
  } finally {
    target.dispose();
  }
}
