/**
 * Action Executor
 *
 * Executes actions on registered elements and components.
 *
 * Every DOM action this executor performs is dispatched to its own `perform*`
 * functions (`./executor-element-verbs`, and the `control/` helpers they call).
 * `@qontinui/ui-bridge-auto` has its own `performAction` for that package's
 * direct consumers; this executor never hands an action to it.
 *
 * The class keeps its state, its snapshot captures and a one-line delegator
 * per public method; the work lives in `./executor-find`,
 * `./executor-element-action`, `./executor-element-verbs` and
 * `./executor-component-action`, which read that state through one
 * `ExecutorContext` (`./executor-context`), with the shared helpers and error
 * classes in the leaf `./executor-support` (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 11a).
 */

import type { UIBridgeRegistry } from '../core/registry';
import { serializeRegisteredElement, serializeRegisteredComponent } from '../core/registry';
import { withSiblingIndexPass } from '../core/sibling-index';
// The ONE `ElementState` reader — the same one behind every registry snapshot
// entry. This file used to carry a private copy whose `visible` was
// occlusion-blind and counted `opacity: 0` as visible, so an action response
// or a wait could contradict the snapshot taken a moment earlier (plan
// `2026-11-08-ui-bridge-element-state-has-two-readers-and-no-aria-busy`, D1).
// It reads the LIVE element, not the registry's action overlay: a wait must
// observe fields change, and the overlay freezes the ones an action wrote.
import { getElementState } from '../core/element-state';
// The ONE element-action wait, shared with the React relay's
// `executeElementAction` (plan
// `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`).
import { geometryStateNow, readWaitOptions, sleep, waitForState } from './action-wait';
import { isGeometryElement } from '../core/geometry-element';
import type { WaitOptions, FillResult, FillFieldResult, RegisteredElement } from '../core/types';
import type { BrowserEventCapture } from '../debug/browser-capture';
import { fillSingleField } from './fill-form';
import { hasExplicitAriaRole } from '../core/a11y';
import { ErrorImpactAssessor, type UIStateSnapshot } from '../debug/error-impact';
import type { CompositeIdleDetector } from '../idle/composite-idle';
import { findElementByIdentifier } from '../core/element-identifier';
// Phase 1/2 of plan `2026-08-20-ui-bridge-snapshot-identity-and-selector-candidates`:
// the snapshot-identity fold — used here to PARSE a caller-cited id, to compare
// it against the registry's cheap live mount fold, and to stamp `find()`'s own
// payload so an off-process driver folding it can tell whether its comparison
// could see a remount at all.
import { evaluateSnapshotFreshness, type SnapshotFreshness } from '../core/snapshot-signature';
import {
  verdictOf,
  scrubReactProps,
  isValueRedacted,
  verdictFailClosed,
  type RedactionVerdict,
} from '../core/redaction';
import {
  currentFiber,
  hostFiberOf,
  hostElementsUnder,
  owningComponentFiber,
  type FiberLike,
} from './react-fiber';
import { safeSerialize } from './extract-react-state';
import { EffectVerifier } from './effect-verifier';
import type { EffectVerifierDeps } from './effect-verifier';
import { createDefaultSignatureRegistry } from './effect-signatures';
import type {
  ComponentActionPredictRequest,
  ComponentActionPredictResponse,
} from './effect-predict';
import { createSnapshotManager } from '../ai/semantic-snapshot';
import type { SemanticSnapshotManager } from '../ai/semantic-snapshot';
import type { SemanticSnapshot } from '../ai/types';
import type { SignatureLookup } from './effect-signatures';
import type {
  ControlActionRequest,
  ControlActionResponse,
  ComponentActionRequest,
  ComponentActionResponse,
  ComponentActionInvokeOptions,
  ElementActionInvokeOptions,
  WaitResult,
  FindRequest,
  FindResponse,
  ControlSnapshot,
  ActionExecutor,
  FillFormRequest,
  ServerBatchOperation,
  ServerBatchOptions,
  ServerBatchResponse,
  ControlBatchStep,
  ControlBatchResponse,
} from './types';
import { isDisabled } from './executor-support';
import { DiscoveryIds } from './executor-discovery-ids';
import type { ExecutorContext } from './executor-context';
import { find } from './executor-find';
import { executeAction, probeActionTarget } from './executor-element-action';
import { executeComponentAction, predictComponentAction } from './executor-component-action';

