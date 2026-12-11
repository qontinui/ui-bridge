/**
 * Chainable Query DSL for UI Bridge
 *
 * Inspired by AirtestProject/Poco's fluent query API.
 * Provides a builder pattern for composing element queries with
 * parent/child/sibling traversal and attribute filtering.
 *
 * Usage:
 *   const q = UIQuery.from(registry);
 *   const btn = q.withRole('button').withText('Submit').first();
 *   const items = q.select('[data-testid="list"]').children().withRole('listitem').all();
 */

import { isInteractionBlocked, readInteractionBlockers } from './a11y';
import { requestedRole, roleForMatching } from './aria-role';
import type { UIBridgeRegistry } from './registry';
import { isHiddenVisibility } from './element-state';
import { answersToNamedType } from './element-kind';
import type { RegisteredElement, ElementState, ElementType } from './types';
import { isGeometryElement } from './geometry-element';

/**
 * Each mounted registered element keyed by its own node. A geometry-backed
 * element (`./geometry-element`) has no node of its own — its `element` is
 * the host canvas its whole scene shares — so it is never a key: the canvas
 * resolves to the canvas's own registration, if it has one.
 */
function registeredByNode(
  registry: UIBridgeRegistry
): Map<HTMLElement | SVGElement, RegisteredElement> {
  const registered = new Map<HTMLElement | SVGElement, RegisteredElement>();
  for (const reg of registry.getAllElements()) {
    if (reg.mounted && !isGeometryElement(reg)) registered.set(reg.element, reg);
  }
  return registered;
}

/**
 * Result of a query — a registered element with its current state.
 */
export interface QueryResult {
  /** The registered element */
  element: RegisteredElement;
  /** Current element state (snapshot at query time) */
  state: ElementState;
  /** The underlying DOM element */
  domElement: HTMLElement | SVGElement;
}

/**
 * Chainable query builder for traversing and filtering UI Bridge elements.
 *
 * All filter methods (withText, withRole, etc.) return a new UIQuery instance,
 * keeping the original immutable. Terminal methods (first, all, count) execute
 * the query and return results.
 */
export class UIQuery {
  private readonly registry: UIBridgeRegistry;
  private readonly resolveElements: () => (HTMLElement | SVGElement)[];

  private constructor(
    registry: UIBridgeRegistry,
    resolveElements: () => (HTMLElement | SVGElement)[]
  ) {
    this.registry = registry;
    this.resolveElements = resolveElements;
  }

  // ---------------------------------------------------------------------------
  // Factory
  // ---------------------------------------------------------------------------

  /**
   * Create a query starting from all mounted elements in the registry.
   *
   * A query walks the DOM, so it holds only elements with a node of their
   * own: a geometry-backed element (`./geometry-element`) is left out — its
   * `element` is the host canvas its whole scene shares, which would enter
   * the set once per entity and resolve back to whichever entity registered
   * last.
   */
  static from(registry: UIBridgeRegistry): UIQuery {
    return new UIQuery(registry, () =>
      registry
        .getAllElements()
        .filter((el) => el.mounted && !isGeometryElement(el))
        .map((el) => el.element)
    );
  }

  // ---------------------------------------------------------------------------
  // Selectors — narrow the starting set
  // ---------------------------------------------------------------------------

