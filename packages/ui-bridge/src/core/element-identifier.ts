/**
 * Element Identification Module
 *
 * Provides utilities for identifying DOM elements using multiple strategies:
 * 1. data-testid (testing library convention)
 * 2. data-awas-element (legacy support)
 * 3. id (HTML id attribute)
 * 4. Generated XPath/CSS selector (fallback)
 *
 * Note: data-ui-id is no longer used. Elements are identified through the
 * internal bridge registry, not DOM attributes.
 */

import type { ElementIdentifier } from './types';
import { childPosition, isUniqueAnchor, sameTagSlot } from './sibling-index';
import { cssStringBody, xpathLiteral } from './selector-literals';
import { isDomElement } from './dom-node';

/**
 * Data attributes used for element identification (in priority order).
 *
 * `data-ui-bridge-test-id` (Item 10 of the testability plan) is the
 * escape-hatch alias that lets authors pin a stable id onto an
 * auto-discovered element whose derived id would otherwise drift with
 * placeholder/label copy changes. It sits above `data-testid` because
 * authors reach for it specifically to override the `data-testid`-based
 * default behavior.
 */
export const ID_ATTRIBUTES = [
  'data-ui-bridge-test-id',
  'data-testid',
  'data-awas-element',
  'id',
] as const;

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/**
 * Generate a unique XPath for an element
 */
export function generateXPath(element: HTMLElement | SVGElement): string {
  // XPath cannot enter a shadow root, so a `//` path for an element in one
  // could only name a light-DOM element. Its path keeps one `/`, which finds
  // nothing.
  // Structural, not `instanceof`: a shadow root inside an iframe belongs to
  // that frame's realm.
  const root = element.getRootNode();
  const inShadow = root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in root;
  const anywhere = inShadow ? '/' : '//';

  if (!inShadow && element.id && isUniqueAnchor(element, 'id', element.id)) {
    return `//*[@id=${xpathLiteral(element.id)}]`;
  }

  const parts: string[] = [];
  let current: HTMLElement | SVGElement | null = element;

  while (current && current.nodeType === Node.ELEMENT_NODE) {
    // An unprefixed name test never matches an SVG element in a browser.
    // The `.` is for jsdom, which throws on `local-name()`.
    let selector =
      current.namespaceURI === SVG_NAMESPACE
        ? `*[local-name(.)="${current.localName}"]`
        : current.nodeName.toLowerCase();

    // An attribute only one element carries anchors the path: `//` finds it
    // at any depth. A repeated one would name whichever bearer comes first, so
    // the walk continues past it.
    const testId = current.getAttribute('data-testid');
    if (testId && isUniqueAnchor(current, 'data-testid', testId)) {
      parts.unshift(`${selector}[@data-testid=${xpathLiteral(testId)}]`);
      return anywhere + parts.join('/');
    }

    const id = current.id;
    if (id && isUniqueAnchor(current, 'id', id)) {
      parts.unshift(`${selector}[@id=${xpathLiteral(id)}]`);
      return anywhere + parts.join('/');
    }

    // Calculate position among siblings with same tag
    const parentEl: HTMLElement | SVGElement | null = current.parentElement;
    if (parentEl) {
      const slot = sameTagSlot(parentEl, current);
      if (slot && slot.group.length > 1) {
        selector += `[${slot.index + 1}]`;
      }
    }

    parts.unshift(selector);
    current = parentEl;
  }

  return '/' + parts.join('/');
}

/**
 * Generate a unique CSS selector for an element
 */
export function generateCSSSelector(element: HTMLElement | SVGElement): string {
  // Check for identifying attributes first
  const testId = element.getAttribute('data-testid');
  if (testId) {
    return `[data-testid="${cssStringBody(testId)}"]`;
  }

  const awasId = element.getAttribute('data-awas-element');
  if (awasId) {
    return `[data-awas-element="${cssStringBody(awasId)}"]`;
  }

  if (element.id) {
    return `#${CSS.escape(element.id)}`;
  }

  // Build a path selector
  const path: string[] = [];
  let current: HTMLElement | SVGElement | null = element;

  while (current && current.nodeType === Node.ELEMENT_NODE) {
    let selector = current.nodeName.toLowerCase();

    // Check for unique identifiers on ancestors
    const parentTestId = current.getAttribute('data-testid');
    if (parentTestId && current !== element) {
      path.unshift(`[data-testid="${cssStringBody(parentTestId)}"]`);
      break;
    }

    if (current.id) {
      path.unshift(`#${CSS.escape(current.id)}`);
      break;
    }

    // Add nth-child if needed for uniqueness
    const parentEl: HTMLElement | SVGElement | null = current.parentElement;
    if (parentEl) {
      const slot = sameTagSlot(parentEl, current);
      if (slot && slot.group.length > 1) {
        selector += `:nth-child(${childPosition(parentEl, current) + 1})`;
      }
    }

    path.unshift(selector);
    current = current.parentElement;
  }

  return path.join(' > ');
}

/**
 * Get the best identifier for an element based on available attributes.
 *
 * Item 10: `data-ui-bridge-test-id` is consulted first so authors can pin a
 * stable id that survives label/placeholder drift. Falls through to the
 * legacy `data-testid` > `data-awas-element` > `id` > generated selector
 * chain when absent.
 */
export function getBestIdentifier(element: HTMLElement | SVGElement): string {
  // Priority order — Item-10 alias first.
  const uiBridgeTestId = element.getAttribute('data-ui-bridge-test-id')?.trim();
  if (uiBridgeTestId) return uiBridgeTestId;

  const testId = element.getAttribute('data-testid');
  if (testId) return testId;

  const awasId = element.getAttribute('data-awas-element');
  if (awasId) return awasId;

  if (element.id) return element.id;

  // Fallback to generated CSS selector
  return generateCSSSelector(element);
}