// Every name that was public here before the split (plan
// `2026-12-14-game-bridge-residue-followups`, Phase 11a), so `./index` and
// `react/commandHandlers.ts` import them from here unchanged.
export {
  ActionValidationError,
  ElementKindRefusalError,
  FocusNotTakenError,
  GeometryPointerRefusalError,
  NoScrollEffectError,
  SELECT_VALUE_REQUIRED_MESSAGE,
  SEND_KEYS_KEYS_REQUIRED_MESSAGE,
  SET_VALUE_REQUIRED_MESSAGE,
  applyKeyToTextField,
  forcedHoverTiming,
  nextAnimationFrame,
  readHandlerErrorEnvelope,
  requestFormSubmit,
  type HandlerErrorEnvelope,
} from './executor-support';

/**
 * Default action executor implementation
 */
export class DefaultActionExecutor implements ActionExecutor {
  private idleDetector?: CompositeIdleDetector | null;
  private impactAssessor?: ErrorImpactAssessor;
  /**
   * The ids `find()` / `discover()` handed out for unregistered elements, the
   * nodes they name, and the ids dropped since (`./executor-discovery-ids`).
   */
  private discoveryIds: DiscoveryIds;
  /** This executor's state as the executor modules read it. */
  private ctx: ExecutorContext;

  // ---- D3 effect calculus (opt-in; default off = zero hot-path cost) ----
  /** When true, actions with a resolvable signature run a predict-then-verify
   *  cycle and attach `effectVerification` to the response. Off by default so
   *  existing action behaviour is byte-identical. */
  private effectVerificationEnabled: boolean;
  /** Signature registry resolving an EffectSignature per (action, element). */
  private signatureRegistry: SignatureLookup;
  /** Lazily built — only constructed when verification first runs. */
  private effectVerifier?: EffectVerifier;
  /** The verifier's clock and settle, when injected (tests); else real time. */
  private effectTiming?: Pick<EffectVerifierDeps, 'now' | 'settle'>;
  /** Lazily built — converts a ControlSnapshot into a SemanticSnapshot. */
  private snapshotManager?: SemanticSnapshotManager;

  constructor(
    private registry: UIBridgeRegistry,
    private consoleCapture?: BrowserEventCapture,
    options?: {
      maxDiscoveryCacheSize?: number;
      /** Enable D3 effect-calculus verification (default false). */
      enableEffectVerification?: boolean;
      /** Override the signature registry (default: the Phase 1 defaults). */
      signatureRegistry?: SignatureLookup;
      /**
       * Override the effect verifier's clock and settle (default: `Date.now`
       * and a real `sleep`). A seam so a test can drive a slow action through
       * `executeAction` on a pinned clock; the snapshot capture stays the
       * executor's own.
       *
       * @internal Test seam only — not part of the public API.
       */
      effectTiming?: Pick<EffectVerifierDeps, 'now' | 'settle'>;
    }
  ) {
    this.effectTiming = options?.effectTiming;
    this.discoveryIds = new DiscoveryIds(options?.maxDiscoveryCacheSize ?? 500);
    this.effectVerificationEnabled = options?.enableEffectVerification ?? false;
    this.signatureRegistry =
      options?.signatureRegistry ??
      // Phase 5: give the default registry a component-action arm by telling
      // it where declared signatures live. Injected as a closure rather than
      // by importing the registry, so `control/effect-signatures` keeps
      // depending on `core`'s TYPES and never on a live registry instance.
      createDefaultSignatureRegistry({
        declaredComponentSignature: (componentId, actionId) =>
          this.registry.getComponent(componentId)?.actions.find((a) => a.id === actionId)
            ?.signature,
      });
    // Initialize impact assessor if we're in a browser environment
    if (typeof document !== 'undefined') {
      this.impactAssessor = new ErrorImpactAssessor({
        captureUIState: () => this.captureUIStateSnapshot(),
      });
    }
    this.ctx = {
      registry: this.registry,
      consoleCapture: this.consoleCapture,
      impactAssessor: this.impactAssessor,
      discoveryIds: this.discoveryIds,
      signatureRegistry: this.signatureRegistry,
      getIdleDetector: () => this.idleDetector,
      isEffectVerificationEnabled: () => this.effectVerificationEnabled,
      getEffectVerifier: () => this.getEffectVerifier(),
      captureSemanticSnapshot: () => this.captureSemanticSnapshot(),
      checkSnapshotFreshness: (citedSnapshotId) => this.checkSnapshotFreshness(citedSnapshotId),
    };
  }

