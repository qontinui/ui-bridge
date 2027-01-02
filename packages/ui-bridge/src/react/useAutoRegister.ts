/**
 * useAutoRegister Hook
 *
 * Enables automatic registration of interactive DOM elements with the UI Bridge.
 * This eliminates the need for manual useUIElement() calls on every component.
 *
 * Features:
 * - Auto-discovers interactive elements (buttons, inputs, links, etc.)
 * - Uses MutationObserver to detect new elements
 * - Generates stable, deterministic semantic IDs from element content/attributes
 * - Registers elements via the internal bridge registry (no DOM attributes set)
 * - Debounced updates for performance
 * - Respects existing manually registered elements
 */

import { useEffect, useRef, useCallback } from 'react';
import { useUIBridgeOptional } from './UIBridgeProvider';
import { trackElementBbox } from './bbox-tracker';
import { classString } from '../core/class-name';
import { cssStringBody } from '../core/selector-literals';
import { computeElementFingerprint } from '../core/element-fingerprint';
import { isBridgeInvisible } from '../core/registry';
import { paintedAwayByAncestor } from '../core/composed-tree';
import {
  isHiddenVisibility,
  visibilityPassOpacityMemo,
  withVisibilityPass,
} from '../core/element-state';
import { holdsOwnDomRow, isGeometryElement } from '../core/geometry-element';
import { isInspectorPanelNode, isInspectorPanelRecord } from '../core/inspector-panel';
import { createBlockerWatch, isFadeEnd, type BlockerWatch } from './blocker-watch';
import {
  hasRedactionBoundaryBelow,
  isContentRedacted,
  textExcludingBoundaries,
} from '../core/redaction';
import { truncateCodePoints } from '../core/text';
import {
  readAriaLabelAttr,
  readAriaLabelledbyAttr,
  readTitleAttr,
  readInnerText,
  computeVisibleText,
  closestWhere,
  explicitAriaRole,
} from '../core/a11y';
import {
  INTERACTIVE_CLOSEST_NON_ROLE_SELECTOR,
  INTERACTIVE_CLOSEST_ROLES,
  INTERACTIVE_ROLES,
  matchesNonRoleOrRole,
  queryByNonRoleOrRole,
} from '../core/interactive';
import type { BridgeEvent, ElementLogLevel, RegisteredElement } from '../core/types';
import type { DragDropDetector } from '../drag-drop/drag-drop-detector';
import type { RelationshipTracker } from '../relationships/relationship-tracker';
import { inferElementType } from '../core/element-kind';
import type { ContentDiscoveryOptions } from './content-discovery';
import {
  queryContentCandidates,
  shouldRegisterContent,
  registerContentInRegistry,
  generateContentId,
} from './content-discovery';
import type { MediaDiscoveryOptions } from './media-discovery';
import {
  isMediaCandidate,
  queryMediaCandidates,
  shouldRegisterMedia,
  findBackgroundImageElements,
  hasBackgroundImage,
  registerMediaInRegistry,
  generateMediaId,
  generateBackgroundImageId,
} from './media-discovery';
import { IMAGE_SLOT_ATTR } from './media-capture';
import { isOffscreenHidden } from './offscreen-hidden';

/**
 * ID generation strategy
 */
export type IdStrategy =
  | 'data-testid' // Use data-testid attribute if present
  | 'semantic' // Generate stable semantic ID based on element content
  | 'auto' // Auto-generate unique ID (unstable across renders)
  | 'prefer-existing'; // Use existing attributes (data-testid, id), fall back to semantic

/**
 * Options for auto-registration
 */
export interface AutoRegisterOptions {
  /** Enable auto-registration (default: true in dev mode) */
  enabled?: boolean;
  /** Root element to observe (default: document.body) */
  root?: HTMLElement | SVGElement | null;
  /** ID generation strategy (default: 'prefer-existing') */
  idStrategy?: IdStrategy;
  /** Debounce time for mutation handling (ms, default: 100) */
  debounceMs?: number;
  /** Include hidden elements (default: false) */
  includeHidden?: boolean;
  /** Only register elements matching these selectors */
  includeSelectors?: string[];
  /** Exclude elements matching these selectors */
  excludeSelectors?: string[];
  /** Custom ID generator function */
  generateId?: (element: HTMLElement | SVGElement) => string;
  /** Callback when element is registered */
  onRegister?: (id: string, element: HTMLElement | SVGElement) => void;
  /** Callback when element is unregistered */
  onUnregister?: (id: string) => void;
  /** Content discovery options (enabled by default) */
  contentDiscovery?: ContentDiscoveryOptions;
  /** Media discovery options (enabled by default) */
  mediaDiscovery?: MediaDiscoveryOptions;
  /** Log level for auto-registered elements (uses global default if not set) */
  logLevel?: ElementLogLevel;
  /** Write data-ui-bridge-id attribute on registered elements (default: true) */
  writeStableAttribute?: boolean;
  /**
   * If true, elements stay registered in the UI Bridge registry for the
   * entire lifetime of their mount, even when the visibility gate would
   * normally reject them (e.g. `opacity: 0`, `max-height: 0` during a
   * collapse animation, zero bounding box because an ancestor is animating
   * out). The element's layout metadata (bbox) may become stale in those
   * states, but clients can still discover it by id/label and drive it via
   * control actions. Individual elements can also opt in via the
   * `data-ui-bridge-persist="true"` attribute without flipping this global
   * flag.
   *
   * Use for logically-persistent elements like sidebar navigation items
   * that live inside a collapsible group or scroll container but shouldn't
   * disappear from the registry when their visibility flickers.
   *
   * Default: false (legacy behavior — skip registration while invisible).
   */
  persistWhileMounted?: boolean;
}

/**
 * Attribute callers can stamp on individual DOM elements to mark them
 * persistently-registerable, regardless of the global `persistWhileMounted`
 * option. Used by `useUIElement({ persistWhileMounted: true })` and available
 * directly on any host element authors want to keep in the registry across
 * visibility flickers.
 */
export const UI_BRIDGE_PERSIST_ATTR = 'data-ui-bridge-persist';

/**
 * Interactive element selectors — the NON-ROLE part of auto-registration.
 *
 * Any DOM element matching one of these, or carrying an explicit role in
 * {@link AUTO_REGISTER_ROLES}, gets `data-ui-bridge-id` stamped and
 * registered as `origin: 'auto'`. Kept deliberately comprehensive so bbox
 * tracking works for elements the developer never wrapped with `useUIElement`.
 * Hidden inputs are excluded — they have no visual representation and only
 * pollute the snapshot.
 */
const AUTO_REGISTER_NON_ROLE_SELECTORS: readonly string[] = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'details', // Disclosure widget — a `disclosure`, which toggles (Item 2)
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
  '[data-ui-element]', // Explicitly marked for registration
  '[data-testid]', // Testing library convention
  '[data-ui-bridge-id]', // Author-tagged element — registers regardless of
  // role/tag/interactivity. Lets containers like
  // <section role="region" data-ui-bridge-id="..."> appear in snapshot
  // and resolve via /control/element/:id, not just via raw DOM
  // querySelector. The scanner already preserves the existing stamp
  // verbatim (see registerElement: `existingStamp` branch), so the
  // attribute value becomes the registry key as-is.
];

/**
 * The explicit roles auto-registration picks up: the shared widget roles
 * ({@link INTERACTIVE_ROLES}) plus `tablist` and `status`. Read by ARIA's token
 * rule (`hasExplicitAriaRole`: `role="Button"` and `role="x-custom button"`
 * are a button), never by an exact `[role="button"]` selector.
 */
const AUTO_REGISTER_ROLES: readonly string[] = [...INTERACTIVE_ROLES, 'tablist', 'status'];

/** The non-role part of the scan, with the caller's `includeSelectors` appended. */
function autoRegisterNonRoleSelector(includeSelectors: readonly string[]): string {
  return [...AUTO_REGISTER_NON_ROLE_SELECTORS, ...includeSelectors].join(', ');
}

/** Every auto-registration candidate under `root`, in document order, each once. */
function queryAutoRegisterCandidates(
  root: ParentNode,
  includeSelectors: readonly string[]
): (HTMLElement | SVGElement)[] {
  return queryByNonRoleOrRole(
    root,
    autoRegisterNonRoleSelector(includeSelectors),
    AUTO_REGISTER_ROLES
  ) as HTMLElement[];
}

/**
 * Selector for semantic plain-content elements tagged with
 * `data-ui-bridge-content`. These are non-interactive cards/badges/pills
 * a tester would assert text on but that carry no `useUIElement` wrapper.
 *
 * The attribute's value becomes the element's snapshot id verbatim
 * (e.g. `"registered-app:qontinui-supervisor-dashboard"`), letting authors
 * pick a semantic, stable id without maintaining a React hook.
 *
 * See Item 1 of the UI Bridge testability plan.
 */
const SEMANTIC_CONTENT_SELECTOR = '[data-ui-bridge-content]';

/** HTML attribute name for opt-in semantic content registration (Item 1). */
export const UI_BRIDGE_CONTENT_ATTR = 'data-ui-bridge-content';

/** HTML attribute name for the optional role hint on content elements (Item 1). */
export const UI_BRIDGE_ROLE_ATTR = 'data-ui-bridge-role';

/** HTML attribute name for the stable-id alias on auto-discovered elements (Item 10). */
export const UI_BRIDGE_TEST_ID_ATTR = 'data-ui-bridge-test-id';

const EMPTY_SELECTORS: string[] = [];

/**
 * Most nodes one mutation-path background-image walk visits. Each visit is a
 * style read; a class change high in a large tree must not become a
 * full-document style pass. The initial scan walks the whole root, as before.
 */
const MUTATION_BACKGROUND_SCAN_LIMIT = 500;

/**
 * Get accessible label for element
 */
function getAccessibleLabel(element: HTMLElement | SVGElement): string | undefined {
  // §4.6 F7 — SOURCE defense-in-depth: never SCRAPE a label out of a
  // `data-bridge-redact` boundary. This function reads `aria-label` / `title` /
  // `<label>` text / `innerText` / `placeholder` with no boundary check; every
  // caller (semantic-id generation, the interactive-registration `label`)
  // therefore short-circuits to `undefined` inside a boundary, so the secret is
  // never scraped into `RegisteredElement.label` at all. Content axis only — a
  // bare `<input type="password">` is NOT content-redacted, so it keeps its
  // "Password" label (the addressability win). The emission-site scrub in
  // `serializeRegisteredElement` is the primary closure; this is the second layer.
  if (isContentRedacted(element)) return undefined;

  // aria-label
  const ariaLabel = readAriaLabelAttr(element);
  if (ariaLabel) return ariaLabel;

  // aria-labelledby
  const labelledBy = readAriaLabelledbyAttr(element);
  if (labelledBy) {
    const labelEl = document.getElementById(labelledBy);
    if (labelEl) return textExcludingBoundaries(labelEl)?.trim();
  }

  // Associated label (for inputs)
  if (element.id) {
    const label = document.querySelector(`label[for="${cssStringBody(element.id)}"]`);
    if (label) return textExcludingBoundaries(label)?.trim();
  }

  // Title attribute
  const title = readTitleAttr(element);
  if (title) return title;

  // Inner text — use innerText which respects visual formatting (adds spaces
  // between block elements and hidden content is excluded), falling back to
  // textContent for elements not in the DOM or where innerText is unavailable.
  // Collapse runs of whitespace so adjacent inline spans get proper separation.
  // §4.6: a container of a redaction boundary reads its text with the boundary
  // replaced by the sentinel (innerText cannot exclude a subtree).
  const rawText = (
    hasRedactionBoundaryBelow(element)
      ? textExcludingBoundaries(element)
      : (readInnerText(element) ?? element.textContent)
  )?.trim();
  const text = rawText ? rawText.replace(/\s+/g, ' ') : undefined;
  if (text) {
    // For short labels, return as-is
    if (text.length <= 50) return text;
    // For longer text, truncate to first meaningful segment (up to 80 chars)
    // This handles list items, cards, etc. that have rich content
    const truncated = truncateCodePoints(text, 80).replace(/\s+\S*$/, '');
    if (truncated.length >= 8) return truncated;
  }

  // Placeholder for inputs
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const placeholder = element.placeholder;
    if (placeholder) return placeholder;
  }

  return undefined;
}

/**
 * Check if element is truly visible — not hidden by CSS, not zero-sized.
 *
 * Deliberately does NOT check whether the element is within the viewport
 * or clipped by ancestor overflow. Navigation elements (sidebar items,
 * settings sub-tabs) commonly live inside scrollable containers and may
 * be off-screen. Excluding them from auto-registration meant the UI
 * Bridge snapshot returned only ~29 elements for a runner page with 100+
 * interactive elements — making agent-driven testing impossible for
 * off-screen features like Settings → World State Verifier.
 *
 * The previous viewport + hit-test checks were overly aggressive: they
 * filtered out anything not visible at the moment of discovery, including
 * all scrollable sidebar items below the fold. The MutationObserver
 * re-scan on DOM changes already handles dynamically-added elements, so
 * the visibility gate was only preventing legitimate elements from being
 * discoverable.
 *
 * What it reads, in this order (the first that fails refuses):
 * - the element's own computed `display: none` — not rendered at all;
 * - its own computed `visibility: hidden` or `collapse` — invisible (refused
 *   as `isRenderedForAction` refuses both; `isHiddenVisibility`). `visibility` is
 *   inherited, so a `visibility: hidden` ancestor is read here too;
 * - its own computed `opacity: 0` — fully transparent;
 * - a zero-width or zero-height bounding box — no layout box. A
 *   `display: none` ancestor gives the element one;
 * - an ancestor at `opacity: 0` on its paint-parent chain
 *   (`core/composed-tree.ts` `paintParent`: the composed, shadow- and
 *   slot-aware tree) — the ancestor paints its whole subtree away while the
 *   element's own opacity still reads 1, because `opacity` is not inherited.
 *   A top-layer element (a modal `<dialog>`, an open popover, a fullscreen
 *   element) has no paint parent: its ancestors' opacity does not fade it, so
 *   it is exempt. A `display: contents` ancestor has no box, so its opacity
 *   does not count.
 *
 * The ancestor read is `paintedAwayByAncestor` (`core/composed-tree.ts`),
 * which the three discovery gates and `computeVisibilityVerdict`
 * (`core/element-state.ts`) share. Inside a visibility pass (`withVisibilityPass`)
 * it shares the pass's memo, so each ancestor's style is read once per pass;
 * outside one it is unmemoised.
 */
function isElementVisible(element: HTMLElement | SVGElement): boolean {
  const style = window.getComputedStyle(element);
  if (style.display === 'none' || isHiddenVisibility(style.visibility)) {
    return false;
  }
  if (parseFloat(style.opacity) === 0) return false;

  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;

  // After the cheap own checks, and from the paint parent so the own opacity is
  // not read twice.
  return !paintedAwayByAncestor(element, visibilityPassOpacityMemo());
}

/**
 * Run `act` on each element of a flushed batch, in order. If one throws (an
 * `onRegister` callback, or a registry `onEvent` handler), that element and
 * every one after it go back on `queue` before the error propagates, as when
 * the queue was cleared only after its loop: the next flush takes them, and
 * re-checks "already registered" for the one that threw.
 */
function actOnBatch(
  batch: readonly (HTMLElement | SVGElement)[],
  queue: Set<HTMLElement | SVGElement>,
  act: (element: HTMLElement | SVGElement) => void
): void {
  let i = 0;
  try {
    for (; i < batch.length; i++) act(batch[i]);
  } finally {
    for (let rest = i; rest < batch.length; rest++) queue.add(batch[rest]);
  }
}

/**
 * Run `fn` as one visibility pass (`withVisibilityPass`), then hand the pass's
 * memo to `watch`, which arms a watcher for any `opacity: 0` ancestor the pass
 * met where this hook's observer and fade listeners cannot hear it
 * (`./blocker-watch`). `complete`: the pass read every candidate under the
 * root (a full scan), so it may also disarm one.
 */
