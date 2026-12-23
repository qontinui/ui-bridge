/**
 * Action executor — the component action
 *
 * `executeComponentAction` and `predictComponentAction`, and the two
 * signature resolvers they share. Moved out of `DefaultActionExecutor`
 * unchanged (plan `2026-12-14-game-bridge-residue-followups`, Phase 11a).
 */

// Phase 3: the executor races every action handler against its abort signal,
// so a handler that ignores the signal is still abandonable at the caller.
// `normalizeActionTimeoutMs` is the wire-boundary guard: `timeoutMs` arrives
// from an HTTP/WS body, so it is validated and clamped here — the one place
// every transport funnels through — rather than reaching `setTimeout` raw.
import { runAbortable, normalizeActionTimeoutMs } from '../core/abortable';
import { ComponentActionUnavailableError } from '../core/component-action-unavailable';
// Phase 2: the executor validates action params against the action's published
// `paramSchema` before the handler runs. See `core/param-schema.ts` for the
// documented subset and for why `warn` is the default mode.
import { getDefaultParamValidationMode } from '../core/param-schema';
// Plan 2026-12-06-game-bridge-followups-scene-adapter, Phase 3: the ONE gate,
// called at every door that dispatches a custom action.
import { gateActionParams } from '../core/param-gate';
import { buildActionFailureDetails } from '../diagnostics';
import { getGlobalEffectStore } from './effect-store';
import { normalizeDeclaredComponentSignature } from './effect-signatures';
import { describeSignatureDisagreement } from './effect-authoring';
import {
  buildComponentActionPrediction,
  unresolvedComponentActionPrediction,
} from './effect-predict';
import type {
  ComponentActionPrediction,
  ComponentActionPredictRequest,
  ComponentActionPredictResponse,
} from './effect-predict';
import type { SemanticSnapshot } from '../ai/types';
import type { ComponentSignatureArms } from './effect-signatures';
import {
  componentWaitAfterRefusalResponse,
  readWaitAfter,
  waitAfterAction,
  waitAfterRefusal,
  type WaitAfterResult,
} from './wait-after';
import type { ActionParams, EffectSignature, EffectVerification } from './effect-types';
import type {
  ComponentActionRequest,
  ComponentActionResponse,
  ComponentActionInvokeOptions,
} from './types';
import {
  validRequestId,
  paramGateFailureDetails,
  readHandlerErrorEnvelope,
} from './executor-support';
import type { ActionActuation } from '../core/types';
import { ActuationRecorder } from './actuation';
import type { ExecutorContext } from './executor-context';

/**
 * Resolve both arms of a component action's effect signature, or `undefined`
 * when this call is not verifying at all (Phase 5).
 *
 * **The switch is the executor-wide one, reused.** `enableEffectVerification`
 * / `setEffectVerificationEnabled` govern the element path and this one
 * together; a second flag would let the two paths disagree about whether
 * verification is on, which is the bug this deliberately does not have.
 *
 * On top of that shared switch there are two component-only arms, and they
 * are here because a component action can carry something an element action
 * cannot — an author-declared signature:
 *
 *   - A declared `ComponentAction.signature` turns verification on for that
 *     action by itself. The alternative is a capability that ships dark: an
 *     author writes down what their action predicts, and nothing checks it
 *     until an operator flips a server-wide switch they may not know exists.
 *     A prediction nobody verifies is not a prediction
 *     [policy: capability-ships-enabled].
 *   - `verifyEffect: false` turns it back off for one call. Verification
 *     costs two extra snapshots plus a settle window, so the caller paying
 *     that cost gets to decline it. The per-request opt-in is the COST
 *     control; the signature-resolves gate is the safeguard.
 *
 * Returns `undefined` when nothing resolves. Nothing is predicted for an
 * action nobody described — no fabricated prediction, ever.
 */
function resolveComponentEffectArms(
  ctx: ExecutorContext,
  componentId: string,
  action: { id: string; signature?: EffectSignature },
  request: ComponentActionRequest
): ComponentSignatureArms | undefined {
  // Explicit per-request opt-out wins over everything, including the
  // executor-wide flag — it is the cost control.
  if (request.verifyEffect === false) return undefined;

  const declaredHere = normalizeDeclaredComponentSignature(
    action.signature,
    componentId,
    action.id
  );
  const wanted =
    ctx.isEffectVerificationEnabled() ||
    request.verifyEffect === true ||
    declaredHere !== undefined;
  if (!wanted) return undefined;

  // `componentSignatureArms` normalizes the declared signature again. That
  // repetition is deliberate: the GATE has to know whether a declaration
  // exists before deciding to resolve at all, and the resolver has to fill
  // the declared arm in for a caller-supplied registry that does not know
  // where declarations live. `normalizeDeclaredComponentSignature` is pure
  // and allocation-light, and threading a precomputed value through would
  // couple the ungated resolver to this gate's control flow.
  return componentSignatureArms(ctx, componentId, action, request.params);
}