  /**
   * Toggle D3 effect-calculus verification at runtime. When enabled, any action
   * whose `(action, element)` resolves an {@link EffectSignature} runs a
   * predict-then-verify cycle and returns `effectVerification` on its response.
   */
  setEffectVerificationEnabled(enabled: boolean): void {
    this.effectVerificationEnabled = enabled;
  }

  /**
   * Lazily build the {@link EffectVerifier}. Its snapshot dependency reuses the
   * executor's existing `getSnapshot()` (ControlSnapshot) and the semantic
   * snapshot manager — no parallel capture pipeline. Capture is whole-page;
   * scope is applied by `computeVerification`, not at capture.
   */
  private getEffectVerifier(): EffectVerifier {
    if (!this.effectVerifier) {
      this.effectVerifier = new EffectVerifier({
        captureSnapshot: () => this.captureSemanticSnapshot(),
        settle: this.effectTiming?.settle ?? ((ms: number) => sleep(ms)),
        now: this.effectTiming?.now,
      });
    }
    return this.effectVerifier;
  }

  /**
   * Capture the semantic snapshot the calculus predicts and verifies against.
   *
   * Extracted from {@link getEffectVerifier}'s dependency bag (Phase 6) so the
   * predict route captures through the SAME path verification does. A second
   * capture pipeline would mean a prediction made against a differently shaped
   * world than the one it is later checked against — the difference would then
   * surface as a bogus verification outcome and be blamed on the signature.
   *
   * Read-only: `getSnapshot()` re-derives labels off the live DOM and reads the
   * registry; nothing here mutates registry state, opens a settle window or
   * touches the effect store.
   *
   * Whole-page: scope is applied by `computeVerification`, not at capture.
   */
  private async captureSemanticSnapshot(): Promise<SemanticSnapshot> {
    const control = await this.getSnapshot();
    // Uncapped: the snapshot's 500-element default is a display limit, and an
    // element past it would be invisible to the containment check.
    if (!this.snapshotManager) {
      this.snapshotManager = createSnapshotManager({ maxElements: Infinity });
    }
    return this.snapshotManager.createSnapshot(control);
  }

  /**
   * Set the idle detector for waitAfter support on actions. `null` clears it:
   * a `waitAfter` is then refused by name (`./wait-after`).
   */
  setIdleDetector(detector: CompositeIdleDetector | null): void {
    this.idleDetector = detector;
  }

  /**
   * Capture a lightweight UI state snapshot for error impact assessment.
   */
  private captureUIStateSnapshot(): UIStateSnapshot {
    const allElements = this.registry.getAllElements() as Array<{
      id: string;
      element?: HTMLElement | SVGElement;
    }>;

    const elementIds = new Set<string>();
    const disabledIds = new Set<string>();
    const errorBoundaryElements = new Set<string>();

    for (const el of allElements) {
      elementIds.add(el.id);
      // A geometry element's `element` is its shared host: the host's
      // disabled / alert state is not the entity's.
      if (el.element && !isGeometryElement(el as RegisteredElement)) {
        if (isDisabled(el.element)) {
          disabledIds.add(el.id);
        }
        // Detect error boundary fallback patterns
        if (
          hasExplicitAriaRole(el.element, 'alert') ||
          el.element.dataset.errorBoundary !== undefined ||
          el.element.classList.contains('error-boundary')
        ) {
          errorBoundaryElements.add(el.id);
        }
      }
    }

    return {
      elementIds,
      disabledIds,
      errorBoundaryElements,
      url: typeof window !== 'undefined' ? window.location.href : '',
      timestamp: Date.now(),
    };
  }

