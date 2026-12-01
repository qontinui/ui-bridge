/**
 * Native Element and Component Registry
 *
 * Central registry for all UI elements and components registered with UI Bridge Native.
 * Adapted from ui-bridge for React Native environments.
 */

import type {
  RegisteredNativeElement,
  RegisteredNativeComponent,
  NativeElementState,
  NativeElementType,
  NativeStandardAction,
  NativeCustomAction,
  NativeBridgeSnapshot,
  NativeElementIdentifier,
  NativeElementRef,
  ElementBbox,
  Workflow,
  BridgeEvent,
  BridgeEventType,
  BridgeEventListener,
  IREffect,
  RouteInfo,
} from './types';
import { serializeElementCustomActions } from '../../core/element-actions';
import { queryByNonRoleOrRole } from '../../core/interactive';

/**
 * Options for registering an element
 */
export interface RegisterElementOptions {
  type?: NativeElementType;
  label?: string;
  actions?: NativeStandardAction[];
  customActions?: Record<string, NativeCustomAction>;
  props?: Record<string, unknown>;
  treePath?: string;
  testId?: string;
  accessibilityLabel?: string;
}

/**
 * Options for registering a component
 */
export interface RegisterComponentOptions {
  name: string;
  description?: string;
  actions?: Array<{
    id: string;
    label?: string;
    description?: string;
    /**
     * Phase 2 (same plan): the action's published parameter schema. It was
     * ABSENT here and dropped by the object literal in `registerComponent`
     * below, so the field `ComponentAction` declares could never reach a
     * registered native component and the native invocation seam had nothing
     * to validate against. That is the silent-drop trap the plan warns about,
     * already realised.
     */
    paramSchema?: Record<string, unknown>;
    /**
     * Phase 4 (same plan): the safety annotation. Absent here, an author's
     * `effect: 'destructive'` would die at this hop exactly the way
     * `paramSchema` did before Phase 2 — the literal below has a closed field
     * list and nothing type-checks the omission.
     */
    effect?: IREffect;
    /**
     * Phase 3 (plan 2026-08-20-ui-bridge-action-declaration-shape): the second
     * argument is the `ActionHandlerOptions` bag carrying the cancellation
     * signal. A 1-arity handler stays assignable.
     */
    handler: (params?: unknown, options?: { signal?: AbortSignal }) => unknown | Promise<unknown>;
  }>;
  elementIds?: string[];
}

/**
 * Options for {@link NativeUIBridgeRegistry.updateComponentMeta}.
 *
 * Every field is optional and `undefined` means "leave the registered value
 * alone". A consequence worth stating: a `description` cannot be CLEARED
 * through this door, only replaced. Pass `actions: []` to publish an empty
 * action list; that is distinguishable from omitting the field.
 */
export interface UpdateComponentMetaOptions {
  name?: string;
  description?: string;
  actions?: RegisterComponentOptions['actions'];
  elementIds?: string[];
}

/**
 * Map declared component actions into the registry's stored shape.
 *
 * ⚠ CLOSED FIELD LIST. Any `ComponentAction` field not named here is dropped,
 * silently: the literal stays assignable, the serializer still runs, the field
 * is simply never there. `paramSchema` was exactly that until Phase 2, and
 * `effect` is the Phase 4 addition that would have gone the same way.
 *
 * It lives in ONE place on purpose. `registerComponent` and
 * `updateComponentMeta` both publish actions, and a second hand-rolled copy of
 * this list is precisely how those two drops happened.
 */
function toRegisteredComponentActions(
  actions: NonNullable<RegisterComponentOptions['actions']>
): RegisteredNativeComponent['actions'] {
  return actions.map((a) => ({
    id: a.id,
    label: a.label,
    description: a.description,
    paramSchema: a.paramSchema,
    effect: a.effect,
    handler: a.handler,
  }));
}

/**
 * Value signature of everything about an action list that reaches a bridge
 * consumer.
 *
 * `handler` is excluded deliberately: it is never published, and call sites
 * pass inline closures that are freshly allocated on every render — including
 * it would make `updateComponentMeta` report a change on every call. Order is
 * significant, because published order is the order an agent reads actions in.
 *
 * `paramSchema` is typed `Record<string, unknown>`, so it can be cyclic or hold
 * a BigInt. This runs on a render-path publish, so it must not throw: such a
 * schema degrades to a signature that cannot see schema changes.
 */