/**
 * Resolve both arms of a component action's signature, UNGATED (Phase 6).
 *
 * Split out of {@link resolveComponentEffectArms} because the two callers ask
 * different questions. That one asks *"should this invocation also verify?"*
 * and is rightly gated on the executor-wide switch plus `verifyEffect`. The
 * predict route asks *"what does the twin say?"*, which IS the request — a
 * verification switch is not its cost control, and gating it there would make
 * `/predict` answer `unclassified` for an action that has a perfectly good
 * signature, which is the exact "null reads as harmless" failure Phase 6
 * exists to prevent.
 *
 * Returns `undefined` when nothing resolves. No fabricated prediction, ever.
 */
function componentSignatureArms(
  ctx: ExecutorContext,
  componentId: string,
  action: { id: string; signature?: EffectSignature },
  params?: Record<string, unknown>
): ComponentSignatureArms | undefined {
  const declaredHere = normalizeDeclaredComponentSignature(
    action.signature,
    componentId,
    action.id
  );

  const resolved: ComponentSignatureArms = ctx.signatureRegistry.resolveComponentSignatureArms
    ? ctx.signatureRegistry.resolveComponentSignatureArms(componentId, action.id, params)
    : {
        signature: ctx.signatureRegistry.resolveComponentSignature(componentId, action.id, params),
      };

  // A caller-supplied `signatureRegistry` need not know where declared
  // signatures live; the one on the action in hand is authoritative either
  // way, so fill it in rather than losing it.
  const declared = resolved.declared ?? declaredHere;
  const inferred = resolved.inferred;
  const signature = declared ?? resolved.signature ?? inferred;
  if (!signature) return undefined;
  return { signature, declared, inferred };
}

/**
 * Query the twin before acting — `POST
 * /control/component/:id/action/:actionId/predict` (Phase 6 of plan
 * `2026-09-04-effect-calculus-joins-the-component-action-registry`).
 *
 * Resolves the action's signature, captures a pre-snapshot, runs
 * `predicts(params, omegaPre)` and returns the answer. **The handler is
 * never invoked.** The precedent is `composeSignatures`
 * (`./effect-composition`), documented as *"composes predictions only; it
 * captures NOTHING"*; this is the same discipline for one action.
 *
 * State-neutrality is structural, not promised:
 *   - the handler is not referenced anywhere in this method;
 *   - no settle window is opened (`ActionWindowRegistry` is untouched), so
 *     concurrent background observations are not attributed to a call that
 *     did nothing;
 *   - nothing is written to the effect store — a store entry is a record of a
 *     predict-then-VERIFY cycle, and no verification happened here;
 *   - the only capture is the read-only semantic snapshot the prediction is
 *     computed against, taken through the same path verification uses.
 *
 * The three answers it can give are distinguished by
 * {@link ComponentActionPrediction.status}, never by an absent field —
 * `'unclassified'` (nobody described this action) is a SUCCESSFUL answer and
 * must not be read as "harmless"
 * [policy: unknown-must-not-render-as-a-default].
 */