  /**
   * Decide whether a caller-cited snapshot id still describes this UI.
   *
   * A thin adapter over {@link evaluateSnapshotFreshness}, which holds the
   * whole rulebook — the two cheap arms, the three-valued verdict, and why
   * "cannot judge" must never render as "fresh". The evaluation is shared
   * rather than reimplemented because this SDK has a SECOND action path (the
   * injected/relay `executeElementAction` in `react/commandHandlers.ts`, a
   * separate DOM implementation that never touches this executor), and a
   * freshness gate that answers differently depending on which transport the
   * caller reached is worse than one that does not exist.
   */
  private checkSnapshotFreshness(citedSnapshotId: string): SnapshotFreshness {
    return evaluateSnapshotFreshness(citedSnapshotId, {
      liveMountFold: this.registry.computeLiveMountFold?.(),
      lastSnapshotIdentity: this.registry.getLastSnapshotIdentity?.(),
    });
  }

  // ---- Delegators: each public method runs the moved function on `ctx` ----

  /**
   * The node an element action on `elementId` would act on, as a read-only
   * probe — see `probeActionTarget` in `./executor-element-action`.
   */
  probeActionTarget(elementId: string): HTMLElement | SVGElement | null {
    return probeActionTarget(this.ctx, elementId);
  }

  /**
   * Execute an action on an element — see `./executor-element-action`.
   */
  executeAction(
    elementId: string,
    request: ControlActionRequest,
    options: ElementActionInvokeOptions = {}
  ): Promise<ControlActionResponse> {
    return executeAction(this.ctx, elementId, request, options);
  }

  /**
   * Query the twin before acting — see `./executor-component-action`.
   */
  predictComponentAction(
    componentId: string,
    actionId: string,
    request: ComponentActionPredictRequest = {}
  ): Promise<ComponentActionPredictResponse> {
    return predictComponentAction(this.ctx, componentId, actionId, request);
  }

  /**
   * Execute an action on a component — see `./executor-component-action`.
   */
  executeComponentAction(
    componentId: string,
    wireRequest: ComponentActionRequest,
    options: ComponentActionInvokeOptions = {}
  ): Promise<ComponentActionResponse> {
    return executeComponentAction(this.ctx, componentId, wireRequest, options);
  }

  /**
   * Find controllable elements — see `./executor-find`.
   *
   * @throws {FindRefusalError} for a request the canonical filter refuses.
   */
  find(options?: FindRequest): Promise<FindResponse> {
    return find(this.ctx, options);
  }

  /**
   * Discover controllable elements
   * @deprecated Use find() instead
   */
  discover(options?: FindRequest): Promise<FindResponse> {
    return this.find(options);
  }

  /**
   * Wait for a condition on an element.
   *
   * Malformed options are refused (`met: false`, `waitedMs: 0`, why in
   * `error`) before anything is looked up, as on an element action: a wait
   * with no finite deadline would poll forever. There is no upper bound on
   * `timeout` here.
   *
   * The element is resolved again on every poll, so one that remounts under
   * its id is followed to its new node. A registered element is followed
   * through its registration alone, because its id may also be the
   * `data-testid` of another element; an unregistered one is looked up again.
   * One that left the page reads as its last node does, detached: not visible.
   */
  async waitFor(elementId: string, options: WaitOptions): Promise<WaitResult> {
    const reading = readWaitOptions(options);
    if (!reading.ok) return { met: false, waitedMs: 0, error: reading.message };
    const waitOptions = reading.waitOptions ?? {};
    const registered = this.registry.getElement(elementId);
    // A geometry element waits on its own reading, never on its host's state.
    if (isGeometryElement(registered)) {
      // The registry is read on every poll: the entity may be unregistered or
      // replaced during the wait.
      return waitForState(() => {
        const current = this.registry.getElement(elementId) ?? registered;
        return isGeometryElement(current) ? geometryStateNow(current) : current.getState();
      }, waitOptions);
    }
    const node = registered?.element ?? findElementByIdentifier(elementId);

    if (!node) {
      return {
        met: false,
        waitedMs: 0,
        error: `Element not found: ${elementId}`,
      };
    }

    let last: HTMLElement | SVGElement = node;
    return waitForState(() => {
      const current = this.registry.getElement(elementId);
      // An id a geometry entity took over: its `element` is the host canvas.
      if (!isGeometryElement(current)) {
        let now: HTMLElement | SVGElement | null = null;
        if (current?.element?.isConnected) now = current.element;
        else if (!registered) now = findElementByIdentifier(elementId);
        if (now) last = now;
      }
      return getElementState(last);
    }, waitOptions);
  }

