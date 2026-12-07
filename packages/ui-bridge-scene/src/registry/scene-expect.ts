/**
 * The scene component's `expect` action: one call asserts an entity's
 * visibility, its visibility reason, its occluder, its kind, its world
 * position and whether it is in the browser viewport, and fails with the
 * actual values.
 *
 * It is evaluated against the scene's own entry, where kind and transform
 * live, rather than by widening core's `POST /control/element/:id/expect`,
 * whose closed `state` enum is shared with `/ai/wait-for-element` (plan D13).
 * Its timeout and poll mirror core's expect: the timeout defaults to 5,000 ms
 * and is capped at 30,000, `pollMs` defaults to 100 with a floor of 10, and a
 * predicate set that does not hold within the timeout fails the request.
 *
 * A failure is the typed refusal `expectation_failed`, carrying EVERY failing
 * predicate (never only the first) with its expected and actual values, and
 * the frame they were read at.
 */
import { REDACTED_VALUE, type GeometryReading } from '@qontinui/ui-bridge';
import type { Object3D } from 'three';
import type { EntityMeasurement } from '../geometry/visibility';
import { worldTransform } from '../provenance/provenance';
import type { SceneVisibility } from '../types';
import { SceneActionRefusal } from './refusal';
import type { SceneComponentAction } from './runtimes';

/** The default and the cap of `timeout`, and the default and floor of `pollMs`, in ms (core's). */
export const EXPECT_DEFAULT_TIMEOUT_MS = 5_000;
export const EXPECT_MAX_TIMEOUT_MS = 30_000;
export const EXPECT_DEFAULT_POLL_MS = 100;
export const EXPECT_MIN_POLL_MS = 10;

/** The parameters of the scene component's `expect` action. Every predicate is optional; at least one is required. */
export interface SceneExpectParams {
  entityId: string;
  /** The entity's scene visibility (`scenes[].entities[].visibility`). */
  visibility?: SceneVisibility;
  /**
   * The element row's `visibilityReason` (`occluded`, `off-screen`,
   * `no-layout`, `hidden`, `unmeasured`), or `null` for a row that has none
   * (a visible entity).
   */
  visibilityReason?: string | null;
  /** The name of what blocks the entity, or `null` for nothing blocking it. */
  occludedBy?: string | null;
  /** The entity's registered kind. Inside a redaction boundary it reads `[REDACTED]`. */
  kind?: string;
  /** The world position, each axis within `tolerance` (world units, >= 0). */
  position?: { value: [number, number, number]; tolerance: number };
  /** The element row's `inViewport`. */
  inViewport?: boolean;
  /** Milliseconds to keep polling for. Default 5000, capped at 30000. */
  timeout?: number;
  /** Milliseconds between polls. Default 100, minimum 10. */
  pollMs?: number;
}

/** The predicates `expect` evaluates, in the order its failures list them. */
export type SceneExpectPredicate =
  | 'present'
  | 'visibility'
  | 'visibilityReason'
  | 'occludedBy'
  | 'kind'
  | 'position'
  | 'inViewport';

/** One predicate that did not hold: what was asked for and what was read. */
export interface SceneExpectFailure {
  predicate: SceneExpectPredicate;
  expected: unknown;
  actual: unknown;
}

/** The answer of a passing `expect`. */
export interface SceneExpectPass {
  passed: true;
  /** The scene's frame the passing reading was taken at. */
  frame: number;
  /**
   * The scene's freshness token at that reading (`provenance.token`): pass it
   * as `ifToken` to act only on the scene this expectation held on.
   */
  token: string;
}

/** What `expect` reads from the scene runtime. */
export interface SceneExpectContext {
  /** The registered entity `id`, or `undefined`. */
  entity(id: string): { kind: string; object: Object3D } | undefined;
  measure(id: string): EntityMeasurement | null;
  reading(id: string): GeometryReading;
  /** The scene's frame counter. */
  frame(): number;
  /** The scene's freshness token now (`provenance.token`). */
  token(): string;
  /** Whether the scene's host lies inside a redaction boundary. */
  redacted(): boolean;
}

