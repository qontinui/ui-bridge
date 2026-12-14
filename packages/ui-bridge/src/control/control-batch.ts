/**
 * `controlBatch` — the ONE batch contract, run the same way on every transport.
 *
 * A batch is an ordered list of `action` / `componentAction` / `wait` /
 * `snapshot` steps sent as a single command. Two transports serve it and both
 * compose this module:
 *
 *   - the in-page dispatcher (`react/commandHandlers.ts`, `case 'controlBatch'`),
 *     which every relayed command and the injected runtime's exec mode reach.
 *     Its `runAction` / `runComponentAction` / `snapshot` are the dispatcher's
 *     own `executeElementAction` / `executeComponentAction` /
 *     `getControlSnapshot`, so every per-action rule of the browser path
 *     (settling, the payload grammar, redaction, hover auto-release, the
 *     component action's effect verification) applies to a batched step
 *     unchanged;
 *   - the in-process handler (`server/handlers.ts`, `controlBatch`), whose
 *     `runAction` is its `executeElementAction` handler, whose
 *     `runComponentAction` is its `executeComponentAction` handler and whose
 *     `snapshot` is `registry.createSnapshot()`.
 *
 * Until this module existed the relay sent `controlBatch` to browser tabs that
 * had no case for it (`Unknown command action: controlBatch`), and a second
 * batch contract, `executeBatchAction`, covered a subset of these steps with a
 * different response. That second contract is deleted; its per-step labels,
 * full failure answers and counts live here.
 *
 * Request grammar — the spellings the runner's own `/control/batch-execute`
 * accepts (`resolve_batch_steps`, `batch_stop_on_error` in qontinui-runner
 * `src-tauri/src/mcp/ui_bridge/capabilities.rs`), so one body works on either
 * surface, except for the `componentAction` step: no released runner serves it
 * yet. Its twin on the runner's own `/ui-bridge/control/batch-execute` ships in
 * a separate qontinui-runner change of the same plan, and a runner without it
 * fails that step with `Unknown step type: componentAction`:
 *
 *   - the step array is `actions`, or its alias `steps` (`actions` wins when
 *     both are present). Neither → refused. A key that is present but not an
 *     array → refused. `actions: []` is a requested empty batch: a success with
 *     `total: 0`;
 *   - the stop flag is the first BOOLEAN among `stop_on_error`, `stopOnError`
 *     and `stopOnFailure`; default `true`;
 *   - a step is `{"type":"wait","ms":<n>}`, `{"type":"snapshot"}`,
 *     `{"type":"action", …element-action payload}` or
 *     `{"type":"componentAction","componentId":"<id>","actionId":"<actionId>",
 *     …component-action request}`, each with an optional string `label` that is
 *     echoed on its result. The action payload is read by the dispatcher's own
 *     grammar (`readElementActionPayload`, `react/element-command-payload.ts`):
 *     the canonical `{id, request}`, the `elementId` spelling, or a flat
 *     request. The SDK's historical `element_id` is accepted here as a further
 *     id spelling, by mapping it to `id` before that grammar runs — the
 *     grammar's own id keys are NOT widened, so every other transport reads
 *     exactly what it read before;
 *   - a `componentAction` step IS the body of `POST
 *     /control/component/:id/action/:actionId`, with the two ids beside it
 *     instead of in the URL. That body is read by the route's own reader,
 *     `componentActionInvocation` (`server/component-action-invocation.ts`), so
 *     a step forwards the request whole: `params` (or the flat keys an action's
 *     `paramSchema` advertises) and every other field of
 *     `COMPONENT_ACTION_REQUEST_FIELDS` reach the executor as they do over the
 *     route, and `__callerUserId` never becomes a param. This module keeps no
 *     field list of its own: the step grammar a refusal quotes is built from
 *     that one. A param named `type`, `label`, `componentId` or `actionId`
 *     cannot be written flat, because the step reads those keys itself: it goes
 *     under `params`;
 *   - a tab is picked for a whole batch, never for a step. The relay queues a
 *     batch to the one tab its REQUEST names with a top-level `tabId` or
 *     `targetTabId` (or `?tabId=` / `X-UI-Bridge-Tab-Id` on the route), and the
 *     steps ride inside it unread; in-process there is no tab. A
 *     `componentAction` step carrying `tabId` or `targetTabId` of its own, with
 *     any value, is refused as that step and runs nothing, where the route
 *     would have routed on it; inside its `params` they are stripped, as on the
 *     route. A `wait` or `snapshot` step refuses the key as it refuses any key
 *     it does not read. An `action` step's tab key is read by nothing: a
 *     `targetTabId` is dropped, canonical or flat; a flat `tabId` lands inside
 *     the request the executor receives, where no param is made of it
 *     (`./element-action-params.ts`); and a canonical `tabId` is refused by the
 *     element reader. So an `action` step always runs in the tab its batch was
 *     sent to;
 *   - the action runs through the executor every other component-action door
 *     runs through, so its effect class, any dev-controls refusal its handler
 *     answers and `effectVerification` apply unchanged, and a refused action
 *     (`success: false`) fails the step with its own answer in `data`, as an
 *     `action` step's does.
 *
 * A malformed step never throws and never refuses the batch: it fails AS THAT
 * STEP, with an `INVALID_REQUEST` answer naming the step grammar.
 *
 * Response: `{ success, results, completed, total, succeededCount,
 * failedCount, skippedCount, durationMs }`, plus `error` / `code` when the
 * batch failed. Each result is `{ index, type, label?, success, durationMs,
 * data?, error?, code? }`, and `data` is the step's FULL answer on failure as
 * well as on success. `results` holds the steps that ran; a step after a
 * failure under stop-on-error is not run and counts in `skippedCount`
 * (`completed + skippedCount === total`).
 *
 * The outer `success` is the batch's verdict: true only when every executed
 * step succeeded and none was skipped. A failed batch is therefore a RETURNED
 * `success: false` whose body still holds every step result — the relay seam
 * and the in-process handler both turn it into a failure envelope that keeps
 * the body under `data`.
 *
 * Codes: a step's `code` and the batch's `code` are the envelope code the
 * shared inner-failure rule derives (`describeInnerFailure`): a step's own
 * hoisted `code` verbatim, else its SDK `errorCode` mapped onto the canonical
 * `UB-*` family. So an unknown element reads `UB-ELEM-NOT-FOUND` on every
 * transport, while the raw `ELEMENT_NOT_FOUND` / `INVALID_REQUEST` stays in the
 * step's `data.failureDetails.errorCode`.
 *
 * Plan: 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case (D2).
 */

