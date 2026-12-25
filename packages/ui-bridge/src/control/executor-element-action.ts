/**
 * Action executor — the element action
 *
 * `executeAction`: the request checks, the target resolution chain (shared
 * with the read-only `probeActionTarget`), the dispatch through
 * `./executor-element-verbs`, effect verification, the browser-event diff and
 * the failure envelope. Moved out of `DefaultActionExecutor` unchanged (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 11a).
 */

import { NO_SCROLL_EFFECT } from './scroll-visibility';
// The ONE element-action wait, shared with the React relay's
// `executeElementAction` (plan
// `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`).
import {
  actionAcceptsAsEnabled,
  actionTargetState,
  actionVisibilityReason,
  buildActionWaitTimeoutFailure,
  isGeometryTarget,
  readWaitOptions,
  sleep,
  waitForActionTarget,
} from './action-wait';
import { isGeometryElement, type GeometryRegisteredElement } from '../core/geometry-element';
import type {
  ElementState,
  ActionBrowserEvent,
  ActionErrorDiff,
  RegisteredElement,
} from '../core/types';
import type { CapturedError, AnyCapturedEvent } from '../debug/browser-capture-types';
import { classifyEvent, filterBySeverity } from '../debug/error-severity';
import { computeFingerprint, extractSourceLocation } from '../debug/error-fingerprint';
import { findElementByIdentifier } from '../core/element-identifier';
import { isRecording } from '../core/instrument-unavailable';
// Phase 1/2 of plan `2026-08-20-ui-bridge-snapshot-identity-and-selector-candidates`:
// the snapshot-identity fold — used here to PARSE a caller-cited id, to compare
// it against the registry's cheap live mount fold, and to stamp `find()`'s own
// payload so an off-process driver folding it can tell whether its comparison
// could see a remount at all.
import { supersededSnapshotMessage, type SnapshotFreshness } from '../core/snapshot-signature';
// Phase 3: the ONE ordinal vocabulary both element-resolution chains report in.
import {
  buildElementResolution,
  scoreResolution,
  type ElementResolution,
  type ElementResolutionCandidate,
  type ElementResolutionStrategy,
} from '../core/resolution-score';
// Plan 2026-12-06-game-bridge-followups-scene-adapter, Phase 3: the ONE gate,
// called at every door that dispatches a custom action.
import { ParamGateRefusalError } from '../core/param-gate';
import { getGlobalCtr } from '../ctr/registry';
import { buildActionFailureDetails } from '../diagnostics';
import { getGlobalEffectStore } from './effect-store';
import { takesFilesUnrendered } from './set-files';
import { elementActionParams } from './element-action-params';
import { unhonouredRequestFields } from './request-field-handling';
import {
  readWaitAfter,
  waitAfterAction,
  waitAfterRefusal,
  type WaitAfterResult,
} from './wait-after';
import { unknownActionContext, UnknownActionError } from './actionVocabulary';
import type { ActionParams, EffectVerification } from './effect-types';
import type {
  ControlActionRequest,
  ControlActionResponse,
  ElementActionInvokeOptions,
} from './types';
import { resolvePageSentinel } from '../core/page-sentinel';
import { releaseAfter, type ForcedHoverActionReport } from './forced-hover';
// The ONE inferrer and verb table (plan
// `2026-11-09-an-elements-advertised-verbs-depend-on-which-path-found-it`).
import { inferActions, inferElementType } from '../core/element-kind';
import {
  SUPPORTED_ACTIONS,
  unknownActionHintFor,
  validRequestId,
  forcedHoverOnFailure,
  isForcedHoverResult,
  ElementDisabledError,
  ElementNotVisibleError,
  ElementBlockedError,
  appliedBeforeFailure,
  ActionValidationError,
  ElementKindRefusalError,
  GeometryPointerRefusalError,
  paramGateFailureDetails,
  NoScrollEffectError,
  FocusNotTakenError,
  readHandlerErrorEnvelope,
  pickRefreshFields,
} from './executor-support';
import type { ActuationRecorder } from './actuation';
import { performAction, performGeometryAction } from './executor-element-verbs';
import type { ExecutorContext } from './executor-context';

/**
 * The live node an unregistered id names, in `executeAction`'s resolution
 * order past the registry: the DOM by identifier, then the discovery cache
 * (a `find()` / `discover()` row). `executeAction` tries the CTR between the
 * two; this skips it, because the unknown-verb gate that calls it lets a CTR
 * id carrying a verb through untouched, and resolving one here would
 * self-heal its selectors (`resolveInDOM`) for a refusal. `undefined` when
 * neither holds a connected node.
 */
function resolveUnregisteredNode(
  ctx: ExecutorContext,
  elementId: string
): HTMLElement | SVGElement | undefined {
  const byIdentifier = findElementByIdentifier(elementId);
  if (byIdentifier) return byIdentifier;
  const cached = ctx.discoveryIds.get(elementId);
  return cached?.isConnected ? cached : undefined;
}

/**
 * The registration that owns `node`: the id's own when it holds the node, else
 * the one that does. While an element remounts, its id is still registered
 * with the node that left the page, and the node resolved for the id is a new
 * one: the old registration's handlers and `reveals` are not that node's.
 */
function registrationOf(
  ctx: ExecutorContext,
  elementId: string,
  node: HTMLElement | SVGElement
): RegisteredElement | undefined {
  const byId = ctx.registry.getElement(elementId);
  return byId?.element === node && !isGeometryElement(byId)
    ? byId
    : ctx.registry.findByDOMElement(node);
}

/**
 * Whether `action` is a custom action the id's registration declares for a node
 * other than `node`, and that `node`'s own registration, if it has one yet, does
 * not. Its handler belongs to the component that went away, and a built-in verb
 * of the same name is not what was asked for.
 */
function handlerIsUnmounted(
  ctx: ExecutorContext,
  elementId: string,
  node: HTMLElement | SVGElement,
  action: string
): boolean {
  return (
    ctx.registry.getElement(elementId)?.customActions?.[action] !== undefined &&
    registrationOf(ctx, elementId, node)?.customActions?.[action] === undefined
  );
}