const VISIBILITIES: readonly SceneVisibility[] = [
  'visible',
  'occluded',
  'offscreen',
  'unmeasured',
  'hidden',
  'sub-pixel',
];

const PREDICATE_KEYS = [
  'visibility',
  'visibilityReason',
  'occludedBy',
  'kind',
  'position',
  'inViewport',
] as const;

const KNOWN_KEYS = new Set<string>(['entityId', ...PREDICATE_KEYS, 'timeout', 'pollMs']);

function invalid(param: string, message: string): SceneActionRefusal {
  return new SceneActionRefusal('invalid_params', message, { param });
}

function stringOrNull(params: Record<string, unknown>, name: string): string | null | undefined {
  const value = params[name];
  if (value === undefined || value === null || typeof value === 'string') return value;
  throw invalid(name, `"${name}" must be a string or null`);
}

function optionalNumber(params: Record<string, unknown>, name: string): number | undefined {
  const value = params[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalid(name, `"${name}" must be a finite number`);
  }
  return value;
}

/** Validate `params` into a {@link SceneExpectParams}, refusing `invalid_params` by name. */
export function parseExpectParams(params: unknown): SceneExpectParams {
  const p = (params ?? {}) as Record<string, unknown>;
  // An assertion must never pass on a predicate it did not read: a misspelled
  // key is refused here, whatever paramValidation mode the caller runs.
  const unknown = Object.keys(p).filter((k) => !KNOWN_KEYS.has(k));
  if (unknown.length > 0) {
    throw invalid(unknown[0], `unknown parameter(s) ${unknown.map((k) => `"${k}"`).join(', ')}`);
  }
  if (typeof p.entityId !== 'string') throw invalid('entityId', '"entityId" must be a string');
  const out: SceneExpectParams = { entityId: p.entityId };
  if (p.visibility !== undefined) {
    if (!VISIBILITIES.includes(p.visibility as SceneVisibility)) {
      throw invalid('visibility', `"visibility" must be one of ${VISIBILITIES.join(', ')}`);
    }
    out.visibility = p.visibility as SceneVisibility;
  }
  const reason = stringOrNull(p, 'visibilityReason');
  if (reason !== undefined) out.visibilityReason = reason;
  const occluder = stringOrNull(p, 'occludedBy');
  if (occluder !== undefined) out.occludedBy = occluder;
  if (p.kind !== undefined) {
    if (typeof p.kind !== 'string') throw invalid('kind', '"kind" must be a string');
    out.kind = p.kind;
  }
  if (p.position !== undefined) {
    const pos = p.position as { value?: unknown; tolerance?: unknown } | null;
    const value = pos?.value;
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      !value.every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      throw invalid('position', '"position.value" must be [x, y, z] finite numbers');
    }
    const tolerance = pos?.tolerance;
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
      throw invalid('position', '"position.tolerance" must be a finite number >= 0');
    }
    out.position = { value: [value[0], value[1], value[2]], tolerance };
  }
  if (p.inViewport !== undefined) {
    if (typeof p.inViewport !== 'boolean') {
      throw invalid('inViewport', '"inViewport" must be a boolean');
    }
    out.inViewport = p.inViewport;
  }
  if (!PREDICATE_KEYS.some((k) => out[k] !== undefined)) {
    throw invalid(
      'predicates',
      `name at least one predicate to assert: ${PREDICATE_KEYS.join(', ')}`
    );
  }
  const timeout = optionalNumber(p, 'timeout');
  if (timeout !== undefined) out.timeout = timeout;
  const pollMs = optionalNumber(p, 'pollMs');
  if (pollMs !== undefined) out.pollMs = pollMs;
  return out;
}

