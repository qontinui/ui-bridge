/**
 * Interaction Interceptor
 *
 * Attaches document-level event listeners to capture user interactions on
 * registered UI Bridge elements. Applies event segmentation (from OpenAdapt)
 * by only capturing interactions on registered elements and coalescing
 * rapid keystroke sequences.
 */

import type { UIBridgeRegistry } from '../core/registry';
import { findNearestRegisteredElement } from '../core/element-fingerprint';
import { verdictOf, scrubValueByVerdict, readScrubbedValue } from '../core/redaction';
import { resolvePointerTarget } from './pointer-attribution';
import type { InteractionEvent, InteractionActionType } from './types';

/** How many distinct error names {@link InteractionInterceptor.pointResolverErrorsByName} keeps. */
export const POINT_RESOLVER_ERROR_NAME_CAP = 16;
/** The key throws of any name past the cap count under. */
export const POINT_RESOLVER_ERROR_NAME_OVERFLOW = 'other';

export interface InteractionInterceptorConfig {
  /** Only capture interactions on registered elements (default: true) */
  filterUnregistered: boolean;
  /** Keystroke coalescing window in ms (default: 100) */
  keystrokeCoalesceMs: number;
  /**
   * Read the value a user typed / selected into `InteractionEvent.value`
   * (default: true — the recording session derives variable candidates from
   * it). `false` makes the interceptor value-blind: it never reads a field's
   * value off the DOM at all, and every emitted event has `value: undefined`.
   * Passive capture runs with `false`, so what is typed has nowhere to enter.
   */
  captureValues: boolean;
  /**
   * Admit a DOM event before it becomes an interaction (default: admit all).
   * Consulted only for events on a registered element. Passive capture
   * passes `(e) => e.isTrusted`, so the synthetic events an agent's relayed
   * action dispatches are not recorded a second time as a human's.
   */
  acceptEvent?: (event: Event) => boolean;
}

type InteractionCallback = (event: InteractionEvent) => void;

/**
 * Intercepts user interactions on the document and emits structured
 * InteractionEvents for registered elements.
 */
export class InteractionInterceptor {
  private registry: UIBridgeRegistry;
  private config: InteractionInterceptorConfig;
  private callback: InteractionCallback;
  private active = false;
  /** Resolver throws while THIS interceptor attributed a click ({@link pointResolverErrors}). */
  private resolverErrors = 0;
  /** Those throws by the thrown value's constructor name ({@link pointResolverErrorsByName}). */
  private resolverErrorNames = new Map<string, number>();
  /** Counts one resolver throw, at the throw, for this interceptor. */
  private countResolverError: (errorName: string) => void;

  // Keystroke coalescing state
  private keystrokeTimer: ReturnType<typeof setTimeout> | null = null;
  private keystrokeBuffer = '';
  /** Value-blind coalescing: input happened on the buffered target. */
  private keystrokePending = false;
  private keystrokeTargetId: string | null = null;
  private keystrokeTargetElement: HTMLElement | SVGElement | null = null;

  // Bound handlers for cleanup
  private handleClick: (e: MouseEvent) => void;
  private handleInput: (e: Event) => void;
  private handleChange: (e: Event) => void;
  private handleSubmit: (e: Event) => void;
  private handleKeydown: (e: KeyboardEvent) => void;

  constructor(
    registry: UIBridgeRegistry,
    callback: InteractionCallback,
    config: Partial<InteractionInterceptorConfig> = {}
  ) {
    this.registry = registry;
    this.callback = callback;
    this.config = {
      filterUnregistered: config.filterUnregistered ?? true,
      keystrokeCoalesceMs: config.keystrokeCoalesceMs ?? 100,
      captureValues: config.captureValues ?? true,
      acceptEvent: config.acceptEvent,
    };

    // Bind handlers
    this.handleClick = this.onClick.bind(this);
    this.handleInput = this.onInput.bind(this);
    this.handleChange = this.onChange.bind(this);
    this.handleSubmit = this.onSubmit.bind(this);
    this.handleKeydown = this.onKeydown.bind(this);
    this.countResolverError = (errorName) => {
      this.resolverErrors++;
      const key =
        this.resolverErrorNames.has(errorName) ||
        this.resolverErrorNames.size < POINT_RESOLVER_ERROR_NAME_CAP
          ? errorName
          : POINT_RESOLVER_ERROR_NAME_OVERFLOW;
      this.resolverErrorNames.set(key, (this.resolverErrorNames.get(key) ?? 0) + 1);
    };
  }

