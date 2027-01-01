/**
 * Loading Indicator Detector
 *
 * Scans the DOM for common loading patterns: aria-busy, CSS class conventions,
 * animated spinners, cursor changes, and progress elements.
 *
 * This detector is reactive — it hooks into MutationObserver to re-scan
 * only when the DOM changes, rather than polling.
 */

import { isHiddenVisibility, isRenderedForAction } from '../core/element-state';
import type {
  IdleSignal,
  LoadingIndicatorSignalStatus,
  LoadingIndicatorConfig,
  DetectedLoadingIndicator,
  SignalWaitOptions,
  SignalTransitionCallback,
} from './types';
import { classList } from '../core/class-name';
import { explicitRoleSelector, hasExplicitAriaRole } from '../core/a11y';

/**
 * The selector a `role="progressbar"` indicator is reported under. It is a
 * label, not the query: the role is decided by `hasExplicitAriaRole` over
 * the elements nominated by the progressbar role token (ARIA role tokens are case-insensitive and the first
 * recognised one wins), so `role="ProgressBar"` and `role="x-custom
 * progressbar"` are indicators where the attribute selector would miss them.
 * The label names the KIND of indicator; it is not promised to re-select the
 * element in a browser (a `role="ProgressBar"` hit does not match it there).
 */
const PROGRESSBAR_SELECTOR = '[role="progressbar"]';

/** Common loading indicator CSS selectors */
const DEFAULT_LOADING_SELECTORS = [
  // ARIA
  '[aria-busy="true"]',
  PROGRESSBAR_SELECTOR,

  // Common class conventions
  '.loading',
  '.spinner',
  '.skeleton',
  '.shimmer',
  '.loader',
  '.pending',
  '[class*="loading"]',
  '[class*="spinner"]',
  '[class*="skeleton"]',
  '[class*="shimmer"]',

  // HTML elements
  'progress:not([value="100"]):not([value="1"])',

  // Framework-specific (popular libraries)
  '.MuiCircularProgress-root',
  '.MuiLinearProgress-root',
  '.MuiSkeleton-root',
  '.ant-spin',
  '.ant-skeleton',
  '.chakra-spinner',

  // Data attributes
  '[data-loading="true"]',
  '[data-pending="true"]',
  '[data-state="loading"]',
];

/**
 * The elements a configured selector names: for {@link PROGRESSBAR_SELECTOR},
 * every element whose explicit role is progressbar; for any other, the
 * elements it matches. In document order. Throws on an invalid selector.
 */
function queryIndicatorSelector(selector: string): HTMLElement[] {
  if (selector === PROGRESSBAR_SELECTOR) {
    return Array.from(
      document.querySelectorAll<HTMLElement>(explicitRoleSelector(['progressbar']))
    ).filter((el) => hasExplicitAriaRole(el, 'progressbar'));
  }
  return Array.from(document.querySelectorAll<HTMLElement>(selector));
}

/** CSS animation names that typically indicate loading */
const LOADING_ANIMATION_KEYWORDS = [
  'spin',
  'rotate',
  'pulse',
  'shimmer',
  'bounce',
  'skeleton',
  'loading',
  'progress',
  'indeterminate',
];

/** An indicator in words, for a timeout text. */
export function describeIndicator(indicator: DetectedLoadingIndicator): string {
  return `${indicator.type} on ${indicator.element ?? 'the page'}`;
}

export class LoadingIndicatorDetector implements IdleSignal<LoadingIndicatorSignalStatus> {
  readonly name = 'loading-indicators';
  readonly weight: number;

  private selectors: string[];
  private checkAnimations: boolean;
  private checkCursor: boolean;
  private observer: MutationObserver | null = null;
  private _indicators: DetectedLoadingIndicator[] = [];
  private _isIdle = true;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners: Array<SignalTransitionCallback<LoadingIndicatorSignalStatus>> = [];
  private installed = false;
  private scannedAt = -Infinity;