/**
 * The node an element action on `elementId` would act on, resolved by the
 * SAME chain {@link executeAction} uses — a connected registry node, else a
 * node found by identifier, else the Central Target Registry, else this
 * executor's discovery cache, else (for `scroll`) a page sentinel — but as a
 * read-only PROBE: the CTR is walked with `probeInDOM` (no selector
 * promote/demote, no resolution cache or timestamp writes, no
 * `ctr:resolution-*` events) and a stale discovery-cache entry is left in
 * place. `null` when nothing resolves.
 *
 * For a caller asking "would the next click land" (the server
 * wait-for-element `clickable` condition, polled every 100 ms), which must
 * not change the state it observes the way an acting resolution does.
 */
export function probeActionTarget(
  ctx: ExecutorContext,
  elementId: string
): HTMLElement | SVGElement | null {
  return resolveActionTarget(ctx, elementId, { probe: true });
}

/**
 * The shared resolution chain behind {@link executeAction} (acting: the CTR
 * self-heals) and
 * {@link probeActionTarget} (`probe: true`: nothing is mutated or emitted).
 * `onHit` is called for each strategy that produced a node (the first is the
 * one returned); with `wantAlternates` every later arm is probed too, for the
 * response's resolution alternates.
 */
function resolveActionTarget(
  ctx: ExecutorContext,
  elementId: string,
  options: {
    wantAlternates?: boolean;
    action?: string;
    onHit?: (strategy: ElementResolutionStrategy) => void;
    probe?: boolean;
  } = {}
): HTMLElement | SVGElement | null {
  const wantAlternates = options.wantAlternates === true;
  const probe = options.probe === true;
  const recordHit = (strategy: ElementResolutionStrategy): void => options.onHit?.(strategy);
  let element: HTMLElement | SVGElement | null = null;

  const registered = ctx.registry.getElement(elementId);
  // A geometry element has no node to act on: its `element` is the host
  // canvas every entity of its scene shares, so resolving to it would act
  // on the canvas. The chain stops with no node (the later arms could only
  // find some OTHER node under this id); `executeAction` dispatches a
  // geometry element through its own arm instead.
  if (isGeometryElement(registered)) return null;
  // Verify element is still in the live DOM (React re-renders can detach elements)
  if (registered?.element && registered.element.isConnected) {
    element = registered.element;
    recordHit('registry-id');
  }

  // If not registered or detached, try to find by identifier
  if (!element || wantAlternates) {
    const byIdentifier = findElementByIdentifier(elementId);
    if (byIdentifier) {
      element = element ?? byIdentifier;
      recordHit('element-identifier');
    }
  }

  // Try CTR (Central Target Registry) — resolves logical names to DOM
  // elements via self-healing selector fallback chains.
  //
  // The alternates probe deliberately goes through `probeInDOM` instead:
  // `resolveInDOM` self-heals (promotes/demotes selectors, writes the cache,
  // emits resolution events), which is right when the caller is about to act
  // on the result and wrong for a diagnostic probe.
  if (!element) {
    // The page shares this registry, and one from an SDK older than 0.25.0 has
    // no `probeInDOM`: a probe then finds nothing through it, here and below,
    // even where an action would resolve the target with `resolveInDOM`.
    const ctr = getGlobalCtr();
    if (ctr.has(elementId)) {
      if (probe) {
        const probed = ctr.probeInDOM?.(elementId);
        if (probed) {
          element = probed;
          recordHit('ctr-selector');
        }
      } else {
        const result = ctr.resolveInDOM(elementId);
        if (result.resolved && result.element) {
          element = result.element;
          recordHit('ctr-selector');
        }
      }
    }
  } else if (wantAlternates) {
    const ctr = getGlobalCtr();
    if (ctr.has(elementId) && ctr.probeInDOM?.(elementId)) {
      recordHit('ctr-selector');
    }
  }

  // If still not found, check the discovery cache (elements found via
  // find()/discover() that weren't in the registry). A detached entry stays:
  // `executeAction` reads it to report the id stale on every action, and
  // the next find that scans clears the cache.
  const cached = ctx.discoveryIds.get(elementId);
  if (cached && cached.isConnected) {
    if (element === null || wantAlternates) {
      element = element ?? cached;
      recordHit('discovery-cache');
    }
  }

  // Resolve page-level sentinel IDs for scroll actions: "document", "body"
  // and "window" name the page scroll container directly, without a
  // registered element — only when nothing above resolved the id, the
  // precedence every sentinel site applies (core/page-sentinel.ts).
  if (!element && options.action === 'scroll') {
    const page = resolvePageSentinel(elementId, 'scroll');
    if (page) {
      element = page;
      recordHit('page-sentinel');
    }
  }
  return element;
}

/**
 * Execute an action on an element
 */