function publishedActionSignature(actions: RegisteredNativeComponent['actions']): string {
  const head = (a: RegisteredNativeComponent['actions'][number]) => [
    a.id,
    a.label,
    a.description,
    a.effect,
  ];
  try {
    return JSON.stringify(actions.map((a) => [...head(a), a.paramSchema]));
  } catch {
    return JSON.stringify(actions.map(head));
  }
}

/** Positional equality for the optional `elementIds` list. */
function sameElementIds(a: string[] | undefined, b: string[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * Registry configuration
 */
export interface NativeRegistryConfig {
  verbose?: boolean;
  onEvent?: BridgeEventListener;
}

/**
 * Infer available actions based on element type
 */
function inferActions(type: NativeElementType): NativeStandardAction[] {
  const baseActions: NativeStandardAction[] = ['focus', 'blur'];

  switch (type) {
    case 'button':
    case 'touchable':
    case 'pressable':
      return [...baseActions, 'press', 'longPress', 'doubleTap'];
    case 'input':
      return [...baseActions, 'press', 'type', 'clear'];
    case 'text':
      return [...baseActions, 'press', 'longPress'];
    case 'view':
      return [...baseActions, 'press'];
    case 'scroll':
      return [...baseActions, 'scroll', 'swipe'];
    case 'list':
      return [...baseActions, 'scroll', 'swipe'];
    case 'listItem':
      return [...baseActions, 'press', 'longPress', 'swipe'];
    case 'switch':
    case 'checkbox':
      return [...baseActions, 'press', 'toggle'];
    case 'radio':
      return [...baseActions, 'press'];
    case 'image':
      return [...baseActions, 'press', 'longPress'];
    case 'modal':
      return ['focus', 'blur'];
    case 'custom':
    default:
      return [...baseActions, 'press'];
  }
}

/**
 * Copy a {@link RouteInfo} one level deep (its `params` / `queryParams`
 * objects and `routeStack` array too), so neither the caller of
 * `setRouteInfo` nor a snapshot consumer can mutate the registry's slot or a
 * previously emitted snapshot through a shared reference. Absent fields stay
 * absent.
 */
function copyRouteInfo(info: RouteInfo): RouteInfo {
  const copy: RouteInfo = { ...info };
  if (info.params) copy.params = { ...info.params };
  if (info.queryParams) copy.queryParams = { ...info.queryParams };
  if (info.routeStack) copy.routeStack = [...info.routeStack];
  return copy;
}

/**
 * What the snapshot's `totalInteractiveInDOM` diagnostic counts (when a DOM is
 * present): these tags, or an explicit role in {@link NATIVE_COUNTED_ROLES}.
 * This counter's own set, kept as it was — it is not the web auto-register
 * definition (no `radio`, no tabindex / contenteditable / data-* part).
 */
const NATIVE_COUNTED_NON_ROLE_SELECTOR = 'button, input, select, textarea, a[href]';

/** The explicit roles the `totalInteractiveInDOM` diagnostic counts. */
const NATIVE_COUNTED_ROLES: readonly string[] = [
  'button',
  'tab',
  'link',
  'checkbox',
  'switch',
  'menuitem',
];

/**
 * Native UI Bridge Registry
 *
 * Manages registration and lookup of native UI elements and components.
 */
export class NativeUIBridgeRegistry {
  private elements = new Map<string, RegisteredNativeElement>();
  private components = new Map<string, RegisteredNativeComponent>();
  private workflows = new Map<string, Workflow>();
  private eventListeners = new Map<BridgeEventType, Set<BridgeEventListener>>();
  private config: NativeRegistryConfig;
  /**
   * The route TEMPLATE the app last reported through `useRouteAwareness`
   * (via {@link setRouteInfo}), emitted on every snapshot as `page.route`.
   */
  private reportedRoute: RouteInfo | undefined = undefined;

  constructor(config: NativeRegistryConfig = {}) {
    this.config = config;
  }

  /**
   * Set the route info emitted as `page.route` on every snapshot — the
   * router-asserted TEMPLATE, normally reported by `useRouteAwareness`.
   * Pass `undefined` to clear it (the hook does so on unmount), after which
   * snapshots omit `page` again.
   *
   * The value is copied, so a later mutation by the caller cannot alter what
   * is stored or what an already-emitted snapshot holds.
   */
  setRouteInfo(info: RouteInfo | undefined): void {
    this.reportedRoute = info ? copyRouteInfo(info) : undefined;
  }

  /** Read-only accessor for the reported route info, if any (a copy). */
  getRouteInfo(): RouteInfo | undefined {
    return this.reportedRoute ? copyRouteInfo(this.reportedRoute) : undefined;
  }

  // ============================================================================
  // Element Management
  // ============================================================================

  /**
   * Register a native element
   */
  registerElement(
    id: string,
    ref: React.RefObject<NativeElementRef>,
    options: RegisterElementOptions = {}
  ): RegisteredNativeElement {
    const {
      type = 'custom',
      label,
      actions = inferActions(type),
      customActions,
      props,
      treePath = id,
      testId,
      accessibilityLabel,
    } = options;

    // Create state getter
    const getState = (): NativeElementState => {
      const element = ref.current;
      if (!element) {
        return {
          mounted: false,
          visible: false,
          enabled: false,
          focused: false,
          layout: null,
        };
      }

      // State is populated by the element during onLayout
      // Here we return the stored state from the element's metadata
      const stored = this.elements.get(id);
      if (stored && stored.getState !== getState) {
        return stored.getState();
      }

      return {
        mounted: true,
        visible: true,
        enabled: true,
        focused: false,
        layout: null,
      };
    };

    // Create identifier getter
    const getIdentifier = (): NativeElementIdentifier => ({
      uiId: id,
      testId: testId || id,
      accessibilityLabel,
      treePath,
    });

    const registered: RegisteredNativeElement = {
      id,
      ref,
      type,
      label,
      actions,
      customActions,
      props,
      getState,
      getIdentifier,
      registeredAt: Date.now(),
      mounted: true,
    };

    this.elements.set(id, registered);

    this.emit('element:registered', { id, type, label });

    if (this.config.verbose) {
      console.log(`[ui-bridge-native] Registered element: ${id} (${type})`);
    }

    return registered;
  }

  /**
   * Unregister an element.
   *
   * `expectedRef` is an OWNERSHIP guard mirroring the web registry's. Ids are a
   * shared key space and `registerElement` is last-write-wins, so a consumer
   * that keys ids on a *slot* rather than a component instance can have two
   * components hold the same id across a re-layout: A registers, B re-registers
   * over it, then A unmounts. Deleting unconditionally there strands B — still
   * mounted, no registry entry, permanently. Callers that hold the ref they
   * registered pass it; a mismatch makes this a no-op. Omitting it keeps the
   * historical unconditional behavior.
   */
  unregisterElement(id: string, expectedRef?: React.RefObject<NativeElementRef>): void {
    const element = this.elements.get(id);
    if (expectedRef && element && element.ref !== expectedRef) return;
    if (element) {
      this.elements.delete(id);
      this.emit('element:unregistered', { id });

      if (this.config.verbose) {
        console.log(`[ui-bridge-native] Unregistered element: ${id}`);
      }
    }
  }

  /**
   * Get a registered element
   */
  getElement(id: string): RegisteredNativeElement | undefined {
    return this.elements.get(id);
  }

  /**
   * Get all registered elements
   */
  getAllElements(): RegisteredNativeElement[] {
    return Array.from(this.elements.values());
  }

  /**
   * Update element state
   */
  updateElementState(id: string, state: Partial<NativeElementState>): void {
    const element = this.elements.get(id);
    if (element) {
      // Create a new getState that includes the updated state
      const currentState = element.getState();
      const newState = { ...currentState, ...state };

      const updated: RegisteredNativeElement = {
        ...element,
        getState: () => newState,
      };

      this.elements.set(id, updated);
      this.emit('element:stateChanged', { id, state: newState });
    }
  }

  /**
   * Update element props (for action execution).
   *
   * `expectedRef` is the ownership guard `unregisterElement` takes. A caller
   * that holds the ref it registered with passes it, and a mismatch makes the
   * write a no-op. So captured props never land on the entry of another
   * component holding the same id. Omitting it keeps the historical
   * unconditional write.
   */
  updateElementProps(
    id: string,
    props: Record<string, unknown>,
    expectedRef?: React.RefObject<NativeElementRef>
  ): void {
    const element = this.elements.get(id);
    if (expectedRef && element && element.ref !== expectedRef) return;
    if (element) {
      const updated: RegisteredNativeElement = {
        ...element,
        props: { ...element.props, ...props },
      };
      this.elements.set(id, updated);
    }
  }

  /**
   * Replace an element's custom actions with exactly `customActions` — and
   * `undefined` CLEARS them. `useUIElement` calls this at every commit with the
   * object that commit rendered.
   *
   * Before this door existed, the field was written only by `registerElement`.
   * The hook re-registered whenever the IDENTITY of `customActions` changed,
   * and an inline object changes identity on every render. So every passive
   * flush replaced the whole entry, wiping its captured props, and emitted
   * `element:registered`. This setter instead swaps the one field in place.
   * `undefined` means "none", so a dropped option withdraws every action.
   *
   * The object is stored by reference. That keeps the advertised set, each
   * action's `effect` and the handler that runs coming from the same object.
   * Nothing is emitted: the snapshot reads the field when it is built, and the
   * executor reads it per call.
   *
   * `expectedRef` is the same ownership guard `unregisterElement` takes. When a
   * different component holds the id now, a mismatch makes this a no-op.
   *
   * Returns `true` when the entry holds `customActions` afterwards, and `false`
   * when there is no entry or another ref owns it.
   *
   * Scope: this replaces `customActions` only. It is deliberately not a general
   * "re-publish my options" door.
   */
  setElementCustomActions(
    id: string,
    customActions: Record<string, NativeCustomAction> | undefined,
    expectedRef?: React.RefObject<NativeElementRef>
  ): boolean {
    const element = this.elements.get(id);
    if (!element) return false;
    if (expectedRef && element.ref !== expectedRef) return false;
    if (element.customActions === customActions) return true;
    this.elements.set(id, { ...element, customActions });
    return true;
  }

  /**
   * Update the live screen-absolute bounding box and visibility for a
   * registered element. Parity with the web registry's `updateElementBbox`.
   * Called by `useUIElement`'s `onLayout` handler.
   *
   * Intentionally does not emit `element:stateChanged` — onLayout can fire
   * on every scroll / rotation / keyboard-open, and event churn would cause
   * snapshot consumers to rebuild on every frame. Pass `undefined` for
   * both args to clear the fields.
   *
   * Returns `false` if the element is not registered.
   */
  updateElementBbox(
    id: string,
    bbox: ElementBbox | undefined,
    visible: boolean | undefined
  ): boolean {
    const element = this.elements.get(id);
    if (!element) return false;
    const updated: RegisteredNativeElement = {
      ...element,
      bbox,
      visible,
    };
    this.elements.set(id, updated);
    return true;
  }

  /**
   * Find element by testID
   */
  findByTestId(testId: string): RegisteredNativeElement | undefined {
    for (const element of this.elements.values()) {
      const identifier = element.getIdentifier();
      if (identifier.testId === testId) {
        return element;
      }
    }
    return undefined;
  }

  /**
   * Find elements by type
   */
  findByType(type: NativeElementType): RegisteredNativeElement[] {
    return Array.from(this.elements.values()).filter((e) => e.type === type);
  }

  // ============================================================================
  // Component Management
  // ============================================================================

  /**
   * Register a component
   */
  registerComponent(id: string, options: RegisterComponentOptions): RegisteredNativeComponent {
    const { name, description, actions = [], elementIds } = options;

    const registered: RegisteredNativeComponent = {
      id,
      name,
      description,
      // The one mapper `updateComponentMeta` shares — see
      // `toRegisteredComponentActions` for why it must not be duplicated.
      actions: toRegisteredComponentActions(actions),
      elementIds,
      registeredAt: Date.now(),
      mounted: true,
    };

    this.components.set(id, registered);

    this.emit('component:registered', { id, name });

    if (this.config.verbose) {
      console.log(`[ui-bridge-native] Registered component: ${id} (${name})`);
    }

    return registered;
  }

  /**
   * Re-publish a registered component's declaration in place: name,
   * description, actions, elementIds.
   *
   * `registerComponent` publishes the declaration once, so without this door a
   * state-derived action label, a conditional action, a widened `paramSchema`
   * or a grown `elementIds` list could only reach the registry by tearing the
   * component down and re-registering it — a spurious
   * `component:unregistered`/`component:registered` pair with the component
   * ABSENT in between.
   *
   * **Idempotent by VALUE over the PUBLISHED shape.** `handler` identity is
   * excluded from the comparison, because call sites pass inline closures that
   * are freshly allocated every render. The newest handlers are still STORED
   * whenever `actions` is supplied, so a handler reading component state reads
   * the current render's state.
   *
   * Returns `true` when the published shape changed and an event was emitted,
   * `false` otherwise (including for an unknown id).
   */
  updateComponentMeta(id: string, meta: UpdateComponentMetaOptions): boolean {
    const component = this.components.get(id);
    if (!component) return false;

    const nextName = meta.name !== undefined ? meta.name : component.name;
    const nextDescription =
      meta.description !== undefined ? meta.description : component.description;
    const nextActions =
      meta.actions !== undefined ? toRegisteredComponentActions(meta.actions) : component.actions;
    const nextElementIds = meta.elementIds !== undefined ? meta.elementIds : component.elementIds;

    const changed =
      nextName !== component.name ||
      nextDescription !== component.description ||
      !sameElementIds(nextElementIds, component.elementIds) ||
      publishedActionSignature(nextActions) !== publishedActionSignature(component.actions);

    // Nothing published changed AND no fresh handlers were offered: leave the
    // stored entry untouched so its identity stays stable.
    if (!changed && meta.actions === undefined) return false;

    // Store even when `changed` is false, provided actions were supplied: the
    // handlers in `nextActions` are the CURRENT render's closures.
    this.components.set(id, {
      ...component,
      name: nextName,
      description: nextDescription,
      actions: nextActions,
      elementIds: nextElementIds,
    });

    if (!changed) return false;

    // Reuse `component:registered` rather than minting a new BridgeEventType: a
    // new event type is a breaking change for every consumer switching
    // exhaustively over the union.
    this.emit('component:registered', { id, name: nextName });

    if (this.config.verbose) {
      console.log(`[ui-bridge-native] Updated component: ${id} (${nextName})`);
    }

    return true;
  }

  /**
   * Unregister a component
   */
  unregisterComponent(id: string): void {
    const component = this.components.get(id);
    if (component) {
      this.components.delete(id);
      this.emit('component:unregistered', { id });

      if (this.config.verbose) {
        console.log(`[ui-bridge-native] Unregistered component: ${id}`);
      }
    }
  }

  /**
   * Get a registered component
   */
  getComponent(id: string): RegisteredNativeComponent | undefined {
    return this.components.get(id);
  }

  /**
   * Get all registered components
   */
  getAllComponents(): RegisteredNativeComponent[] {
    return Array.from(this.components.values());
  }

  // ============================================================================
  // Workflow Management
  // ============================================================================

  /**
   * Register a workflow
   */
  registerWorkflow(workflow: Workflow): void {
    this.workflows.set(workflow.id, workflow);

    if (this.config.verbose) {
      console.log(`[ui-bridge-native] Registered workflow: ${workflow.id}`);
    }
  }

  /**
   * Unregister a workflow
   */
  unregisterWorkflow(id: string): void {
    this.workflows.delete(id);
  }

  /**
   * Get a workflow
   */
  getWorkflow(id: string): Workflow | undefined {
    return this.workflows.get(id);
  }

  /**
   * Get all workflows
   */
  getAllWorkflows(): Workflow[] {
    return Array.from(this.workflows.values());
  }

  // ============================================================================
  // Event System
  // ============================================================================

  /**
   * Subscribe to events
   */
  on<T = unknown>(type: BridgeEventType, listener: BridgeEventListener<T>): () => void {
    if (!this.eventListeners.has(type)) {
      this.eventListeners.set(type, new Set());
    }
    this.eventListeners.get(type)!.add(listener as BridgeEventListener);

    // Return unsubscribe function
    return () => this.off(type, listener);
  }

  /**
   * Unsubscribe from events
   */
  off<T = unknown>(type: BridgeEventType, listener: BridgeEventListener<T>): void {
    this.eventListeners.get(type)?.delete(listener as BridgeEventListener);
  }

  /**
   * Emit an event
   */
  emit(type: BridgeEventType, data: unknown): void {
    const event: BridgeEvent = {
      type,
      timestamp: Date.now(),
      data,
    };

    // Notify listeners
    const listeners = this.eventListeners.get(type);
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          console.error(`[ui-bridge-native] Event listener error:`, error);
        }
      }
    }

    // Notify global handler
    if (this.config.onEvent) {
      try {
        this.config.onEvent(event);
      } catch (error) {
        console.error(`[ui-bridge-native] Global event handler error:`, error);
      }
    }
  }

  // ============================================================================
  // Snapshots
  // ============================================================================

  /**
   * Create a snapshot of the current state
   */
  createSnapshot(): NativeBridgeSnapshot {
    const allElements = this.getAllElements();
    // Count interactive elements actually in the DOM for the diagnostic
    // `totalInteractiveInDOM` field. Agents compare this against the
    // snapshot's element count to detect under-registration.
    // An explicit role is read by ARIA's token rule (`role="Button"`,
    // `role="x-custom button"`), never by an exact `[role="button"]` match.
    let totalInteractiveInDOM = 0;
    try {
      totalInteractiveInDOM = queryByNonRoleOrRole(
        document,
        NATIVE_COUNTED_NON_ROLE_SELECTOR,
        NATIVE_COUNTED_ROLES
      ).length;
    } catch {
      // querySelectorAll can fail in non-browser contexts (SSR, tests)
    }
    return {
      timestamp: Date.now(),
      elements: allElements.map((e) => {
        const identifier = e.getIdentifier();
        const state = e.getState();
        // Stream-A A.5 — structural-accessibility view parity with the web
        // snapshot. React Native's analogues:
        //   - `role`     → `accessibilityRole` prop (captured on
        //                  `e.props.accessibilityRole` when the host
        //                  component forwards it through). May be
        //                  undefined when the SDK doesn't capture it.
        //   - `tagName`  → registered element `type` (closest analogue;
        //                  there's no DOM tag in RN).
        //   - `ariaLabel`→ `accessibilityLabel` prop, captured on the
        //                  identifier by the SDK's register call.
        //   - `accessibleName` → same as `ariaLabel`; native has no
        //                  separate algorithm.
        //   - `text`     → `state.textContent` populated by `<Text>`
        //                  children, falling back to `accessibilityLabel`.
        const accessibilityRole =
          e.props && typeof e.props.accessibilityRole === 'string'
            ? (e.props.accessibilityRole as string)
            : undefined;
        const role = accessibilityRole;
        const tagName = typeof e.type === 'string' ? e.type.toLowerCase() : undefined;
        const ariaLabel = identifier.accessibilityLabel ?? e.label ?? undefined;
        const accessibleName = ariaLabel;
        const rawText = state.textContent ?? ariaLabel;
        const text =
          typeof rawText === 'string'
            ? rawText.replace(/\s+/g, ' ').trim() || undefined
            : undefined;
        return {
          id: e.id,
          type: e.type,
          label: e.label,
          identifier,
          state,
          actions: e.actions,
          customActions: serializeElementCustomActions(e.customActions),
          // Live bbox/visibility maintained by `useUIElement`'s onLayout.
          // Parity with the web snapshot so runners can dispatch taps by
          // coords without VLM grounding for SDK-registered elements.
          bbox: e.bbox,
          visible: e.visible,
          role,
          tagName,
          ariaLabel,
          accessibleName,
          text,
        };
      }),
      // Diagnostic: how many interactive DOM elements exist vs how many
      // the registry captured. A large gap (e.g., 30 registered out of
      // 120 in DOM) signals the auto-register missed elements.
      registeredCount: allElements.length,
      totalInteractiveInDOM,
      components: this.getAllComponents().map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        actions: c.actions.map((a) => a.id),
        elementIds: c.elementIds,
      })),
      workflows: this.getAllWorkflows().map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description,
        stepCount: w.steps.length,
      })),
      // The router-asserted route TEMPLATE, spelled as the web SDK's
      // `snapshot.page.route`. Omitted, not nulled, when unset.
      ...(this.reportedRoute ? { page: { route: copyRouteInfo(this.reportedRoute) } } : {}),
    };
  }

  /**
   * Get registry statistics
   */
  getStats(): { elements: number; components: number; workflows: number } {
    return {
      elements: this.elements.size,
      components: this.components.size,
      workflows: this.workflows.size,
    };
  }

  /**
   * Clear all registrations
   */
  clear(): void {
    this.elements.clear();
    this.components.clear();
    this.workflows.clear();

    if (this.config.verbose) {
      console.log(`[ui-bridge-native] Registry cleared`);
    }
  }
}

// ============================================================================
// Global Registry
// ============================================================================

let globalRegistry: NativeUIBridgeRegistry | null = null;

/**
 * Set the global registry
 */
export function setGlobalRegistry(registry: NativeUIBridgeRegistry): void {
  globalRegistry = registry;
}

/**
 * Get the global registry
 */
export function getGlobalRegistry(): NativeUIBridgeRegistry | null {
  return globalRegistry;
}

/**
 * Reset the global registry
 */
export function resetGlobalRegistry(): void {
  globalRegistry?.clear();
  globalRegistry = null;
}