/** Every predicate of `expectation` that the entity's current reading does not meet. */
export function evaluateExpectation(
  ctx: SceneExpectContext,
  expectation: SceneExpectParams
): SceneExpectFailure[] {
  const record = ctx.entity(expectation.entityId);
  const measurement = record ? ctx.measure(expectation.entityId) : null;
  if (!record || !measurement) {
    return [{ predicate: 'present', expected: true, actual: false }];
  }
  const failures: SceneExpectFailure[] = [];
  const check = (predicate: SceneExpectPredicate, expected: unknown, actual: unknown) => {
    if (expected !== actual) failures.push({ predicate, expected, actual });
  };
  const reading = ctx.reading(expectation.entityId);
  if (expectation.visibility !== undefined) {
    check('visibility', expectation.visibility, measurement.visibility);
  }
  if (expectation.visibilityReason !== undefined) {
    check('visibilityReason', expectation.visibilityReason, reading.visibilityReason ?? null);
  }
  if (expectation.occludedBy !== undefined) {
    check('occludedBy', expectation.occludedBy, measurement.occludedBy ?? null);
  }
  if (expectation.kind !== undefined) {
    // The kind leaves the scene as the entry would serve it: scrubbed inside
    // a redaction boundary, so an assertion cannot read a redacted kind back.
    check('kind', expectation.kind, ctx.redacted() ? REDACTED_VALUE : record.kind);
  }
  if (expectation.position !== undefined) {
    const actual = worldTransform(record.object).position;
    const { value, tolerance } = expectation.position;
    if (!value.every((v, i) => Math.abs(v - actual[i]) <= tolerance)) {
      failures.push({ predicate: 'position', expected: { value, tolerance }, actual });
    }
  }
  if (expectation.inViewport !== undefined) {
    check('inViewport', expectation.inViewport, reading.inViewport);
  }
  return failures;
}

/** Resolve after `ms`, or reject when `signal` aborts first. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Poll `expectation` until every predicate holds, or refuse
 * `expectation_failed` once the timeout has passed. The first evaluation is
 * immediate; a timeout of 0 evaluates exactly once.
 */
export async function runExpectation(
  ctx: SceneExpectContext,
  expectation: SceneExpectParams,
  signal?: AbortSignal
): Promise<SceneExpectPass> {
  const timeout = Math.min(
    Math.max(expectation.timeout ?? EXPECT_DEFAULT_TIMEOUT_MS, 0),
    EXPECT_MAX_TIMEOUT_MS
  );
  const pollMs = Math.max(expectation.pollMs ?? EXPECT_DEFAULT_POLL_MS, EXPECT_MIN_POLL_MS);
  const deadline = Date.now() + timeout;
  for (;;) {
    const frame = ctx.frame();
    const failures = evaluateExpectation(ctx, expectation);
    if (failures.length === 0) return { passed: true, frame, token: ctx.token() };
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new SceneActionRefusal(
        'expectation_failed',
        `entity "${expectation.entityId}" did not meet ${failures
          .map((f) => f.predicate)
          .join(', ')} within ${timeout} ms`,
        { entityId: expectation.entityId, failures, frame }
      );
    }
    await sleep(Math.min(pollMs, remaining), signal);
  }
}

/** The `expect` component action over `ctx`. */
export function expectActions(ctx: SceneExpectContext): SceneComponentAction[] {
  return [
    {
      id: 'expect',
      label: 'Expect',
      description:
        "Assert an entity's visibility, visibilityReason, occludedBy, kind, position and inViewport in one call, polling until they all hold: { passed: true, frame, token }. After the timeout it refuses expectation_failed with every failing predicate's expected and actual values.",
      effect: 'read',
      paramSchema: {
        type: 'object',
        properties: {
          entityId: { type: 'string' },
          visibility: { type: 'string', enum: [...VISIBILITIES] },
          visibilityReason: { type: ['string', 'null'] },
          occludedBy: { type: ['string', 'null'] },
          kind: { type: 'string' },
          position: {
            type: 'object',
            properties: {
              value: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
              tolerance: { type: 'number', minimum: 0 },
            },
            required: ['value', 'tolerance'],
            additionalProperties: false,
          },
          inViewport: { type: 'boolean' },
          // Clamped, never refused, as core's expect does: 0..30000 and >= 10.
          timeout: { type: 'number' },
          pollMs: { type: 'number' },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
      handler: (params, options) => runExpectation(ctx, parseExpectParams(params), options?.signal),
    },
  ];
}