  constructor(config: LoadingIndicatorConfig & { weight?: number } = {}) {
    this.weight = config.weight ?? 0.7;
    this.selectors = [...DEFAULT_LOADING_SELECTORS, ...(config.additionalSelectors ?? [])];
    this.checkAnimations = config.checkAnimations ?? true;
    this.checkCursor = config.checkCursor ?? true;
  }

  install(): void {
    if (this.installed) return;
    // No DOM to observe in a server runtime (Node, a Next.js route handler):
    // stay uninstalled rather than throw. `createHandlers` builds no idle
    // detector there at all, so no route reports this unobserved reading.
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    this.installed = true;

    // Do initial scan
    this.scan();

    // Watch for DOM changes that might add/remove loading indicators
    this.observer = new MutationObserver(() => {
      // Debounce scans — loading indicators often involve multiple mutations
      if (this.scanTimer) clearTimeout(this.scanTimer);
      this.scanTimer = setTimeout(() => {
        this.scanTimer = null;
        this.scan();
      }, 100);
    });

    this.observer.observe(document.body, {
      childList: true,
      attributes: true,
      subtree: true,
      // `role` too: a role change alone can make (or unmake) a progressbar.
      attributeFilter: ['class', 'aria-busy', 'data-loading', 'data-pending', 'data-state', 'role'],
    });
  }

  destroy(): void {
    if (!this.installed) return;
    this.installed = false;

    this.observer?.disconnect();
    this.observer = null;

    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }

    this.listeners = [];
  }

  isIdle(): boolean {
    return this._isIdle;
  }

  /**
   * Scan again if the last scan is older than `maxAgeMs`. The observer does not
   * see an indicator hidden or shown by a style rule or the `hidden` attribute.
   */
  refresh(maxAgeMs: number): void {
    if (this.installed && performance.now() - this.scannedAt >= maxAgeMs) this.scan();
  }

  getStatus(): LoadingIndicatorSignalStatus {
    return {
      idle: this._isIdle,
      loading: !this._isIdle,
      indicators: [...this._indicators],
      timestamp: Date.now(),
    };
  }

  async waitForIdle(options?: SignalWaitOptions): Promise<LoadingIndicatorSignalStatus> {
    const timeout = options?.timeout ?? 30000;
    const minStable = options?.minStableMs ?? 0;

    return new Promise<LoadingIndicatorSignalStatus>((resolve, reject) => {
      const startTime = Date.now();
      let stableSince: number | null = null;

      const check = () => {
        // Re-scan to get fresh data
        this.scan();
        const status = this.getStatus();

        if (status.idle) {
          if (!stableSince) stableSince = Date.now();
          if (Date.now() - stableSince >= minStable) {
            return resolve(status);
          }
        } else {
          stableSince = null;
        }

        if (Date.now() - startTime > timeout) {
          return reject(
            new Error(
              `Loading indicator timeout after ${timeout}ms. ` +
                `${this._indicators.length} indicators still active: ` +
                `${this._indicators.map(describeIndicator).join(', ')}.`
            )
          );
        }

        setTimeout(check, 100);
      };

      check();
    });
  }

  onTransition(callback: SignalTransitionCallback<LoadingIndicatorSignalStatus>): () => void {
    this.listeners.push(callback);
    return () => {
      const idx = this.listeners.indexOf(callback);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  /**
   * Wait for a specific CSS selector to disappear from the loading indicators.
   */
  async waitForIndicatorCleared(
    selector: string,
    timeout = 30000
  ): Promise<LoadingIndicatorSignalStatus> {
    return new Promise<LoadingIndicatorSignalStatus>((resolve, reject) => {
      const startTime = Date.now();

      const check = () => {
        this.scan();
        const matchingSelector = this.selectors.includes(selector) ? selector : undefined;
        const first = matchingSelector ? (queryIndicatorSelector(selector)[0] ?? null) : null;
        const hasMatch = this.isElementVisible(first);

        if (!hasMatch) {
          return resolve(this.getStatus());
        }

        if (Date.now() - startTime > timeout) {
          return reject(new Error(`Indicator "${selector}" still present after ${timeout}ms.`));
        }

        setTimeout(check, 100);
      };

      check();
    });
  }

  // ==========================================================================
  // Private
  // ==========================================================================

  private scan(): void {
    // The debounced rescan is a timer: it can fire after the document it
    // watched is gone (a torn-down test environment, a realm unloading).
    // There is then nothing to scan, and no state worth reporting.
    if (typeof document === 'undefined') return;
    this.scannedAt = performance.now();
    const indicators: DetectedLoadingIndicator[] = [];

    // 1. Check CSS selectors
    for (const selector of this.selectors) {
      try {
        const elements = queryIndicatorSelector(selector);
        const statesBusy = selector.startsWith('[aria-busy');
        for (const el of elements) {
          if (this.isElementVisible(el) || (statesBusy && this.awaitsContent(el))) {
            indicators.push({
              type: statesBusy ? 'aria-busy' : 'selector',
              selector,
              element: this.getElementId(el),
            });
          }
        }
      } catch {
        // Invalid selector — skip
      }
    }

    // 2. Check CSS animations (if enabled)
    if (this.checkAnimations && typeof document.getAnimations === 'function') {
      try {
        const animations = document.getAnimations();
        for (const anim of animations) {
          const cssAnim = anim as CSSAnimation;
          const name = cssAnim.animationName || '';
          if (name && LOADING_ANIMATION_KEYWORDS.some((k) => name.toLowerCase().includes(k))) {
            const target = (anim.effect as KeyframeEffect | null)?.target as HTMLElement | null;
            if (target && this.isElementVisible(target)) {
              indicators.push({
                type: 'animation',
                element: this.getElementId(target),
                details: name,
              });
            }
          }
        }
      } catch {
        // getAnimations not supported or error — skip
      }
    }

    // 3. Check cursor style
    if (this.checkCursor) {
      try {
        const bodyStyle = getComputedStyle(document.body);
        if (bodyStyle.cursor === 'wait' || bodyStyle.cursor === 'progress') {
          indicators.push({
            type: 'cursor',
            details: bodyStyle.cursor,
          });
        }
      } catch {
        // getComputedStyle not available — skip
      }
    }

    // Deduplicate by element+type
    const seen = new Set<string>();
    const deduped = indicators.filter((ind) => {
      const key = `${ind.type}:${ind.element || ''}:${ind.selector || ''}:${ind.details || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    // Check for transition
    const wasIdle = this._isIdle;
    this._indicators = deduped;
    this._isIdle = deduped.length === 0;

    if (wasIdle !== this._isIdle) {
      this.notifyTransition();
    }
  }

  private isElementVisible(el: HTMLElement | null): boolean {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none') return false;
    if (isHiddenVisibility(style.visibility)) return false;
    return parseFloat(style.opacity) !== 0;
  }

  /**
   * A rendered element with nothing in it yet: an answer's container before its
   * first word. It has no height and so is not visible, and its busy mark is
   * what says that the content is still to come.
   */
  private awaitsContent(el: HTMLElement): boolean {
    return (
      el.childElementCount === 0 &&
      !el.textContent?.trim() &&
      isRenderedForAction(el) &&
      parseFloat(getComputedStyle(el).opacity) !== 0
    );
  }

  private getElementId(el: HTMLElement): string {
    return (
      el.getAttribute('data-testid') ||
      el.getAttribute('data-ui-bridge-id') ||
      el.id ||
      `${el.tagName.toLowerCase()}.${classList(el)[0] || 'unknown'}`
    );
  }

  private notifyTransition(): void {
    const status = this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(this._isIdle, status);
      } catch {
        // Don't let listener errors break the detector
      }
    }
  }
}

/** CSSAnimation type augmentation for animationName property */
interface CSSAnimation extends Animation {
  animationName?: string;
}