  start(): void {
    if (this.active) return;
    this.active = true;

    // Use capture phase to intercept before application handlers
    document.addEventListener('click', this.handleClick, { capture: true, passive: true });
    document.addEventListener('input', this.handleInput, { capture: true, passive: true });
    document.addEventListener('change', this.handleChange, { capture: true, passive: true });
    document.addEventListener('submit', this.handleSubmit, { capture: true, passive: true });
    document.addEventListener('keydown', this.handleKeydown, { capture: true, passive: true });
  }

  /**
   * How many times a point resolver threw while this interceptor attributed a
   * click: one per throw, counted at the throw, so one click whose resolvers
   * throw twice counts 2, and a throw inside a click a resolver itself
   * dispatches counts once. `getPointResolverErrorCount` is per registry, so
   * it also counts every other interceptor's throws there.
   */
  get pointResolverErrors(): number {
    return this.resolverErrors;
  }

  /**
   * {@link pointResolverErrors} by the thrown value's constructor name
   * (`TypeError`, the `typeof` of a thrown primitive, `null` for null, `unknown` when unreadable).
   * Never the error's message, which can carry page content. At most
   * {@link POINT_RESOLVER_ERROR_NAME_CAP} names are kept; throws of any further
   * name count under `'other'`, so the record stays bounded.
   */
  get pointResolverErrorsByName(): Record<string, number> {
    return Object.fromEntries(this.resolverErrorNames);
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;

    try {
      // Flush any pending keystroke buffer. Its callback can throw (a
      // recording session's capture), so the listeners come off regardless:
      // a leaked set would record every later interaction a second time.
      this.flushKeystrokeBuffer();
    } finally {
      document.removeEventListener('click', this.handleClick, { capture: true });
      document.removeEventListener('input', this.handleInput, { capture: true });
      document.removeEventListener('change', this.handleChange, { capture: true });
      document.removeEventListener('submit', this.handleSubmit, { capture: true });
      document.removeEventListener('keydown', this.handleKeydown, { capture: true });
    }
  }

  private resolveTarget(event: Event): {
    elementId: string;
    element: HTMLElement | SVGElement;
    point?: { x: number; y: number };
  } | null {
    // A click inside a host that draws its own entities (a 3D scene's canvas)
    // goes to the entity under the pointer, asked of the host's point
    // resolver. A click on no entity falls through to the DOM walk below.
    if (event.type === 'click') {
      // Each throw is counted at the throw through the callback, so a click a
      // resolver dispatches while it is asked counts its own throws once.
      const attributed = resolvePointerTarget(event, this.registry, this.countResolverError);
      if (attributed) {
        if (this.config.acceptEvent && !this.config.acceptEvent(event)) return null;
        return attributed;
      }
    }

    const domTarget = event.target;
    if (!(domTarget instanceof HTMLElement)) return null;

    const registered = findNearestRegisteredElement(domTarget, this.registry);
    if (!registered && this.config.filterUnregistered) return null;
    if (!registered) return null;
    if (this.config.acceptEvent && !this.config.acceptEvent(event)) return null;

    return { elementId: registered.id, element: registered.element };
  }

  /** A field's scrubbed value — or nothing at all when value-blind. */
  private readValue(
    el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  ): string | undefined {
    return this.config.captureValues ? readScrubbedValue(el) : undefined;
  }

