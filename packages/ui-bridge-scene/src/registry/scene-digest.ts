/**
 * The scene's contribution to the semantic snapshot (`GET /ai/snapshot`) and
 * its diff (`GET /ai/diff`) (plan 2026-12-06 Phase 5, D10).
 *
 * Contributed as `scene:<sceneId>`:
 * - a summary: visible and total entities per kind, how many are disabled
 *   when any is, the camera, the tick and whether the scene is frozen;
 * - a digest over the sorted `(id, visibility, occludedBy, position rounded to
 *   1e-3, kind, state)` tuples, the camera's position, quaternion, fov and
 *   zoom, and the world tick, so the diff reports a change when one of those
 *   changes: an entity comes or goes, or its rounded position, visibility,
 *   `occludedBy`, kind or served state (its `enabled` and the values it
 *   serves) changes, the camera's position, quaternion, fov or zoom changes
 *   (the snapshot rounds them to 1e-6), or the tick advances, and never on a
 *   bare frame. The kind and state come from the redacted entry, so a
 *   redacting host's values reach the digest only as `[REDACTED]`, and a
 *   change to them is not reported (Phase 7, D12). `occludedBy` is a name, and
 *   two occluders can give the same one (the README's glass section says how),
 *   so an entity whose occluder changes to another of the same name changes
 *   nothing here;
 * - scalar facts the diff names when they change.
 *
 * Everything is built from the scene's snapshot entry, which is already
 * scrubbed by the host's redaction verdict: inside a `data-bridge-redact`
 * boundary, kinds read `[REDACTED]` and no label is ever read.
 */
import type { UIBridgeRegistry, SemanticContribution } from '@qontinui/ui-bridge';
import type { SceneEntry, SceneVisibility } from '../types';
import { hash64 } from './scene-freshness';

const VISIBILITIES: readonly SceneVisibility[] = [
  'visible',
  'occluded',
  'offscreen',
  'hidden',
  'sub-pixel',
  'unmeasured',
];

/** The contribution's name for scene `sceneId`. */
export function sceneContributionName(sceneId: string): string {
  return `scene:${sceneId}`;
}

function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * An entity's served values as sorted `[key, value]` pairs, so the app's key
 * order does not move the digest; a redacted entry's sentinel stays as it is.
 */
function sortedValues(values: Readonly<Record<string, unknown>> | string): unknown {
  if (typeof values === 'string') return values;
  return Object.keys(values)
    .sort()
    .map((k) => [k, values[k]]);
}

/** Scene `entry`'s semantic contribution. */
export function sceneContribution(entry: SceneEntry): SemanticContribution {
  const { provenance: p, entities } = entry;
  const tuples = entities
    .map(
      (e) =>
        [
          e.id,
          e.visibility,
          e.occludedBy ?? null,
          e.transform.position.map(round3),
          e.kind,
          e.state ? [e.state.enabled, sortedValues(e.state.values)] : null,
        ] as const
    )
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const digest = hash64(
    JSON.stringify([
      tuples,
      p.camera.position,
      p.camera.quaternion,
      p.camera.fov ?? null,
      p.camera.zoom,
      p.worldTick,
    ])
  );

  const byVisibility = new Map<SceneVisibility, number>();
  let disabled = 0;
  const byKind = new Map<string, { visible: number; total: number }>();
  for (const e of entities) {
    byVisibility.set(e.visibility, (byVisibility.get(e.visibility) ?? 0) + 1);
    if (e.state?.enabled === false) disabled++;
    const k = byKind.get(e.kind) ?? { visible: 0, total: 0 };
    k.total++;
    if (e.visibility === 'visible') k.visible++;
    byKind.set(e.kind, k);
  }
  const visible = byVisibility.get('visible') ?? 0;
  const kinds = [...byKind.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([kind, n]) => `${kind} ${n.visible}/${n.total}`)
    .join(', ');
  const cam = p.camera.position.map(round3).join(', ');
  const summary =
    `Scene ${entry.sceneId}: ${visible} of ${entities.length} entities visible` +
    (kinds ? ` (${kinds})` : '') +
    (disabled > 0 ? `; ${disabled} disabled` : '') +
    `; ${p.camera.type} at [${cam}]` +
    `; tick ${p.worldTick === null ? 'none' : p.worldTick}` +
    (p.frozen ? '; frozen' : '') +
    '.';

  const facts: SemanticContribution['facts'] = {
    sceneId: entry.sceneId,
    entities: entities.length,
    disabled,
    frozen: p.frozen,
    worldTick: p.worldTick,
    camera: JSON.stringify([p.camera.position, p.camera.quaternion]),
  };
  for (const v of VISIBILITIES) facts[v] = byVisibility.get(v) ?? 0;
  for (const [kind, n] of byKind) facts[`kind:${kind}`] = `${n.visible}/${n.total}`;
  return { summary, digest, facts };
}

/**
 * Register scene `sceneId`'s contribution on `registry`, read from `entry()`
 * at each semantic snapshot. Returns the unregistration.
 */
export function registerSceneDigest(
  registry: UIBridgeRegistry,
  sceneId: string,
  entry: () => SceneEntry
): () => void {
  // The claim anchor of plan 2026-12-06 Phase 5.
  return registry.registerSemanticContributor(sceneContributionName(sceneId), () =>
    sceneContribution(entry())
  );
}
