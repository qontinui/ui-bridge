/**
 * The scene's freshness token (plan 2026-12-06 Phase 5, D10).
 *
 * The token hashes what an agent's read of the scene was taken against: the
 * scene id, the bridge's frame, the world clock's tick and the camera pose. It
 * is served as `provenance.token`. Every scene component action accepts an
 * optional `ifToken`: when the caller passes one and it is not the current
 * token, the action is refused `scene_token_stale`, with both tokens, before
 * its handler runs, so an agent never acts on a camera or a tick that moved
 * since it read the scene. Without `ifToken` nothing is checked.
 *
 * On an unfrozen scene that renders continuously the frame moves every frame,
 * so the token goes stale every frame, by design: freeze first, as gating runs
 * already must.
 *
 * Entity custom actions are NOT wrapped: their parameters belong to the app
 * and are validated against the app's schema, where a reserved `ifToken`
 * would collide (D10).
 */
import type { SceneCameraProvenance } from '../types';
import { SceneActionRefusal } from './refusal';
import type { SceneComponentAction } from './runtimes';

/** What the token is computed over. */
export interface SceneTokenInput {
  sceneId: string;
  frame: number;
  worldTick: number | null;
  camera: SceneCameraProvenance;
}

/**
 * A 64-bit non-cryptographic hash of `text` (two 32-bit multiply-xorshift
 * lanes), as 16 hex digits. Deterministic across engines: it reads only UTF-16
 * code units and uses only 32-bit integer arithmetic.
 */
export function hash64(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/** The freshness token of a scene reading. */
export function sceneToken(input: SceneTokenInput): string {
  const c = input.camera;
  return hash64(
    JSON.stringify([
      input.sceneId,
      input.frame,
      input.worldTick, // MUTATION-SITE: oracle-token-tick
      c.type,
      c.position, // MUTATION-SITE: oracle-token-camera
      c.quaternion,
      c.fov ?? null,
      c.near,
      c.far,
      c.zoom,
    ])
  );
}

/** The `ifToken` parameter every scene component action's schema gains. */
export const IF_TOKEN_SCHEMA = {
  type: 'string',
  description:
    "The scene's `provenance.token` as last read. When it is not the current token, the action is refused `scene_token_stale` before it acts.",
} as const;

/** Marks an action this module already wrapped, so no action is wrapped twice. */
const WRAPPED = Symbol.for('@qontinui/ui-bridge-scene/freshness-wrapped');

type Wrapped = SceneComponentAction & { [WRAPPED]?: true };

/** `params` without its `ifToken` key; any other value is passed as it is. */
function withoutIfToken(params: unknown): unknown {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return params;
  if (!Object.prototype.hasOwnProperty.call(params, 'ifToken')) return params;
  const rest: Record<string, unknown> = { ...(params as Record<string, unknown>) };
  delete rest.ifToken;
  return rest;
}

/** The action's schema with `ifToken` among its properties. */
function schemaWithIfToken(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  const base = schema ?? { type: 'object' };
  const properties = (base.properties as Record<string, unknown> | undefined) ?? {};
  return { ...base, properties: { ...properties, ifToken: IF_TOKEN_SCHEMA } };
}

/**
 * Wrap one scene component action with the freshness check. An action already
 * wrapped is returned as it is. The wrapped handler reads `ifToken`, refuses
 * a stale one before the action's own handler runs, and hands that handler the
 * params without `ifToken`, so an action that refuses unknown parameters (as
 * `expect` does) still accepts the call.
 */
export function withFreshness(
  action: SceneComponentAction,
  currentToken: () => string
): SceneComponentAction {
  if ((action as Wrapped)[WRAPPED]) return action;
  const inner = action.handler;
  const wrapped: Wrapped = {
    ...action,
    paramSchema: schemaWithIfToken(action.paramSchema),
    handler: (params, options) => {
      const ifToken = (params as { ifToken?: unknown } | null | undefined)?.ifToken;
      if (ifToken !== undefined) {
        if (typeof ifToken !== 'string') {
          throw new SceneActionRefusal('invalid_params', '"ifToken" must be a string', {
            param: 'ifToken',
          });
        }
        const current = currentToken(); // MUTATION-SITE: oracle-stale-token
        if (ifToken !== current) {
          // The claim anchor of plan 2026-12-06 Phase 5.
          throw new SceneActionRefusal(
            'scene_token_stale',
            `the scene moved since token ${ifToken} was read (now ${current}); read the scene again`,
            { expected: ifToken, current }
          );
        }
      }
      return inner(withoutIfToken(params), options);
    },
  };
  Object.defineProperty(wrapped, WRAPPED, { value: true, enumerable: false });
  return wrapped;
}