  /**
   * Get control snapshot
   */
  async getSnapshot(): Promise<ControlSnapshot> {
    // Fourth snapshot path — re-derive DOM-scraped labels first, same as
    // `registry.createSnapshot()` does, or this one emits a `label` frozen at
    // first discovery beside an `ariaLabel` read live. See
    // `UIBridgeRegistry.refreshScrapedText`.
    try {
      this.registry.refreshScrapedText();
    } catch {
      // Non-fatal: fall through with the labels the registry already holds.
    }
    const elements = this.registry.getAllElements();
    const components = this.registry.getAllComponents();
    const workflows = this.registry.getAllWorkflows();

    return {
      timestamp: Date.now(),
      // Delegate to the canonical serializers so this fourth snapshot path
      // (client-side executor) emits the same canonical-superset shape as
      // the registry, server-fallback, and relay paths. The legacy inline
      // map here merged customActions into `actions`; the canonical shape
      // keeps them in the separate `customActions` field.
      elements: withSiblingIndexPass(() =>
        elements.map(
          (el) => serializeRegisteredElement(el) as unknown as ControlSnapshot['elements'][number]
        )
      ),
      components: components.map(
        (comp) =>
          serializeRegisteredComponent(comp) as unknown as ControlSnapshot['components'][number]
      ),
      workflows: workflows.map((wf) => ({
        id: wf.id,
        name: wf.name,
        stepCount: wf.steps.length,
      })),
      activeRuns: [], // Workflow engine manages this
    };
  }

  /**
   * Fill multiple form fields atomically.
   *
   * For each field entry, finds the element by registered ID or DOM query,
   * sets the value based on element type, dispatches proper events, and
   * optionally triggers validation.
   */
  async fillForm(request: FillFormRequest): Promise<FillResult> {
    const fields: Record<string, FillFieldResult> = {};
    let filledCount = 0;
    let errorCount = 0;

    const triggerValidation = request.triggerValidation !== false;
    const clearFirst = request.clearFirst !== false;

    for (const [fieldId, value] of Object.entries(request.fields)) {
      try {
        // Resolve element: try registry first, then DOM query
        const registered = this.registry.getElement(fieldId);
        // A geometry element has no form field: its `element` is a host
        // canvas, and filling that would type into the canvas.
        if (isGeometryElement(registered)) {
          fields[fieldId] = {
            success: false,
            error: `Element ${fieldId} is a geometry element (a 3D entity drawn in a canvas) and has no form field to fill`,
          };
          errorCount++;
          continue;
        }
        let element: HTMLElement | SVGElement | null = registered?.element ?? null;
        if (!element) {
          element = findElementByIdentifier(fieldId);
        }

        if (!element) {
          fields[fieldId] = { success: false, error: `Element not found: ${fieldId}` };
          errorCount++;
          continue;
        }

        // Fill based on element type and value type
        fillSingleField(element, value, clearFirst);

        // Trigger validation if requested
        let validationError: string | undefined;
        if (triggerValidation && 'reportValidity' in element) {
          const isValid = (element as HTMLInputElement).reportValidity();
          if (!isValid) {
            validationError =
              (element as HTMLInputElement).validationMessage || 'Validation failed';
          }
        }

        fields[fieldId] = { success: true, validationError };
        filledCount++;
      } catch (err) {
        fields[fieldId] = {
          success: false,
          error: err instanceof Error ? err.message : String(err),
        };
        errorCount++;
      }
    }

    return {
      success: errorCount === 0,
      filledCount,
      errorCount,
      fields,
    };
  }
}

/**
 * The props of the nearest React component (function / class / forwardRef /
 * memo) that OWNS this DOM element — the component's own props, not the host
 * element's DOM props that `extractReactState` reports. `null` when the
 * element is not React-managed or no component fiber owns it. Used by the
 * component capture (`control/component-capture.ts`).
 *
 * §4.6, fail closed: a component's props can carry the cleartext of ANY input
 * it renders (`<SecretField secret="…">` wrapping a password input), so the
 * verdict is taken over the owning component's whole host subtree, not the
 * element asked about. Every prop VALUE collapses to the sentinel unless the
 * subtree was enumerated completely and no node in it — nor any DOM below
 * those nodes — is value-redacted (a password input or a `data-bridge-redact`
 * boundary).
 */