function watchedPass<T>(watch: BlockerWatch | null, fn: () => T, complete = false): T {
  return withVisibilityPass(() => {
    const result = fn();
    watch?.note(visibilityPassOpacityMemo(), complete);
    return result;
  });
}

/**
 * Sanitize a string into a kebab-case slug suitable for an ID.
 * Strips parenthetical hints like "(Ctrl+Shift+T)" and special chars.
 */
function slugify(text: string, maxLen = 30): string {
  return text
    .replace(/\s*\(.*?\)\s*/g, '') // strip parenthetical hints
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
}

/**
 * Get a short, stable ancestor context slug for disambiguation.
 * Walks up the DOM looking for the nearest ancestor with an id, data-testid,
 * aria-label, or semantic landmark tag to provide positional context.
 */
function getAncestorContext(element: HTMLElement | SVGElement): string | undefined {
  let current = element.parentElement;
  let depth = 0;
  while (current && depth < 5) {
    // Check for explicit identifiers
    const testId = current.getAttribute('data-testid');
    if (testId) return slugify(testId, 20);

    const id = current.id;
    if (id && !/^:r[0-9a-z]+:$/.test(id)) return slugify(id, 20); // skip React auto-ids

    // Check for semantic landmarks (ARIA's token rule; the id carries the
    // normalized token, so `role="Navigation"` slugs as `navigation`)
    const role = explicitAriaRole(current);
    if (
      role &&
      ['navigation', 'main', 'banner', 'dialog', 'tabpanel', 'toolbar', 'form'].includes(role)
    ) {
      const label = readAriaLabelAttr(current);
      return label ? slugify(`${role}-${label}`, 20) : role;
    }

    // Check for landmark tags
    const tag = current.tagName.toLowerCase();
    if (['nav', 'main', 'header', 'footer', 'aside', 'form', 'dialog', 'section'].includes(tag)) {
      const label = readAriaLabelAttr(current);
      return label ? slugify(`${tag}-${label}`, 20) : tag;
    }

    current = current.parentElement;
    depth++;
  }
  return undefined;
}

/**
 * Get a sibling index among same-type elements in the same parent.
 * Returns undefined if the element is the only one of its type.
 */
function getSiblingIndex(element: HTMLElement | SVGElement): number | undefined {
  const parent = element.parentElement;
  if (!parent) return undefined;

  const tag = element.tagName;
  // ARIA's token rule: `role="Tab"` and `role="tab"` siblings are one type.
  const role = explicitAriaRole(element);

  // Count same-type siblings
  const siblings = Array.from(parent.children).filter((child) => {
    if (child.tagName !== tag) return false;
    if (role && explicitAriaRole(child) !== role) return false;
    return true;
  });

  if (siblings.length <= 1) return undefined;
  return siblings.indexOf(element);
}

/**
 * Find the nearest ancestor that is itself an interactive element
 * ({@link INTERACTIVE_CLOSEST_NON_ROLE_SELECTOR} or an explicit role in
 * {@link INTERACTIVE_CLOSEST_ROLES}, by ARIA's token rule).
 * Returns null if the element is not nested inside another interactive element.
 */
function findParentInteractive(element: HTMLElement | SVGElement): HTMLElement | SVGElement | null {
  const parent = element.parentElement;
  if (!parent) return null;
  const match = closestWhere(parent, (e) =>
    matchesNonRoleOrRole(e, INTERACTIVE_CLOSEST_NON_ROLE_SELECTOR, INTERACTIVE_CLOSEST_ROLES)
  );
  return match ? (match as HTMLElement) : null;
}

/**
 * Try to infer a purpose label for an icon-only element (no text content).
 * Checks for common close/action patterns: aria-label on the element,
 * title attribute, small size heuristic, or SVG-only children.
 */
function inferIconAction(element: HTMLElement | SVGElement): string | undefined {
  // aria-label or title would have been caught by getAccessibleLabel,
  // but check for common class-name hints
  const lower = classString(element).toLowerCase();
  if (lower) {
    if (lower.includes('close')) return 'close';
    if (lower.includes('delete') || lower.includes('remove')) return 'remove';
    if (lower.includes('expand')) return 'expand';
    if (lower.includes('collapse')) return 'collapse';
    if (lower.includes('minimize')) return 'minimize';
    if (lower.includes('maximize')) return 'maximize';
  }

  // Check if the element contains only SVG (icon-only button)
  const children = element.children;
  if (children.length === 1 && children[0].tagName.toLowerCase() === 'svg') {
    // Check SVG for class hints
    const svgLower = classString(children[0]).toLowerCase();
    if (svgLower.includes('close') || svgLower.includes('x-icon')) return 'close';
    if (svgLower.includes('delete') || svgLower.includes('trash')) return 'remove';
    if (svgLower.includes('chevron')) return 'toggle';
    if (svgLower.includes('plus') || svgLower.includes('add')) return 'add';
  }

  // Small element heuristic: if the element is small (~24px or less)
  // and nested, it's likely a close/dismiss/action button
  const rect = element.getBoundingClientRect();
  if (rect.width > 0 && rect.width <= 28 && rect.height > 0 && rect.height <= 28) {
    return 'action';
  }

  return undefined;
}

/**
 * Generate a stable, deterministic semantic ID based on element content,
 * attributes, and position in the DOM hierarchy.
 *
 * ID format: {type}-{label}[-{context}][-{index}]
 *
 * For nested interactive elements (e.g., close button inside a tab):
 *   {type}-{iconAction}-{parentLabel}  or  {type}-{parentLabel}-{index}
 *
 * Examples:
 *   button with title "New terminal (Ctrl+Shift+T)" → "button-new-terminal"
 *   button with text "Sessions" in toolbar           → "button-sessions"
 *   input with placeholder "Search..."               → "input-search"
 *   button with no label, 3rd in toolbar              → "button-toolbar-2"
 *   close icon inside "Terminal 1" tab                → "button-close-terminal-1"
 *   icon-only button inside "File" menu item          → "button-action-file"
 */
/**
 * Stable, text-independent id for an element inside a `UIBridgeComponentScope`
 * (marked with `data-ui-bridge-component=<componentId>`). Derives the id from
 * the owning component id + element type + a component-scoped same-type index,
 * so a control whose visible text is dynamic (e.g. a live count) never bakes
 * that mutable text into its id (the "button-5-sessions froze while the text
 * said 6" defect). The index is computed over same-type descendants of the
 * scope root — collision-free within the component, unlike the per-parent
 * `getSiblingIndex`. Returns undefined when the element is not component-owned,
 * so un-scoped elements keep the readable text-derived id below.
 */
function getComponentScopeId(element: HTMLElement | SVGElement): string | undefined {
  let scope: HTMLElement | SVGElement | null = element.parentElement;
  let componentId: string | null = null;
  let depth = 0;
  while (scope && depth < 12) {
    const cid = scope.getAttribute('data-ui-bridge-component');
    if (cid) {
      componentId = cid;
      break;
    }
    scope = scope.parentElement;
    depth++;
  }
  if (!componentId || !scope) return undefined;

  const type = inferElementType(element);
  const sameType = Array.from(scope.querySelectorAll<HTMLElement>('*')).filter(
    (el) => inferElementType(el) === type
  );
  const idx = sameType.findIndex((el) => el === element);
  return idx > 0 ? `${componentId}-${type}-${idx}` : `${componentId}-${type}`;
}

function generateSemanticId(element: HTMLElement | SVGElement): string {
  const type = inferElementType(element);

  // Component-owned elements get a stable structural key (component id + type)
  // instead of a text-derived one — the plan's "ids should derive from stable
  // keys (component id + role), with text only in accessibleName". Text still
  // flows to `accessibleName`/`text` in the snapshot; only the *id* stops
  // tracking mutable text.
  const scopeId = getComponentScopeId(element);
  if (scopeId) return scopeId;

  const label = getAccessibleLabel(element);

  if (label) {
    const slug = slugify(label);
    if (slug) {
      const siblingIdx = getSiblingIndex(element);
      if (siblingIdx !== undefined) {
        // Multiple elements with same label in same parent — disambiguate
        return `${type}-${slug}-${siblingIdx}`;
      }
      return `${type}-${slug}`;
    }
  }

  // Check if this element is nested inside another interactive element.
  // This handles cases like a close button (icon-only) inside a tab —
  // the parent tab's label provides the missing context.
  const parentInteractive = findParentInteractive(element);
  if (parentInteractive) {
    const parentLabel = getAccessibleLabel(parentInteractive);
    if (parentLabel) {
      const parentSlug = slugify(parentLabel, 20);
      if (parentSlug) {
        // Try to infer what this nested element does (close, remove, etc.)
        const iconAction = inferIconAction(element);
        if (iconAction) {
          return `${type}-${iconAction}-${parentSlug}`;
        }
        // Fallback: use parent label + sibling index among nested interactive elements
        const siblingIdx = getSiblingIndex(element);
        if (siblingIdx !== undefined) {
          return `${type}-${parentSlug}-${siblingIdx}`;
        }
        return `${type}-${parentSlug}-nested`;
      }
    }
  }

  // No label available — use ancestor context + sibling index
  const context = getAncestorContext(element);
  const siblingIdx = getSiblingIndex(element);

  if (context && siblingIdx !== undefined) {
    return `${type}-${context}-${siblingIdx}`;
  }
  if (context) {
    return `${type}-${context}`;
  }
  if (siblingIdx !== undefined) {
    return `${element.tagName.toLowerCase()}-${siblingIdx}`;
  }

  // Last resort: tag + DOM path position (still deterministic, no randomness)
  const parent = element.parentElement;
  if (parent) {
    const allChildren = Array.from(parent.children);
    const idx = allChildren.indexOf(element);
    return `${type}-child-${idx}`;
  }

  return `${type}-root`;
}

/**
 * Generate unique auto ID
 */