  private emit(
    actionType: InteractionActionType,
    elementId: string,
    element: HTMLElement | SVGElement,
    value?: string,
    point?: { x: number; y: number }
  ): void {
    this.callback({
      timestamp: Date.now(),
      actionType,
      targetElementId: elementId,
      targetElement: element,
      ...(point ? { point } : {}),
      // §4.6 capture-time gate: `value` is the raw keystroke buffer read off a
      // live `<input>`. Scrub it HERE — where the element ref exists — so a
      // password/boundary value is never stored in the recorded interaction or
      // the derived variable candidate (no later DOM scrub can reach it).
      value: this.config.captureValues ? scrubValueByVerdict(value, verdictOf(element)) : undefined,
    });
  }

  private onClick(e: MouseEvent): void {
    const target = this.resolveTarget(e);
    if (!target) return;

    // Don't emit click for checkboxes/radios — handled by onChange
    const el = target.element;
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return;

    this.emit('click', target.elementId, target.element, undefined, target.point);
  }

  private onInput(e: Event): void {
    const target = this.resolveTarget(e);
    if (!target) return;

    const el = target.element;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    // A checkbox / radio also fires `input` when toggled; `onChange` records
    // it as check / uncheck. Typing it here too recorded one toggle twice.
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return;

    // Coalesce keystrokes: buffer input events and flush after a quiet period
    if (this.keystrokeTargetId !== target.elementId) {
      // Different target — flush previous and start new
      this.flushKeystrokeBuffer();
      this.keystrokeTargetId = target.elementId;
      this.keystrokeTargetElement = target.element;
    }
    // Same target extends the buffer; a value-blind interceptor only notes
    // that input happened and never reads what it was.
    this.keystrokeBuffer = this.readValue(el) ?? '';
    this.keystrokePending = true;

    // Reset coalescing timer
    if (this.keystrokeTimer) clearTimeout(this.keystrokeTimer);
    this.keystrokeTimer = setTimeout(
      () => this.flushKeystrokeBuffer(),
      this.config.keystrokeCoalesceMs
    );
  }

  private flushKeystrokeBuffer(): void {
    if (this.keystrokeTimer) {
      clearTimeout(this.keystrokeTimer);
      this.keystrokeTimer = null;
    }

    const hasInput = this.config.captureValues
      ? this.keystrokeBuffer !== ''
      : this.keystrokePending;
    if (this.keystrokeTargetId && this.keystrokeTargetElement && hasInput) {
      this.emit('type', this.keystrokeTargetId, this.keystrokeTargetElement, this.keystrokeBuffer);
    }

    this.keystrokeTargetId = null;
    this.keystrokeTargetElement = null;
    this.keystrokeBuffer = '';
    this.keystrokePending = false;
  }

  private onChange(e: Event): void {
    const target = this.resolveTarget(e);
    if (!target) return;

    const el = target.element;

    if (el instanceof HTMLSelectElement) {
      this.emit('select', target.elementId, target.element, this.readValue(el));
    } else if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox') {
        this.emit(
          el.checked ? 'check' : 'uncheck',
          target.elementId,
          target.element,
          this.config.captureValues ? String(el.checked) : undefined
        );
      } else if (el.type === 'radio') {
        this.emit('check', target.elementId, target.element, this.readValue(el));
      }
    }
  }

  private onSubmit(e: Event): void {
    const target = this.resolveTarget(e);
    if (!target) return;

    // Flush any pending keystrokes before submit
    this.flushKeystrokeBuffer();

    this.emit('submit', target.elementId, target.element);
  }

  private onKeydown(e: KeyboardEvent): void {
    // Only capture Enter (as submit trigger) and Escape (as cancel)
    if (e.key !== 'Enter' && e.key !== 'Escape') return;

    const target = this.resolveTarget(e);
    if (!target) return;

    if (e.key === 'Enter') {
      // Flush keystrokes before Enter
      this.flushKeystrokeBuffer();

      // If inside a form, this will trigger submit — don't double-emit
      const form = target.element.closest('form');
      if (form) return;

      // Otherwise emit as submit
      this.emit('submit', target.elementId, target.element);
    }
    // Escape is captured but not emitted as an interaction — it's noise
  }
}
