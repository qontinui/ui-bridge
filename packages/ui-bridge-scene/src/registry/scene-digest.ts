/**
 * The scene's contribution to the semantic snapshot (`GET /ai/snapshot`) and
 * its diff (`GET /ai/diff`) (plan 2026-12-06 Phase 5, D10).
 *
 * Contributed as `scene:<sceneId>`:
 * - a summary: visible and total entities per kind, how many are disabled
 *   when any is, how many registration issues the scene has, per code, when
 *   it has any, the camera, the tick and whether the scene is frozen;
 * - a digest over the sorted `(id, visibility, occludedBy, position,
 *   quaternion, scale, kind, state)` tuples (position, quaternion and scale
 *   rounded to 1e-3; the quaternion's sign is canonical (q and −q are one
 *   rotation)), the camera's position, quaternion (its sign canonical too, on
 *   the snapshot's 1e-6 grid), fov and zoom, the world tick and the scene's
 *   `registrationIssues` (sorted, so the order the runtime lists them in does
 *   not move it), so the diff reports a change when one of those changes: an
 *   entity comes or goes, turns or scales, or its rounded position,
 *   visibility, `occludedBy`, kind or served state (its `enabled` and the
 *   values it serves) changes, the camera's position, quaternion, fov or zoom
 *   changes (the snapshot rounds them to 1e-6), the tick advances, or a
 *   registration issue appears, clears or changes, and never on a bare
 *   frame. While an entity, or an ancestor its world matrix is derived from,
 *   is scaled to 0 on some axis, or its world matrix's determinant computes
 *   to exactly 0 (as for an entity smaller than about 1e-108 on every axis),
 *   the snapshot serves the identity rotation and the length in the world of
 *   each of its local axes (`worldTransform`; no ancestor above an object
 *   whose world matrix the app sets itself, with a `matrixWorldAutoUpdate`
 *   other than true, counts, nor one above such a flag on an object from an
 *   older second copy of three that derives the world matrix whatever the
 *   flag). So a turn or a mirror made then leaves that entity's
 *   tuple as it was unless it changes one of those lengths or the entity's
 *   position, visibility or `occludedBy`; or, beyond a size or a stretch of
 *   about 1e12, rounding noise in those lengths reaches the 1e-3 grid; or,
 *   near 1e-108, or in a matrix made singular by hand, the turn itself
 *   moves the determinant onto or off exactly 0, which changes whether the
 *   rotation is served. The turn still moves the digest through every
 *   other entity's tuple it changes, such as that of an entity it carries.
 *   Rounding noise can also move the digest with no change of pose for an
 *   entity served as `decompose` reads it: one under an ancestor scaled close
 *   to 0, but not to 0, on some axis, with a turn below that scale that tilts
 *   the axis (from a scale of about 1e-13), and one in a matrix made singular
 *   some other way, such as by hand.
 *   The kind and state come from the redacted entry, so a redacting
 *   host's values reach the digest only as `[REDACTED]`, and a change to them
 *   is not reported (Phase 7, D12). `occludedBy` is a name, and two occluders
 *   can give the same one (the README's glass section says how), so an entity
 *   whose occluder changes to another of the same name changes nothing here;
 * - scalar facts the diff names when they change, among them
 *   `registrationIssues`, the number of issues (`0` when there are none), and
 *   `issue:<code>`, the number of issues with that code, for each code
 *   present.
 *
 * Everything is built from the scene's snapshot entry, which is already
 * scrubbed by the host's redaction verdict: inside a `data-bridge-redact`
 * boundary, kinds read `[REDACTED]`, no label is ever read, and a refusal
 * carries only its `code` and `count`, so the registration issues bring no
 * refused node's `id` or `path` into the summary, the facts or the digest,
 * and a three.js blocker of no registered entity reads `[REDACTED]` in
 * `occludedBy`, so renaming it moves nothing here either. A DOM element over
 * the canvas is not covered: it is named by the page's own rule (its tag, id
 * and classes), outside the scene's redaction. The summary and the facts name
 * an issue by its code alone, never by an id or a path.
 */
import type { UIBridgeRegistry, SemanticContribution } from '@qontinui/ui-bridge';
import type {
  SceneEntry,
  SceneRegistrationIssue,
  SceneRegistrationIssueCode,
  SceneVisibility,
} from '../types';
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

/**
 * `n` rounded to 1e-3, symmetrically about zero: `round3(-n)` is `-round3(n)`,
 * so a value and its negation round to negations of each other. Half-up
 * `Math.round` would take 0.0025 to 0.003 but -0.0025 to -0.002.
 */