import { mapInternalErrorCode } from '../diagnostics';
import {
  COMPONENT_ACTION_REQUEST_FIELDS,
  componentActionInvocation,
} from '../server/component-action-invocation';
import { describeInnerFailure } from '../server/inner-failure';
import {
  readElementActionPayload,
  type ElementActionCommandPayload,
  type ElementActionRequest,
} from '../react/element-command-payload';
import type { ComponentActionRequest } from './types';
import { MAX_ACTION_WAIT_TIMEOUT_MS, readWaitOptions, resolveWaitOptions } from './action-wait';
import { readWaitAfter } from './wait-after';

// ============================================================================
// Types
// ============================================================================

/** An element action step. Beside `type` / `label` it IS an element-action payload. */
export interface ControlBatchActionStep {
  type: 'action';
  /** Echoed on the step's result. */
  label?: string;
  /** The element: `id`, `elementId`, or the historical `element_id`. */
  id?: string;
  elementId?: string;
  element_id?: string;
  /** The canonical request; absent for the flat spelling. */
  request?: ElementActionRequest;
  /** The flat spelling's verb (and the SDK's historical `{element_id, action, params}`). */
  action?: string;
  params?: Record<string, unknown>;
  [field: string]: unknown;
}

/**
 * A component action step. Beside `type` / `label` / `componentId` / `actionId`
 * it IS the body of `POST /control/component/:id/action/:actionId`: the fields
 * of `ComponentActionRequest` but `action` (which `actionId` names), and any
 * flat key an action's `paramSchema` advertises.
 */