export async function executeAction(
  ctx: ExecutorContext,
  elementId: string,
  request: ControlActionRequest,
  options: ElementActionInvokeOptions = {}
): Promise<ControlActionResponse> {
  const startTime = performance.now();
  let waitDurationMs = 0;
  // Declared out here so the failure arm can report it as well: a click that
  // threw on a `weak` semantic-path match is precisely when the caller wants
  // to know the match was weak.
  let elementResolution: ElementResolution | undefined;
  // A held forced hover released by this action's dispatch — reported on the
  // failure response too, not only on success.
  let heldRelease: ForcedHoverActionReport['released'];
  // Set once the action's gates pass, and read by both responses.
  let actuation: ActuationRecorder | undefined;
  // Echoed on every response below. See `validRequestId`.
  const requestId = validRequestId(request);

  const wireAction: unknown = (request as ControlActionRequest | undefined)?.action;
  const hasVerb = typeof wireAction === 'string';
  const actionName = hasVerb ? wireAction : '';
  // The request is checked in one order on both doors (the React relay's
  // `executeElementAction` checks it the same way): its params, then its
  // request fields, then `waitOptions`, then its verb. The first defect is
  // the one answered.
  //
  // The params every verb arm reads: `params`, with the request's flat root
  // fields folded in, the same way as on the relay
  // (`./element-action-params`). A `params` the root fields cannot be folded
  // into is refused here, before anything is resolved, with the relay's
  // code and message.
  const paramsReading = elementActionParams(request ?? {});
  if (!paramsReading.ok) {
    const message = paramsReading.message;
    return {
      success: false,
      error: message,
      code: paramsReading.code,
      failureDetails: buildActionFailureDetails('UB-VALIDATION-ERROR', message, {
        elementId,
        context: { action: actionName, field: 'params' },
        durationMs: performance.now() - startTime,
      }),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      requestId,
    };
  }
  const actionParams = paramsReading.params;

  // The detector this action's wait is checked against and runs on, read
  // once: a detector set while the action runs does not change its wait.
  const idleDetector = ctx.getIdleDetector();

  // A request field this door cannot honour is refused by name, never
  // dropped: the one table both doors read (`./request-field-handling`).
  const unhonoured = unhonouredRequestFields(request ?? {}, 'executor', {
    idleDetector: idleDetector != null,
  });
  if (unhonoured) {
    const message = unhonoured.message;
    return {
      success: false,
      error: message,
      failureDetails: buildActionFailureDetails('UB-VALIDATION-ERROR', message, {
        elementId,
        context: { action: actionName, fields: unhonoured.fields },
        durationMs: performance.now() - startTime,
      }),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      requestId,
    };
  }

  // A well-shaped `waitAfter` this executor's detector cannot wait on (an
  // unknown signal, an unparseable indicator, a modifier that is not a finite
  // number at or above 0) is refused by name now: the wait after the action
  // treats a failure as a non-fatal timeout (`./wait-after`).
  const waitAfterRefused = waitAfterRefusal(request, idleDetector);
  if (waitAfterRefused) {
    const message = waitAfterRefused.message;
    return {
      success: false,
      error: message,
      failureDetails: buildActionFailureDetails('UB-VALIDATION-ERROR', message, {
        elementId,
        context: { action: actionName, fields: [waitAfterRefused.field] },
        durationMs: performance.now() - startTime,
      }),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      requestId,
    };
  }

  // `waitOptions` may come from any caller: its shape and sign are checked
  // here, with the relay's rules, so the wait gets a typed value. The
  // timeout cap is the wire doors' (the relay, `server/handlers.ts`): an
  // in-process caller (a workflow, the NL executor) keeps any finite timeout.
  const waitOptionsReading = readWaitOptions(request?.waitOptions);
  if (!waitOptionsReading.ok) {
    const message = waitOptionsReading.message;
    return {
      success: false,
      error: message,
      failureDetails: buildActionFailureDetails('UB-VALIDATION-ERROR', message, {
        elementId,
        context: { action: actionName, field: 'waitOptions' },
        durationMs: performance.now() - startTime,
      }),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      requestId,
    };
  }
  const waitOptions = waitOptionsReading.waitOptions;

  // The verb: built-in actions first. `request` is wire input: a batch step
  // with no `action` reaches here as `undefined`, and is refused like any
  // unknown verb, not crash the batch.
  if (!SUPPORTED_ACTIONS.has(actionName)) {
    // Check if it could be a custom action (we'll verify on the element later).
    // Skip this check for CTR logical names since the element isn't resolved yet.
    const registered = ctx.registry.getElement(elementId);
    const isCtrTarget = !registered && getGlobalCtr().has(elementId);
    // A CTR target may go on to resolve, but only with a verb to run on it.
    const ctrPassesThrough = isCtrTarget && hasVerb;
    // An id the registry does not hold may still name a node `find()` /
    // `discover()` scanned (the discovery cache) or one the DOM resolves —
    // and that node may itself be registered under ANOTHER id. Its own
    // registration decides, as it does once `performAction` resolves it:
    // its declared verbs and custom actions, not a re-inference. The same
    // holds for an id still registered with a node that left the page.
    const holdsLiveNode = isGeometryElement(registered) || registered?.element?.isConnected;
    // For such an id the CTR counts too: nothing lets it through below. (One
    // from an SDK older than 0.25.0 cannot be probed, so there the refusal
    // still describes the old registration.)
    const scanned =
      holdsLiveNode || ctrPassesThrough
        ? undefined
        : registered
          ? (probeActionTarget(ctx, elementId) ?? undefined)
          : resolveUnregisteredNode(ctx, elementId);
    const scannedOwner = scanned ? ctx.registry.findByDOMElement(scanned) : undefined;
    // A verb only the id's old registration declares passes too: it is refused
    // as stale once the node is resolved, not as unknown.
    const declared =
      scannedOwner?.customActions?.[actionName] ?? registered?.customActions?.[actionName];
    if (!declared && !ctrPassesThrough) {
      // The refusal lists THAT node's verbs — its registration's, else as its
      // scanned row advertised them — not the global list, which suggested
      // `sendKeys` for `press` on a scanned button. Nor an unmounted
      // registration's custom actions, which a retry would be refused.
      const listed = scanned ? scannedOwner : registered;
      const hint = unknownActionHintFor(
        hasVerb ? actionName : wireAction,
        registered?.id ?? (scanned ? elementId : undefined),
        listed,
        listed?.actions ?? (scanned ? inferActions(inferElementType(scanned), scanned) : []),
        listed?.type ?? (scanned ? inferElementType(scanned) : undefined)
      );
      const message = hint.message;
      return {
        success: false,
        error: message,
        failureDetails: buildActionFailureDetails('UB-UNSUPPORTED-ACTION', message, {
          elementId,
          context: { action: actionName, ...unknownActionContext(hint) },
          durationMs: performance.now() - startTime,
        }),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId,
      };
    }
  }

  // Opt-in stale-snapshot precondition. Runs BEFORE anything is resolved or
  // executed, because the question it answers is about the caller's
  // reasoning, not about the target: an element that resolves perfectly well
  // can still be the wrong element. Omitting `fromSnapshotId` skips this
  // entirely and preserves the pre-plan behaviour exactly.
  let snapshotFreshness: SnapshotFreshness | undefined;
  if (request.fromSnapshotId !== undefined) {
    const freshness = ctx.checkSnapshotFreshness(request.fromSnapshotId);
    // Reported on EVERY response that opted in, not just the refusals. A
    // caller that asked for a freshness check and got `success: true` needs
    // to see whether the check actually ran — see `checkSnapshotFreshness`.
    snapshotFreshness = freshness;
    if (freshness.verdict === 'superseded') {
      const message = supersededSnapshotMessage(freshness, elementId);
      const details = buildActionFailureDetails('UB-STALE-ELEMENT', message, {
        elementId,
        staleReason: 'snapshot-superseded',
        context: {
          citedSnapshotId: request.fromSnapshotId,
          supersededBy: freshness.supersededBy,
          currentSnapshotId: ctx.registry.getLastSnapshotIdentity?.()?.snapshotId,
        },
        durationMs: performance.now() - startTime,
      });
      // The shared `UB-STALE-ELEMENT` catalog entry recommends re-FINDING the
      // element. That is the right advice for the other three staleReasons
      // (`unmounted`/`rerendered`/`detached` all mean the element is gone) and
      // the WRONG advice here — re-finding the same id would succeed and click
      // the wrong thing. So the re-snapshot recovery is prepended at this emit
      // site rather than bolted onto a catalog entry three other reasons share.
      details.suggestedActions = [
        {
          suggestion: 'Take a fresh snapshot and re-resolve the target from it',
          confidence: 0.95,
          retryable: true,
          priority: 0,
        },
        ...details.suggestedActions,
      ];
      return {
        success: false,
        error: message,
        failureDetails: details,
        snapshotFreshness: freshness,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId,
      };
    }
  }

  // The node (or geometry element) the action was dispatched to: a refusal
  // reports ITS state, not that of whatever the id resolves to by then.
  let acted: HTMLElement | SVGElement | GeometryRegisteredElement | undefined;
  const actedState = (): ElementState | undefined => acted && actionTargetState(acted);
  try {
    // Find the element. Every arm records WHICH strategy produced it, so the
    // response can say what the match is worth — an exact registry hit and a
    // discovery-cache node used to be indistinguishable to the caller. See
    // `core/resolution-score.ts`; the scores are ordinal class labels, not
    // calibrated probabilities.
    const wantAlternates = request.includeResolutionAlternates === true;
    const hits: ElementResolutionCandidate[] = [];
    // What the id is registered as, connected or not.
    const byId = ctx.registry.getElement(elementId);
    // Set when the id resolved as a page sentinel ("document" / "body" /
    // "window" → `<html>`): a `scroll` on it is exempt from the dispatch
    // gate in `performAction`. That arm runs only when nothing else
    // resolved the id, so it is always the arm that produced `element`.
    let pageSentinel = false;
    // A geometry element (a 3D entity drawn in a canvas) is its own target:
    // resolved by registry id to ITSELF, never to the host node it shares.
    // `resolveActionTarget` answers no node for one, so the registry-id hit
    // below is its only resolution. Its state comes from its reading and
    // only its custom actions dispatch (`performGeometryAction`).
    const geometry = isGeometryElement(byId) ? byId : undefined;
    // The built-in `unhover` releases the page's one forced hover whichever
    // element it names, so a registration whose node left the page still takes
    // it, as on the relay. A registered `unhover` handler does not.
    const releaseOnly =
      request.action === 'unhover' && !geometry && !byId?.customActions?.unhover
        ? byId?.element
        : undefined;
    const onPage = resolveActionTarget(ctx, elementId, {
      wantAlternates,
      action: request.action,
      onHit: (strategy) => {
        if (strategy === 'page-sentinel') pageSentinel = true;
        hits.push(scoreResolution(strategy, elementId));
      },
    });
    const element = onPage ?? releaseOnly ?? null;
    if (geometry) hits.push(scoreResolution('registry-id', elementId));
    const resolved: HTMLElement | SVGElement | GeometryRegisteredElement | null =
      geometry ?? element;

    // First hit wins, exactly as before — `hits[0]` is the arm that actually
    // produced `element`. Later entries exist only when the caller asked for
    // alternates.
    elementResolution = hits[0]
      ? buildElementResolution(hits[0], wantAlternates ? hits.slice(1) : undefined)
      : undefined;

    if (!resolved) {
      // Build diagnostic hint for AI consumers
      const wasRegistered = ctx.registry.getElement(elementId);
      const wasInCache = ctx.discoveryIds.has(elementId);
      const wasDropped = ctx.discoveryIds.wasDropped(elementId);
      let hint: string;
      // When the element *was* known to us but is gone, this is a stale
      // reference rather than a never-existed miss — report it as
      // UB-STALE-ELEMENT with the matching `staleReason` discriminator so
      // the runner can re-find instead of re-describing.
      let errorCode: import('../diagnostics').UiBridgeErrorCode = 'UB-ELEM-NOT-FOUND';
      let staleReason: 'unmounted' | 'rerendered' | 'detached' | undefined;
      if (wasRegistered && !wasRegistered.element?.isConnected) {
        hint = `Element '${elementId}' was registered but is no longer in the DOM (component may have unmounted). Try re-discovering with find() or navigate to the page containing this element.`;
        errorCode = 'UB-STALE-ELEMENT';
        staleReason = 'unmounted';
      } else if (wasInCache) {
        hint = `Element '${elementId}' was previously discovered but its DOM node was detached. Run find() again to get a fresh reference.`;
        errorCode = 'UB-STALE-ELEMENT';
        staleReason = 'detached';
      } else if (wasDropped) {
        hint = `Element '${elementId}' was discovered by an earlier find() and has since been dropped: a later find() rescanned the page without handing it out again, or the discovery cache evicted it. Run find() again to get a fresh reference.`;
        errorCode = 'UB-STALE-ELEMENT';
        staleReason = 'detached';
      } else {
        hint = `Element '${elementId}' is not registered and was not discovered by a recent find(). Check the ID is correct and that the page containing it is mounted, then use find()/discover() to locate it. A find() that scans the page drops the ids earlier finds discovered, so act on ids from the latest find().`;
      }
      const message = `Element not found: ${elementId}. ${hint}`;
      return {
        success: false,
        error: message,
        failureDetails: buildActionFailureDetails(errorCode, message, {
          elementId,
          staleReason,
          durationMs: performance.now() - startTime,
        }),
        snapshotFreshness,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId,
      };
    }

    // The registration that feeds the action, its wait and the effect
    // signature: the one that owns the node acted on. A wait that follows the
    // element to a new node replaces it with that node's.
    let registered: RegisteredElement | undefined =
      geometry ?? (element ? registrationOf(ctx, elementId, element) : undefined);
    // The handler is another node's, usually an unmounted component's: stale,
    // as on the relay.
    const refuseUnmountedHandler = (waitedMs?: number): ControlActionResponse => {
      const message = `Element not found: ${elementId}. The '${request.action}' action of element '${elementId}' belongs to a node other than the one on the page, so it cannot run there. The element may be remounting: try again once the node on the page is registered.`;
      return {
        success: false,
        error: message,
        failureDetails: buildActionFailureDetails('UB-STALE-ELEMENT', message, {
          elementId,
          staleReason: 'rerendered',
          durationMs: performance.now() - startTime,
        }),
        snapshotFreshness,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId,
        ...(waitedMs !== undefined ? { waitDurationMs: waitedMs } : {}),
      };
    };
    if (element && handlerIsUnmounted(ctx, elementId, element, request.action)) {
      return refuseUnmountedHandler();
    }

    // Wait for conditions if specified. A page sentinel names the page, not
    // an element with a state to wait on, so it never waits (as on the relay).
    // What the action is dispatched to: the target resolved above, or the node
    // the wait's last poll read.
    let target: HTMLElement | SVGElement | GeometryRegisteredElement = resolved;
    if (waitOptions && !pageSentinel) {
      // This door's own gate, as `performAction` then applies it: none for
      // `unhover`, else `assertActionable`'s visibility and disabled verdicts.
      const action = request.action;
      const custom = (node: HTMLElement | SVGElement) =>
        (registered ?? ctx.registry.findByDOMElement(node))?.customActions?.[action] !== undefined;
      // A target found through its registration is followed through the
      // registration alone, as on the relay. A remounted node carries its
      // `data-testid` before its hook registers it, and that id may also match
      // another element: the identifier lookup would hand the action a node
      // whose handlers are not known yet, or one that is not this element.
      const byRegistration = byId !== undefined && byId.element === element;
      const waitResult = await waitForActionTarget(
        resolved,
        waitOptions,
        {
          action,
          params: actionParams,
          custom,
          rendered: (node) =>
            action === 'unhover' ||
            takesFilesUnrendered(node, action, custom(node)) ||
            actionVisibilityReason(node, action) === null,
          enabled: (node) => actionAcceptsAsEnabled(node, action, custom(node)),
        },
        () => {
          const now = ctx.registry.getElement(elementId);
          let node: HTMLElement | SVGElement | null;
          if (byRegistration) {
            // A geometry entity's `element` is the canvas it shares.
            node = now && !isGeometryElement(now) && now.element?.isConnected ? now.element : null;
          } else {
            node = probeActionTarget(ctx, elementId);
          }
          // With no node, the wait keeps the one it has and its registration.
          if (node) registered = registrationOf(ctx, elementId, node);
          return node;
        }
      );
      waitDurationMs = waitResult.waitedMs;
      if (!waitResult.met) {
        return buildActionWaitTimeoutFailure(
          elementId,
          waitOptions,
          waitResult,
          startTime,
          snapshotFreshness,
          requestId
        );
      }
      // The element can be mid-remount when the wait ends, too.
      const settled = waitResult.target;
      if (
        !isGeometryTarget(settled) &&
        handlerIsUnmounted(ctx, elementId, settled, request.action)
      ) {
        return refuseUnmountedHandler(waitDurationMs);
      }
      // No poll re-reads the owner when none can resolve the node (a CTR from
      // an SDK older than 0.25.0), and it may have re-registered meanwhile.
      if (!byRegistration && !isGeometryTarget(settled)) {
        registered = registrationOf(ctx, elementId, settled);
      }
      if (settled !== resolved) {
        target = settled;
        // The reported resolution describes the node acted on.
        hits.length = 0;
        resolveActionTarget(ctx, elementId, {
          wantAlternates,
          action: request.action,
          probe: true,
          onHit: (strategy) => hits.push(scoreResolution(strategy, elementId)),
        });
        if (hits[0]) {
          elementResolution = buildElementResolution(
            hits[0],
            wantAlternates ? hits.slice(1) : undefined
          );
        }
      }
    }

    acted = target;

    // Capture browser events snapshot BEFORE the action (for diff)
    const actionStartTime = Date.now();
    const eventsBefore = ctx.consoleCapture ? ctx.consoleCapture.getRecent(100) : [];
    const fingerprintsBefore = new Set(eventsBefore.map(computeFingerprint));

    // Capture UI state before action for impact assessment
    ctx.impactAssessor?.captureBeforeState();

    // Execute the action with the params read above.
    // D3 effect calculus: when enabled AND a signature resolves for this
    // (action, element), wrap the execution in a predict-then-verify cycle.
    // Default-off and signature-gated, so the common path is unchanged. The
    // verifier never throws on a bad prediction (the outcome is data); only a
    // genuine action failure propagates to the catch below.
    let result: unknown;
    let effectVerification: EffectVerification | undefined;
    let forcedHover: ForcedHoverActionReport | undefined;
    // Set the moment dispatch is actually entered: an effect verifier that
    // throws in its own pre-observation never reached the page, and must not
    // release a held hover.
    let reachedDispatch = false;
    let pointerTarget: ControlActionResponse['pointerTarget'];
    const onActuation = (recorder: ActuationRecorder) => {
      actuation = recorder;
    };
    const dispatch = (): Promise<unknown> => {
      reachedDispatch = true;
      return isGeometryTarget(target)
        ? performGeometryAction(
            ctx,
            target,
            request.action,
            actionParams,
            (p) => {
              pointerTarget = p;
            },
            onActuation
          )
        : performAction(
            ctx,
            target,
            request.action,
            actionParams,
            registered,
            { pageSentinel },
            onActuation
          );
    };
    // Verify when the executor-wide flag is on OR the caller opted in for this
    // single request via `verifyEffect: true`. The per-request override lets a
    // consumer (e.g. the runner's `effect_check` step) request a verified
    // outcome without flipping a server-wide switch.
    const wantEffectVerification =
      ctx.isEffectVerificationEnabled() || request.verifyEffect === true;
    // The registration whose handler `dispatch` runs, by the rules of
    // `performGeometryAction` and `performAction`.
    const handlerOwner = isGeometryTarget(target)
      ? target
      : (registered ?? ctx.registry.findByDOMElement(target));
    const customAction =
      !SUPPORTED_ACTIONS.has(request.action) ||
      handlerOwner?.customActions?.[request.action] !== undefined;
    const signature = wantEffectVerification
      ? ctx.signatureRegistry.resolve(
          request.action,
          { id: elementId, reveals: registered?.reveals, customAction },
          actionParams as Record<string, unknown> | undefined
        )
      : undefined;
    // A write-class action that reached dispatch releases a held forced
    // hover once it — and, when one runs, the effect verifier's
    // post-observation — has finished (sub-decision 6 of plan
    // 2026-10-22-ui-bridge-hover-forces-the-css-hover-state): `hover` header
    // → `click` revealed button succeeds, then the page is back at rest.
    // Releasing inside the verifier's window would let the un-hover show up
    // as an effect of the click. Everything that returned above (resolution,
    // freshness, wait) never dispatched, and a click/visibility REFUSAL thrown
    // by the gate in `performAction` did not dispatch either — both keep the
    // hold, because the runner retries exactly those.
    await releaseAfter(
      request.action,
      async () => {
        if (signature) {
          const effectParams: ActionParams = {
            action: request.action,
            elementId,
            params: actionParams as Record<string, unknown> | undefined,
            requestId,
          };
          const verified = await ctx
            .getEffectVerifier()
            .verifyAction(effectParams, signature, dispatch);
          result = verified.result;
          effectVerification = verified.verification;
          // Phase 2: record the verified cycle into the process-global effect
          // store so the read-only `GET /effects/recent` endpoint can surface it.
          getGlobalEffectStore().record({
            requestId,
            action: request.action,
            elementId,
            outcome: effectVerification.outcome,
            cause: effectVerification.cause,
            verification: effectVerification,
            timestamp: Date.now(),
          });
        } else {
          result = await dispatch();
        }
      },
      {
        onRelease: (report) => {
          heldRelease = report;
        },
        dispatched: () => reachedDispatch,
        notDispatched: refusedBeforeDispatch,
      }
    );
    // `hover` / `hoverClick` / `unhover` return their forced-hover report as
    // the dispatch result; it is lifted to the response's own field.
    if (isForcedHoverResult(request.action, result)) {
      forcedHover = { ...result.forcedHover };
      result = undefined;
    }
    if (heldRelease) forcedHover = { ...forcedHover, released: heldRelease };

    // Visual click feedback — show a brief highlight at the action location
    // for observability during automation (TuriX-CUA inspired pattern)
    try {
      const { showElementHighlight, HIGHLIGHT_COLORS } = await import('../debug/click-highlight');
      const highlightAction = request.action as keyof typeof HIGHLIGHT_COLORS;
      const color = HIGHLIGHT_COLORS[highlightAction] ?? HIGHLIGHT_COLORS.click;
      // A geometry element has no node to outline; its host is not it.
      if (!isGeometryTarget(target)) showElementHighlight(target, { color, duration: 600 });
    } catch {
      // Non-fatal — highlight is purely visual feedback
    }

    // Brief wait to catch immediate async errors (promise rejections from click handlers)
    let consoleErrors: CapturedError[] | undefined;
    let browserEvents: ActionBrowserEvent[] | undefined;
    let errorDiff: ActionErrorDiff | undefined;
    let errorImpact: import('../debug/error-impact').ErrorImpact | undefined;
    if (ctx.consoleCapture) {
      await sleep(50);

      // Legacy: console errors only (backward compat)
      const errors = ctx.consoleCapture.getConsoleSince(actionStartTime);
      if (errors.length > 0) consoleErrors = errors;

      // Enhanced: all browser events since action, enriched
      const allEventsSince = ctx.consoleCapture.getSince(actionStartTime);
      if (allEventsSince.length > 0) {
        // Filter out noise, enrich with severity/fingerprint/source
        const significantEvents = filterBySeverity(allEventsSince, 'warning');
        if (significantEvents.length > 0) {
          browserEvents = enrichEvents(significantEvents);
        }
      }

      // Compute error diff: what changed because of this action
      const eventsAfter = ctx.consoleCapture.getRecent(100);
      errorDiff = computeActionErrorDiff(fingerprintsBefore, eventsBefore, eventsAfter);

      // Assess error impact on UI state if significant errors occurred
      if (ctx.impactAssessor && errorDiff && errorDiff.newErrors.length > 0) {
        // Use the most significant new error for impact assessment
        const topNewError = errorDiff.newErrors[0];
        errorImpact = ctx.impactAssessor.assessImpact(topNewError.event);
      }
    }

    // Wait for idle after action if requested
    let idleWait: WaitAfterResult | undefined;
    // Any `waitAfter` but `null` asks (`./request-field-handling`); one this
    // executor cannot wait on was refused above, before anything ran. A wire
    // door's deadline caps it (`./wait-after.ts`); in-process, none does.
    const wait = readWaitAfter(request);
    if (wait.ok && wait.wait !== undefined && idleDetector != null) {
      idleWait = await waitAfterAction(
        idleDetector,
        wait.wait.target,
        wait.wait.timeoutMs,
        wait.wait.minStableMs,
        options.waitAfterDeadline
      );
    }

    const elementState = actionTargetState(target);

    // B1+M2: Push the freshly-computed post-action state into the registry
    // so subsequent `/control/element/:id` and `/control/snapshot` reads
    // reflect the mutation (input value, checked, focus, ...) even when
    // React detaches/re-creates the DOM node between the action and the
    // next read. Only refreshes if `elementId` resolves to a registered
    // entry — find()/discover()-cached IDs won't have one and that's fine.
    try {
      // Never for a geometry element: its state is read live from its
      // reader, and an overlay pinned from this read would mask the next.
      // One may have taken the id over while the action waited on its DOM node.
      const refreshUpdates =
        geometry || isGeometryElement(ctx.registry.getElement(elementId))
          ? null
          : pickRefreshFields(request.action, elementState);
      if (refreshUpdates && ctx.registry.refreshElement) {
        ctx.registry.refreshElement(elementId, refreshUpdates);
      }
    } catch {
      // Refresh is best-effort observability — never let it sink an
      // otherwise-successful action.
    }

    return {
      success: true,
      elementState,
      result,
      consoleErrors,
      browserEvents,
      errorDiff,
      errorImpact,
      ...(isRecording(ctx.consoleCapture) ? {} : { browserEventsMeasured: false as const }),
      effectVerification,
      elementResolution,
      snapshotFreshness,
      ...(forcedHover ? { forcedHover } : {}),
      // Where a geometry element's pointer verb landed (its reader's point).
      ...(pointerTarget ? { pointerTarget } : {}),
      ...(actuation ? { actuation: actuation.report() } : {}),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      requestId,
      waitDurationMs,
      ...(idleWait !== undefined
        ? { idleWaitMs: idleWait.idleWaitMs, idleWaitOutcome: idleWait.outcome }
        : {}),
    };
  } catch (error) {
    // For the disabled-state pre-check, surface the live element snapshot
    // alongside the error so callers can see why the click was refused
    // without having to issue a follow-up `/element/:id` read. The
    // `getElementState` snapshot already exposes `enabled` and
    // `computedStyles.pointerEvents`, so no separate field is needed.
    let elementState: ElementState | undefined;
    const message = error instanceof Error ? error.message : String(error);
    // A custom-action handler's typed throw carries its own machine-readable
    // code (+ any fields it attached). Preserve it instead of flattening to
    // the message — see `readHandlerErrorEnvelope`.
    const handlerError = readHandlerErrorEnvelope(error);
    let failureDetails;
    if (error instanceof ElementDisabledError) {
      try {
        elementState = actedState();
      } catch {
        // Best-effort — never let snapshot failure mask the original error.
      }
      // Precedence: native > aria > pointer-none (a native `disabled`
      // property is the strongest, most actionable signal).
      const sig = error.elementState;
      if (sig === null) {
        // A geometry element its app marks disabled: no DOM signal to name.
        failureDetails = buildActionFailureDetails('UB-ELEM-DISABLED', message, {
          elementId,
          context: { entityDisabled: true },
          durationMs: performance.now() - startTime,
        });
      } else {
        const disabledReason: 'native' | 'aria' | 'pointer-none' = sig.nativeDisabled
          ? 'native'
          : sig.ariaDisabled
            ? 'aria'
            : 'pointer-none';
        failureDetails = buildActionFailureDetails('UB-ELEM-DISABLED', message, {
          elementId,
          disabledReason,
          context: {
            ariaDisabled: sig.ariaDisabled,
            nativeDisabled: sig.nativeDisabled,
            pointerEvents: sig.pointerEvents,
          },
          durationMs: performance.now() - startTime,
        });
      }
    } else if (error instanceof ElementNotVisibleError) {
      try {
        elementState = actedState();
      } catch {
        // Best-effort snapshot — never mask the original error.
      }
      failureDetails = buildActionFailureDetails('UB-ELEM-NOT-VISIBLE', message, {
        elementId,
        visibilityReason: error.visibilityReason,
        durationMs: performance.now() - startTime,
      });
    } else if (error instanceof ElementBlockedError) {
      try {
        elementState = actedState();
      } catch {
        // Best-effort snapshot — never mask the original error.
      }
      failureDetails = buildActionFailureDetails('UB-ELEM-BLOCKED', message, {
        elementId,
        occludedBy: error.occludedBy,
        occludedPct: error.occludedPct,
        durationMs: performance.now() - startTime,
      });
    } else if (error instanceof NoScrollEffectError) {
      // Same envelope as the relay: `errorCode` is NO_SCROLL_EFFECT (not in the
      // generated `UiBridgeErrorCode` catalog, hence the widening) and
      // `scrollInfo` rides in `context`. The top-level `code` is hoisted below.
      const base = buildActionFailureDetails('UB-ACTION-FAILED', message, {
        elementId,
        context: { action: request.action, scrollInfo: error.scrollInfo },
        durationMs: performance.now() - startTime,
      });
      failureDetails = { ...base, errorCode: NO_SCROLL_EFFECT } as unknown as typeof base;
    } else if (error instanceof FocusNotTakenError) {
      // A dispatched failure, keyed on `context.reason` — the catalog code is
      // unchanged, so the runner's closed mapping needs nothing new.
      failureDetails = buildActionFailureDetails('UB-ACTION-FAILED', message, {
        elementId,
        context: { action: 'focus', reason: error.reason },
        durationMs: performance.now() - startTime,
      });
    } else if (error instanceof ParamGateRefusalError) {
      // Refused by the action's own published `paramSchema` before its
      // handler ran — the component path's codes, on the element door.
      failureDetails = paramGateFailureDetails(error.refusal, elementId, request.action, startTime);
    } else if (error instanceof GeometryPointerRefusalError) {
      // A geometry element's pointer reader refused the verb (`entity_occluded`,
      // …): nothing was dispatched. Its code is hoisted below; its fields
      // ride in `context` beside the `geometry-pointer` marker.
      failureDetails = buildActionFailureDetails('UB-ACTION-FAILED', message, {
        elementId,
        // The reader's fields first: `action`, `refusal` and `code` are the door's.
        context: {
          ...error.fields,
          action: request.action,
          refusal: error.refusal,
          code: error.code,
        },
        durationMs: performance.now() - startTime,
      });
    } else if (error instanceof ElementKindRefusalError) {
      // The marker survives the flattening to `UB-ACTION-FAILED`: a caller
      // keys on `context.refusal`, never on the message.
      failureDetails = buildActionFailureDetails('UB-ACTION-FAILED', message, {
        elementId,
        context: { action: request.action, refusal: error.refusal },
        durationMs: performance.now() - startTime,
      });
    } else {
      // An unknown verb raised inside dispatch reports the same errorCode as
      // the early gate (`UB-UNSUPPORTED-ACTION`), not a generic failure.
      const errorCode =
        error instanceof UnknownActionError ? 'UB-UNSUPPORTED-ACTION' : 'UB-ACTION-FAILED';
      failureDetails = buildActionFailureDetails(errorCode, message, {
        elementId,
        // The canonical `errorCode` stays `UB-ACTION-FAILED` (except an
        // `UnknownActionError`, which is `UB-UNSUPPORTED-ACTION` like the
        // early gate) — the handler's vocabulary is not the SDK taxonomy. Its `code` and the fields it
        // attached ride in `context`, which is exactly the untyped bag the
        // other failure paths already use for their discriminators.
        context: handlerError
          ? { action: request.action, code: handlerError.code, ...handlerError.fields }
          : { action: request.action },
        durationMs: performance.now() - startTime,
      });
    }
    return {
      success: false,
      error: message,
      // Hoisted so callers can match on `code` without walking
      // `failureDetails.context` — and so the runner's `data.code` read
      // (mcp/ui_bridge/elements.rs) sees the handler's code rather than
      // nothing. A param-gate refusal hoists its own code, as both native
      // executors do. Omitted entirely for untyped errors.
      ...(handlerError ? { code: handlerError.code } : {}),
      ...(error instanceof ParamGateRefusalError ? { code: error.refusal.errorCode } : {}),
      ...(error instanceof GeometryPointerRefusalError ? { code: error.code } : {}),
      failureDetails,
      stack: error instanceof Error ? error.stack : undefined,
      elementState,
      elementResolution,
      snapshotFreshness,
      ...forcedHoverOnFailure(error, heldRelease),
      // A scroll that moved nothing did run.
      ...(actuation && (error instanceof NoScrollEffectError || !refusedBeforeDispatch(error))
        ? { actuation: actuation.report() }
        : {}),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      requestId,
      waitDurationMs,
    };
  }
}