  /**
   * Start from elements matching a CSS selector.
   */
  select(selector: string): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => {
      const scope = parent();
      const matched = new Set<HTMLElement | SVGElement>();
      for (const el of scope) {
        try {
          if (el.matches(selector)) matched.add(el);
        } catch {
          // invalid selector — skip
        }
      }
      return Array.from(matched);
    });
  }

  // ---------------------------------------------------------------------------
  // Traversal — move through the DOM tree
  // ---------------------------------------------------------------------------

  /**
   * Get direct children of each element in the current set.
   */
  children(): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => {
      const result: (HTMLElement | SVGElement)[] = [];
      for (const el of parent()) {
        for (const child of el.children) {
          if (child instanceof HTMLElement) {
            result.push(child);
          }
        }
      }
      return result;
    });
  }

  /**
   * Get the direct parent of each element in the current set.
   */
  parent(): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => {
      const seen = new Set<HTMLElement | SVGElement>();
      for (const el of parent()) {
        const p = el.parentElement;
        if (p && !seen.has(p)) {
          seen.add(p);
        }
      }
      return Array.from(seen);
    });
  }

  /**
   * Get all descendants matching an optional CSS selector.
   * Without a selector, returns all descendant HTMLElements.
   */
  descendants(selector?: string): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => {
      const result = new Set<HTMLElement | SVGElement>();
      for (const el of parent()) {
        const matches = selector
          ? el.querySelectorAll<HTMLElement>(selector)
          : el.querySelectorAll<HTMLElement>('*');
        matches.forEach((m) => result.add(m));
      }
      return Array.from(result);
    });
  }

  /**
   * Get direct siblings (previous + next) of each element in the current set.
   */
  siblings(): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => {
      const result = new Set<HTMLElement | SVGElement>();
      for (const el of parent()) {
        const p = el.parentElement;
        if (!p) continue;
        for (const child of p.children) {
          if (child instanceof HTMLElement && child !== el) {
            result.add(child);
          }
        }
      }
      return Array.from(result);
    });
  }

  /**
   * Find descendants matching a CSS selector (alias for descendants with required selector).
   */
  find(selector: string): UIQuery {
    return this.descendants(selector);
  }

  /**
   * Walk up the DOM tree to find the closest ancestor matching a selector.
   */
  closest(selector: string): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => {
      const result = new Set<HTMLElement | SVGElement>();
      for (const el of parent()) {
        const match = el.closest<HTMLElement>(selector);
        if (match) result.add(match);
      }
      return Array.from(result);
    });
  }

  // ---------------------------------------------------------------------------
  // Filters — narrow by attributes / state
  // ---------------------------------------------------------------------------

  /**
   * Filter to elements whose visible text contains the given string (case-insensitive).
   */
  withText(text: string): UIQuery {
    const parent = this.resolveElements;
    const lowerText = text.toLowerCase();
    return new UIQuery(this.registry, () =>
      parent().filter((el) => {
        const content = el.textContent?.trim().toLowerCase() ?? '';
        return content.includes(lowerText);
      })
    );
  }

  /**
   * Filter to elements whose visible text matches exactly (case-insensitive).
   */
  withExactText(text: string): UIQuery {
    const parent = this.resolveElements;
    const lowerText = text.toLowerCase();
    return new UIQuery(this.registry, () =>
      parent().filter((el) => {
        const content = el.textContent?.trim().toLowerCase() ?? '';
        return content === lowerText;
      })
    );
  }

  /**
   * Filter to elements with a specific ARIA or HTML role. The role is the one
   * rule every role query uses ({@link roleForMatching}: the first recognised
   * token, any case, else the attribute as written, lower-cased — so a custom
   * `role="x-custom"` is matchable); an element with no `role` answers to its
   * tag name. The requested role is read by {@link requestedRole} (trimmed,
   * lower-cased); a blank one names no role and leaves the query unfiltered.
   */
  withRole(role: string): UIQuery {
    const parent = this.resolveElements;
    const wanted = requestedRole(role);
    if (wanted === null) return new UIQuery(this.registry, parent);
    return new UIQuery(this.registry, () =>
      parent().filter((el) => {
        const elRole = roleForMatching(el) ?? el.tagName.toLowerCase();
        return elRole === wanted;
      })
    );
  }

  /**
   * Filter to elements with a specific ElementType in the registry — or one
   * of the kinds named the same way (`input` also an ARIA `textbox`; `select`
   * also a `combobox` or `listbox`).
   */
  withType(type: ElementType): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => {
      const registered = registeredByNode(this.registry);
      // The named type answers for its family (`core/element-kind`).
      return parent().filter((el) => answersToNamedType(registered.get(el)?.type, type));
    });
  }

  /**
   * Filter to elements having a specific attribute, optionally with a specific value.
   */
  withAttr(name: string, value?: string): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () =>
      parent().filter((el) => {
        if (value !== undefined) {
          return el.getAttribute(name) === value;
        }
        return el.hasAttribute(name);
      })
    );
  }

  /**
   * Filter to elements with a specific data-testid.
   */
  withTestId(testId: string): UIQuery {
    return this.withAttr('data-testid', testId);
  }

  /**
   * Filter to elements that are currently visible in the viewport: a non-zero
   * box, not `display: none`, not `visibility: hidden` or `collapse`
   * (`isHiddenVisibility`, as `isRenderedForAction` refuses both), and a
   * non-zero opacity.
   */
  visible(): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () =>
      parent().filter((el) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== 'none' &&
          !isHiddenVisibility(style.visibility) &&
          parseFloat(style.opacity) > 0
        );
      })
    );
  }

  /**
   * Filter to elements that are enabled — i.e. that the click path would NOT
   * refuse.
   *
   * This is the SAME predicate every `ElementState.enabled` producer and the
   * action executor's click-path pre-check consult:
   * `!isInteractionBlocked(readInteractionBlockers(el))` from `core/a11y`. An
   * element is therefore excluded when it is natively `disabled`, carries
   * `aria-disabled="true"`, OR computes to `pointer-events: none` (including
   * inherited from an ancestor). A query result is thus exactly the set a
   * subsequent `click()` will act on — the reader and the actor cannot
   * disagree about the same element.
   *
   * The wide reading is deliberate: a query filter named `enabled()` is used to
   * pick something to interact with, so it answers the actor's question. A
   * caller who wants only the DOM disabled signals should filter on
   * `readDisabledSignals` from `core/a11y` via {@link UIQuery.filter}.
   */
  enabled(): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () =>
      parent().filter((el) => !isInteractionBlocked(readInteractionBlockers(el)))
    );
  }

  /**
   * Filter with a custom predicate on the DOM element.
   */
  filter(predicate: (el: HTMLElement | SVGElement) => boolean): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => parent().filter(predicate));
  }

  /**
   * Limit the result set to the first N elements.
   */
  limit(n: number): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => parent().slice(0, n));
  }

  /**
   * Get the element at a specific index (0-based). Returns a single-element query.
   */
  at(index: number): UIQuery {
    const parent = this.resolveElements;
    return new UIQuery(this.registry, () => {
      const els = parent();
      const el = els[index];
      return el ? [el] : [];
    });
  }

  // ---------------------------------------------------------------------------
  // Terminals — execute the query and return results
  // ---------------------------------------------------------------------------

  /**
   * Execute the query and return the first matching registered element, or undefined.
   */
  first(): QueryResult | undefined {
    const results = this.all();
    return results[0];
  }

  /**
   * Execute the query and return all matching elements that are registered in the registry.
   * Unregistered DOM elements are excluded.
   */
  all(): QueryResult[] {
    const domElements = this.resolveElements();
    const registered = registeredByNode(this.registry);

    const results: QueryResult[] = [];
    for (const el of domElements) {
      const reg = registered.get(el);
      if (reg) {
        results.push({
          element: reg,
          state: reg.getState(),
          domElement: el,
        });
      }
    }
    return results;
  }

  /**
   * Execute the query and return all matching DOM elements, including unregistered ones.
   * Use this when you need to traverse DOM structure beyond registered elements.
   */
  allDom(): (HTMLElement | SVGElement)[] {
    return this.resolveElements();
  }

  /**
   * Return the count of matching registered elements.
   */
  count(): number {
    return this.all().length;
  }

  /**
   * Return the count of matching DOM elements (including unregistered).
   */
  countDom(): number {
    return this.resolveElements().length;
  }

  /**
   * Check if any matching registered element exists.
   */
  exists(): boolean {
    return this.count() > 0;
  }
}