export async function predictComponentAction(
  ctx: ExecutorContext,
  componentId: string,
  actionId: string,
  request: ComponentActionPredictRequest = {}
): Promise<ComponentActionPredictResponse> {
  const startTime = performance.now();
  // Echoed on every answer below. See `validRequestId`.
  const requestId = validRequestId(request);
  const ok = (prediction: ComponentActionPrediction): ComponentActionPredictResponse => ({
    ...prediction,
    success: true,
    durationMs: performance.now() - startTime,
  });
  const fail = (
    prediction: ComponentActionPrediction,
    error: string,
    code: string
  ): ComponentActionPredictResponse => ({
    ...prediction,
    success: false,
    error,
    code,
    durationMs: performance.now() - startTime,
  });

  const component = ctx.registry.getComponent(componentId);
  if (!component) {
    const message = `Component "${componentId}" not found. Components are only available when their page is active.`;
    return fail(
      unresolvedComponentActionPrediction(componentId, actionId, message, requestId),
      message,
      'COMPONENT_NOT_FOUND'
    );
  }

  const action = component.actions.find((a) => a.id === actionId);
  if (!action) {
    const available = component.actions.map((a) => a.id).join(', ');
    const message = `Action "${actionId}" not found on component "${componentId}". Available actions: ${available}`;
    return fail(
      unresolvedComponentActionPrediction(componentId, actionId, message, requestId),
      message,
      'ACTION_NOT_FOUND'
    );
  }

  const arms = componentSignatureArms(ctx, componentId, action, request.params);

  // No signature → no capture. Capturing a snapshot only to throw it away is
  // pure cost, and a `predictedAgainstSnapshotAt` on an answer that predicted
  // nothing would imply a prediction was attempted against it.
  if (!arms) {
    return ok(
      buildComponentActionPrediction({
        componentId,
        actionId,
        effect: action.effect,
        params: request.params,
        requestId,
      })
    );
  }

  let pre: SemanticSnapshot;
  try {
    pre = await ctx.captureSemanticSnapshot();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const message = `Could not capture a pre-snapshot to predict "${componentId}.${actionId}" against (${detail}).`;
    // NOT reported as `unclassified`: a signature DID resolve, and reporting
    // a capture failure as "nobody described this action" would blame the
    // author for an infrastructure fault and hide the real one.
    return fail(
      unresolvedComponentActionPrediction(componentId, actionId, message, requestId),
      message,
      'SNAPSHOT_CAPTURE_FAILED'
    );
  }

  try {
    return ok(
      buildComponentActionPrediction({
        componentId,
        actionId,
        effect: action.effect,
        arms,
        params: request.params,
        requestId,
        pre,
      })
    );
  } catch (err) {
    // The author's own `predicts` closure threw. That is an authoring bug in
    // the signature, and it is reported as one — never smoothed into a `null`
    // prediction, which would be indistinguishable from "no signature".
    const detail = err instanceof Error ? err.message : String(err);
    const message = `The effect signature for "${componentId}.${actionId}" threw while predicting: ${detail}`;
    return fail(
      unresolvedComponentActionPrediction(componentId, actionId, message, requestId),
      message,
      'SIGNATURE_PREDICT_FAILED'
    );
  }
}

/**
 * Execute an action on a component
 */
