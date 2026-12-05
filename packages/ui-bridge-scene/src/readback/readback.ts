/**
 * Readback: whether this scene can hash an entity's pixels, and the refusal
 * when it cannot.
 *
 * A pixel hash is only comparable on a known renderer, so readback needs a
 * renderer that identifies itself. Without one (L0: the test renderer's mock
 * context, jsdom) the answer is `readback_requires_renderer`. This build has
 * no render-target readback path, so with an identified renderer the answer
 * is `readback_unavailable`; `capabilities.readback` reads `false` either way
 * and never claims a capability the build does not have.
 */
import { verdictOf } from '@qontinui/ui-bridge';
import { SceneActionRefusal } from '../registry/refusal';
import type { SceneEntityEntry, SceneProvenance } from '../types';

/** Whether readback can run here: `false` in this build (see the module note). */
export const READBACK_AVAILABLE = false;

/**
 * Refuse a readback of `entity` (or of an id that is not an entity), in the
 * order a caller can act on: the entity, its place on screen, the redaction
 * boundary, then the renderer.
 */
export function refuseReadback(
  entityId: string,
  entity: SceneEntityEntry | undefined,
  host: HTMLElement,
  provenance: Pick<SceneProvenance, 'renderer' | 'rendererReason'>
): never {
  if (!entity) {
    throw new SceneActionRefusal('entity_not_found', `no entity "${entityId}" in this scene`, {
      entityId,
    });
  }
  if (entity.projectedBounds === null) {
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
  throw new SceneActionRefusal(
    'readback_unavailable',
    `this build of @qontinui/ui-bridge-scene has no render-target readback path`,
    { entityId, renderer: provenance.renderer }
  );
}