/**
 * Create a full ElementIdentifier object for an element
 */
export function createElementIdentifier(element: HTMLElement | SVGElement): ElementIdentifier {
  return {
    testId: element.getAttribute('data-testid') || undefined,
    awasId: element.getAttribute('data-awas-element') || undefined,
    htmlId: element.id || undefined,
    xpath: generateXPath(element),
    selector: generateCSSSelector(element),
  };
}

/** Is `node` an element under `root`? A `//` xpath searches the whole document. */
function isWithin(root: ParentNode, node: Node | null): node is HTMLElement | SVGElement {
  return isDomElement(node) && root.contains(node);
}

/**
 * Find an element by its identifier
 *
 * Tries each identification method in priority order
 */
export function findElementByIdentifier(
  identifier: string | ElementIdentifier,
  root: ParentNode = document
): HTMLElement | SVGElement | null {
  // If string, try each identification method
  if (typeof identifier === 'string') {
    // Try the Item-10 pinning alias first — `getBestIdentifier` and the
    // discovery namer both emit it ahead of `data-testid`, so resolution has
    // to look for it first or a pinned id round-trips to the wrong element.
    const byPinnedId = root.querySelector<HTMLElement>(
      `[data-ui-bridge-test-id="${CSS.escape(identifier)}"]`
    );
    if (byPinnedId) return byPinnedId;

    // Try data-testid
    const byTestId = root.querySelector<HTMLElement>(
      `[data-testid="${cssStringBody(identifier)}"]`
    );
    if (byTestId) return byTestId;

    // Try data-awas-element
    const byAwasId = root.querySelector<HTMLElement>(
      `[data-awas-element="${cssStringBody(identifier)}"]`
    );
    if (byAwasId) return byAwasId;

    // Try id
    const byId = root.querySelector<HTMLElement>(`#${CSS.escape(identifier)}`);
    if (byId) return byId;

    // Try as CSS selector
    try {
      const bySelector = root.querySelector<HTMLElement>(identifier);
      if (bySelector) return bySelector;
    } catch {
      // Invalid selector, ignore
    }

    // Try as XPath
    try {
      const result = document.evaluate(
        identifier,
        root,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
        null
      );
      if (isWithin(root, result.singleNodeValue)) {
        return result.singleNodeValue;
      }
    } catch {
      // Invalid XPath, ignore
    }

    return null;
  }

  // If ElementIdentifier object, try in priority order
  if (identifier.testId) {
    const el = root.querySelector<HTMLElement>(
      `[data-testid="${cssStringBody(identifier.testId)}"]`
    );
    if (el) return el;
  }

  if (identifier.awasId) {
    const el = root.querySelector<HTMLElement>(
      `[data-awas-element="${cssStringBody(identifier.awasId)}"]`
    );
    if (el) return el;
  }

  if (identifier.htmlId) {
    const el = root.querySelector<HTMLElement>(`#${CSS.escape(identifier.htmlId)}`);
    if (el) return el;
  }

  // Try CSS selector
  if (identifier.selector) {
    try {
      const el = root.querySelector<HTMLElement>(identifier.selector);
      if (el) return el;
    } catch {
      // Invalid selector
    }
  }

  // Try XPath
  if (identifier.xpath) {
    try {
      const result = document.evaluate(
        identifier.xpath,
        root,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
        null
      );
      if (isWithin(root, result.singleNodeValue)) {
        return result.singleNodeValue;
      }
    } catch {
      // Invalid XPath
    }
  }

  return null;
}

/**
 * Find all elements matching an identifier pattern
 */
export function findAllElementsByIdentifier(
  pattern: string,
  root: ParentNode = document
): (HTMLElement | SVGElement)[] {
  const results: (HTMLElement | SVGElement)[] = [];

  // Try as CSS selector first (supports wildcards better)
  try {
    const elements = root.querySelectorAll<HTMLElement>(pattern);
    results.push(...Array.from(elements));
    if (results.length > 0) return results;
  } catch {
    // Not a valid CSS selector
  }

  // Try partial matching on data attributes
  const partials = [
    `[data-testid*="${cssStringBody(pattern)}"]`,
    `[data-awas-element*="${cssStringBody(pattern)}"]`,
    `[id*="${cssStringBody(pattern)}"]`,
  ];

  for (const selector of partials) {
    try {
      const elements = root.querySelectorAll<HTMLElement>(selector);
      for (const el of elements) {
        if (!results.includes(el)) {
          results.push(el);
        }
      }
    } catch {
      // Invalid selector
    }
  }

  return results;
}

/**
 * Check if an element matches an identifier
 */
export function elementMatchesIdentifier(
  element: HTMLElement | SVGElement,
  identifier: string | ElementIdentifier
): boolean {
  if (typeof identifier === 'string') {
    if (
      element.getAttribute('data-testid') === identifier ||
      element.getAttribute('data-awas-element') === identifier ||
      element.id === identifier
    ) {
      return true;
    }
    try {
      return element.matches(identifier);
    } catch {
      // Not a selector: the identifier simply does not name this element.
      return false;
    }
  }

  return (
    (identifier.testId && element.getAttribute('data-testid') === identifier.testId) ||
    (identifier.awasId && element.getAttribute('data-awas-element') === identifier.awasId) ||
    (identifier.htmlId && element.id === identifier.htmlId) ||
    false
  );
}