/**
 * Whether `err` refused the action with nothing dispatched. A `hoverClick`
 * refused after its hover did change the page, so it is not one.
 */
function refusedBeforeDispatch(err: unknown): boolean {
  return (
    !(err instanceof Error && appliedBeforeFailure.has(err)) &&
    (err instanceof ElementDisabledError ||
      err instanceof ElementNotVisibleError ||
      err instanceof ElementBlockedError ||
      // Also covers `GeometryPointerRefusalError` (a geometry reader refused the
      // verb; nothing was dispatched, as on the relay), which subclasses it.
      err instanceof ActionValidationError ||
      // A param-gate refusal: the handler never ran.
      err instanceof ParamGateRefusalError ||
      // An unknown verb is refused, not dispatched.
      err instanceof UnknownActionError)
  );
}

// ---------------------------------------------------------------------------
// Action-error enrichment helpers
// ---------------------------------------------------------------------------

/**
 * Enrich raw browser events with severity, fingerprint, and source location.
 */
function enrichEvents(events: AnyCapturedEvent[]): ActionBrowserEvent[] {
  return events.map((event) => {
    const { severity, reason } = classifyEvent(event);
    const fingerprint = computeFingerprint(event);
    const stack = 'stack' in event ? (event as { stack?: string }).stack : undefined;
    return {
      event,
      severity,
      reason,
      fingerprint,
      sourceLocation: extractSourceLocation(stack),
    };
  });
}