export function extractOwnerComponentProps(element: Element): Record<string, unknown> | null {
  const host = hostFiberOf(element);
  if (!host) return null;
  const owner = owningComponentFiber(host);
  return owner ? extractComponentFiberProps(owner, element) : null;
}

/**
 * The props of a given component fiber (normalised to its current half),
 * scrubbed under the fail-closed verdict over THAT fiber's host subtree —
 * the same rule as {@link extractOwnerComponentProps}. `anchor` is the DOM
 * node whose own verdict applies when the subtree is clear. The component
 * capture uses it for a registered component's own fiber.
 */
export function extractComponentFiberProps(
  fiber: FiberLike,
  anchor: Element
): Record<string, unknown> {
  const owner = currentFiber(fiber) ?? fiber;
  const raw = (owner as { memoizedProps?: unknown }).memoizedProps;
  const props = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return scrubReactProps(
    safeSerialize(props, new WeakSet<object>(), 0, true) as Record<string, unknown>,
    ownerSubtreeVerdict(owner, anchor)
  );
}

/** Max fibers visited when enumerating an owner's host subtree. */
const OWNER_SUBTREE_FIBER_BUDGET = 5000;

/** Max DOM elements scanned below the owner's hosts (non-React DOM included). */
export const OWNER_SUBTREE_DOM_BUDGET = 20000;

/**
 * The fail-closed VALUE verdict over a component's host subtree: redacted
 * when the enumeration is incomplete (fiber or DOM budget spent), or any host
 * — or any DOM element below one, React-managed or not — is a password
 * input, sits in or holds a `data-bridge-redact` boundary, hosts an OPEN
 * shadow root, or is a custom element (a tag with `-`, which may hold a
 * CLOSED shadow root — `element.shadowRoot` is `null` for those, so this scan
 * cannot see inside).
 */
function ownerSubtreeVerdict(owner: FiberLike, anchor: Element): RedactionVerdict {
  const { elements, exhausted } = hostElementsUnder(owner, OWNER_SUBTREE_FIBER_BUDGET);
  if (exhausted || elements.length === 0) return verdictFailClosed();
  const opaque = (el: Element): boolean =>
    isValueRedacted(el as HTMLElement) || el.shadowRoot !== null || el.tagName.includes('-');
  // Hosts come in pre-order, so a nested host was already scanned as a DOM
  // descendant of its ancestor host: `seen` keeps the scan linear, and the
  // TreeWalker stops the moment the budget is spent (no full NodeList).
  const seen = new Set<Element>();
  for (const node of elements) {
    if (opaque(node)) return verdictFailClosed();
    if (seen.has(node)) continue;
    const doc = node.ownerDocument;
    if (!doc?.createTreeWalker) return verdictFailClosed();
    const walker = doc.createTreeWalker(node, 1 /* NodeFilter.SHOW_ELEMENT */);
    for (let below = walker.nextNode(); below; below = walker.nextNode()) {
      if (seen.size >= OWNER_SUBTREE_DOM_BUDGET) return verdictFailClosed();
      seen.add(below as Element);
      if (opaque(below as Element)) return verdictFailClosed();
    }
  }
  return verdictOf(anchor as HTMLElement);
}

/**
 * Create an action executor
 */
export function createActionExecutor(
  registry: UIBridgeRegistry,
  consoleCapture?: BrowserEventCapture
): ActionExecutor {
  return new DefaultActionExecutor(registry, consoleCapture);
}

// ---------------------------------------------------------------------------
// Server-side batch execution (POST /ui-bridge/batch)
// ---------------------------------------------------------------------------

/** Maximum batch size accepted by the server. */
export const MAX_BATCH_SIZE = 50;