export interface ControlBatchComponentActionStep extends Omit<ComponentActionRequest, 'action'> {
  type: 'componentAction';
  /** Echoed on the step's result. */
  label?: string;
  /** The component the action is registered on (`scene:city`). */
  componentId: string;
  /** The component action to run (`time.freeze`). */
  actionId: string;
  [field: string]: unknown;
}

export interface ControlBatchWaitStep {
  type: 'wait';
  /** Milliseconds to sleep: a finite, non-negative number. */
  ms: number;
  label?: string;
}

export interface ControlBatchSnapshotStep {
  type: 'snapshot';
  label?: string;
}

/** One step of a `controlBatch` request. */
export type ControlBatchStep =
  | ControlBatchActionStep
  | ControlBatchComponentActionStep
  | ControlBatchWaitStep
  | ControlBatchSnapshotStep;

/** A `controlBatch` request body (`POST /control/batch-execute`). */
export interface ControlBatchRequest {
  /** The steps. */
  actions?: ControlBatchStep[];
  /** Alias of `actions`, read only when `actions` is absent. */
  steps?: ControlBatchStep[];
  /** Stop at the first failed step (default `true`). */
  stop_on_error?: boolean;
  /** Alias of `stop_on_error`. */
  stopOnError?: boolean;
  /** Alias of `stop_on_error`. */
  stopOnFailure?: boolean;
}

/** The result of one executed step. */
export interface ControlBatchStepResult {
  index: number;
  /** The step's `type` as sent (`'invalid'` when it sent none that is a string). */
  type: string;
  label?: string;
  success: boolean;
  durationMs: number;
  /** The step's FULL answer — on failure as well as on success. */
  data?: unknown;
  error?: string;
  code?: string;
}

/** The batch's answer. */
export interface ControlBatchResponse {
  /** True only when every executed step succeeded and none was skipped. */
  success: boolean;
  /** The steps that ran, in order. */
  results: ControlBatchStepResult[];
  /** How many steps ran (`results.length`). */
  completed: number;
  /** How many steps the request carried. */
  total: number;
  succeededCount: number;
  failedCount: number;
  /** Steps not run because an earlier one failed under stop-on-error. */
  skippedCount: number;
  durationMs: number;
  /** Why the batch failed (absent on success). */
  error?: string;
  /** The first failed step's code, or the refusal's (absent on success). */
  code?: string;
}

/**
 * What a transport runs for one `componentAction` step: the component, the
 * action, and the request exactly as the route's own reader
 * (`componentActionInvocation`) made it from the step's body, so
 * `request.action === actionId`. It carries no routing: a tab key on the step
 * was refused when the step was read, and `__callerUserId` is stripped.
 */
export interface ControlBatchComponentActionPayload {
  componentId: string;
  actionId: string;
  request: ComponentActionRequest;
}

/** A step as read: runnable, or a refusal that fails as that step. */
export type ControlBatchParsedStep =
  | { kind: 'action'; type: 'action'; label?: string; payload: ElementActionCommandPayload }
  | {
      kind: 'componentAction';
      type: 'componentAction';
      label?: string;
      payload: ControlBatchComponentActionPayload;
    }
  | { kind: 'wait'; type: 'wait'; label?: string; ms: number }
  | { kind: 'snapshot'; type: 'snapshot'; label?: string }
  | { kind: 'invalid'; type: string; label?: string; message: string; elementId: string };