/**
 * Compute error diff between before and after event snapshots.
 * "New" = fingerprints present after but not before.
 * "Resolved" = fingerprints present before but not after.
 */
function computeActionErrorDiff(
  fingerprintsBefore: Set<string>,
  eventsBefore: AnyCapturedEvent[],
  eventsAfter: AnyCapturedEvent[]
): ActionErrorDiff | undefined {
  const fingerprintsAfter = new Set(eventsAfter.map(computeFingerprint));

  // Find new fingerprints (in after but not in before)
  const newFingerprints = new Set<string>();
  for (const fp of fingerprintsAfter) {
    if (!fingerprintsBefore.has(fp)) newFingerprints.add(fp);
  }

  // Find resolved fingerprints (in before but not in after)
  const resolvedFingerprints = new Set<string>();
  for (const fp of fingerprintsBefore) {
    if (!fingerprintsAfter.has(fp)) resolvedFingerprints.add(fp);
  }

  // No changes — skip the diff entirely
  if (newFingerprints.size === 0 && resolvedFingerprints.size === 0) {
    return undefined;
  }

  // Build enriched lists: pick representative event per fingerprint
  const newErrors = enrichEvents(
    eventsAfter.filter((e) => newFingerprints.has(computeFingerprint(e)))
  );
  const resolvedErrors = enrichEvents(
    eventsBefore.filter((e) => resolvedFingerprints.has(computeFingerprint(e)))
  );

  // Deduplicate: keep one per fingerprint
  const deduped = (list: ActionBrowserEvent[]) => {
    const seen = new Set<string>();
    return list.filter((e) => {
      if (seen.has(e.fingerprint)) return false;
      seen.add(e.fingerprint);
      return true;
    });
  };

  const dedupedNew = deduped(newErrors);
  const dedupedResolved = deduped(resolvedErrors);

  const countErrors = (list: ActionBrowserEvent[]) =>
    list.filter((e) => e.severity === 'crash' || e.severity === 'error').length;

  return {
    newErrors: dedupedNew,
    resolvedErrors: dedupedResolved,
    errorDelta: countErrors(dedupedNew) - countErrors(dedupedResolved),
  };
}