function round3(n: number): number {
  const r = (Math.sign(n) * Math.round(Math.abs(n) * 1000)) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Quaternion `q`, already on its grid, with the sign that makes q and −q, one
 * rotation, read alike: all four signs flip when `w` is negative, or when `w`
 * is 0 and the first non-zero of x, y and z is negative. An all-zero
 * quaternion, which reads the same either way, is never flipped, and neither
 * is one whose deciding component is NaN, which this does not canonicalise.
 * The sign is chosen on the grid, so noise below it cannot flip it.
 */
function canonicalQuaternion(q: readonly number[]): readonly number[] {
  const [x, y, z, w] = q;
  const lead = [w, x, y, z].find((c) => c !== 0) ?? 0;
  return lead < 0 ? q.map((c) => -c) : q;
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

/** Order two strings by code unit, as `<` does, never by locale. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * A registration issue as the digest hashes it: a refusal as `[code, id, path,
 * count]`, each `null` where the entry does not serve it (a redacting host
 * serves only the code and count), and a `shared_object` issue as
 * `[code, ids]`, its ids sorted here as well as by the runtime, so the digest
 * does not rest on the order a producer lists them in.
 */
function issueTuple(issue: SceneRegistrationIssue): readonly unknown[] {
  return issue.code === 'shared_object'
    ? [issue.code, [...issue.ids].sort()]
    : [issue.code, issue.id ?? null, issue.path ?? null, issue.count ?? null];
}

/**
 * The issues as the digest hashes them, sorted by their JSON text, so the
 * order the runtime lists them in (a re-walk files its loader's refusals after
 * every other loader's) does not move the digest.
 */
function issueTuples(issues: readonly SceneRegistrationIssue[]): readonly unknown[] {
  return issues
    .map((issue) => {
      const tuple = issueTuple(issue);
      return { tuple, text: JSON.stringify(tuple) };
    })
    .sort((a, b) => byText(a.text, b.text))
    .map(({ tuple }) => tuple);
}

/**
 * How many issues carry each code, sorted by code. Issues are counted by entry:
 * one `entity_cap_exceeded` refusal counts 1 whatever its `count`, which
 * reaches the digest instead. Only codes and these counts are ever named.
 */
function issueCountsByCode(
  issues: readonly SceneRegistrationIssue[]
): [SceneRegistrationIssueCode, number][] {
  const byCode = new Map<SceneRegistrationIssueCode, number>();
  for (const issue of issues) byCode.set(issue.code, (byCode.get(issue.code) ?? 0) + 1);
  return [...byCode.entries()].sort(([a], [b]) => byText(a, b));
}

/** Scene `entry`'s semantic contribution. */
export function sceneContribution(entry: SceneEntry): SemanticContribution {
  const { provenance: p, entities, registrationIssues } = entry;
  const tuples = entities
    .map(
      (e) =>
        [
          e.id,
          e.visibility,
          e.occludedBy ?? null,
          e.transform.position.map(round3),
          canonicalQuaternion(e.transform.quaternion.map(round3)),
          e.transform.scale.map(round3),
          e.kind,
          e.state ? [e.state.enabled, sortedValues(e.state.values)] : null,
        ] as const
    )
    .sort((a, b) => byText(a[0], b[0]));
  // As served, on the snapshot's 1e-6 grid: only the sign is made canonical,
  // so a camera turn under 1e-3 still moves the digest.
  const cameraQuaternion = canonicalQuaternion(p.camera.quaternion);
  const digest = hash64(
    JSON.stringify([
      tuples,
      p.camera.position,
      cameraQuaternion,
      p.camera.fov ?? null,
      p.camera.zoom,
      p.worldTick,
      issueTuples(registrationIssues),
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
  const unmeasured = byVisibility.get('unmeasured') ?? 0;
  const kinds = [...byKind.entries()]
    .sort(([a], [b]) => byText(a, b))
    .map(([kind, n]) => `${kind} ${n.visible}/${n.total}`)
    .join(', ');
  const issueCount = registrationIssues.length;
  const issueCodes = issueCountsByCode(registrationIssues);
  const codes = issueCodes.map(([code, count]) => `${code} ${count}`).join(', ');
  const cam = p.camera.position.map(round3).join(', ');
  const summary =
    `Scene ${entry.sceneId}: ${visible} of ${entities.length} entities visible` +
    (kinds ? ` (${kinds})` : '') +
    (disabled > 0 ? `; ${disabled} disabled` : '') +
    (issueCount > 0
      ? `; ${issueCount} registration issue${issueCount === 1 ? '' : 's'} (${codes})`
      : '') +
    `; ${p.camera.type} at [${cam}]` +
    `; tick ${p.worldTick === null ? 'none' : p.worldTick}` +
    (p.frozen ? '; frozen' : '') +
    (unmeasured > 0 ? `; ${unmeasured} unmeasured` : '.');

  const facts: SemanticContribution['facts'] = {
    sceneId: entry.sceneId,
    entities: entities.length,
    disabled,
    frozen: p.frozen,
    worldTick: p.worldTick,
    camera: JSON.stringify([p.camera.position, cameraQuaternion]),
    registrationIssues: issueCount,
  };
  for (const v of VISIBILITIES) facts[v] = byVisibility.get(v) ?? 0;
  for (const [kind, n] of byKind) facts[`kind:${kind}`] = `${n.visible}/${n.total}`;
  for (const [code, count] of issueCodes) facts[`issue:${code}`] = count;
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