/** A request as read by {@link readControlBatchRequest}. */
export type ControlBatchReading =
  | { ok: true; steps: ControlBatchParsedStep[]; stopOnError: boolean }
  | { ok: false; message: string };

/** What a transport supplies to run a batch. */
export interface ControlBatchDeps {
  /** Run one element action; resolves with its answer (a `success: false` answer is a failed step). */
  runAction: (payload: ElementActionCommandPayload) => Promise<unknown>;
  /**
   * Run one component action; resolves with its answer (a `success: false`
   * answer is a failed step). The request is whole: a transport hands it to
   * its component-action executor as it is, and never reads it by field name.
   */
  runComponentAction: (payload: ControlBatchComponentActionPayload) => Promise<unknown>;
  /** Take a snapshot; its value is the step's `data`. */
  snapshot: () => unknown;
  /** A monotonic clock in milliseconds, for `durationMs`. */
  now: () => number;
}

// ============================================================================
// Grammar
// ============================================================================

/** Names as a sentence lists them: `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
function quotedList(names: readonly string[]): string {
  const quoted = names.map((name) => `"${name}"`);
  return quoted.length < 2
    ? quoted.join('')
    : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

/**
 * The request fields a `componentAction` step carries beside `params`: every
 * field of the route's request but `action` (the step's `actionId` names it)
 * and `params` itself. Read off the route's own field list, so a field added
 * there is in the grammar text a refusal quotes with it.
 */
const COMPONENT_ACTION_STEP_FIELDS = Object.keys(COMPONENT_ACTION_REQUEST_FIELDS).filter(
  (key) => key !== 'action' && key !== 'params'
);

/** The step grammar, as a refusal quotes it. */
export const CONTROL_BATCH_STEP_SHAPE =
  '{"type":"action","id":"<elementId>","request":{"action":"<action>", …}} ' +
  '(also "elementId" or "element_id" in place of "id", or a flat request beside "action"), ' +
  '{"type":"componentAction","componentId":"<componentId>","actionId":"<actionId>","params":{…}} ' +
  `(also ${quotedList(COMPONENT_ACTION_STEP_FIELDS)} beside "params", as on ` +
  'POST /control/component/:id/action/:actionId), ' +
  '{"type":"wait","ms":<milliseconds>} or {"type":"snapshot"}, each with an optional string "label"';

/**
 * The longest one `wait` step may wait, in milliseconds. Above 2^31-1 ms
 * `setTimeout` clamps the delay to 1 ms, so an unbounded `ms` would report a
 * wait it never did; a minute is far past any wait a step needs.
 */
export const MAX_BATCH_WAIT_MS = 60_000;

/**
 * The most a whole batch may plan to wait, in milliseconds, summed over its
 * `wait` steps' `ms`, its `action` steps' `waitOptions.timeout`, and the
 * `waitAfterTimeout` of every `action` and `componentAction` step whose
 * `waitAfter` asks for a wait (`./wait-after.ts`). Each counts the resolved
 * timeout, so an action step with `waitOptions` but no `timeout` counts the
 * default (`DEFAULT_WAIT_OPTIONS`, `./action-wait.ts`), and a `waitAfter` with
 * no `waitAfterTimeout` counts its default of 10 s. A step without one
 * (`null` included), or with a value the wire doors refuse (malformed, or past
 * `MAX_ACTION_WAIT_TIMEOUT_MS`, refused as that step when it runs) counts
 * nothing for it. A wait counts at its full timeout, the most it may take, even
 * where it ends sooner or does not run (a page-sentinel scroll). A batch holds
 * its tab for its whole run, and a relayed batch answers inside ONE relay
 * command; per-step capping alone lets a batch of many capped waits sleep
 * without bound. The planned total is checked before any step runs.
 *
 * This is the bound on the HTTP door. A batch run through the React relay
 * (`react/commandHandlers.ts` `controlBatch`) must fit ONE relayed command.
 * So that door passes the tighter `MAX_ACTION_WAIT_TIMEOUT_MS` as
 * `maxTotalWaitMs`: the runner's relayed-command budget less a second for the
 * rest of the command (qontinui-runner `src-tauri/src/mcp/command_relay.rs`).
 * Until the relay's element door waits after an action (Phase 3 of plan
 * `2026-12-13-game-bridge-followups-residue`), a relayed batch still counts an
 * `action` step's `waitAfterTimeout`, although that door refuses the
 * `waitAfter` when the step runs.
 *
 * A `componentAction` step's own `timeoutMs` adds nothing to it: it is bounded
 * only by the executor's clamp (`MAX_ACTION_TIMEOUT_MS`, `core/abortable.ts`)
 * or left out, so a batch of such steps can still hold its tab for as long as
 * their handlers run.
 */