export async function executeComponentAction(
  ctx: ExecutorContext,
  componentId: string,
  wireRequest: ComponentActionRequest,
  options: ComponentActionInvokeOptions = {}
): Promise<ComponentActionResponse> {
  const startTime = performance.now();
  // `requestId` is WIRE data, and every response below echoes it. The relay
  // listener hands the request on whole, and the HTTP and WebSocket hops hand
  // on the listed request fields unchecked, so this is where a non-string one
  // is caught (see `validRequestId`). `timeoutMs` and `verifyEffect` are
  // checked where they are read.
  const request: ComponentActionRequest = {
    ...wireRequest,
    requestId: validRequestId(wireRequest),
  };
  // The detector this action's wait is checked against and runs on, read
  // once, as on the element path.
  const idleDetector = ctx.getIdleDetector();
  // Set when the handler is called, and read by every response after it.
  let actuation: ActionActuation | undefined;

  try {
    const component = ctx.registry.getComponent(componentId);
    if (!component) {
      const message = `Component "${componentId}" not found. Components are only available when their page is active.`;
      return {
        success: false,
        error: message,
        failureDetails: buildActionFailureDetails('UB-ELEM-NOT-FOUND', message, {
          elementId: componentId,
          durationMs: performance.now() - startTime,
        }),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    }

    const action = component.actions.find((a) => a.id === request.action);
    if (!action) {
      const message = `Action not found: ${request.action}`;
      return {
        success: false,
        error: message,
        failureDetails: buildActionFailureDetails('UB-UNSUPPORTED-ACTION', message, {
          elementId: componentId,
          context: { action: request.action },
          durationMs: performance.now() - startTime,
        }),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    }

    // `timeoutMs` is WIRE data — every HTTP/WS entry point forwards it
    // verbatim from a JSON body — so it is validated and clamped here,
    // before it can reach a timer. See `normalizeActionTimeoutMs` for the
    // full policy (0 abandons on the next tick; negative / NaN / non-numeric
    // are refused; anything above 24h is clamped, because past 2^31-1
    // `setTimeout` wraps negative and fires immediately).
    const timeout = normalizeActionTimeoutMs(request.timeoutMs);
    if (!timeout.ok) {
      const message = `Action "${request.action}" on component "${componentId}" was rejected: ${timeout.reason}.`;
      return {
        success: false,
        error: message,
        failureDetails: buildActionFailureDetails('UB-VALIDATION-ERROR', message, {
          elementId: componentId,
          context: { action: request.action, timeoutMs: request.timeoutMs },
          durationMs: performance.now() - startTime,
        }),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    }
    const timeoutMs = timeout.timeoutMs;

    // The wait after the action (`./wait-after`): one this executor cannot
    // run as sent is refused now, before the handler runs, exactly as on the
    // element path. A wait that ran and timed out is not a failure.
    const waitAfterRefused = waitAfterRefusal(request, idleDetector);
    if (waitAfterRefused) {
      return componentWaitAfterRefusalResponse(componentId, request, waitAfterRefused, startTime);
    }

    // Phase 2: `paramSchema` is published to agents, so it has to mean
    // something. Validate BEFORE the handler runs — a rejection after a
    // side-effect is not a rejection. The ONE gate every custom-action door
    // calls (`core/param-gate.ts`).
    const gate = gateActionParams(
      action.paramSchema,
      request.params,
      options.paramValidation ?? getDefaultParamValidationMode(),
      { action: request.action, ownerKind: 'component', ownerId: componentId }
    );
    if (!gate.ok) {
      return {
        success: false,
        error: gate.message,
        failureDetails: paramGateFailureDetails(gate, componentId, request.action, startTime),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    }

    // D3 effect calculus, Phase 5: resolve the component action's signature
    // and, when one resolves, wrap the handler in a predict-then-verify
    // cycle. Structurally the same block as the element path above; the
    // difference is only how the signature is found, because a component
    // action's id is free-form and the element verb switch cannot classify
    // it. The verifier never throws on a bad prediction (the outcome is
    // data); a genuine handler failure still propagates to the catch below.
    const arms = resolveComponentEffectArms(ctx, componentId, action, request);
    const signature = arms?.signature;
    // The second arm, evaluated against the SAME pre-snapshot so a reported
    // difference is the arms disagreeing rather than the world moving.
    const otherArm =
      arms?.declared !== undefined && arms.inferred !== undefined && signature === arms.declared
        ? arms.inferred
        : undefined;

    // The handler is *given* a signal (cooperative cancellation) and is
    // *raced* against it (enforced abandonment) — a handler that ignores its
    // signal must still be abandonable at the caller. Phase 3 of plan
    // 2026-08-20-ui-bridge-action-declaration-shape.
    const runHandler = () => {
      actuation = ActuationRecorder.forHandlerWithoutBox('component-action').report();
      return runAbortable((signal) => action.handler(request.params, { signal }), {
        signal: options.signal,
        timeoutMs,
      });
    };

    let outcome: Awaited<ReturnType<typeof runHandler>>;
    let effectVerification: EffectVerification | undefined;
    if (signature) {
      const effectParams: ActionParams = {
        // A component action has no element, so `elementId` stays absent.
        // The settle-window band is picked from this action name exactly as
        // it is for an element action.
        action: request.action,
        params: request.params,
        requestId: request.requestId,
      };
      const verified = await ctx.getEffectVerifier().verifyAction(
        effectParams,
        signature,
        runHandler,
        // The action's own timeout sizes the window's un-anchored bound, so a
        // legitimately long action keeps its window for as long as it runs.
        // The component and its registered elements are the action's own:
        // a concurrent observation of its progress UI is not foreign. Read
        // at attribution time, so elements registered mid-action count.
        {
          alsoPredict: otherArm,
          timeoutMs,
          ownedElementIds: () => [
            componentId,
            ...(ctx.registry.getComponent(componentId)?.elementIds ?? []),
          ],
        }
      );
      outcome = verified.result;
      effectVerification = verified.verification;

      // Two arms resolved and predicted different things → record it. A
      // disagreement is SIGNAL (the inference twin caught a mismatch between
      // the author's declaration and the observed history), never an error:
      // nothing here throws, suppresses it, or changes the action's outcome.
      const disagreement =
        arms?.declared !== undefined && otherArm !== undefined && verified.alsoPredicted
          ? describeSignatureDisagreement(
              { signature: arms.declared, predicted: effectVerification.predicted },
              { signature: otherArm, predicted: verified.alsoPredicted }
            )
          : undefined;

      getGlobalEffectStore().record({
        requestId: request.requestId,
        action: request.action,
        // `componentId` rather than `elementId` — which one is set is what
        // says which surface the cycle came from.
        componentId,
        // Echoed verbatim; never resolved through the verb map here.
        effect: action.effect,
        outcome: effectVerification.outcome,
        cause: effectVerification.cause,
        verification: effectVerification,
        disagreement,
        timestamp: Date.now(),
      });
    } else {
      outcome = await runHandler();
    }

    if (outcome.aborted) {
      // Two arms, two codes. The timeout arm gets the catalog's dedicated
      // `UB-ACTION-TIMEOUT` — it exists, and a consumer matching on it would
      // otherwise never see a component-action timeout. The signal arm has
      // no dedicated code, so it keeps `UB-ACTION-FAILED` and is told apart
      // by `cancelReason`, which BOTH arms carry.
      const message =
        outcome.reason === 'timeout'
          ? `Action "${request.action}" on component "${componentId}" was abandoned after its ${timeoutMs}ms timeout elapsed.`
          : `Action "${request.action}" on component "${componentId}" was cancelled by the caller's abort signal.`;
      return {
        success: false,
        error: message,
        failureDetails: buildActionFailureDetails(
          outcome.reason === 'timeout' ? 'UB-ACTION-TIMEOUT' : 'UB-ACTION-FAILED',
          message,
          {
            elementId: componentId,
            context: { action: request.action, cancelReason: outcome.reason },
            cancelReason: outcome.reason,
            durationMs: performance.now() - startTime,
            timeoutMs,
            // `UB-ACTION-TIMEOUT`'s recovery template renders
            // `${waitDurationMs}` / `${waitCondition}`; without these the
            // agent-facing suggestion would keep the raw placeholders.
            renderContext:
              outcome.reason === 'timeout'
                ? {
                    waitDurationMs: timeoutMs,
                    waitCondition: `action "${request.action}" to resolve`,
                  }
                : undefined,
          }
        ),
        // An abandoned action still changed the page or did not, and the
        // cycle already observed which. Reporting the verification here is
        // how a caller learns that the handler it gave up on had in fact
        // fired — dropping it would hide exactly the case worth seeing.
        effectVerification,
        actuation,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    }

    // Wait for idle after the action if requested: after it succeeded and
    // after its effect was verified, in the element path's order. The
    // caller's signal abandons the wait as it abandons the handler; the
    // wait's own bound is `waitAfterTimeout`, not `timeoutMs`, capped by a
    // wire door's `waitAfterDeadline` (`./wait-after.ts`).
    const wait = readWaitAfter(request);
    let idleWait: WaitAfterResult | undefined;
    if (wait.ok && wait.wait !== undefined && idleDetector != null) {
      const spec = wait.wait;
      const waited = await runAbortable(
        () =>
          waitAfterAction(
            idleDetector,
            spec.target,
            spec.timeoutMs,
            spec.minStableMs,
            options.waitAfterDeadline
          ),
        { signal: options.signal }
      );
      if (waited.aborted) {
        // The action ran, so its result is in the answer; the cancellation
        // is the signal arm of the handler's, with the same code.
        const message = `Action "${request.action}" on component "${componentId}" ran, and the wait after it was cancelled by the caller's abort signal.`;
        return {
          success: false,
          result: outcome.result,
          error: message,
          failureDetails: buildActionFailureDetails('UB-ACTION-FAILED', message, {
            elementId: componentId,
            context: { action: request.action, cancelReason: waited.reason },
            cancelReason: waited.reason,
            durationMs: performance.now() - startTime,
          }),
          effectVerification,
          actuation,
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }
      idleWait = waited.result;
    }

    return {
      success: true,
      result: outcome.result,
      effectVerification,
      actuation,
      ...(idleWait !== undefined
        ? { idleWaitMs: idleWait.idleWaitMs, idleWaitOutcome: idleWait.outcome }
        : {}),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      requestId: request.requestId,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A `useUIComponent` wrapper refusing an action that its latest committed
    // render withdrew while the passive republish still listed it. It gets
    // the early gate's answer, which the same call gets once the registry has
    // caught up: `UB-UNSUPPORTED-ACTION`, not a handler failure whose recovery
    // says "retry", and no stack, because nothing crashed.
    const unavailable = ComponentActionUnavailableError.is(error);
    // A handler's typed throw keeps its own code, hoisted and in `context`,
    // exactly as the element path keeps it — see `readHandlerErrorEnvelope`.
    const handlerError = unavailable ? undefined : readHandlerErrorEnvelope(error);
    return {
      success: false,
      error: message,
      ...(handlerError ? { code: handlerError.code } : {}),
      failureDetails: buildActionFailureDetails(
        unavailable ? 'UB-UNSUPPORTED-ACTION' : 'UB-ACTION-FAILED',
        message,
        {
          elementId: componentId,
          context: handlerError
            ? { action: request.action, code: handlerError.code, ...handlerError.fields }
            : { action: request.action },
          durationMs: performance.now() - startTime,
        }
      ),
      stack: !unavailable && error instanceof Error ? error.stack : undefined,
      ...(actuation && !unavailable ? { actuation } : {}),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      requestId: request.requestId,
    };
  }
}