/**
 * Execute multiple UI Bridge operations in a single HTTP round-trip via the
 * server-side batch endpoint (`POST /ui-bridge/batch`).
 *
 * This is distinct from the SDK's `controlBatch` command
 * (`./control-batch.ts`), which runs action / componentAction / wait / snapshot
 * steps in the page. This function sends operations to the Rust relay server, which dispatches each operation through its
 * standard IPC path (including circuit breaker, concurrency, and timeout logic).
 *
 * @param baseUrl - Base URL of the UI Bridge server (e.g., "http://localhost:1420")
 * @param operations - Array of operations to execute
 * @param options - Optional settings (stopOnError)
 * @returns The batch response with per-operation results and timing
 *
 * @example
 * ```ts
 * const response = await batch('http://localhost:1420', [
 *   { id: 'op1', operation: 'discover', params: { interactiveOnly: true } },
 *   { id: 'op2', operation: 'get_elements' },
 * ], { stopOnError: true });
 * ```
 */
export async function batch(
  baseUrl: string,
  operations: ServerBatchOperation[],
  options?: ServerBatchOptions
): Promise<ServerBatchResponse> {
  if (operations.length > MAX_BATCH_SIZE) {
    throw new Error(`Batch size ${operations.length} exceeds maximum of ${MAX_BATCH_SIZE}`);
  }

  const url = `${baseUrl.replace(/\/+$/, '')}/ui-bridge/batch`;
  const body = JSON.stringify({
    operations,
    stopOnError: options?.stopOnError ?? false,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let detail: string;
    try {
      const parsed = JSON.parse(text);
      detail = parsed.error ?? parsed.data?.error ?? text;
    } catch {
      detail = text;
    }
    throw new Error(`Batch request failed (HTTP ${response.status}): ${detail}`);
  }

  const json = await response.json();

  // The server wraps the real payload in ApiResponse { success, data, error }
  const payload = json.data ?? json;
  return {
    success: payload.success,
    results: payload.results,
    totalDurationMs: payload.totalDurationMs,
  };
}

// ---------------------------------------------------------------------------
// Control batch execution (POST /ui-bridge/control/batch)
// ---------------------------------------------------------------------------

/**
 * Execute a sequence of element actions via the control batch endpoint
 * (`POST /ui-bridge/control/batch`).
 *
 * Unlike the lower-level `batch()` helper (which dispatches arbitrary IPC
 * operations), `controlBatch()` accepts simplified action steps with
 * `elementId` / `action` / `params` and returns per-step timing plus a
 * snapshot diff showing which element IDs were added or removed.
 *
 * @param baseUrl - Base URL of the UI Bridge server (e.g., "http://localhost:1420")
 * @param steps - Array of action steps to execute
 * @param options - Optional settings
 * @returns The batch response with per-step results, timing, and snapshot diff
 *
 * @example
 * ```ts
 * const response = await controlBatch('http://localhost:1420', [
 *   { elementId: 'btn-save', action: 'click' },
 *   { elementId: 'input-name', action: 'type', params: { text: 'Alice' } },
 * ], { stopOnError: true });
 * ```
 */
export async function controlBatch(
  baseUrl: string,
  steps: ControlBatchStep[],
  options?: { stopOnError?: boolean }
): Promise<ControlBatchResponse> {
  if (steps.length > MAX_BATCH_SIZE) {
    throw new Error(`Batch size ${steps.length} exceeds maximum of ${MAX_BATCH_SIZE}`);
  }

  const url = `${baseUrl.replace(/\/+$/, '')}/ui-bridge/control/batch`;
  const body = JSON.stringify({
    steps,
    stopOnError: options?.stopOnError ?? true,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let detail: string;
    try {
      const parsed = JSON.parse(text);
      // Handle structured batch_size_exceeded error
      const errorData = parsed.error ? JSON.parse(parsed.error) : parsed.data;
      if (errorData?.error === 'batch_size_exceeded') {
        throw new Error(
          `Batch size exceeded: max ${errorData.max}, received ${errorData.received}`
        );
      }
      detail = parsed.error ?? parsed.data?.error ?? text;
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Batch size exceeded')) throw e;
      detail = text;
    }
    throw new Error(`Control batch request failed (HTTP ${response.status}): ${detail}`);
  }

  const json = await response.json();
  const payload = json.data ?? json;

  return {
    success: payload.success ?? json.success,
    results: payload.results ?? [],
    totalMs: payload.totalMs ?? 0,
    snapshotDiff: payload.snapshotDiff ?? null,
    stoppedEarly: payload.stoppedEarly ?? false,
  };
}