export const MAX_BATCH_TOTAL_WAIT_MS = 60_000;

/** The request grammar, as a refusal quotes it. */
export const CONTROL_BATCH_REQUEST_SHAPE =
  '{"actions":[<step>, …]} (alias "steps"), each step an "action", "componentAction", ' +
  '"wait" or "snapshot" step, with an optional boolean ' +
  '"stop_on_error" (also "stopOnError" / "stopOnFailure"; default true)';

const STEP_ARRAY_KEYS = ['actions', 'steps'] as const;
const STOP_FLAG_KEYS = ['stop_on_error', 'stopOnError', 'stopOnFailure'] as const;

/** Keys every step may carry beside its own. */
const COMMON_STEP_KEYS: ReadonlySet<string> = new Set(['type', 'label']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A value's kind, never its content (a step can carry a typed secret). */
function describeKind(value: unknown): string {
  if (value === undefined) return 'nothing';
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

function invalidStep(
  index: number,
  type: string,
  label: string | undefined,
  problem: string,
  elementId = ''
): ControlBatchParsedStep {
  return {
    kind: 'invalid',
    type,
    ...(label !== undefined ? { label } : {}),
    message: `controlBatch step ${index} refused: ${problem}. Expected ${CONTROL_BATCH_STEP_SHAPE}.`,
    elementId,
  };
}

/** Keys of a wait / snapshot step that nothing reads. */
function unreadKeys(step: Record<string, unknown>, own: readonly string[]): string[] {
  return Object.keys(step).filter(
    (key) => !COMMON_STEP_KEYS.has(key) && !own.includes(key) && step[key] !== undefined
  );
}

/** Why `value` cannot name a component or an action: missing, or not a non-empty string. */
function idProblem(key: string, value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return undefined;
  if (value === undefined) return `"${key}" is missing`;
  return `"${key}" must be a non-empty string, got ${value === '' ? 'an empty string' : describeKind(value)}`;
}

/**
 * The keys that name a tab. A tab is picked for the whole batch, never for a
 * step: the relay reads them off the top of the batch REQUEST and queues the
 * batch to that one tab, and the steps ride inside it unread. In-process and in
 * exec mode there is no tab to pick.
 */
const TAB_KEYS = ['tabId', 'targetTabId'] as const;

/**
 * Read a `componentAction` step: refuse it as that step when it names no
 * component or action, carries a `params` that is no object, or names a tab;
 * otherwise hand the route's reader what remains of the step beside its own
 * keys, which IS the body of `POST /control/component/:id/action/:actionId`.
 */
function readComponentActionStep(
  raw: Record<string, unknown>,
  index: number,
  label: string | undefined
): ControlBatchParsedStep {
  const problems = [idProblem('componentId', raw.componentId), idProblem('actionId', raw.actionId)];
  // The route's reader drops a `params` that is not an object, and a request
  // that lost its arguments that way would run the action without them. A JSON
  // `null` is "no params", as it is there.
  if (raw.params !== undefined && raw.params !== null && !isPlainObject(raw.params)) {
    problems.push(`"params" must be an object, got ${describeKind(raw.params)}`);
  }
  // The route's reader keeps a tab key out of the request and hands it back as
  // routing, which a step has nowhere to send: left alone it would run in the
  // batch's own tab and report success. Any value names one, `null` included.
  for (const key of TAB_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      problems.push(
        `"${key}" is not accepted on a componentAction step: a step runs in the tab its batch was sent to`
      );
    }
  }
  const found = problems.filter((problem) => problem !== undefined);
  if (found.length > 0) {
    return invalidStep(
      index,
      'componentAction',
      label,
      found.join('; '),
      typeof raw.componentId === 'string' ? raw.componentId : ''
    );
  }
  const componentId = raw.componentId as string;
  const actionId = raw.actionId as string;
  const body = Object.fromEntries(
    Object.keys(raw)
      .filter((key) => !COMMON_STEP_KEYS.has(key) && key !== 'componentId' && key !== 'actionId')
      .map((key) => [key, raw[key]])
  );
  return {
    kind: 'componentAction',
    type: 'componentAction',
    ...(label !== undefined ? { label } : {}),
    payload: {
      componentId,
      actionId,
      request: componentActionInvocation(actionId, body).request,
    },
  };
}

function readStep(raw: unknown, index: number): ControlBatchParsedStep {
  if (!isPlainObject(raw)) {
    return invalidStep(
      index,
      'invalid',
      undefined,
      `must be a JSON object, got ${describeKind(raw)}`
    );
  }
  const type = typeof raw.type === 'string' && raw.type.length > 0 ? raw.type : 'invalid';
  let label: string | undefined;
  if (raw.label !== undefined) {
    if (typeof raw.label !== 'string') {
      return invalidStep(
        index,
        type,
        undefined,
        `"label" must be a string, got ${describeKind(raw.label)}`
      );
    }
    label = raw.label;
  }
  const withLabel = label !== undefined ? { label } : {};

  if (raw.type === 'wait') {
    const unread = unreadKeys(raw, ['ms']);
    if (unread.length > 0) {
      return invalidStep(
        index,
        type,
        label,
        `${unread.map((k) => `"${k}"`).join(', ')} not read by a wait step`
      );
    }
    if (typeof raw.ms !== 'number' || !Number.isFinite(raw.ms) || raw.ms < 0) {
      return invalidStep(
        index,
        type,
        label,
        `"ms" must be a finite, non-negative number, got ${describeKind(raw.ms)}`
      );
    }
    if (raw.ms > MAX_BATCH_WAIT_MS) {
      return invalidStep(
        index,
        type,
        label,
        `"ms" must be at most ${MAX_BATCH_WAIT_MS} (the longest one wait step may wait), got ${raw.ms}`
      );
    }
    return { kind: 'wait', type: 'wait', ...withLabel, ms: raw.ms };
  }

  if (raw.type === 'snapshot') {
    const unread = unreadKeys(raw, []);
    if (unread.length > 0) {
      return invalidStep(
        index,
        type,
        label,
        `${unread.map((k) => `"${k}"`).join(', ')} not read by a snapshot step`
      );
    }
    return { kind: 'snapshot', type: 'snapshot', ...withLabel };
  }

  if (raw.type === 'componentAction') return readComponentActionStep(raw, index, label);

  if (raw.type === 'action') {
    // Strip the step's own keys, and map the historical `element_id` to `id`,
    // so what remains is an element-action payload in the dispatcher's grammar.
    const payload: Record<string, unknown> = Object.fromEntries(
      Object.keys(raw)
        .filter((key) => !COMMON_STEP_KEYS.has(key) && key !== 'element_id')
        .map((key) => [key, raw[key]])
    );
    if (raw.element_id !== undefined) {
      if (raw.id !== undefined || raw.elementId !== undefined) {
        return invalidStep(
          index,
          type,
          label,
          'names its element twice: use one of "id", "elementId" or "element_id"'
        );
      }
      payload.id = raw.element_id;
    }
    const parsed = readElementActionPayload(payload);
    if (!parsed.ok) {
      return invalidStep(index, type, label, parsed.message, parsed.elementId);
    }
    return {
      kind: 'action',
      type: 'action',
      ...withLabel,
      payload: { id: parsed.id, request: parsed.request },
    };
  }

  return invalidStep(
    index,
    type,
    label,
    raw.type === undefined
      ? 'names no "type"'
      : typeof raw.type === 'string'
        ? `unknown step type "${raw.type.length > 40 ? `${raw.type.slice(0, 40)}…` : raw.type}"`
        : `"type" must be a string, got ${describeKind(raw.type)}`
  );
}

/** What one step adds to the batch's planned wait — see {@link MAX_BATCH_TOTAL_WAIT_MS}. */
function plannedStepWaitMs(step: ControlBatchParsedStep): number {
  if (step.kind === 'wait') return step.ms;
  if (step.kind === 'componentAction') return plannedWaitAfterMs(step.payload.request);
  if (step.kind !== 'action') return 0;
  const waitAfterMs = plannedWaitAfterMs(step.payload.request);
  const reading = readWaitOptions(step.payload.request.waitOptions, {
    maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS,
  });
  if (!reading.ok || reading.waitOptions === undefined) return waitAfterMs;
  return resolveWaitOptions(reading.waitOptions).timeout + waitAfterMs;
}

/** The wait after the action a step's request asks for, as the wire doors read it. */
function plannedWaitAfterMs(request: unknown): number {
  const reading = readWaitAfter(request, { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS });
  return reading.ok && reading.wait !== undefined ? reading.wait.timeoutMs : 0;
}

/**
 * Read a `controlBatch` payload. Refuses a payload that carries no usable
 * step array, or whose planned wait exceeds `maxTotalWaitMs` (default
 * {@link MAX_BATCH_TOTAL_WAIT_MS}; the relay passes its own tighter bound). A
 * malformed STEP is read as an `invalid` step that fails on its own when the
 * batch runs.
 */
export function readControlBatchRequest(
  payload: unknown,
  limits: { readonly maxTotalWaitMs?: number } = {}
): ControlBatchReading {
  const maxTotalWaitMs = limits.maxTotalWaitMs ?? MAX_BATCH_TOTAL_WAIT_MS;
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      message: `controlBatch request refused: must be a JSON object, got ${describeKind(payload)}. Expected ${CONTROL_BATCH_REQUEST_SHAPE}.`,
    };
  }
  const key = STEP_ARRAY_KEYS.find((k) => payload[k] !== undefined);
  if (key === undefined) {
    return {
      ok: false,
      message: `controlBatch request refused: carries no "actions" array (alias "steps"). Expected ${CONTROL_BATCH_REQUEST_SHAPE}.`,
    };
  }
  const rawSteps = payload[key];
  if (!Array.isArray(rawSteps)) {
    return {
      ok: false,
      message: `controlBatch request refused: "${key}" must be an array of steps, got ${describeKind(rawSteps)}. Expected ${CONTROL_BATCH_REQUEST_SHAPE}.`,
    };
  }
  const flag = STOP_FLAG_KEYS.map((k) => payload[k]).find((v) => typeof v === 'boolean');
  const steps = rawSteps.map((raw, index) => readStep(raw, index));
  const plannedWaitMs = steps.reduce((sum, step) => sum + plannedStepWaitMs(step), 0);
  if (plannedWaitMs > maxTotalWaitMs) {
    return {
      ok: false,
      message: `controlBatch request refused: its waits (wait steps, action steps' waitOptions timeouts, and action and componentAction steps' waitAfter timeouts) total ${plannedWaitMs} ms, more than the ${maxTotalWaitMs} ms one batch may wait. Expected ${CONTROL_BATCH_REQUEST_SHAPE}.`,
    };
  }
  return {
    ok: true,
    steps,
    stopOnError: typeof flag === 'boolean' ? flag : true,
  };
}

