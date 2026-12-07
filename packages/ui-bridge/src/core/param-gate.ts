/**
 * The ONE parameter gate: validate an action's params against its published
 * `paramSchema` before the handler runs.
 *
 * Plan `2026-12-06-game-bridge-followups-scene-adapter`, Phase 3 (Design
 * decision D8). Until then the gate lived inline in the executor's component
 * path only, so a schema published on an ELEMENT custom action (a scene
 * entity's, above all) was advertised to agents and enforced nowhere. A schema
 * is "published to agents, so it has to mean something" — so every door that
 * dispatches a custom action calls this one function rather than a copy:
 *
 * - the executor's component path and its element custom actions (the
 *   precedence seam, the `default:` arm and the geometry path);
 * - the relay's DOM custom action and its geometry path;
 * - the in-core native executor's element and component paths.
 *
 * `@qontinui/ui-bridge-native` may not import from this package (an optional
 * peer), so it carries a duplicate (`src/core/param-gate.ts`). KEEP IN SYNC.
 *
 * **The mode is the caller's.** Nothing here picks one: each door passes the
 * mode its own policy resolves (`ComponentActionInvokeOptions.paramValidation`,
 * else `getDefaultParamValidationMode()`, which starts at `'warn'`). Why the
 * default does not refuse is stated at `DEFAULT_PARAM_VALIDATION_MODE`.
 *
 * Like `param-schema.ts`, this module imports nothing that touches a DOM API,
 * so the React Native tree can share it.
 */

import {
  formatParamValidationFailure,
  validateActionParams,
  type ParamSchemaIssue,
  type ParamValidationMode,
  type ParamValidationResult,
} from './param-schema';

/** What the gate is validating: which action, on what, and who logs it. */
export interface ParamGateSubject {
  /** The action id the caller invoked. */
  action: string;
  /** Whether the action is a component's or an element's. Names the owner in the prose. */
  ownerKind: 'component' | 'element';
  /** The component or element id. */
  ownerId: string;
  /** The prefix a `warn` line carries. Default `[ui-bridge]`. */
  logTag?: string;
}

/** The gate's verdict. `ok: true` means the handler may run. */
export type ParamGateVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** Params that do not match the schema, under `enforce`. */
      readonly errorCode: 'UB-ACTION-REJECTED';
      readonly message: string;
      readonly invalidParams: ParamSchemaIssue[];
    }
  | {
      readonly ok: false;
      /** The schema itself could not be evaluated, under `enforce`. */
      readonly errorCode: 'UB-VALIDATION-ERROR';
      readonly message: string;
      readonly paramSchemaFault: string;
    };

/** A refusal from {@link gateActionParams}. */
export type ParamGateRefusal = Exclude<ParamGateVerdict, { ok: true }>;

function failureMessage(subject: ParamGateSubject, issues: ParamSchemaIssue[]): string {
  if (subject.ownerKind === 'component') {
    // The component wording predates this module and is pinned by tests and
    // by consumers that match it; keep it byte-identical.
    return formatParamValidationFailure(subject.ownerId, subject.action, issues);
  }
  const detail = issues.map((i) => i.message).join(' ');
  return `Action "${subject.action}" on element "${subject.ownerId}" was rejected: params do not match the action's declared paramSchema. ${detail}`;
}

/**
 * Validate `params` against `schema` in `mode`. Call it BEFORE the handler
 * runs — a rejection after a side-effect is not a rejection.
 *
 * Three outcomes, unchanged from the inline gate this replaces:
 *
 * - invalid params under `enforce` → `UB-ACTION-REJECTED`, with the issues;
 * - a schema the validator cannot evaluate, under `enforce` →
 *   `UB-VALIDATION-ERROR` naming the SCHEMA, never a handler failure (a gate
 *   that cannot be evaluated has not been cleared);
 * - either fault under `warn` → one `console.warn` line, and `ok: true`.
 *
 * `off`, or an absent schema, is `ok: true` with no schema walk. An absent
 * schema is not manufactured into `{}` anywhere: an action that published
 * nothing is not gated.
 */
export function gateActionParams(
  schema: Record<string, unknown> | undefined,
  params: unknown,
  mode: ParamValidationMode,
  subject: ParamGateSubject
): ParamGateVerdict {
  if (mode === 'off' || schema === undefined) return { ok: true };
  const tag = subject.logTag ?? '[ui-bridge]';

  // The validator walks AUTHOR-supplied schema data. It is bounded against
  // both known fault routes (`param-schema.ts` MAX_SCHEMA_DEPTH /
  // MAX_PATTERN_LENGTH), but it is wrapped anyway: without this, a validator
  // fault would fall into a door's generic catch and be reported as "your
  // handler failed" for a handler that never ran.
  let validation: ParamValidationResult;
  try {
    validation = validateActionParams(schema, params);
  } catch (validatorFault) {
    const detail =
      validatorFault instanceof Error ? validatorFault.message : String(validatorFault);
    const message = `Action "${subject.action}" on ${subject.ownerKind} "${subject.ownerId}": its declared paramSchema could not be evaluated (${detail}).`;
    if (mode === 'enforce') {
      return { ok: false, errorCode: 'UB-VALIDATION-ERROR', message, paramSchemaFault: detail };
    }
    console.warn(`${tag} ${message}`);
    return { ok: true };
  }
  if (validation.valid) return { ok: true };

  const message = failureMessage(subject, validation.issues);
  if (mode === 'enforce') {
    return {
      ok: false,
      errorCode: 'UB-ACTION-REJECTED',
      message,
      invalidParams: validation.issues,
    };
  }
  // warn: proceed anyway. See `DEFAULT_PARAM_VALIDATION_MODE` for why the
  // validator does not get to refuse anything until its violations have been
  // measured.
  console.warn(`${tag} ${message}`);
  return { ok: true };
}

/**
 * A gate refusal, thrown by a door whose dispatch reports failures by throwing
 * (the executor's element paths, the in-core native executor). The door's
 * catch maps it back to the verdict's `errorCode`; nothing was dispatched.
 */
export class ParamGateRefusalError extends Error {
  readonly refusal: ParamGateRefusal;

  constructor(refusal: ParamGateRefusal) {
    super(refusal.message);
    this.name = 'ParamGateRefusalError';
    this.refusal = refusal;
  }
}