function generateAutoId(element: HTMLElement | SVGElement): string {
  const type = inferElementType(element);
  return `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Generate ID based on strategy
 *
 * `data-ui-bridge-test-id` (Item 10) is always checked first regardless of
 * strategy — it's the stable-id escape hatch that lets tests pin an id that
 * would otherwise drift when a placeholder/label text changes. When absent,
 * the existing strategy-based derivation runs as before.
 */
function generateIdForElement(
  element: HTMLElement | SVGElement,
  strategy: IdStrategy,
  customGenerator?: (element: HTMLElement | SVGElement) => string
): string {
  // Item 10: `data-ui-bridge-test-id` wins over everything else so authors
  // can pin a stable id onto an auto-discovered element. Trimmed to tolerate
  // whitespace in attribute values; empty → falls through to normal derivation.
  const stableTestId = element.getAttribute(UI_BRIDGE_TEST_ID_ATTR)?.trim();
  if (stableTestId) return stableTestId;

  if (customGenerator) {
    return customGenerator(element);
  }

  switch (strategy) {
    case 'data-testid': {
      const testId = element.getAttribute('data-testid');
      return testId || generateSemanticId(element);
    }
    case 'semantic':
      return generateSemanticId(element);
    case 'auto':
      return generateAutoId(element);
    case 'prefer-existing':
    default: {
      // Priority: data-testid > id > semantic
      // Note: data-ui-id is not used — elements are identified via the bridge registry
      const testId = element.getAttribute('data-testid');
      if (testId) return testId;

      const htmlId = element.id;
      // Skip React auto-generated IDs (e.g., ":r1a:")
      if (htmlId && !/^:r[0-9a-z]+:$/.test(htmlId)) return htmlId;

      return generateSemanticId(element);
    }
  }
}

/**
 * Slugify helper used specifically for `<details>` auto-registration (Item 2).
 * Collapses whitespace, strips non-alphanumerics, lowercases. Distinct from
 * the interactive-element `slugify` above only in its stricter default
 * maxLen — we want identifiable but short slugs for disclosure widgets.
 */
function slugifyForDetails(text: string, maxLen = 40): string {
  return text
    .replace(/\s*\(.*?\)\s*/g, '') // strip parenthetical hints
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '');
}

/**
 * Derive a stable id for a `<details>` element.
 *
 * Preference order:
 *   1. An explicit `data-ui-bridge-test-id` (handled by the caller before
 *      this runs — defense in depth here).
 *   2. The nearest `<summary>` child's textContent → `details-<slug>`.
 *   3. The nearest ancestor heading (h1–h6) text → `details-<slug>`.
 *   4. Fallback `details-unnamed`.
 *
 * Collisions are resolved by the caller (registerElement loop) via `-1`,
 * `-2`, ... suffixes the same way generic interactive elements disambiguate.
 */
function generateDetailsId(element: HTMLElement | SVGElement): string {
  // Summary child first — it's the canonical "label" for a <details>.
  const summary = element.querySelector(':scope > summary');
  // §4.6: an id is emitted verbatim, so boundary text never reaches the slug.
  const summaryText = summary ? textExcludingBoundaries(summary)?.trim() : undefined;
  if (summaryText) {
    const slug = slugifyForDetails(summaryText);
    if (slug) return `details-${slug}`;
  }

  // Fall back to the nearest ancestor heading in the same document order —
  // useful when the <details> has no summary text but sits under a labelled
  // section (e.g. "Advanced" card's per-stage disclosures).
  let cursor: HTMLElement | SVGElement | null = element.parentElement;
  let depth = 0;
  while (cursor && depth < 4) {
    const heading = cursor.querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6');
    // Only consider headings that actually precede the <details> element in
    // the tree — a later sibling heading labels a different section.
    if (heading && heading.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) {
      const text = textExcludingBoundaries(heading)?.trim();
      if (text) {
        const slug = slugifyForDetails(text);
        if (slug) return `details-${slug}`;
      }
    }
    cursor = cursor.parentElement;
    depth++;
  }

  return 'details-unnamed';
}

/**
 * Whether `id` is the NUMBERED id a fresh registration deriving `base` would
 * get now. Content and media share one collision scheme
 * (`registerContentInRegistry`, `disambiguateMediaId`): the base id when it is
 * free, else the first free of `<base>-2`, `<base>-3`, … (there is no `-1`). So
 * `<base>-<n>` is fresh only while the base and every `<base>-2` …
 * `<base>-<n-1>` are taken; `isTaken` answers that with the kind's own rule.
 * Neither kind has a waiter path back to a freed lower id, so a row that fails
 * this is released and the rescan files it afresh.
 */
function isFirstFreeNumberedId(
  id: string,
  base: string,
  isTaken: (candidate: string) => boolean
): boolean {
  const prefix = `${base}-`;
  if (!id.startsWith(prefix)) return false;
  const suffix = id.slice(prefix.length);
  if (!/^[1-9]\d*$/.test(suffix)) return false;
  const n = Number(suffix);
  if (n < 2 || !isTaken(base)) return false;
  for (let k = 2; k < n; k++) {
    if (!isTaken(`${prefix}${k}`)) return false;
  }
  return true;
}

/**
 * Whether this hook owns `id`'s row for `element`: the row still points at
 * `element` AND the scanner registered it (`origin: 'auto'`). `registerElement`'s
 * existing-stamp branch records a `useUIElement` row (`origin: 'hook'`) in this
 * hook's map without owning it: that row is its component's to remove
 * (`useUIElement` unregisters it on a node swap and on unmount, and ignores
 * `ref(null)`), so every path that releases a row asks this first. A path that
 * finds the row is not its own only forgets the mapping, and stops the bbox
 * tracker it started for the node ({@link stopTrackerOf}) either way. Core's
 * {@link holdsOwnDomRow}, which this hook asks whether a node still holds an
 * id, does not ask who registered the row, so a `useUIElement` row this hook
 * recorded is the node's own row there.
 */
function ownsRow(
  registry: {
    getElement(id: string): { element?: HTMLElement | SVGElement; origin?: string } | undefined;
  },
  id: string,
  element: HTMLElement | SVGElement
): boolean {
  const holder = registry.getElement(id);
  return holder?.element === element && holder.origin === 'auto';
}

/**
 * The `{ id, element }` pairs a DOM scan of this hook's rows reads (the
 * relationship and drag-drop refreshes): each node in `rows` under its id, while
 * the row under that id is still the node's own ({@link holdsOwnDomRow}). The
 * map keeps a node paired with its id until the hook forgets the pairing, and
 * meanwhile the row may become another holder's (an entity drawn in the node,
 * such as a canvas, or another node took the id), or no row may hold the id at
 * all. Scanning the node under that id would file its ARIA references, drag
 * attributes or grab cursor as the other holder's, or under an id no row has.
 */
function domScanPairs(
  registry: { getElement(id: string): RegisteredElement | undefined },
  rows: ReadonlyMap<HTMLElement | SVGElement, string>
): Array<{ id: string; element: Element }> {
  const pairs: Array<{ id: string; element: Element }> = [];
  for (const [element, id] of rows) {
    if (holdsOwnDomRow(registry, id, element)) pairs.push({ id, element });
  }
  return pairs;
}

/**
 * Where a hook files its relationship and drag-drop entries while they are
 * live: the registry its pairs are read against ({@link domScanPairs}), and the
 * bridge's relationship tracker and drag-drop detector.
 */
interface AutoDetectedHome {
  registry: { getElement(id: string): RegisteredElement | undefined };
  relationshipTracker?: RelationshipTracker;
  dragDropDetector?: DragDropDetector;
}

/** A bbox tracker this hook started: the node it measures and its untracker. */
interface BboxTracker {
  element: HTMLElement | SVGElement;
  untrack: () => void;
}

/**
 * Stop the bbox tracker this hook started for `element` under `id`, and drop
 * it from `trackers`. Every path that forgets a node calls this, whether or
 * not it also unregisters the row: a tracker left running on a node whose id
 * another registrar took measures nothing useful (the tracker writes only the
 * row of the node it measures) and keeps a dead node observed. A tracker
 * stored under `id` for another node of this hook stays running, and the
 * untracker stops only the tracker it was returned for, so a tracker another
 * registrar started under the same id (a `useUIElement` on this same node) is
 * never the one stopped.
 */
function stopTrackerOf(
  trackers: Map<string, BboxTracker>,
  id: string,
  element: HTMLElement | SVGElement
): void {
  const tracker = trackers.get(id);
  if (tracker?.element !== element) return;
  tracker.untrack();
  trackers.delete(id);
}

/**
 * The `globalThis` slot that numbers each mounted hook's source key. Its key is
 * a registered symbol, so every evaluation of this module in one realm counts
 * in one slot. A Fast Refresh edit to this file evaluates the module again; a
 * count kept in the module would start again there, and could give a hook
 * mounted after the edit the key a mounted hook holds.
 */
const SOURCE_KEY_COUNT = Symbol.for('@qontinui/ui-bridge/auto-register-source-keys');

/**
 * The next hook's source key, `useAutoRegister:<n>`. In one realm no two calls
 * return the same key, however many times this module is evaluated.
 */
function nextSourceKey(): string {
  const slots = globalThis as unknown as Record<symbol, number | undefined>;
  const n = (slots[SOURCE_KEY_COUNT] ?? 0) + 1;
  slots[SOURCE_KEY_COUNT] = n;
  return `useAutoRegister:${n}`;
}

/**
 * Hook for automatic element registration
 *
 * @example
 * ```tsx
 * function App() {
 *   // Enable auto-registration for all interactive elements
 *   useAutoRegister({ enabled: true });
 *
 *   return (
 *     <div>
 *       <button data-testid="submit-btn">Submit</button>
 *       <input data-testid="email-input" />
 *     </div>
 *   );
 * }
 * ```
 */
export function useAutoRegister(options: AutoRegisterOptions = {}): void {
  const {
    enabled = true,
    root = null,
    idStrategy = 'prefer-existing',
    debounceMs = 100,
    includeHidden = false,
    includeSelectors = EMPTY_SELECTORS,
    excludeSelectors = EMPTY_SELECTORS,
    generateId: customGenerateId,
    onRegister,
    onUnregister,
    contentDiscovery,
    mediaDiscovery,
    logLevel,
    writeStableAttribute,
    persistWhileMounted = false,
  } = options;

  const contentEnabled = contentDiscovery?.enabled !== false;
  const mediaEnabled = mediaDiscovery?.enabled !== false;

  const bridge = useUIBridgeOptional();
  const registeredElementsRef = useRef(new Map<HTMLElement | SVGElement, string>());
  const registeredContentElementsRef = useRef(new Map<HTMLElement | SVGElement, string>());
  // Content elements that passed `shouldRegisterContent` but were refused a row
  // because `maxContentElements` was full. Reported to the registry as this
  // hook's `contentDropped`; an element leaves the set when it gets a row, leaves
  // the page, or stops being registrable.
  const droppedContentElementsRef = useRef(new Set<HTMLElement | SVGElement>());
  // This hook's key for `reportContentDropped`, so two mounted hooks each report
  // their own count and a later report replaces only its own. It is also the
  // source this hook files its relationship and drag-drop entries under
  // (`refreshAutoDetected`), so each hook refreshes and withdraws only its own.
  const dropSourceRef = useRef<string | null>(null);
  if (dropSourceRef.current === null) {
    dropSourceRef.current = nextSourceKey();
  }
  const registeredMediaElementsRef = useRef(new Map<HTMLElement | SVGElement, string>());
  // Per-registered-id lazy bbox trackers, each with the node it measures.
  // Keyed by id (not element) so mid-mount node swaps that re-run track()
  // under the same id correctly teardown the prior observer; the node lets a
  // path that forgets one node stop only that node's tracker
  // (`stopTrackerOf`).
  const bboxUntrackersRef = useRef(new Map<string, BboxTracker>());
  const pendingRegistrationsRef = useRef(new Set<HTMLElement | SVGElement>());
  const pendingContentRegistrationsRef = useRef(new Set<HTMLElement | SVGElement>());
  const pendingMediaRegistrationsRef = useRef(new Set<HTMLElement | SVGElement>());
  const debounceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentDebounceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaDebounceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The watchers for an `opacity: 0` ancestor whose lifting the root's
  // observer cannot hear (`./blocker-watch`), for the effect's root; null
  // while no effect runs.
  const blockerWatchRef = useRef<BlockerWatch | null>(null);

  // One rule for every shared id: an id belongs to a node the user can see
  // (ui-bridge#372). During a client route change the outgoing page can stay
  // mounted past a debounce (an exit animation, a view transition), or stay
  // mounted for good but hidden offscreen (React `<Activity>`, Next
  // `cacheComponents`), so the incoming page's node can find its id held by the
  // outgoing one. A scanner-registered holder is replaced on sight
  // (`releaseIfDisplaced`) when it has left the DOM, or when React hid it
  // offscreen (`isOffscreenHidden`) and the node asking is rendered. A
  // displaced hidden holder waits here for its id, and takes it back when the
  // rival leaves or is hidden in turn (a back navigation). A live node refused,
  // or registered under a numbered id, because any other holder kept its id
  // waits here too. When the holder leaves or is hidden, `offerAwaitedIds`
  // hands the id over, to rendered waiters first.
  //
  // `content` waiters are `data-ui-bridge-content` nodes the registry refused:
  // the author chose the id, so the first waiter takes it. `interactive`
  // waiters are either registered under `<id>-<n>` (see `numberedRef`), or
  // carry a `data-ui-bridge-id` stamp naming a connected node's id (registered
  // under it when it frees).
  const awaitingIdRef = useRef(
    new Map<string, Map<HTMLElement | SVGElement, 'content' | 'interactive'>>()
  );
  // Which debounced flush registered each interactive node. Two siblings
  // registered in the SAME flush were rendered side by side (a list); a sibling
  // that arrives in a later flush can be an exit-animation swap inside one
  // container (keyed children of an `<AnimatePresence>`), and waits like any
  // other incoming node.
  const flushGenRef = useRef(0);
  const registeredInFlushRef = useRef(new WeakMap<HTMLElement | SVGElement, number>());

  // Nodes this hook registered under a NUMBERED id because a connected holder
  // had the base id: the base id, the numbered id, and the holder's
  // fingerprint at that moment. A numbered node takes the base id back only
  // while its own fingerprint still matches the holder's — the same node
  // re-rendered on the next page (a shell nav link). A node with another
  // accessible name, role or structural path (a second list row with its own
  // label) keeps its number when the first leaves, and so does a direct
  // sibling registered in the same flush (`renderedTogether`), which never
  // waits at all. The fingerprint carries no sibling index, so any other node
  // that reads the same in every respect is indistinguishable from the holder
  // re-rendered: two "Edit" links sharing one test id in separate rows, or an
  // identical row appended in a later flush, takes the plain id when the first
  // leaves.
  // A WeakMap that outlives every forgetting of the node: a numbered node that
  // is removed and re-inserted is forgotten by the removal handler but still
  // carries the numbered stamp this hook wrote, and this is how the rescan that
  // finds it again knows to take the base id. (A route-change reset forgets no
  // node it still registers: a numbered node stays registered across it and
  // takes the base id back through its waiter entry and `offerAwaitedIds`.)
  const numberedRef = useRef(
    new WeakMap<HTMLElement | SVGElement, { base: string; numbered: string; holderHash: string }>()
  );

  // Elements this hook reported to `onRegister`. The removal handler closes
  // each pair with `onUnregister`, also when another path already removed the
  // row, and reports no row it never registered (a `useUIElement` row it only
  // recorded). The prune and effect-cleanup paths report nothing, as before.
  const reportedRegisteredRef = useRef(new WeakSet<HTMLElement | SVGElement>());

  // Where this hook files its relationship and drag-drop entries, while the
  // auto-detected effect below is live: null before its setup and after its
  // cleanup, when every refresh files nothing.
  const autoDetectedHomeRef = useRef<AutoDetectedHome | null>(null);
  // The ids of the pairs this hook's last refresh filed. A registry event that
  // names one, or a path that forgets this hook's row under one, refreshes.
  const filedIdsRef = useRef<ReadonlySet<string>>(new Set());
  // Whether a deferred refresh is queued and has not run yet.
  const refreshQueuedRef = useRef(false);

  /**
   * File this hook's relationship and drag-drop entries afresh, under its
   * source (`dropSourceRef`), from the pairs its interactive rows give now
   * ({@link domScanPairs}). It replaces only this hook's entries in the
   * bridge's tracker and detector, so every other hook's stay, and with no pair
   * left it leaves this hook none. A no-op while the auto-detected effect is
   * not live, so nothing files entries for a hook that has withdrawn them.
   *
   * It runs after each registration batch (`processPendingRegistrations`), in
   * the auto-detected effect's setup, and, deferred, when one of the requests
   * {@link scheduleAutoDetectedRefresh} names asks for it. A change that makes
   * no such request, such as `registry.clear()`, which emits no per-row event,
   * reaches the entries only at the next refresh.
   */
  const refreshAutoDetected = useCallback((): void => {
    const home = autoDetectedHomeRef.current;
    if (!home) return;
    const source = dropSourceRef.current as string;
    const pairs = domScanPairs(home.registry, registeredElementsRef.current);
    filedIdsRef.current = new Set(pairs.map(({ id }) => id));
    home.relationshipTracker?.refreshAutoDetected(pairs, source);
    home.dragDropDetector?.refreshAutoDetected(pairs, source);
  }, []);

  /**
   * Queue one refresh of this hook's entries ({@link refreshAutoDetected}) on a
   * microtask, which every request made before it runs shares. Every path that
   * forgets an interactive row this hook filed asks for it, as do
   * {@link offerAwaitedIds} when it commits an interactive row, and an
   * `element:registered` or `element:unregistered` event that names an id this
   * hook filed, or after which the registry resolves its id to the own DOM row
   * ({@link holdsOwnDomRow}) of a node this hook's interactive map pairs with
   * that id: a pair a refresh would file. The events can fire in the middle of
   * any of those paths. Deferred so the path that asked
   * finishes changing this hook's maps first. A refresh that runs
   * after the auto-detected effect's cleanup files nothing, unless a setup has
   * made the entries live again first: then it files into the new home, as that
   * setup did. No refresh runs between a cleanup and a setup that React runs
   * in one commit, and the docs of the content-drop count's effect and the
   * auto-detected effect state when React runs each. The setup makes the
   * entries live only while the hook is enabled and its bridge has a registry
   * and a tracker or a detector.
   */
  const scheduleAutoDetectedRefresh = useCallback((): void => {
    if (refreshQueuedRef.current) return;
    refreshQueuedRef.current = true;
    queueMicrotask(() => {
      refreshQueuedRef.current = false;
      refreshAutoDetected();
    });
  }, [refreshAutoDetected]);

  /**
   * Refresh this hook's entries when its last refresh filed a pair under `id`:
   * a registry event named `id` (another holder took it, or its row was
   * unregistered), or a path forgot this hook's interactive row under `id`.
   * Either way the pair may be gone, and its entry must go with it.
   */
  const refreshIfFiled = useCallback(
    (id: string): void => {
      if (filedIdsRef.current.has(id)) scheduleAutoDetectedRefresh();
    },
    [scheduleAutoDetectedRefresh]
  );

  const awaitId = useCallback(
    (id: string, element: HTMLElement | SVGElement, kind: 'content' | 'interactive'): void => {
      let waiters = awaitingIdRef.current.get(id);
      if (!waiters) {
        waiters = new Map();
        awaitingIdRef.current.set(id, waiters);
      }
      waiters.set(element, kind);
    },
    []
  );

  /**
   * Remove `id`'s registration, whose node has left the DOM or is hidden
   * offscreen behind a rendered rival, so that rival can take the id. Ownership-guarded: it removes the entry only while
   * it still points at that node. Also forgets the node in this hook's own
   * maps, so a later removal mutation does not try to unregister it again.
   * Its bbox tracker goes first, so the next owner's tracker under the same id
   * is never the one stopped.
   */
  const releaseStaleHolder = useCallback(
    (id: string, stale: HTMLElement | SVGElement): void => {
      if (!bridge?.registry) return;
      if (bridge.registry.getElement(id)?.element !== stale) return;
      stopTrackerOf(bboxUntrackersRef.current, id, stale);
      bridge.registry.unregisterElement(id, undefined, stale);
      if (registeredElementsRef.current.get(stale) === id) {
        registeredElementsRef.current.delete(stale);
        reportedRegisteredRef.current.delete(stale);
        onUnregister?.(id);
        refreshIfFiled(id);
      }
      if (registeredContentElementsRef.current.get(stale) === id) {
        registeredContentElementsRef.current.delete(stale);
      }
      if (registeredMediaElementsRef.current.get(stale) === id) {
        registeredMediaElementsRef.current.delete(stale);
      }
    },
    [bridge, onUnregister, refreshIfFiled]
  );

  /**
   * Release a row this hook holds for `element` under `id`, because a fresh
   * scan would no longer register it there (the route-change reset's
   * re-validation). The bbox tracker this hook started for the node stops
   * whoever holds the row, since the caller forgets the node either way. Only
   * a scanner registration of THIS node (`origin: 'auto'`) is unregistered:
   * `registerElement`'s existing-stamp branch records a `useUIElement` row in
   * this hook's map without owning it, and that row is its component's to
   * remove. For any other holder the caller only forgets the mapping. Same
   * order as `releaseStaleHolder`: the bbox tracker first, then the
   * ownership-guarded unregister (which emits `element:unregistered`), then
   * `onUnregister` for the interactive rows it reports.
   *
   * `skipRemountCache`: a released node is not remounting. Most stay mounted
   * and are filed again by the rescan under the id they derive NOW (a heading
   * re-texted in place, a renamed semantic id), and under
   * `preserveIdAcrossRemount` a recorded fingerprint would hand the stale id
   * straight back — as `offerAwaitedIds` avoids for an id move. A node that
   * left the page is not remembered either, exactly as when `clear()` dropped
   * it.
   */
  const releaseOwnRow = useCallback(
    (id: string, element: HTMLElement | SVGElement, interactive: boolean): void => {
      const registry = bridge?.registry;
      if (!registry) return;
      stopTrackerOf(bboxUntrackersRef.current, id, element);
      if (!ownsRow(registry, id, element)) return;
      registry.unregisterElement(id, undefined, element, { skipRemountCache: true });
      if (interactive) {
        reportedRegisteredRef.current.delete(element);
        onUnregister?.(id);
      }
    },
    [bridge, onUnregister]
  );

  /**
   * Release `id` when its holder is a scanner registration (`origin: 'auto'`)
   * of another node that either has left the DOM, or is hidden offscreen by
   * React (`isOffscreenHidden`: a route kept mounted by `<Activity>` /
   * `cacheComponents`) while `element` is connected and not so hidden. A hidden
   * holder with no rendered rival keeps its id (a cached route nobody else
   * claims reads `visible: false`), and a holder hidden any other way (the
   * `hidden` attribute, a closed `<details>`, a CSS class) is never displaced.
   * A displaced hidden holder waits for the id it lost, so it is offered it
   * again when the rival leaves or is hidden in turn.
   *
   * A `useUIElement` registration is its component's to remove — it carries a
   * developer-set label and actions that a scan cannot rebuild — so it is never
   * released here. (React runs its layout-effect cleanup when Activity hides
   * it, which unregisters it anyway.)
   *
   * `allowHidden: false` keeps the hidden arm shut: a caller that has not yet
   * established `element` will take the id must not strip a hidden holder's
   * row for nothing. The cleanup is this hook's own: a holder another
   * `useAutoRegister` registered keeps that hook's mapping and bbox untracker
   * (the same limit as for a disconnected holder).
   */
  const releaseIfDisplaced = useCallback(
    (id: string, element: HTMLElement | SVGElement, allowHidden = true): void => {
      const holder = bridge?.registry?.getElement(id);
      if (!holder || holder.element === element || holder.origin !== 'auto') return;
      const holderEl = holder.element;
      if (!holderEl?.isConnected) {
        releaseStaleHolder(id, holderEl);
        return;
      }
      // The ancestor walks run only on a contested id, after the cheap terms.
      if (
        !allowHidden ||
        !element.isConnected ||
        !isOffscreenHidden(holderEl) ||
        isOffscreenHidden(element)
      ) {
        return;
      }
      const kind =
        registeredContentElementsRef.current.get(holderEl) === id ? 'content' : 'interactive';
      releaseStaleHolder(id, holderEl);
      awaitId(id, holderEl, kind);
    },
    [bridge, releaseStaleHolder, awaitId]
  );

  /** Whether `element` reads as the node whose fingerprint was `holderHash`. */
  const sameNodeAs = useCallback(
    (element: HTMLElement | SVGElement, holderHash: string): boolean =>
      computeElementFingerprint(element).hash === holderHash,
    []
  );

  /**
   * Whether a fresh scan would register `element` as an interactive row now,
   * leaving aside whether this hook already holds it: connected, visible (or
   * persistent), not excluded, and matching the interactive selectors. The
   * route-change reset asks this of the rows it already holds; every other
   * caller asks {@link shouldRegister}.
   */
  const passesRegistrationGate = useCallback(
    (element: HTMLElement | SVGElement): boolean => {
      // A queued element that left the DOM before the debounce flushed is
      // never registered. The visibility gate below used to reject it, but a
      // persistent element skips that gate, so a detached persistent node
      // (a control unmounted and remounted inside one debounce window) took
      // its test id and the live replacement was registered as `<id>-1`.
      if (!element.isConnected) {
        return false;
      }

      // Check exclude selectors. These refusals read no style or layout, so they
      // run before the visibility gate at the end, which does: an excluded
      // subtree that re-renders on every frame must not cost a layout read.
      for (const selector of excludeSelectors) {
        if (element.matches(selector)) {
          return false;
        }
      }

      // §4.5: `data-bridge-invisible="true"` (on the element itself or any
      // ancestor) hard-excludes the subtree from the registry. The bridge
      // cannot see or drive these elements — used for the "AI in control"
      // banner so the bridge can't dismiss its own indicator.
      if (isBridgeInvisible(element)) {
        return false;
      }

      // Check if matches the interactive selectors or an interactive role
      if (
        !matchesNonRoleOrRole(
          element,
          autoRegisterNonRoleSelector(includeSelectors),
          AUTO_REGISTER_ROLES
        )
      ) {
        return false;
      }

      // Persist-while-mounted opt-in: either the hook-wide option or a
      // per-element `data-ui-bridge-persist="true"` attribute bypasses the
      // visibility gate. The element is still subject to exclude selectors
      // and the interactive-selector match above — only the "looks
      // invisible right now" heuristic is relaxed. Used for sidebar nav
      // items hidden behind a collapse animation (opacity:0 / max-height:0)
      // that must stay discoverable for UI Bridge clients regardless of
      // the group's expanded/collapsed visual state.
      const isPersistent =
        persistWhileMounted || element.getAttribute(UI_BRIDGE_PERSIST_ATTR) === 'true';

      // Check visibility
      return includeHidden || isPersistent || isElementVisible(element);
    },
    [includeHidden, includeSelectors, excludeSelectors, persistWhileMounted]
  );

  /**
   * Check if element should be registered
   */
  const shouldRegister = useCallback(
    (element: HTMLElement | SVGElement): boolean =>
      // Already registered: the cheapest check first. Every check in the gate
      // only ever answers `false` except the final visibility read, so the
      // order is free and only changes the cost. It matters on a forced
      // hover's discovery rescan, which walks every interactive element on the
      // page and would otherwise pay a style read and a layout read for each
      // registered one.
      !registeredElementsRef.current.has(element) && passesRegistrationGate(element),
    [passesRegistrationGate]
  );

  /**
   * The first half of the route-change / auth-complete reset: re-validate the
   * rows this hook holds, in place of clearing the registry. A row is kept
   * only while its node is connected, inside `rootElement` (the rescan only
   * queries under it), still holds the row, and would be registered by a
   * fresh scan now — the kind's own gate without its "already registered"
   * term:
   *
   * - interactive: {@link passesRegistrationGate}.
   * - semantic content (`data-ui-bridge-content`): registrable unless
   *   `data-bridge-invisible`.
   * - discovered content: `shouldRegisterContent`.
   * - media: `shouldRegisterMedia`, and for a background-image row the
   *   background option and a painted `url()`.
   *
   * A content or media row must also still be filed under the id a fresh scan
   * would give it: a semantic row under the attribute's current value, any
   * other under its derived id, or under the numbered id
   * {@link isFirstFreeNumberedId} says that scan would reach. Interactive rows
   * have no such check: under the default `writeStableAttribute` the stamp IS
   * the id; with `writeStableAttribute: false` a kept row keeps the id it was
   * derived under, where a full re-registration would derive it again.
   *
   * Every other row is forgotten, and released through `releaseOwnRow` when
   * this hook owns it. Each row this hook owns and keeps is re-tagged with the
   * current route, as a re-registration would tag it. Rows other registrars
   * own (a `useUIElement`, the injected seeder, a second hook), components,
   * states, transitions, workflows and every subscription are untouched.
   */
  const revalidateOwnRows = useCallback(
    (rootElement: HTMLElement | SVGElement): void => {
      const registry = bridge?.registry;
      if (!registry) return;

      /** Drop each row `keep` refuses; returns whether any was dropped. */
      const sweep = (
        ref: typeof registeredElementsRef,
        keep: (element: HTMLElement | SVGElement, id: string) => boolean,
        interactive: boolean
      ): boolean => {
        const kept = new Map<HTMLElement | SVGElement, string>();
        ref.current.forEach((id, element) => {
          if (keep(element, id)) {
            kept.set(element, id);
          } else {
            releaseOwnRow(id, element, interactive);
            // An interactive row is a pair the relationship and drag-drop
            // scans read, whether released here or only forgotten (a row this
            // hook does not own, which no registry event reports).
            if (interactive) refreshIfFiled(id);
          }
        });
        const dropped = kept.size !== ref.current.size;
        ref.current = kept;
        return dropped;
      };
      const stillHolds = (element: HTMLElement | SVGElement, id: string): boolean =>
        element.isConnected &&
        rootElement.contains(element) &&
        holdsOwnDomRow(registry, id, element);
      const isSemantic = (element: HTMLElement | SVGElement) =>
        element.matches(SEMANTIC_CONTENT_SELECTOR);

      // 1. Rows a fresh scan would not register at all. Every verdict is read
      // in ONE visibility pass, and the releases run after it ends: a release
      // emits `element:unregistered` to subscriber code, which must not run
      // inside the pass (its memo would outlive a DOM change that code makes).
      const refusedBy = (
        ref: typeof registeredElementsRef,
        keep: (element: HTMLElement | SVGElement, id: string) => boolean
      ): Set<HTMLElement | SVGElement> => {
        const refused = new Set<HTMLElement | SVGElement>();
        ref.current.forEach((id, element) => {
          if (!keep(element, id)) refused.add(element);
        });
        return refused;
      };
      const [interactiveRefused, contentRefused, mediaRefused] = watchedPass(
        blockerWatchRef.current,
        () => [
          refusedBy(
            registeredElementsRef,
            (element, id) => stillHolds(element, id) && passesRegistrationGate(element)
          ),
          refusedBy(
            registeredContentElementsRef,
            (element, id) =>
              stillHolds(element, id) &&
              ((isSemantic(element) && !isBridgeInvisible(element)) ||
                (contentEnabled && shouldRegisterContent(element, contentDiscovery)))
          ),
          refusedBy(
            registeredMediaElementsRef,
            (element, id) =>
              stillHolds(element, id) &&
              mediaEnabled &&
              shouldRegisterMedia(element, mediaDiscovery, () => false) &&
              (isMediaCandidate(element) ||
                (mediaDiscovery?.includeBackgroundImages === true && hasBackgroundImage(element)))
          ),
        ]
      );
      sweep(registeredElementsRef, (element) => !interactiveRefused.has(element), true);
      sweep(registeredContentElementsRef, (element) => !contentRefused.has(element), false);
      sweep(registeredMediaElementsRef, (element) => !mediaRefused.has(element), false);

      // 2. Rows filed under an id a fresh scan would not give them. Run after
      // step 1 so the holders that left are already gone, and to a fixed
      // point: releasing one numbered row can free a lower id another row's
      // number depended on.
      const contentIdIsFresh = (element: HTMLElement | SVGElement, id: string): boolean => {
        if (isSemantic(element)) {
          return element.getAttribute(UI_BRIDGE_CONTENT_ATTR)?.trim() === id;
        }
        const base = generateContentId(element);
        if (id === base) return true;
        // An authored `data-content-id` is never numbered.
        if (element.getAttribute('data-content-id')) return false;
        // `registerContentInRegistry` takes over a scanner row of a node that
        // left the DOM, so only another live (or developer-owned) holder counts.
        // A geometry-backed holder whose host is this node counts as another
        // holder (`registerContentInRegistry` numbers past it too).
        return isFirstFreeNumberedId(id, base, (candidate) => {
          const holder = registry.getElement(candidate);
          return (
            holder !== undefined &&
            !holdsOwnDomRow(registry, candidate, element) &&
            !(holder.origin === 'auto' && !holder.element?.isConnected)
          );
        });
      };
      const mediaIdIsFresh = (element: HTMLElement | SVGElement, id: string): boolean => {
        const base = isMediaCandidate(element)
          ? generateMediaId(element)
          : generateBackgroundImageId(element);
        if (id === base) return true;
        // `registerMediaInRegistry` counts any other holder as taken.
        // A geometry-backed holder whose host is this canvas holds its id
        // (`registerMediaInRegistry` counts it as taken too).
        return isFirstFreeNumberedId(id, base, (candidate) => {
          const holder = registry.getElement(candidate);
          return holder !== undefined && !holdsOwnDomRow(registry, candidate, element);
        });
      };
      let dropped = true;
      while (dropped) {
        const contentDropped = sweep(registeredContentElementsRef, contentIdIsFresh, false);
        const mediaDropped = sweep(registeredMediaElementsRef, mediaIdIsFresh, false);
        dropped = contentDropped || mediaDropped;
      }

      // 3. Every kept row this hook owns is tagged with the route it now
      // stands on, as the re-registration a full reset did would tag it.
      for (const ref of [
        registeredElementsRef,
        registeredContentElementsRef,
        registeredMediaElementsRef,
      ]) {
        ref.current.forEach((id, element) => {
          if (registry.getElement(id)?.origin === 'auto') {
            registry.retagElementRoute(id, element);
          }
        });
      }
    },
    [
      bridge,
      releaseOwnRow,
      refreshIfFiled,
      passesRegistrationGate,
      contentEnabled,
      contentDiscovery,
      mediaEnabled,
      mediaDiscovery,
    ]
  );

  /**
   * Register `element` under `id` in the registry and in this hook's maps,
   * start its bbox tracking, and report it. `writeStamp`: write the registered
   * id to the element's `data-ui-bridge-id`. Returns the id the registry
   * registered it under (`preserveIdAcrossRemount` can substitute one).
   */
  const commitInteractiveRegistration = useCallback(
    (element: HTMLElement | SVGElement, id: string, writeStamp: boolean): string | null => {
      if (!bridge?.registry) return null;
      // The one inferrer and verb table (`core/element-kind`): a `<details>`
      // is a `disclosure`, which toggles, like every other path reports it.
      // `actions` is left to the registry, which re-infers it on every read.
      const type = inferElementType(element);
      const label = getAccessibleLabel(element);

      const registered = bridge.registry.registerElement(id, element, {
        type,
        label,
        // `label` is scraped from the DOM once, here. This callback never runs
        // again for `element` (the `registeredElementsRef` guard at the top of
        // `registerElement`), so without a re-derivation closure an `aria-label`
        // that changes later leaves the registry serving the FIRST value
        // forever. Same algorithm, so a refresh can only remove staleness.
        labelSource: () => getAccessibleLabel(element),
        origin: 'auto',
      });

      const finalId = registered.id;
      if (writeStamp) {
        element.setAttribute('data-ui-bridge-id', finalId);
      }
      registeredElementsRef.current.set(element, finalId);
      registeredInFlushRef.current.set(element, flushGenRef.current);

      // Start lazy bbox tracking. The scanner may tag hundreds of elements
      // on a typical page (every row of a long table, every item in a
      // sidebar); eager ResizeObserver-per-element tracking does not scale
      // there. Lazy mode keeps active ResizeObservers bounded by the
      // visible element count via a shared IntersectionObserver.
      const untrack = trackElementBbox(bridge.registry, finalId, element, { lazy: true });
      bboxUntrackersRef.current.set(finalId, { element, untrack });

      if (logLevel) {
        bridge.registry.setElementLogLevel(finalId, logLevel);
      }

      reportedRegisteredRef.current.add(element);
      onRegister?.(finalId, element);
      return finalId;
    },
    [bridge, onRegister, logLevel]
  );

  /**
   * Register a single element with the bridge registry.
   * Elements are identified through the internal registry, not DOM attributes.
   */
  const registerElement = useCallback(
    (element: HTMLElement | SVGElement): void => {
      if (!bridge?.registry || registeredElementsRef.current.has(element)) {
        return;
      }

      // Item 2 — `<details>` gets a stable `details-<summary-slug>` id (its
      // `toggle` comes from the verb table, as a `disclosure`).
      // `data-ui-bridge-test-id` still wins (Item 10).
      const isDetails = element.tagName.toLowerCase() === 'details';

      // If the element already carries a `data-ui-bridge-id` — e.g. a
      // `useUIElement` hook stamped it via bbox-tracker, or a prior
      // auto-instrumentation pass already registered it — prefer that id
      // verbatim so hook-driven and scanner-driven paths stay coherent.
      // This prevents the scanner from clobbering a developer-assigned id
      // and keeps runner bbox tracking pointed at the right registry key.
      const existingStamp = element.getAttribute('data-ui-bridge-id');
      // `data-ui-bridge-test-id` is the Item-10 alias — consulted first
      // inside `generateIdForElement`. For <details> we also run the
      // details-specific derivation so the generated id is `details-<slug>`
      // rather than a generic `button`/`generic`-prefixed slug.
      let id: string;
      if (existingStamp) {
        id = existingStamp;
      } else {
        const stableTestId = element.getAttribute(UI_BRIDGE_TEST_ID_ATTR)?.trim();
        if (stableTestId) {
          id = stableTestId;
        } else if (isDetails) {
          id = generateDetailsId(element);
        } else {
          id = generateIdForElement(element, idStrategy, customGenerateId);
        }
      }

      // A stamp this hook wrote as a NUMBERED id (the base id was held when
      // the node first registered), on a node this hook forgot (it was removed
      // and re-inserted). The base id may be free again by now: take it back,
      // as `offerAwaitedIds` would have.
      let writeStamp = writeStableAttribute !== false && !existingStamp;
      const numbered = numberedRef.current.get(element);
      if (existingStamp && numbered && numbered.numbered === existingStamp) {
        // Only the departed holder re-rendered takes the base id back, so only
        // it may displace a hidden holder for it.
        const sameNode = sameNodeAs(element, numbered.holderHash);
        releaseIfDisplaced(numbered.base, element, sameNode);
        const baseHolder = bridge.registry.getElement(numbered.base);
        if (!baseHolder) {
          numberedRef.current.delete(element);
          if (sameNode) {
            id = numbered.base;
            writeStamp = writeStableAttribute !== false;
          }
        } else if (!holdsOwnDomRow(bridge.registry, numbered.base, element)) {
          // Held by another node, or by a geometry-backed entity drawn in this
          // one (its `element` is this node, but the row is the entity's).
          awaitId(numbered.base, element, 'interactive');
        }
      }

      // An id held by a scanner-registered node that has left the DOM, or that
      // React hid offscreen while this node is rendered, is free (ui-bridge#372):
      // the incoming page's node must not be refused or numbered because of the
      // outgoing page's.
      releaseIfDisplaced(id, element);

      // Check if ID already exists in registry — disambiguate with sibling index
      // (skip this when the id came from an existing stamp; collisions there
      // likely mean the element is already registered under that id).
      let awaitedBase: { base: string; holderHash: string } | null = null;
      if (!existingStamp) {
        const existing = bridge.registry.getElement(id);
        if (existing) {
          // Find a unique suffix by counting collisions
          const baseId = id;
          let suffix = 1;
          while (bridge.registry.getElement(`${id}-${suffix}`)) {
            suffix++;
          }
          id = `${id}-${suffix}`;
          // The base id is held by another CONNECTED node. If that node leaves
          // and this one is the same node re-rendered, it moves to the base id.
          // A direct sibling registered in this same flush is a duplicate
          // rendered beside it, not a page swap, and keeps its number.
          //
          // A geometry-backed holder (an entity drawn in a canvas) is another
          // holder, never this node re-rendered, even when its `element` is this
          // node: this node keeps its number and does not wait for the id.
          if (!isGeometryElement(existing)) {
            const renderedTogether =
              existing.element?.parentElement === element.parentElement &&
              registeredInFlushRef.current.get(existing.element) === flushGenRef.current;
            if (existing.element && existing.element !== element && !renderedTogether) {
              awaitedBase = {
                base: baseId,
                holderHash: computeElementFingerprint(existing.element).hash,
              };
            }
          }
        }
      } else if (id === existingStamp) {
        if (holdsOwnDomRow(bridge.registry, id, element)) {
          // The element is already registered under its stamped id — nothing
          // for the scanner to do. Record the mapping so future mutations
          // don't re-scan it and return early.
          registeredElementsRef.current.set(element, id);
          return;
        }
        if (bridge.registry.getElement(id)) {
          // Another connected node holds the id this element is stamped with,
          // or a geometry-backed entity drawn in this element does (its
          // `element` is this node, but the row is the entity's).
          // Not registered: it takes the id when that holder leaves.
          awaitId(id, element, 'interactive');
          return;
        }
      }

      const finalId = commitInteractiveRegistration(element, id, writeStamp);
      if (awaitedBase && finalId !== null) {
        numberedRef.current.set(element, { ...awaitedBase, numbered: finalId });
        awaitId(awaitedBase.base, element, 'interactive');
      }
    },
    [
      bridge,
      idStrategy,
      customGenerateId,
      writeStableAttribute,
      releaseIfDisplaced,
      sameNodeAs,
      awaitId,
      commitInteractiveRegistration,
    ]
  );
  /**
   * Forget a removed element, stop its bbox tracker, and unregister its row,
   * if this hook owns it ({@link ownsRow}). A `useUIElement` row is only
   * forgotten: a node moved within one task (a portal move, a reparent)
   * reaches the removal handler while connected again, and its component,
   * which ignores `ref(null)`, would never re-register it. Unlike
   * `releaseOwnRow` the remount cache is kept: the node has left the page,
   * which is what `preserveIdAcrossRemount` records.
   */
  const unregisterElement = useCallback(
    (element: HTMLElement | SVGElement): void => {
      const id = registeredElementsRef.current.get(element);
      if (!id || !bridge?.registry) return;
      registeredElementsRef.current.delete(element);
      stopTrackerOf(bboxUntrackersRef.current, id, element);
      // Ownership guard: derived ids are not instance-unique, so another node
      // may have taken this id since we registered, and a hook row is not ours.
      if (ownsRow(bridge.registry, id, element)) {
        bridge.registry.unregisterElement(id, undefined, element);
      }
      // `onUnregister` pairs with the `onRegister` this hook reported, whoever
      // removed the row, unless the id is still registered (another node took
      // it, or a `useUIElement` took this node's row): that id is live.
      const idIsLive = bridge.registry.getElement(id) !== undefined;
      if (reportedRegisteredRef.current.delete(element) && !idIsLive) onUnregister?.(id);
      // The node's pair leaves the scans, also when its row was only forgotten.
      refreshIfFiled(id);
    },
    [bridge, onUnregister, refreshIfFiled]
  );

  /**
   * Whether a discovered element still needs a content row. It asks about the
   * ELEMENT, not its id: another element deriving the same id takes a number on
   * registration, so a second "Featured" heading mounted later still gets a row.
   */
  const contentAwaitsRegistration = useCallback(
    (element: HTMLElement | SVGElement): boolean =>
      !registeredContentElementsRef.current.has(element) &&
      shouldRegisterContent(element, contentDiscovery),
    [contentDiscovery]
  );

  /**
   * Register a single content element
   */
  const registerContentElement = useCallback(
    (element: HTMLElement | SVGElement): void => {
      if (!bridge?.registry || registeredContentElementsRef.current.has(element)) {
        return;
      }

      const maxElements = contentDiscovery?.maxContentElements ?? 500;
      if (registeredContentElementsRef.current.size >= maxElements) {
        // Every caller asked `contentAwaitsRegistration` first, so this element is
        // registrable text the page shows and the snapshot will not hold.
        droppedContentElementsRef.current.add(element);
        return;
      }

      // null: no new row (see registerContentInRegistry). A holder React hid
      // offscreen that loses its id here is forgotten, with any bbox tracker
      // this hook started for it (a semantic content row), so the rescan that
      // finds it again on reveal registers it again.
      const id = registerContentInRegistry(bridge.registry, element, (displaced) => {
        const displacedId = registeredContentElementsRef.current.get(displaced);
        if (displacedId !== undefined) {
          stopTrackerOf(bboxUntrackersRef.current, displacedId, displaced);
        }
        registeredContentElementsRef.current.delete(displaced);
      });
      if (id === null) return;

      registeredContentElementsRef.current.set(element, id);
      droppedContentElementsRef.current.delete(element);
    },
    [bridge, contentDiscovery?.maxContentElements]
  );

  /**
   * Report this hook's refused content elements to the registry, as its whole
   * current set (the registry replaces this hook's previous report). Elements
   * that left the page are pruned first. With `recheck` — the debounced content
   * pass — each is also asked whether it is still registrable, so one whose text
   * was cleared in place stays counted until that pass; the synchronous report
   * after a removal skips that per-element cost. Rows another source holds are
   * subtracted by the registry when it is read.
   */
  const reportContentDropped = useCallback(
    (recheck: boolean): void => {
      if (!bridge?.registry) return;
      const dropped = droppedContentElementsRef.current;
      // The recheck's verdicts are read in ONE visibility pass; the report to
      // the registry runs after it ends.
      watchedPass(blockerWatchRef.current, () =>
        dropped.forEach((element) => {
          if (!element.isConnected || (recheck && !contentAwaitsRegistration(element))) {
            dropped.delete(element);
          }
        })
      );
      bridge.registry.reportContentDropped(dropSourceRef.current as string, dropped);
    },
    [bridge, contentAwaitsRegistration]
  );

  /**
   * Unregister a single content element
   */
  const unregisterContentElement = useCallback(
    (element: HTMLElement | SVGElement): void => {
      const id = registeredContentElementsRef.current.get(element);
      if (!id || !bridge?.registry) return;
      registeredContentElementsRef.current.delete(element);
      // A semantic content row tracks its bbox under its id. The tracker this
      // hook started for the node stops whoever holds the row now.
      stopTrackerOf(bboxUntrackersRef.current, id, element);
      // Only a row this hook owns ({@link ownsRow}); another owner keeps its
      // row (and any tracker it started).
      if (!ownsRow(bridge.registry, id, element)) return;
      bridge.registry.unregisterElement(id, undefined, element);
    },
    [bridge]
  );

  /**
   * Register a `data-ui-bridge-content` semantic content element (Item 1).
   *
   * These are non-interactive cards/badges/pills a tester would assert text
   * on but that carry no `useUIElement` wrapper. The attribute's value is
   * used as the element's snapshot id verbatim — authors pick the semantic
   * id (e.g. `"registered-app:qontinui-supervisor-dashboard"`), and the
   * scanner populates `content` (normalized text), `role` (from
   * `data-ui-bridge-role` or the DOM `role` attribute), and bbox tracking.
   *
   * Separate from `registerContentElement` above, which handles the
   * heading/paragraph/table-cell content-discovery path and emits derived
   * ids with `content-` / `heading-` prefixes.
   */
  const registerSemanticContentElement = useCallback(
    (element: HTMLElement | SVGElement): void => {
      if (!bridge?.registry || registeredContentElementsRef.current.has(element)) {
        return;
      }

      // The author opt-in does not override `data-bridge-invisible`.
      if (isBridgeInvisible(element)) return;

      const rawId = element.getAttribute(UI_BRIDGE_CONTENT_ATTR);
      if (!rawId) return; // scanner checked this already, defense in depth
      const id = rawId.trim();
      if (!id) return;

      // Authors chose the id. A holder that has left the DOM, or that React hid
      // offscreen while this node is rendered, is replaced (ui-bridge#372: the
      // outgoing or cached page's header must not keep the id from the incoming
      // page's header). Any other holder keeps it (e.g. an identical card rendered twice in
      // the same tree): the duplicate is not numbered, which would confuse
      // assertions, but it waits and takes the id if the holder leaves.
      releaseIfDisplaced(id, element);
      const existing = bridge.registry.getElement(id);
      if (existing) {
        // A geometry-backed holder whose host is this node is another holder:
        // the node waits for the id like any duplicate.
        if (!holdsOwnDomRow(bridge.registry, id, element)) {
          awaitId(id, element, 'content');
        }
        return;
      }

      // Single definition of the semantic-card content scrape so the initial
      // read and the `refreshScrapedText()` re-derivation cannot drift.
      //
      // §4.6 F7 — SOURCE gate: inside a `data-bridge-redact` boundary do not
      // scrape `innerText`/`textContent` into `content`/`label` at all
      // (defense-in-depth beside the emission scrub). The closure re-tests the
      // boundary on every read, so a subtree that BECOMES redacted stops being
      // scraped rather than keeping the pre-boundary text.
      //
      // Normalized text: collapse runs of whitespace (including newlines
      // introduced by JSX formatting) so assertions don't need to know
      // exactly how the template wrapped its spans.
      const deriveSemanticContent = (el: HTMLElement | SVGElement): string => {
        // computeVisibleText reads a card that WRAPS a boundary with the
        // boundary replaced by the sentinel (§4.6 ancestor reads).
        const raw = isContentRedacted(el) ? '' : (computeVisibleText(el) ?? '');
        return raw.replace(/\s+/g, ' ');
      };
      const content = deriveSemanticContent(element);

      // Role hint — `data-ui-bridge-role` wins, DOM `role` is the fallback.
      // Echo: the attribute as the author wrote it (raw), not a decision.
      const roleAttr =
        element.getAttribute(UI_BRIDGE_ROLE_ATTR) || element.getAttribute('role') || undefined;

      // Label defaults to the first 50 chars of the normalized text so the
      // snapshot has something human-readable in the `label` slot for tools
      // that don't render `content` yet.
      const deriveSemanticLabel = (el: HTMLElement | SVGElement): string | undefined => {
        if (isContentRedacted(el)) return undefined;
        const text = (computeVisibleText(el) ?? '').replace(/\s+/g, ' ');
        return text ? truncateCodePoints(text, 50) : undefined;
      };
      const label = content ? truncateCodePoints(content, 50) : undefined;
      const registered = bridge.registry.registerElement(id, element, {
        // `generic` is the closest ElementType we have for a semantic card.
        // The category='content' flag is the load-bearing signal — callers
        // filter on it (or on `kind: 'content'` in the snapshot).
        type: 'generic',
        actions: [],
        label,
        // This function returns early both on `registeredContentElementsRef`
        // and on an already-taken id, so the scrape above never repeats for
        // this node — see `registerElement`'s `labelSource`.
        labelSource: () => deriveSemanticLabel(element),
        contentSource: () => deriveSemanticContent(element),
        category: 'content',
        content,
        role: roleAttr,
        origin: 'auto',
      });

      // `preserveIdAcrossRemount` can register it under another id.
      const finalId = registered.id;
      registeredContentElementsRef.current.set(element, finalId);

      // Track bbox so the snapshot can expose layout info alongside the
      // text — same as interactive elements. Lazy tracking since a page
      // may host dozens of semantic cards.
      const untrack = trackElementBbox(bridge.registry, finalId, element, { lazy: true });
      bboxUntrackersRef.current.set(finalId, { element, untrack });
    },
    [bridge, releaseIfDisplaced, awaitId]
  );

  /**
   * Register a single media element (standard or background-image)
   */
  const registerMediaElement = useCallback(
    (element: HTMLElement | SVGElement): void => {
      if (!bridge?.registry || registeredMediaElementsRef.current.has(element)) {
        return;
      }

      const maxElements = mediaDiscovery?.maxMediaElements ?? 200;
      if (registeredMediaElementsRef.current.size >= maxElements) {
        return;
      }

      // The ONE media registration (shared with the injected runtime's
      // seeder): a unique id — every image registers, even two that derive the
      // same base id — and an observation re-captured on every read.
      const id = registerMediaInRegistry(bridge.registry, element);
      if (id === null) return; // a background capture with no url()

      registeredMediaElementsRef.current.set(element, id);
    },
    [bridge, mediaDiscovery?.maxMediaElements]
  );

  /**
   * Unregister a single media element
   */
  const unregisterMediaElement = useCallback(
    (element: HTMLElement | SVGElement): void => {
      const id = registeredMediaElementsRef.current.get(element);
      if (!id || !bridge?.registry) return;
      registeredMediaElementsRef.current.delete(element);
      if (ownsRow(bridge.registry, id, element)) {
        bridge.registry.unregisterElement(id, undefined, element);
      }
    },
    [bridge]
  );

  /**
   * Whether `element`, waiting for `id`, takes it once it is free — the same
   * tests the hand-over loop in {@link offerAwaitedIds} applies, without its
   * side effects. `admits` is that offer's registration verdict for a stamped
   * node never registered ({@link shouldRegister}, read in the offer's pass).
   */
  const waiterWouldTake = useCallback(
    (
      element: HTMLElement | SVGElement,
      kind: 'content' | 'interactive',
      id: string,
      admits: (element: HTMLElement | SVGElement) => boolean
    ): boolean => {
      if (kind === 'content') {
        // `registerSemanticContentElement` registers only a node not yet
        // registered whose attribute still names this id.
        return (
          !registeredContentElementsRef.current.has(element) &&
          !isBridgeInvisible(element) &&
          element.getAttribute(UI_BRIDGE_CONTENT_ATTR)?.trim() === id
        );
      }
      const numbered = registeredElementsRef.current.get(element);
      const record = numberedRef.current.get(element);
      if (numbered !== undefined && record?.numbered === numbered && record.base === id) {
        return sameNodeAs(element, record.holderHash);
      }
      if (numbered === undefined && element.getAttribute('data-ui-bridge-id') === id) {
        return admits(element);
      }
      return false;
    },
    [sameNodeAs]
  );

  /**
   * Hand each awaited id whose holder has left, or was hidden offscreen, to
   * the first eligible waiter still in the DOM (ui-bridge#372), rendered
   * waiters before offscreen-hidden ones. Runs after this hook unregisters
   * nodes (a removal batch, a scan's prune) and after every mutation batch (a
   * `style` change is how React hides a route), so a holder unregistered by its
   * own owner — a `useUIElement` that unmounted — is caught on the next such
   * pass. Waiters that have left, or that already hold the id, are dropped.
   *
   * An interactive row it commits is a pair this hook's relationship and
   * drag-drop entries do not hold yet, so it queues their refresh
   * ({@link scheduleAutoDetectedRefresh}), whichever path called it.
   */
  const offerAwaitedIds = useCallback((): void => {
    const registry = bridge?.registry;
    if (!registry || awaitingIdRef.current.size === 0) return;
    // The registration verdict of each stamped waiter never registered, read in
    // ONE visibility pass before any id changes hands: a hand-over emits
    // registry events to subscriber code, which must not run inside the pass.
    // Only ids a hand-over can reach this offer are read (free, or held by a
    // node that left or by a scanner row that may be hidden offscreen), so an
    // id a rendered `useUIElement` holds costs no read. A waiter the loop
    // reaches without a verdict (its id freed during the offer, or a displaced
    // holder that joined it) is read unmemoised.
    const verdicts = watchedPass(blockerWatchRef.current, () => {
      const read = new Map<HTMLElement | SVGElement, boolean>();
      awaitingIdRef.current.forEach((waiters, id) => {
        const holder = registry.getElement(id);
        if (holder?.element?.isConnected && holder.origin !== 'auto') return;
        waiters.forEach((kind, element) => {
          if (
            kind === 'interactive' &&
            !read.has(element) &&
            !registeredElementsRef.current.has(element) &&
            element.getAttribute('data-ui-bridge-id') === id
          ) {
            read.set(element, passesRegistrationGate(element));
          }
        });
      });
      return read;
    });
    const admits = (element: HTMLElement | SVGElement): boolean => {
      const verdict = verdicts.get(element);
      return verdict === undefined
        ? shouldRegister(element)
        : verdict && !registeredElementsRef.current.has(element);
    };
    let committed = false;
    for (const [id, waiters] of Array.from(awaitingIdRef.current)) {
      for (const [element, kind] of Array.from(waiters)) {
        const holds =
          kind === 'content'
            ? registeredContentElementsRef.current.get(element) === id
            : registeredElementsRef.current.get(element) === id;
        if (!element.isConnected || holds) waiters.delete(element);
      }
      if (waiters.size === 0) {
        awaitingIdRef.current.delete(id);
        continue;
      }
      // A holder that left the DOM is replaced for any waiter. One React hid
      // offscreen is replaced only for a rendered waiter that WILL take the id
      // (a numbered duplicate of another node, or a stamped node the scan would
      // refuse, would leave the id held by nobody). The waiters' ancestor walks
      // run only when the holder itself reads hidden, or the id is free.
      let taker: HTMLElement | SVGElement | undefined;
      const holder = registry.getElement(id);
      if (holder) {
        const holderEl = holder.element;
        if (!holderEl?.isConnected) {
          releaseIfDisplaced(id, waiters.keys().next().value as HTMLElement);
        } else if (holder.origin === 'auto' && isOffscreenHidden(holderEl)) {
          for (const [element, kind] of waiters) {
            if (!isOffscreenHidden(element) && waiterWouldTake(element, kind, id, admits)) {
              taker = element;
              break;
            }
          }
          if (taker) releaseIfDisplaced(id, taker);
        }
        if (registry.getElement(id) !== undefined) {
          // The id is still held: by a rendered node, by a hidden node no
          // rendered waiter would take it from, or by a `useUIElement`
          // registration its component has not removed yet (offered again on
          // the next pass).
          continue;
        }
      }
      // The id is free. The waiter it was freed for takes it; otherwise the
      // first eligible waiter, rendered before hidden (a displaced holder joined
      // the waiters just now, hidden). The rest keep waiting.
      const rank = (element: HTMLElement | SVGElement) =>
        element === taker ? 0 : isOffscreenHidden(element) ? 2 : 1;
      const candidates = Array.from(waiters)
        .map((entry) => ({ entry, r: rank(entry[0]) }))
        .sort((a, b) => a.r - b.r)
        .map(({ entry }) => entry);
      for (const [element, kind] of candidates) {
        waiters.delete(element);
        if (kind === 'content') {
          registerSemanticContentElement(element);
          // A waiter that no longer names the id registers elsewhere, or not
          // at all: the next waiter is offered it.
          if (registeredContentElementsRef.current.get(element) !== id) continue;
          break;
        }
        const numbered = registeredElementsRef.current.get(element);
        const record = numberedRef.current.get(element);
        if (numbered !== undefined && record?.numbered === numbered && record.base === id) {
          // A numbered node takes the base id only when it is the departed
          // holder re-rendered; otherwise it is a real duplicate and keeps
          // its number.
          numberedRef.current.delete(element);
          if (!sameNodeAs(element, record.holderHash)) continue;
          // Move it off `<id>-<n>`: its tracker stops before the new one
          // starts. The stamp is rewritten only where this hook wrote it: on
          // the numbered id, with stamping on. The base registration comes
          // FIRST: removing `<id>-<n>` first would, under
          // `preserveIdAcrossRemount`, record this node's fingerprint against
          // `<id>-<n>`, and the registry would hand that id straight back.
          const stamped = element.getAttribute('data-ui-bridge-id') === numbered;
          stopTrackerOf(bboxUntrackersRef.current, numbered, element);
          const moved = commitInteractiveRegistration(
            element,
            id,
            writeStableAttribute !== false && stamped
          );
          committed = true;
          if (moved !== numbered) {
            // The node stays mounted under the base id: the numbered id must
            // not be remembered for its next remount.
            registry.unregisterElement(numbered, undefined, element, { skipRemountCache: true });
            onUnregister?.(numbered);
          }
          break;
        }
        if (numbered === undefined && element.getAttribute('data-ui-bridge-id') === id) {
          // Stamped with `id` and never registered: register it now, if it is
          // still one the scan would register (visible, not excluded).
          if (!admits(element)) continue;
          commitInteractiveRegistration(element, id, false);
          committed = true;
          break;
        }
        // Anything else no longer waits for this id.
      }
      if (waiters.size === 0) awaitingIdRef.current.delete(id);
    }
    if (committed) scheduleAutoDetectedRefresh();
  }, [
    bridge,
    releaseIfDisplaced,
    waiterWouldTake,
    sameNodeAs,
    shouldRegister,
    passesRegistrationGate,
    registerSemanticContentElement,
    commitInteractiveRegistration,
    onUnregister,
    writeStableAttribute,
    scheduleAutoDetectedRefresh,
  ]);

  /**
   * Process pending registrations (debounced)
   */
  const processPendingRegistrations = useCallback(() => {
    flushGenRef.current++;
    const pending = Array.from(pendingRegistrationsRef.current);
    pendingRegistrationsRef.current.clear();
    // Every verdict is read in ONE visibility pass, and the registrations run
    // after it ends: a registration emits registry events to subscriber code,
    // which must not run inside the pass (its memo would outlive a DOM change
    // that code makes). `registerElement` re-checks "already registered".
    const admitted = new Set(
      watchedPass(blockerWatchRef.current, () =>
        pending.filter((element) => shouldRegister(element))
      )
    );
    // Connection is re-checked: an earlier registration's subscriber may have
    // detached it, and a detached node is never registered.
    actOnBatch(pending, pendingRegistrationsRef.current, (element) => {
      if (admitted.has(element) && element.isConnected) registerElement(element);
    });
    // A holder its own component unregistered frees an id no removal batch here saw.
    offerAwaitedIds();
    // This hook's ARIA/HTML relationship and drag-drop entries, from the rows
    // the batch left it.
    refreshAutoDetected();
  }, [shouldRegister, registerElement, offerAwaitedIds, refreshAutoDetected]);

  /**
   * Process pending content registrations (debounced, separate timer).
   *
   * Handles two paths:
   *   - Semantic content (`data-ui-bridge-content`, Item 1): always processed
   *     regardless of `contentDiscovery.enabled` because it's an explicit
   *     author opt-in. These elements get the attribute value as the
   *     snapshot id verbatim.
   *   - Heading/paragraph/table-cell discovery: subject to the
   *     `shouldRegisterContent` gate (text length, visibility, etc.) as
   *     before.
   */
  const processPendingContentRegistrations = useCallback(() => {
    // Snapshot, then clear: a node queued while the registrations below run
    // (a subscriber's synchronous route change rescans) stays queued for the
    // timer its queueing re-armed.
    const pending = Array.from(pendingContentRegistrationsRef.current);
    pendingContentRegistrationsRef.current.clear();
    // The content gate's verdict for every discovered (non-semantic) element
    // not yet registered, read in ONE visibility pass; the registrations run
    // after it ends, so no subscriber code runs inside the pass. An element
    // the loop below reaches without a verdict (its row was released, or its
    // semantic attribute removed, during the loop) is read unmemoised.
    const verdicts = watchedPass(blockerWatchRef.current, () => {
      const read = new Map<HTMLElement | SVGElement, boolean>();
      for (const element of pending) {
        if (
          element.isConnected &&
          !registeredContentElementsRef.current.has(element) &&
          !element.hasAttribute(UI_BRIDGE_CONTENT_ATTR)
        ) {
          read.set(element, shouldRegisterContent(element, contentDiscovery));
        }
      }
      return read;
    });
    actOnBatch(pending, pendingContentRegistrationsRef.current, (element) => {
      // A queued node that left the DOM before the flush is never registered:
      // it would take a semantic id verbatim and leave its live twin out.
      if (!element.isConnected) return;
      if (registeredContentElementsRef.current.has(element)) return;
      // Semantic content takes the fast path — no shouldRegisterContent()
      // gate, because the author explicitly opted in via the attribute.
      if (element.hasAttribute(UI_BRIDGE_CONTENT_ATTR)) {
        registerSemanticContentElement(element);
        return;
      }
      if (verdicts.get(element) ?? contentAwaitsRegistration(element)) {
        registerContentElement(element);
      }
    });
    offerAwaitedIds();
    reportContentDropped(true);
  }, [
    offerAwaitedIds,
    contentAwaitsRegistration,
    contentDiscovery,
    registerContentElement,
    registerSemanticContentElement,
    reportContentDropped,
  ]);

  /**
   * Process pending media registrations (debounced, separate timer)
   */
  const processPendingMediaRegistrations = useCallback(() => {
    // Snapshot, then clear: a node queued while the registrations below run
    // (a subscriber's synchronous route change rescans) stays queued for the
    // timer its queueing re-armed.
    const pending = Array.from(pendingMediaRegistrationsRef.current);
    pendingMediaRegistrationsRef.current.clear();
    // The media gate's verdict for every queued element, read in ONE
    // visibility pass; the registrations run after it ends, so no subscriber
    // code runs inside the pass. "Already registered" is the gate's last term,
    // so it is left to `registerMediaElement`, which re-checks it.
    const admitted = new Set(
      watchedPass(blockerWatchRef.current, () =>
        pending.filter(
          (element) =>
            // As for interactive and content elements: a detached node is never registered.
            element.isConnected && shouldRegisterMedia(element, mediaDiscovery, () => false)
        )
      )
    );
    // Re-checked: an earlier registration's subscriber may have detached it.
    actOnBatch(pending, pendingMediaRegistrationsRef.current, (element) => {
      if (admitted.has(element) && element.isConnected) registerMediaElement(element);
    });
  }, [mediaDiscovery, registerMediaElement]);

  /**
   * Queue element for registration (with debounce)
   */
  const queueRegistration = useCallback(
    (element: HTMLElement | SVGElement): void => {
      pendingRegistrationsRef.current.add(element);

      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
      }

      debounceTimeoutRef.current = setTimeout(processPendingRegistrations, debounceMs);
    },
    [debounceMs, processPendingRegistrations]
  );

  /**
   * Register what the interactive and content queues hold NOW instead of
   * waiting out their debounce: the half of the discovery rescan
   * (`registry.requestDiscoveryRescan`) that makes its registrations visible
   * before it resolves. Registration itself is synchronous, so after this
   * returns the registry holds them. Media is neither scanned by the rescan nor
   * flushed here (its queue keeps its own debounce), so a media element is
   * never registered by a rescan, and never in a forced hover's `revealed`.
   */
  const flushPendingDiscovery = useCallback((): void => {
    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
      debounceTimeoutRef.current = null;
    }
    if (pendingRegistrationsRef.current.size > 0) processPendingRegistrations();
    if (contentDebounceTimeoutRef.current) {
      clearTimeout(contentDebounceTimeoutRef.current);
      contentDebounceTimeoutRef.current = null;
    }
    if (pendingContentRegistrationsRef.current.size > 0) processPendingContentRegistrations();
  }, [processPendingRegistrations, processPendingContentRegistrations]);

  /**
   * Queue content element for registration (separate debounce timer)
   */
  const queueContentRegistration = useCallback(
    (element: HTMLElement | SVGElement): void => {
      pendingContentRegistrationsRef.current.add(element);

      if (contentDebounceTimeoutRef.current) {
        clearTimeout(contentDebounceTimeoutRef.current);
      }

      const contentDebounceMs = contentDiscovery?.contentDebounceMs ?? 250;
      contentDebounceTimeoutRef.current = setTimeout(
        processPendingContentRegistrations,
        contentDebounceMs
      );
    },
    [contentDiscovery?.contentDebounceMs, processPendingContentRegistrations]
  );

  /**
   * Queue media element for registration (separate debounce timer)
   */
  const queueMediaRegistration = useCallback(
    (element: HTMLElement | SVGElement): void => {
      pendingMediaRegistrationsRef.current.add(element);

      if (mediaDebounceTimeoutRef.current) {
        clearTimeout(mediaDebounceTimeoutRef.current);
      }

      const mediaDebounceMs = mediaDiscovery?.mediaDebounceMs ?? 200;
      mediaDebounceTimeoutRef.current = setTimeout(
        processPendingMediaRegistrations,
        mediaDebounceMs
      );
    },
    [mediaDiscovery?.mediaDebounceMs, processPendingMediaRegistrations]
  );

  /**
   * Queue `root` and its media descendants for registration — the ONE media
   * pass both mutation paths (an attribute change, an added subtree) share.
   *
   * Background images take part when `includeBackgroundImages` is on, and only
   * then: they used to register solely on the initial scan (so a background
   * that appeared later was never seen), while a mutated element that happened
   * to carry one registered even with the option OFF. The background walk is
   * bounded — every visited node costs a style read.
   */
  const queueMediaSubtree = useCallback(
    (root: HTMLElement | SVGElement): void => {
      const isMediaRegistered = (el: HTMLElement | SVGElement) =>
        registeredMediaElementsRef.current.has(el);
      const consider = (el: HTMLElement | SVGElement) => {
        if (shouldRegisterMedia(el, mediaDiscovery, isMediaRegistered)) {
          queueMediaRegistration(el);
        }
      };
      const withBackgrounds = mediaDiscovery?.includeBackgroundImages === true;
      if (isMediaCandidate(root) || (withBackgrounds && hasBackgroundImage(root))) {
        consider(root);
      }
      queryMediaCandidates(root).forEach(consider);
      if (withBackgrounds) {
        const room = Math.max(
          0,
          (mediaDiscovery?.maxMediaElements ?? 200) - registeredMediaElementsRef.current.size
        );
        if (room > 0) {
          findBackgroundImageElements(
            root,
            Math.min(room, 50),
            MUTATION_BACKGROUND_SCAN_LIMIT
          ).forEach(consider);
        }
      }
    },
    [mediaDiscovery, queueMediaRegistration]
  );

  /**
   * Scan and register all existing interactive elements.
   *
   * `includeMedia: false` is the discovery rescan's variant: media can never
   * reach a forced hover's `revealed` (it keeps its own debounce), so the
   * rescan skips the media pass, and with it the restarted media debounce and
   * the background-image walk.
   */
  const scanAndRegister = useCallback(
    (
      rootElement: HTMLElement | SVGElement,
      { includeMedia = true }: { includeMedia?: boolean } = {}
    ): void => {
      // Prune any leaked entries from prior effect re-runs where the
      // DOM node has since been removed. This keeps the registry bounded
      // when the outer useEffect re-runs repeatedly because a caller
      // passes inline discovery option objects. Cheap — one pass over
      // whatever's currently registered.
      const pruneDisconnected = (ref: typeof registeredElementsRef, interactive: boolean) => {
        const keep = new Map<HTMLElement | SVGElement, string>();
        ref.current.forEach((id, element) => {
          if (element.isConnected) {
            keep.set(element, id);
            return;
          }
          stopTrackerOf(bboxUntrackersRef.current, id, element);
          // A row this hook does not own ({@link ownsRow}) is only forgotten.
          if (bridge?.registry && ownsRow(bridge.registry, id, element)) {
            bridge.registry.unregisterElement(id, undefined, element);
          }
          // An interactive row's pair leaves the scans either way.
          if (interactive) refreshIfFiled(id);
        });
        ref.current = keep;
      };
      pruneDisconnected(registeredElementsRef, true);
      pruneDisconnected(registeredContentElementsRef, false);
      pruneDisconnected(registeredMediaElementsRef, false);
      // The prune can free ids live nodes are waiting for.
      offerAwaitedIds();

      // Every verdict below is read in ONE visibility pass (a shared
      // ancestor's opacity is read once). It only queues: no registry event,
      // and so no subscriber code, runs inside it. The prune and the offer
      // above, which do emit, run before it. With media read too (or off), it
      // read every candidate under the root, so it may disarm a watcher.
      watchedPass(
        blockerWatchRef.current,
        () => {
          // Scan interactive elements
          const elements = queryAutoRegisterCandidates(rootElement, includeSelectors);

          elements.forEach((element) => {
            if (shouldRegister(element)) {
              queueRegistration(element);
            }
          });

          // Scan content elements
          if (contentEnabled) {
            const contentElements = queryContentCandidates(
              rootElement,
              contentDiscovery?.includeContentSelectors
            );

            contentElements.forEach((element) => {
              if (contentAwaitsRegistration(element)) {
                queueContentRegistration(element);
              }
            });
          }

          // Item 1: semantic plain-content elements (`data-ui-bridge-content`).
          // Always scanned — the attribute is an explicit author opt-in, so it
          // runs independently of the contentDiscovery flag that gates the
          // heading/paragraph auto-discovery pass. The attribute value becomes
          // the snapshot id verbatim inside registerSemanticContentElement.
          const semanticContentElements =
            rootElement.querySelectorAll<HTMLElement>(SEMANTIC_CONTENT_SELECTOR);
          semanticContentElements.forEach((element) => {
            if (!registeredContentElementsRef.current.has(element)) {
              queueContentRegistration(element);
            }
          });

          // Scan media elements
          if (mediaEnabled && includeMedia) {
            const mediaElements = queryMediaCandidates(rootElement);
            const isMediaRegistered = (el: HTMLElement | SVGElement) =>
              registeredMediaElementsRef.current.has(el);

            mediaElements.forEach((element) => {
              if (shouldRegisterMedia(element, mediaDiscovery, isMediaRegistered)) {
                queueMediaRegistration(element);
              }
            });

            // Scan CSS background images when enabled
            if (mediaDiscovery?.includeBackgroundImages) {
              const maxBg = Math.max(
                0,
                (mediaDiscovery.maxMediaElements ?? 200) - registeredMediaElementsRef.current.size
              );
              const bgElements = findBackgroundImageElements(rootElement, Math.min(maxBg, 50));
              for (const el of bgElements) {
                if (!isMediaRegistered(el)) {
                  queueMediaRegistration(el);
                }
              }
            }
          }
        },
        includeMedia || !mediaEnabled
      );

      // Every scan ends with a content pass either measured here or armed, so a
      // pending count (mount, or after a route-change reset) never waits forever.
      // Nothing pending: no pass would run, so measure now. Something pending:
      // re-arm the pass even if this scan queued nothing new, because the scan
      // effect's cleanup clears the content timer on every re-run (inline
      // options), which would otherwise leave the queue with no pass to drain it.
      const stillPending = pendingContentRegistrationsRef.current.values().next();
      if (stillPending.done) {
        reportContentDropped(true);
      } else {
        queueContentRegistration(stillPending.value);
      }
    },
    [
      contentAwaitsRegistration,
      reportContentDropped,
      bridge,
      refreshIfFiled,
      includeSelectors,
      shouldRegister,
      queueRegistration,
      contentEnabled,
      contentDiscovery,
      queueContentRegistration,
      mediaEnabled,
      mediaDiscovery,
      queueMediaRegistration,
      offerAwaitedIds,
    ]
  );

  /**
   * Queue `target` and every candidate under it that a fresh scan would register
   * now (interactive, discovered and semantic content, media). Two paths run it,
   * each inside a visibility pass: the attribute arm of {@link handleMutations}
   * (a class, style or `hidden` change may reveal them), and the end-of-fade
   * rescan (an opacity transition or an animation ended on `target`). It only
   * queues: no registry event is emitted.
   */
  const queueRevealed = useCallback(
    (target: HTMLElement | SVGElement): void => {
      // Rescan the target and its descendants for newly-visible interactive elements
      if (shouldRegister(target)) {
        queueRegistration(target);
      }
      const descendants = queryAutoRegisterCandidates(target, includeSelectors);
      descendants.forEach((descendant) => {
        if (shouldRegister(descendant)) {
          queueRegistration(descendant);
        }
      });

      // Content discovery for newly-visible elements
      if (contentEnabled) {
        if (contentAwaitsRegistration(target)) {
          queueContentRegistration(target);
        }
        const contentDescendants = queryContentCandidates(
          target,
          contentDiscovery?.includeContentSelectors
        );
        contentDescendants.forEach((descendant) => {
          if (contentAwaitsRegistration(descendant)) {
            queueContentRegistration(descendant);
          }
        });
      }

      // Item 1 — semantic content (`data-ui-bridge-content`). Always
      // scanned, independent of the contentDiscovery flag.
      if (target.hasAttribute(UI_BRIDGE_CONTENT_ATTR)) {
        if (!registeredContentElementsRef.current.has(target)) {
          queueContentRegistration(target);
        }
      }
      const semanticDescendants = target.querySelectorAll<HTMLElement>(SEMANTIC_CONTENT_SELECTOR);
      semanticDescendants.forEach((descendant) => {
        if (!registeredContentElementsRef.current.has(descendant)) {
          queueContentRegistration(descendant);
        }
      });

      // Media discovery for newly-visible elements (and a changed `src`,
      // `srcset` or image-slot marker — see the observer's attributeFilter).
      if (mediaEnabled) {
        queueMediaSubtree(target);
      }
    },
    [
      shouldRegister,
      queueRegistration,
      includeSelectors,
      contentEnabled,
      contentAwaitsRegistration,
      queueContentRegistration,
      contentDiscovery,
      mediaEnabled,
      queueMediaSubtree,
    ]
  );

  /**
   * Handle mutations
   */
  const handleMutations = useCallback(
    (mutations: MutationRecord[]): void => {
      // Rows this batch freed under the cap, and whether a refused element left.
      let contentRowsFreed = 0;
      let refusedRemoved = false;
      const dropped = droppedContentElementsRef.current;

      // Removed nodes first, for the whole batch: an unregistration emits
      // `element:unregistered` to subscriber code, which must not run inside
      // the visibility pass below (its memo would outlive a DOM change that
      // code makes). The observer delivers a batch after every change in it, so
      // the arms below read the final DOM either way, and a node removed and
      // re-added within the batch (a move) is still unregistered before the
      // added arm queues it again.
      mutations.forEach((mutation) => {
        mutation.removedNodes.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE) {
            const element = node as HTMLElement;

            // Unregister the element itself (interactive)
            if (registeredElementsRef.current.has(element)) {
              unregisterElement(element);
            }

            // Unregister the element itself (content)
            if (registeredContentElementsRef.current.has(element)) {
              unregisterContentElement(element);
              contentRowsFreed++;
            }
            if (dropped.has(element)) refusedRemoved = true;

            // Unregister the element itself (media)
            if (registeredMediaElementsRef.current.has(element)) {
              unregisterMediaElement(element);
            }

            // Unregister descendants
            const descendants = element.querySelectorAll<HTMLElement>('*');
            descendants.forEach((descendant) => {
              if (registeredElementsRef.current.has(descendant)) {
                unregisterElement(descendant);
              }
              if (registeredContentElementsRef.current.has(descendant)) {
                unregisterContentElement(descendant);
                contentRowsFreed++;
              }
              if (dropped.has(descendant)) refusedRemoved = true;
              if (registeredMediaElementsRef.current.has(descendant)) {
                unregisterMediaElement(descendant);
              }
            });
          }
        });
      });

      // Every verdict the attribute and added arms read is read in ONE
      // visibility pass (a shared ancestor's opacity is read once per batch).
      // Both arms only queue.
      watchedPass(blockerWatchRef.current, () => {
        mutations.forEach((mutation) => {
          // The debug inspector panel's own DOM (its root's `pointer-events`
          // toggle, its re-renders) is not page activity: it never triggers a
          // re-scan or a registration. Its removed nodes are still unregistered
          // above, so the registry never keeps a detached element.
          if (isInspectorPanelRecord(mutation)) return;
          // Handle attribute changes that may reveal hidden elements
          if (mutation.type === 'attributes' && mutation.target.nodeType === Node.ELEMENT_NODE) {
            queueRevealed(mutation.target as HTMLElement);
          }

          // Handle added nodes
          mutation.addedNodes.forEach((node) => {
            if (node.nodeType === Node.ELEMENT_NODE) {
              const element = node as HTMLElement;

              // Check the element itself for interactive registration
              if (shouldRegister(element)) {
                queueRegistration(element);
              }

              // Check descendants for interactive registration
              const descendants = queryAutoRegisterCandidates(element, includeSelectors);
              descendants.forEach((descendant) => {
                if (shouldRegister(descendant)) {
                  queueRegistration(descendant);
                }
              });

              // Deferred re-scan for lazy-loaded subtrees: elements inside
              // React.lazy/Suspense may not be visible during the initial mutation
              // callback because layout hasn't been computed yet. Schedule re-scans
              // after animation frames and a delayed scan to catch Suspense resolutions.
              // Each re-scan is its own visibility pass; it only queues.
              if (descendants.length > 0 || element.childElementCount > 3) {
                const doRescan = () =>
                  watchedPass(blockerWatchRef.current, () => {
                    const retryDescendants = queryAutoRegisterCandidates(element, includeSelectors);
                    retryDescendants.forEach((descendant) => {
                      if (shouldRegister(descendant)) {
                        queueRegistration(descendant);
                      }
                    });
                  });
                // Immediate rAF for fast mounts
                requestAnimationFrame(doRescan);
                // Delayed re-scan for Suspense boundaries that resolve after fallback
                setTimeout(doRescan, 500);
              }

              // Content discovery for added nodes
              if (contentEnabled) {
                // Check the element itself
                if (contentAwaitsRegistration(element)) {
                  queueContentRegistration(element);
                }

                // Check descendants
                const contentDescendants = queryContentCandidates(
                  element,
                  contentDiscovery?.includeContentSelectors
                );
                contentDescendants.forEach((descendant) => {
                  if (contentAwaitsRegistration(descendant)) {
                    queueContentRegistration(descendant);
                  }
                });
              }

              // Item 1 — semantic content registration for added nodes.
              // Always runs, independent of contentDiscovery.enabled.
              if (element.hasAttribute(UI_BRIDGE_CONTENT_ATTR)) {
                if (!registeredContentElementsRef.current.has(element)) {
                  queueContentRegistration(element);
                }
              }
              const semanticContentDescendants =
                element.querySelectorAll<HTMLElement>(SEMANTIC_CONTENT_SELECTOR);
              semanticContentDescendants.forEach((descendant) => {
                if (!registeredContentElementsRef.current.has(descendant)) {
                  queueContentRegistration(descendant);
                }
              });

              // Media discovery for added nodes — the element itself and its
              // subtree, background images included when enabled.
              if (mediaEnabled) {
                queueMediaSubtree(element);
              }
            }
          });
        });
      });

      // A removal can free an id a live node is waiting for (ui-bridge#372).
      offerAwaitedIds();

      // A removal can free room under the content cap, and can take refused
      // elements off the page. Report now (pruning by connection only) so the
      // count does not wait on the debounced pass, and offer as many refused
      // elements as there is room for; that pass registers them and reports again.
      if ((contentRowsFreed > 0 || refusedRemoved) && dropped.size > 0) {
        reportContentDropped(false);
        const maxElements = contentDiscovery?.maxContentElements ?? 500;
        let room = maxElements - registeredContentElementsRef.current.size;
        for (const element of dropped) {
          if (room <= 0) break;
          queueContentRegistration(element);
          room--;
        }
      }
    },
    [
      contentAwaitsRegistration,
      shouldRegister,
      queueRegistration,
      queueRevealed,
      unregisterElement,
      includeSelectors,
      contentEnabled,
      contentDiscovery,
      queueContentRegistration,
      unregisterContentElement,
      reportContentDropped,
      mediaEnabled,
      queueMediaSubtree,
      unregisterMediaElement,
      offerAwaitedIds,
    ]
  );

  /**
   * This hook's content-drop count lives from this effect's setup to its
   * cleanup, and the setup begins it only while the hook is enabled and its
   * bridge has a registry. React shows the hook while no `<Activity>` boundary
   * around it is hidden and no `<Suspense>` fallback stands in for the content
   * that holds it. It runs the setup in a commit that first shows the hook or
   * shows it again after an `<Activity>` boundary hid it, and in one that
   * changes `enabled` or the registry and after which it shows the hook (a new
   * bridge object that keeps the registry is no change). It runs the cleanup
   * of each setup once: when the hook leaves the tree, when an `<Activity>`
   * boundary hides it, or just before the next setup, whichever comes first. A
   * `<Suspense>` fallback runs neither, and while one stands in, React commits
   * nothing in the content it replaced: a mount, an unmount, a hide, a reveal
   * or a change there takes effect, if still in place, in the commit that
   * shows that content again. When the boundary itself leaves the tree, the
   * hook leaves with it at once.
   *
   * In development React runs the cleanup and the setup at other times as
   * well, and not always both. A `<StrictMode>`, or a root created in strict
   * mode as the `unstable_strictMode` option of `createRoot` or `hydrateRoot`
   * makes one, can add an extra cleanup and setup, but only for a hook inside
   * it and only in a commit that mounts the component that calls the hook or
   * an ancestor of it, moves one in a keyed reorder, or makes an `<Activity>`
   * boundary around the hook show its content after hiding it or a
   * `<Suspense>` boundary around it show its content in place of a fallback.
   * Not every such commit adds one, and hydrating the component that calls the
   * hook adds none. When a `<Suspense>` fallback still stands in for the hook
   * after a commit that adds one, the extra cleanup comes alone, and the setup
   * waits until React shows the hook. Fast Refresh can run the cleanup and the
   * setup when it replaces the component that calls the hook: an edit that
   * changes the hooks the component calls remounts the component, and an edit
   * that keeps it mounted can run them too, or run only the auto-detected
   * effect's, as that effect's doc states.
   *
   * The count begins pending — UNKNOWN until the first content pass measures —
   * and the cleanup withdraws it, so a hook that is gone, disabled or hidden by
   * an `<Activity>` boundary does not keep claiming text was dropped. Its own
   * effect, not the scan effect's cleanup: that one re-runs on every
   * inline-option change. Declared first so it begins before the scan.
   */
  const contentDropRegistry = bridge?.registry;
  useEffect(() => {
    if (!enabled || !contentDropRegistry) return;
    const source = dropSourceRef.current as string;
    const dropped = droppedContentElementsRef;
    contentDropRegistry.beginContentCount(source);
    return () => {
      contentDropRegistry.endContentCount(source);
      dropped.current = new Set();
    };
  }, [enabled, contentDropRegistry]);

  /**
   * This hook's relationship and drag-drop entries live from this effect's
   * setup to its cleanup, as its content-drop count does through its own
   * effect, and for the same reason in their own effect, not the scan effect's
   * cleanup. React runs this effect's setup and cleanup whenever it runs that
   * effect's, as that effect's doc above states, and treats a change of the
   * tracker or the detector as it treats a change of `enabled` or the registry
   * there (a new bridge object that keeps the registry, the tracker and the
   * detector is no change). In development it can also run them when it runs
   * neither of that effect's: this effect's dependencies hold the hook's
   * `useCallback` results, which Fast Refresh makes anew when it replaces the
   * component that calls the hook, so an edit that keeps the component
   * mounted can run this effect's cleanup and setup and not that effect's. On
   * React 19.2.5 with react-refresh 0.14.2, while React showed the hook, such
   * an edit did so under a `<StrictMode>` or a strict root, and with neither
   * when the component updated its own state while it rendered.
   *
   * While the hook is enabled and its bridge has a registry and a tracker or a
   * detector, the setup makes the entries live and files them from the rows the
   * hook holds now. The hook keeps its rows across a cleanup and setup that
   * leave its component mounted (the scan effect's cleanup releases only nodes
   * that left the DOM), so StrictMode's cleanup and setup, `enabled` turned off
   * and on, or an `<Activity>` boundary hiding the hook and React showing it
   * again file them again. The setup also subscribes to
   * `element:registered` and `element:unregistered`, whose events ask for a
   * refresh between batches as {@link scheduleAutoDetectedRefresh} states.
   *
   * The cleanup withdraws them: it stops listening, makes them not live (so a
   * refresh already queued files nothing, unless a setup has made them live
   * again before it runs), and clears this hook's source in the tracker and
   * the detector, leaving every other hook's entries.
   */
  const autoDetectedRegistry = bridge?.registry;
  const relationshipTracker = bridge?.relationshipTracker;
  const dragDropDetector = bridge?.dragDropDetector;
  useEffect(() => {
    if (!enabled || !autoDetectedRegistry || (!relationshipTracker && !dragDropDetector)) return;
    const source = dropSourceRef.current as string;
    autoDetectedHomeRef.current = {
      registry: autoDetectedRegistry,
      relationshipTracker,
      dragDropDetector,
    };
    // A row event asks for a refresh when this hook filed a pair under its id,
    // and when a refresh would file one under it now. The second covers a pair
    // that comes back while its id is not filed and no batch follows: the
    // registrar that owns a row registers it again on a node this hook's
    // interactive map still pairs with the id, or a removal leaves the id to
    // another window's row on such a node. A geometry row drawn in such a node
    // asks nothing: it is not the node's own row, so no refresh files it.
    const onRowEvent = (event: BridgeEvent<{ id?: unknown }>): void => {
      const id = event.data?.id;
      if (typeof id !== 'string') return;
      refreshIfFiled(id);
      const node = autoDetectedRegistry.getElement(id)?.element;
      if (
        node &&
        registeredElementsRef.current.get(node) === id &&
        holdsOwnDomRow(autoDetectedRegistry, id, node)
      ) {
        scheduleAutoDetectedRefresh();
      }
    };
    const offRegistered = autoDetectedRegistry.on('element:registered', onRowEvent);
    const offUnregistered = autoDetectedRegistry.on('element:unregistered', onRowEvent);
    refreshAutoDetected();
    return () => {
      offRegistered();
      offUnregistered();
      autoDetectedHomeRef.current = null;
      filedIdsRef.current = new Set();
      relationshipTracker?.clearAutoDetected(source);
      dragDropDetector?.clearAutoDetected(source);
    };
  }, [
    enabled,
    autoDetectedRegistry,
    relationshipTracker,
    dragDropDetector,
    refreshAutoDetected,
    refreshIfFiled,
    scheduleAutoDetectedRefresh,
  ]);

  /**
   * Setup observer and initial scan
   */
  useEffect(() => {
    if (!enabled || !bridge?.registry) return;

    const rootElement = root || document.body;

    // Capture the bbox-untracker map identity up front so the cleanup
    // function uses a stable reference rather than re-reading the ref's
    // `.current` at teardown time (react-hooks/exhaustive-deps). The map
    // is mutated in place (set/delete/clear) and never reassigned, so
    // this local always points at the same Map the effect body uses.
    const bboxUntrackers = bboxUntrackersRef.current;

    // The watchers for an `opacity: 0` ancestor whose lifting this root's
    // observer and fade listeners cannot hear (`./blocker-watch`): a
    // stylesheet removed from `<head>`, a change at or above the root (a class
    // on `<html>`), or one inside a shadow tree. Armed by a pass that meets
    // one, so a page with none arms nothing. Any notification schedules ONE
    // full rescan, `debounceMs` after the first, which re-reads every refused
    // candidate and disarms a watcher whose blocker is gone.
    let watchRescan: ReturnType<typeof setTimeout> | null = null;
    const blockerWatch = createBlockerWatch(rootElement, () => {
      if (watchRescan !== null) return;
      watchRescan = setTimeout(() => {
        watchRescan = null;
        scanAndRegister(rootElement);
      }, debounceMs);
    });
    blockerWatchRef.current = blockerWatch;

    // Initial scan
    scanAndRegister(rootElement);

    // Setup mutation observer
    const observer = new MutationObserver(handleMutations);
    observer.observe(rootElement, {
      childList: true,
      subtree: true,
      attributes: true,
      // `src` / `srcset`: an image swapped in place (a lazy-load library, a
      // carousel, an in-situ asset override) is a new image to consider.
      // The slot marker: a placeholder slot gaining its asset.
      //
      // NOT `data-ui-bridge-pseudo-*` (the forced-hover marks): at mutation
      // time a transitioned reveal still reads opacity 0, so a scan triggered
      // by the mark would race the transition. A forced hover asks for a
      // rescan after its settle instead (the rescanner installed below).
      attributeFilter: ['class', 'style', 'hidden', 'src', 'srcset', IMAGE_SLOT_ATTR],
    });

    // End-of-fade rescan. The attribute arm reads style inside the observer's
    // callback, where a CSS fade still reads `opacity: 0` (a transitioned
    // reveal; a keyframe fade-in on mount reads 0 there and a frame later), so
    // a control the fade reveals, its own opacity or an ancestor's, would wait
    // for the next route change or forced hover. When an `opacity` CSS
    // transition (`transitionend`, filtered by `propertyName`) or a CSS
    // animation (`animationend`) ends on an element under the root, that
    // element gets the attribute arm's rescan, in one visibility pass. A Web
    // Animations API fade (`element.animate`) is not heard: its `finish` event
    // fires on the Animation object, not on the element or the document, so a
    // control it reveals is read by the next scan or forced hover. A fade
    // above the root or inside a shadow tree is the blocker watch's (above). The
    // inspector panel's own nodes are skipped, as the attribute arm skips their
    // records. Heard in the capture phase, so a handler below the root that
    // stops the event's propagation (a React `onTransitionEnd` at the app's
    // container) does not hide it.
    const handleFadeEnd = (event: Event): void => {
      if (!isFadeEnd(event)) return;
      const target = event.target as Node | null;
      if (!target || target.nodeType !== Node.ELEMENT_NODE || isInspectorPanelNode(target)) {
        return;
      }
      watchedPass(blockerWatchRef.current, () => queueRevealed(target as HTMLElement));
    };
    rootElement.addEventListener('transitionend', handleFadeEnd, true);
    rootElement.addEventListener('animationend', handleFadeEnd, true);

    // Re-evaluate what THIS hook registered, then re-scan the whole tree. The
    // registry is never cleared here: rows other owners put there (a
    // `useUIElement`, the injected seeder, a second hook instance), components,
    // states, transitions, workflows and every `registry.on` subscription
    // survive a route change. `revalidateOwnRows` releases each own row a fresh
    // scan would no longer register (a node that left, went hidden or became
    // excluded, or whose derived or numbered id moved), emitting
    // `element:unregistered`; a row still valid keeps its id, its bbox tracker
    // and its registration, with no second `onRegister`, and is re-tagged with
    // the current route. With `writeStableAttribute: false` that includes an
    // interactive row's id, which a full re-registration would have derived
    // again.
    //
    // The waiter map is kept: a numbered node stays registered across the
    // reset, so it takes its base id back through `offerAwaitedIds` (in the
    // scan's prune pass) once the outgoing holder is released. The refused-
    // content set is rebuilt by the content pass the scan arms, and this hook's
    // own count reads UNKNOWN until that pass measures; other sources' counts
    // are not this hook's to invalidate.
    const resetAndRescan = () => {
      revalidateOwnRows(rootElement);
      droppedContentElementsRef.current = new Set();
      bridge.registry.beginContentCount(dropSourceRef.current as string);
      scanAndRegister(rootElement);
    };

    // Listen for auth-complete events from AuthProvider. When a temp
    // runner auto-authenticates, the DOM transitions from login page →
    // authenticated page, but the MutationObserver may not catch all
    // the changes (React reconciliation can be non-incremental). A
    // full re-scan ensures the snapshot reflects the post-auth page; the
    // login-page elements are stale after the redirect.
    const handleAuthComplete = resetAndRescan;
    window.addEventListener('ui-bridge-auth-complete', handleAuthComplete);

    const handleRouteChange = resetAndRescan;
    window.addEventListener('ui-bridge-route-change', handleRouteChange);

    // The discovery rescan a forced hover requests through the registry
    // (`requestDiscoveryRescan`), before its baseline snapshot and after its
    // settle. A pure-CSS reveal (`opacity-0 group-hover:opacity-100`) changes
    // no attribute the observer watches, so without this a control hidden by
    // its own style at rest is never registered. `scanAndRegister` is
    // non-destructive (it never clears the registry), and skips media here;
    // the flush makes its registrations land before the rescan resolves. Installed on the
    // registry rather than as a window event so it answers only the registry
    // this hook registers into, and it survives `registry.clear()`.
    const uninstallRescanner = bridge.registry.addDiscoveryRescanner(() => {
      scanAndRegister(rootElement, { includeMedia: false });
      flushPendingDiscovery();
    });

    // Expose diagnostic flags on window.__UI_BRIDGE__
    if (typeof window !== 'undefined') {
      const w = window as unknown as Record<string, unknown>;
      if (!w.__UI_BRIDGE__) w.__UI_BRIDGE__ = {};
      (w.__UI_BRIDGE__ as Record<string, unknown>).autoRegisterActive = true;
      (w.__UI_BRIDGE__ as Record<string, unknown>).mutationObserverActive = true;
    }

    return () => {
      observer.disconnect();
      blockerWatch.dispose();
      if (blockerWatchRef.current === blockerWatch) blockerWatchRef.current = null;
      if (watchRescan !== null) clearTimeout(watchRescan);
      rootElement.removeEventListener('transitionend', handleFadeEnd, true);
      rootElement.removeEventListener('animationend', handleFadeEnd, true);
      window.removeEventListener('ui-bridge-auth-complete', handleAuthComplete);
      window.removeEventListener('ui-bridge-route-change', handleRouteChange);
      uninstallRescanner();

      // Clear diagnostic flags
      if (typeof window !== 'undefined') {
        const w = window as unknown as Record<string, unknown>;
        if (w.__UI_BRIDGE__) {
          (w.__UI_BRIDGE__ as Record<string, unknown>).autoRegisterActive = false;
          (w.__UI_BRIDGE__ as Record<string, unknown>).mutationObserverActive = false;
        }
      }

      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
      }
      if (contentDebounceTimeoutRef.current) {
        clearTimeout(contentDebounceTimeoutRef.current);
      }
      if (mediaDebounceTimeoutRef.current) {
        clearTimeout(mediaDebounceTimeoutRef.current);
      }

      // Unregister only elements whose DOM node has actually been
      // disconnected. The cleanup fires on every effect re-run — not
      // just true unmount — so unconditionally wiping the registry
      // was the root cause of a bug where
      // `GET /ui-bridge/control/elements` intermittently returned an
      // empty element set right after `POST /discover`: the outer
      // effect re-ran (because a caller passed an inline
      // contentDiscovery/mediaDiscovery object, changing the
      // scanAndRegister identity on every parent render), cleanup
      // wiped everything, and the re-scan's debounced queueRegistration
      // hadn't yet committed when the HTTP call arrived.
      //
      // By keeping still-connected entries, we let `shouldRegister`
      // (line 626) skip them on the next scan and the registry stays
      // stable across effect re-runs. Any entries that are genuinely
      // gone (their DOM node was removed) are cleaned up as before.
      //
      // On true unmount the DOM is still connected at cleanup time, so
      // entries would leak here. `scanAndRegister` (called on the next
      // effect run) calls `pruneDisconnectedEntries` up front to catch
      // that leak the moment a new consumer attaches; and the scan
      // path naturally drops disconnected entries on subsequent walks.
      const unregisterIfDisconnected = (
        ref: React.MutableRefObject<Map<HTMLElement | SVGElement, string>>,
        interactive: boolean
      ) => {
        const stillAlive = new Map<HTMLElement | SVGElement, string>();
        ref.current.forEach((id, element) => {
          if (element.isConnected) {
            stillAlive.set(element, id);
            return;
          }
          stopTrackerOf(bboxUntrackers, id, element);
          // A row this hook does not own ({@link ownsRow}) is only forgotten.
          if (ownsRow(bridge.registry, id, element)) {
            bridge.registry.unregisterElement(id, undefined, element);
          }
          // An interactive row's pair leaves the scans either way (the
          // observer's pending records, dropped by `disconnect()` above, may
          // never have reported the removal).
          if (interactive) refreshIfFiled(id);
        });
        ref.current = stillAlive;
      };

      unregisterIfDisconnected(registeredElementsRef, true);
      unregisterIfDisconnected(registeredContentElementsRef, false);
      unregisterIfDisconnected(registeredMediaElementsRef, false);
    };
  }, [
    enabled,
    bridge,
    root,
    debounceMs,
    scanAndRegister,
    revalidateOwnRows,
    handleMutations,
    queueRevealed,
    flushPendingDiscovery,
    refreshIfFiled,
  ]);
}

export default useAutoRegister;