// ============================================================================
// Execution
// ============================================================================

/** A step's answer reports failure only by a literal `success: false`. */
function answerFailed(answer: unknown): boolean {
  return isPlainObject(answer) && answer.success === false;
}

/** A thrown error as a failed step's answer, keeping a typed `code`. */
function thrownAnswer(err: unknown): Record<string, unknown> {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown } | null)?.code;
  return {
    success: false,
    error: message,
    ...(typeof code === 'string' && code.length > 0 ? { code } : {}),
  };
}

/** The answer an `invalid` step fails with: the dispatcher's refusal shape. */
function invalidAnswer(step: Extract<ControlBatchParsedStep, { kind: 'invalid' }>) {
  return {
    success: false,
    error: step.message,
    failureDetails: {
      errorCode: 'INVALID_REQUEST',
      message: step.message,
      elementId: step.elementId,
      expectedPayload: CONTROL_BATCH_STEP_SHAPE,
    },
  };
}

async function answerStep(step: ControlBatchParsedStep, deps: ControlBatchDeps): Promise<unknown> {
  switch (step.kind) {
    case 'invalid':
      return invalidAnswer(step);
    case 'wait':
      await new Promise<void>((resolve) => setTimeout(resolve, step.ms));
      return { waited_ms: step.ms };
    case 'snapshot':
      return await deps.snapshot();
    case 'action':
      return await deps.runAction(step.payload);
    case 'componentAction':
      return await deps.runComponentAction(step.payload);
  }
}

/**
 * Run a read batch. A refused request answers a failed, empty batch; nothing
 * here throws.
 */
export async function runControlBatch(
  reading: ControlBatchReading,
  deps: ControlBatchDeps
): Promise<ControlBatchResponse> {
  const batchStart = deps.now();
  if (!reading.ok) {
    return {
      success: false,
      results: [],
      completed: 0,
      total: 0,
      succeededCount: 0,
      failedCount: 0,
      skippedCount: 0,
      durationMs: deps.now() - batchStart,
      error: reading.message,
      code: mapInternalErrorCode('INVALID_REQUEST', reading.message),
    };
  }

  const { steps, stopOnError } = reading;
  const results: ControlBatchStepResult[] = [];
  let failedCount = 0;

  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const start = deps.now();
    let answer: unknown;
    try {
      answer = await answerStep(step, deps);
    } catch (err) {
      answer = thrownAnswer(err);
    }
    const base = {
      index,
      type: step.type,
      ...(step.label !== undefined ? { label: step.label } : {}),
    };
    if (answerFailed(answer)) {
      failedCount++;
      const { message, code } = describeInnerFailure(
        answer,
        `controlBatch step ${index} (${step.type}) failed but supplied no error message.`
      );
      results.push({
        ...base,
        success: false,
        durationMs: deps.now() - start,
        data: answer,
        error: message,
        code,
      });
      if (stopOnError) break;
    } else {
      results.push({ ...base, success: true, durationMs: deps.now() - start, data: answer });
    }
  }

  const completed = results.length;
  const skippedCount = steps.length - completed;
  const response: ControlBatchResponse = {
    success: failedCount === 0 && skippedCount === 0,
    results,
    completed,
    total: steps.length,
    succeededCount: completed - failedCount,
    failedCount,
    skippedCount,
    durationMs: deps.now() - batchStart,
  };
  const firstFailure = results.find((r) => !r.success);
  if (firstFailure) {
    response.error =
      `controlBatch: ${failedCount} of ${steps.length} step${steps.length === 1 ? '' : 's'} failed ` +
      `(first: step ${firstFailure.index} (${firstFailure.type}): ${firstFailure.error})` +
      (skippedCount > 0 ? `; ${skippedCount} skipped after it (stop_on_error)` : '');
    response.code = firstFailure.code;
  }
  return response;
}
