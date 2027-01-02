/**
 * Content Discovery
 *
 * Discovers static text content elements (headings, paragraphs, table cells, etc.)
 * and generates stable IDs and semantic metadata for AI consumption.
 *
 * Separate from the interactive element discovery in useAutoRegister.ts —
 * content elements have no interactive actions and use ContentType instead of ElementType.
 */

import type { ContentType, ContentRole, ContentMetadata } from '../core/types';
import { classString } from '../core/class-name';
import { truncateCodePoints } from '../core/text';
import { isContentRedacted, textExcludingBoundaries } from '../core/redaction';
import { isBridgeInvisible, type UIBridgeRegistry } from '../core/registry';
import { isGeometryElement } from '../core/geometry-element';
import { explicitAriaRole, hasExplicitAriaRole } from '../core/aria-role';
import { INTERACTIVE_ROLES, queryByNonRoleOrRole } from '../core/interactive';
import { paintedAwayByAncestor } from '../core/composed-tree';
import { isHiddenVisibility, visibilityPassOpacityMemo } from '../core/element-state';
import { isOffscreenHidden } from './offscreen-hidden';

// ============================================================================
// Configuration
// ============================================================================

/**
 * Options for content discovery
 */
export interface ContentDiscoveryOptions {
  /** Enable content discovery (default: true) */
  enabled?: boolean;
  /** Additional CSS selectors to include */
  includeContentSelectors?: string[];
  /** Additional CSS selectors to exclude */
  excludeContentSelectors?: string[];
  /** Minimum text length to register (default: 1) */
  minTextLength?: number;
  /** Maximum content elements to register (default: 500) */
  maxContentElements?: number;
  /** Debounce interval for content registration (default: 250ms) */
  contentDebounceMs?: number;
  /** Only register elements with these content roles */
  contentRoles?: ContentRole[];
}

// ============================================================================
// Selectors
// ============================================================================

/**
 * CSS selectors for content elements — the NON-ROLE part of content discovery.
 * An element with an explicit role in {@link CONTENT_ROLES} is content too;
 * {@link queryContentCandidates} runs both as one query.
 */
export const CONTENT_NON_ROLE_SELECTORS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'li',
  'td',
  'th',
  'label:not([for])',
  'figcaption',
  'caption',
  'blockquote',
  'pre',
  'code',
  'dd',
  'dt',
  '[aria-live]',
  'legend',
  'summary',
  '[data-content-role]',
];

/**
 * The explicit roles that make an element content, read by ARIA's token rule
 * (`role="Heading"`, `role="x-custom heading"`), never an exact
 * `[role="heading"]` match.
 */
export const CONTENT_ROLES: readonly string[] = ['heading', 'status', 'alert'];

/**
 * Every content-discovery candidate under `root`, in document order, each
 * once: {@link CONTENT_NON_ROLE_SELECTORS} plus the caller's
 * `includeContentSelectors`, or an explicit role in {@link CONTENT_ROLES}.
 */
export function queryContentCandidates(
  root: ParentNode,
  includeContentSelectors: readonly string[] = []
): (HTMLElement | SVGElement)[] {
  return queryByNonRoleOrRole(
    root,
    [...CONTENT_NON_ROLE_SELECTORS, ...includeContentSelectors].join(', '),
    CONTENT_ROLES
  ) as HTMLElement[];
}

/**
 * CSS selectors for elements that should always be excluded
 */
export const CONTENT_EXCLUDE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'template',
  '[aria-hidden="true"]',
  '[data-no-register]',
  '.sr-only',
  '.visually-hidden',
];

// ============================================================================
// Noise Filtering
// ============================================================================

/**
 * Get only the direct text content of an element (not nested elements)
 */
export function getDirectTextContent(element: HTMLElement | SVGElement): string {
  let text = '';
  for (const node of element.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent || '';
    }
  }
  return text.trim();
}

/**
 * Tags that are semantic content — never treated as noise wrappers,
 * even when their text comes from styled child spans.
 */
const SEMANTIC_CONTENT_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'li',
  'td',
  'th',
  'label',
  'figcaption',
  'caption',
  'blockquote',
  'pre',
  'code',
  'dd',
  'dt',
  'legend',
  'summary',
]);

/**
 * Check if an element is noise (should not be registered as content)
 */
export function isNoise(element: HTMLElement | SVGElement): boolean {
  const text = getDirectTextContent(element);
  const tag = element.tagName.toLowerCase();

  // Empty direct text — wrapper div whose text is just concatenated children.
  // BUT: semantic content tags (h1-h6, p, li, etc.) often wrap text in styled
  // child spans like <h2><span>Title</span></h2> — these are NOT noise.
  if (
    !text &&
    element.children.length > 0 &&
    !SEMANTIC_CONTENT_TAGS.has(tag) &&
    !element.hasAttribute('data-content-role')
  ) {
    return true;
  }

  // Single-character icon containers (e.g., "×", "▶", "•")
  const fullText = element.textContent?.trim() || '';
  if (fullText.length === 1 && !/\w/.test(fullText)) {
    return true;
  }

  return false;
}

/**
 * Whether a content element is visible — the same rule as `useAutoRegister`'s
 * interactive gate (`isElementVisible`). What it reads, in this order (the
 * first that fails refuses):
 * - the element's own computed `display: none`;
 * - its own computed `visibility: hidden` or `collapse` (refused as
 *   `isRenderedForAction` refuses both; `isHiddenVisibility`). `visibility` is
 *   inherited, so a `visibility: hidden` ancestor is read here too;
 * - its own computed `opacity: 0`;
 * - a zero-width or zero-height bounding box (a `display: none` ancestor
 *   gives the element one);
 * - an ancestor at `opacity: 0` on its paint-parent chain
 *   (`core/composed-tree.ts` `paintedAwayByAncestor`), which paints the
 *   element away while its own opacity still reads 1 (`opacity` is not
 *   inherited). A top-layer element (a modal `<dialog>`, an open popover, a
 *   fullscreen element) is exempt from its ancestors' opacity, and a
 *   `display: contents` ancestor's opacity does not count (it has no box).
 *
 * The ancestor read shares the memo of the visibility pass in progress
 * (`withVisibilityPass`), and is unmemoised outside one.
 */
function isContentVisible(element: HTMLElement | SVGElement, readOwnOpacity = true): boolean {
  const style = window.getComputedStyle(element);
  if (style.display === 'none' || isHiddenVisibility(style.visibility)) {
    return false;
  }
  if (readOwnOpacity && parseFloat(style.opacity) === 0) {
    return false;
  }
  const rect = element.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return false;
  return !paintedAwayByAncestor(element, visibilityPassOpacityMemo());
}

/**
 * Check if an element should be registered as content
 */
export function shouldRegisterContent(
  element: HTMLElement | SVGElement,
  options: ContentDiscoveryOptions = {}
): boolean {
  return passesContentGate(element, options, true);
}

/**
 * True when {@link shouldRegisterContent} refuses `element` for its own
 * `opacity: 0` alone: at any other opacity of its own it would register, so a
 * fade-in of its own (a delayed CSS animation) is what admits it. One the gate
 * refuses for anything else as well (an exclusion such as `aria-hidden`, no
 * text, a faded ancestor) is not: its own fade cannot lift that refusal.
 */
export function contentRefusedForOwnOpacityAlone(
  element: HTMLElement | SVGElement,
  options: ContentDiscoveryOptions = {}
): boolean {
  return (
    parseFloat(window.getComputedStyle(element).opacity) === 0 &&
    passesContentGate(element, options, false)
  );
}

/** The content gate, with the element's own opacity read or not. */
function passesContentGate(
  element: HTMLElement | SVGElement,
  options: ContentDiscoveryOptions,
  readOwnOpacity: boolean
): boolean {
  const minTextLength = options.minTextLength ?? 1;

  // Check exclusion selectors
  const excludeSelectors = [
    ...CONTENT_EXCLUDE_SELECTORS,
    ...(options.excludeContentSelectors || []),
  ];
  for (const sel of excludeSelectors) {
    if (element.matches(sel)) {
      return false;
    }
  }

  // `data-bridge-invisible="true"` keeps a whole subtree out of the registry.
  if (isBridgeInvisible(element)) {
    return false;
  }

  // Must be visible. Before the text and noise checks: those can change without
  // a rescan, and this read is what notes a faded ancestor for the watch.
  if (!isContentVisible(element, readOwnOpacity)) {
    return false;
  }

  // Must have text content meeting minimum length
  const text = element.textContent?.trim() || '';
  if (text.length < minTextLength) {
    return false;
  }

  // Noise check
  if (isNoise(element)) {
    return false;
  }

  // Skip interactive elements that are already handled by the interactive scanner
  if (isInteractiveElement(element)) {
    return false;
  }

  // Filter by content role if specified
  if (options.contentRoles && options.contentRoles.length > 0) {
    const metadata = inferContentMetadata(element);
    if (!options.contentRoles.includes(metadata.contentRole)) {
      return false;
    }
  }

  return true;
}

/**
 * Check if an element is interactive (and thus should not be registered as content)
 */
function isInteractiveElement(element: HTMLElement | SVGElement): boolean {
  const tag = element.tagName.toLowerCase();
  const interactiveTags = ['button', 'input', 'select', 'textarea', 'a'];
  if (interactiveTags.includes(tag)) return true;

  // The shared widget roles, by ARIA's token rule (any case, first recognised token).
  if (hasExplicitAriaRole(element, ...INTERACTIVE_ROLES)) return true;

  if (element.getAttribute('contenteditable') === 'true') return true;
  if (element.hasAttribute('data-ui-element')) return true;

  return false;
}

// ============================================================================
// Type Inference
// ============================================================================

/**
 * Infer ContentType from a DOM element
 */
export function inferContentType(element: HTMLElement | SVGElement): ContentType {
  // Explicit data-content-role takes highest priority
  const explicitRole = element.getAttribute('data-content-role');
  if (explicitRole) return roleToContentType(explicitRole as ContentRole);

  const tag = element.tagName.toLowerCase();
  const role = explicitAriaRole(element);

  // ARIA role-based inference (ARIA's token rule: `role="Heading"` is a heading)
  if (role === 'heading') return 'heading';
  if (role === 'status') return 'status-message';
  if (role === 'alert') return 'status-message';

  // Tag-based inference
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'p') return 'paragraph';
  if (tag === 'li') return 'list-item';
  if (tag === 'td') return 'table-cell';
  if (tag === 'th') return 'table-header';
  if (tag === 'label') return 'label';
  if (tag === 'figcaption' || tag === 'caption') return 'caption';
  if (tag === 'blockquote') return 'blockquote';
  if (tag === 'pre' || tag === 'code') return 'code-block';
  if (tag === 'dd') return 'description-text';
  if (tag === 'dt') return 'label';
  if (tag === 'legend') return 'label';
  if (tag === 'summary') return 'label';

  // Check for aria-live (dynamic content)
  if (element.hasAttribute('aria-live')) return 'status-message';

  // Check for common CSS classes that indicate content type
  const classes = classString(element).toLowerCase();
  if (classes.includes('badge')) return 'badge';
  if (classes.includes('status')) return 'status-message';
  if (classes.includes('metric') || classes.includes('stat')) return 'metric-value';

  return 'content-generic';
}

/**
 * Map ContentRole to ContentType (inverse of contentTypeToRole)
 */
function roleToContentType(role: ContentRole): ContentType {
  const map: Record<ContentRole, ContentType> = {
    heading: 'heading',
    'body-text': 'paragraph',
    'list-item': 'list-item',
    'table-cell': 'table-cell',
    'table-header': 'table-header',
    label: 'label',
    caption: 'caption',
    quote: 'blockquote',
    code: 'code-block',
    badge: 'badge',
    status: 'status-message',
    metric: 'metric-value',
    description: 'description-text',
    navigation: 'nav-text',
    generic: 'content-generic',
  };
  return map[role] ?? 'content-generic';
}

/**
 * Map ContentType to ContentRole
 */
function contentTypeToRole(contentType: ContentType): ContentRole {
  const map: Record<ContentType, ContentRole> = {
    heading: 'heading',
    paragraph: 'body-text',
    'list-item': 'list-item',
    'table-cell': 'table-cell',
    'table-header': 'table-header',
    label: 'label',
    caption: 'caption',
    blockquote: 'quote',
    'code-block': 'code',
    badge: 'badge',
    'status-message': 'status',
    'metric-value': 'metric',
    'description-text': 'description',
    'nav-text': 'navigation',
    'content-generic': 'generic',
  };
  return map[contentType];
}

/**
 * Infer ContentMetadata from a DOM element
 */
export function inferContentMetadata(element: HTMLElement | SVGElement): ContentMetadata {
  const contentType = inferContentType(element);

  // Use explicit data-content-role if present, otherwise derive from contentType
  const explicitRole = element.getAttribute('data-content-role');
  const contentRole = explicitRole ? (explicitRole as ContentRole) : contentTypeToRole(contentType);

  const metadata: ContentMetadata = {
    contentRole,
  };

  // Heading level: explicit data-content-level > tag > aria-level
  const explicitLevel = element.getAttribute('data-content-level');
  const tag = element.tagName.toLowerCase();
  const role = explicitAriaRole(element);
  if (explicitLevel) {
    metadata.headingLevel = parseInt(explicitLevel, 10);
  } else if (/^h([1-6])$/.test(tag)) {
    metadata.headingLevel = parseInt(tag[1], 10);
  } else if (role === 'heading') {
    const ariaLevel = element.getAttribute('aria-level');
    metadata.headingLevel = ariaLevel ? parseInt(ariaLevel, 10) : 2;
  }

  // Dynamic content detection
  if (element.hasAttribute('aria-live') || role === 'status' || role === 'alert') {
    metadata.dynamic = true;
  }

  // Structural context for table cells
  if (tag === 'td' || tag === 'th') {
    const row = element.closest('tr');
    const table = element.closest('table');
    if (row && table) {
      const rows = Array.from(table.querySelectorAll('tr'));
      const rowIndex = rows.indexOf(row);
      const colIndex = cellColumnIndex(element);
      metadata.structuralContext = `table > row ${rowIndex} > col ${colIndex}`;
    }
  }

  // Stable text prefix for dynamic content
  if (metadata.dynamic && !isContentRedacted(element)) {
    // A boundary BELOW the element must not leak its first characters here:
    // `contentMetadata` is emitted as-is.
    const text = textExcludingBoundaries(element)?.trim() || '';
    if (text.length > 10) {
      metadata.stableTextPrefix = truncateCodePoints(text, 10);
    }
  }

  return metadata;
}

/**
 * The column of a `<td>`/`<th>` within its row, or -1 when the element is not a
 * `<td>`/`<th>` (an element typed as a table cell by `data-content-role`) or its
 * parent is not a `<tr>`.
 *
 * `cellIndex` rather than `Array.from(row.children).indexOf(element)`: the
 * latter copies the whole row for every cell, so seeding one row of N cells
 * cost O(N^2) — 20 s for 1000 cells under jsdom (plan
 * 2026-12-01-ui-bridge-dom-seed-cost-grows-with-page-size). Both give the same
 * column whenever every element child of the row is a cell, and both give -1
 * for a cell that is not a child of its `<tr>`. The one row they read apart is
 * one holding a non-cell element (a `<script>` or `<template>` the parser
 * allows there): `cellIndex` counts cells only, `children` counted it too.
 */
function cellColumnIndex(element: HTMLElement | SVGElement): number {
  return element instanceof HTMLTableCellElement ? element.cellIndex : -1;
}

// ============================================================================
// ID Generation
// ============================================================================

/**
 * Slugify text for use in IDs
 */
function slugify(text: string, maxLength: number = 30): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, maxLength)
    .replace(/-+$/, '');
}

/**
 * Generate a deterministic, stable ID for a content element
 */
export function generateContentId(element: HTMLElement | SVGElement): string {
  // Respect explicit data-content-id if present
  const explicitId = element.getAttribute('data-content-id');
  if (explicitId) return explicitId;

  const contentType = inferContentType(element);
  const tag = element.tagName.toLowerCase();
  // An id is emitted verbatim, so inside a `data-bridge-redact` boundary no text
  // of the element may reach it: not `textContent`, and not `data-content-label`,
  // which `deriveContentLabel` drops there too. A collision then takes a number
  // (`registerContentInRegistry`).
  const redacted = isContentRedacted(element);
  const contentLabel = redacted ? null : element.getAttribute('data-content-label');
  // A boundary BELOW the element reads as the sentinel, never its text.
  const scrapedText = redacted ? '' : textExcludingBoundaries(element)?.trim() || '';

  // Headings: heading-{level}-{textSlug}
  if (contentType === 'heading') {
    const level =
      element.getAttribute('data-content-level') ||
      (/^h([1-6])$/.test(tag) ? tag[1] : element.getAttribute('aria-level') || '2');
    const text = contentLabel || scrapedText;
    const slug = slugify(text);
    return `heading-${level}-${slug || 'untitled'}`;
  }

  // Table cells: cell-r{row}-c{col}-{tableAnchor}
  if (contentType === 'table-cell' || contentType === 'table-header') {
    const row = element.closest('tr');
    const table = element.closest('table');
    if (row && table) {
      const rows = Array.from(table.querySelectorAll('tr'));
      const rowIndex = rows.indexOf(row);
      const colIndex = cellColumnIndex(element);
      const tableAnchor = table.getAttribute('data-testid') || table.id || 'table';
      return `cell-r${rowIndex}-c${colIndex}-${tableAnchor}`;
    }
  }

  // Other content: content-{type}-{anchorId}-{siblingIndex}
  const parent = element.parentElement;
  const anchorId = parent?.getAttribute('data-testid') || parent?.id || '';

  // Sibling index among same-type siblings
  const siblings = parent ? Array.from(parent.querySelectorAll(`:scope > ${tag}`)) : [];
  const siblingIndex = siblings.indexOf(element);

  const textSlug = slugify(contentLabel || scrapedText, 20);
  const anchor = anchorId ? slugify(anchorId, 15) : textSlug;

  return `content-${contentType}-${anchor || 'unknown'}-${siblingIndex >= 0 ? siblingIndex : 0}`;
}

// ============================================================================
// Registration
// ============================================================================

/**
 * Register one content element, as the React scanner and the injected seeder
 * both do, so a heading has one id and one set of fields in either runtime.
 * Returns its id, or `null` when it gets no new row: this element already holds
 * that id, or another element holds an id this one's author chose. Another element
 * deriving the same id (three cards each headed "Featured") is another element,
 * so it takes the next free number rather than being dropped: a text with no row
 * is a text no check can read, and one card's contrast must not stand for all three.
 * A geometry-backed row drawn in this element is another holder too: its `element`
 * is this element, but the row is an entity's.
 * An AUTHORED `data-content-id` is not numbered, as `data-ui-bridge-content` is not:
 * a suffix the author never wrote would confuse an assertion naming that id, so the
 * later element is left without a row. A holder that is a scanner registration of a
 * node no longer in the DOM does not count: its id is taken over (ui-bridge#372).
 * Nor does one React hid offscreen (`isOffscreenHidden`: a route kept mounted by
 * `<Activity>` / `cacheComponents`) while `element` is rendered: it is unregistered
 * and `onDisplaced` is called with it, so the caller forgets it and registers it
 * again when it is revealed.
 */
export function registerContentInRegistry(
  registry: UIBridgeRegistry,
  element: HTMLElement | SVGElement,
  onDisplaced?: (displaced: HTMLElement | SVGElement) => void
): string | null {
  const baseId = generateContentId(element);
  let id = baseId;
  for (let n = 2; ; n++) {
    const holder = registry.getElement(id);
    if (holder === undefined) break;
    // This element already holds the id. A geometry-backed holder whose host is
    // this element does not: the element is its host, not its own node, so it
    // takes the next free number like any other element.
    if (holder.element === element && !isGeometryElement(holder)) return null;
    // A scanner-registered holder that has left the DOM no longer owns its id
    // (ui-bridge#372): the outgoing page's heading, registered while it was
    // still mounted, must not number or refuse the incoming page's. The
    // ownership guard removes it only while it still points at that node.
    if (holder.origin === 'auto' && !holder.element?.isConnected) {
      registry.unregisterElement(id, undefined, holder.element);
      break;
    }
    // A holder React hid offscreen (a cached route) loses the id to a rendered
    // element. It stays connected, so the caller must forget it too, or it would
    // never be registered again on reveal.
    if (
      holder.origin === 'auto' &&
      element.isConnected &&
      isOffscreenHidden(holder.element) &&
      !isOffscreenHidden(element)
    ) {
      const displaced = holder.element;
      registry.unregisterElement(id, undefined, displaced);
      onDisplaced?.(displaced);
      break;
    }
    if (element.getAttribute('data-content-id')) return null;
    id = `${baseId}-${n}`;
  }

  const contentType = inferContentType(element);
  const metadata = inferContentMetadata(element);
  // Normalize text once and reuse for `label` (truncated 50 chars for the
  // human-readable slot) and `content` (full normalized text for callers
  // that need the unabridged string). Mirrors `registerSemanticContentElement`'s
  // shape so heading/paragraph/table-cell snapshots carry the same fields
  // as `data-ui-bridge-content` elements (B1 — manual-test remediation
  // 2026-05-10). Without `content`, consumers couldn't distinguish e.g.
  // `heading-2-recommendations-queue` from its sibling by text alone
  // because the 50-char label can truncate long headings.
  // §4.6 F7 — SOURCE gate: inside a `data-bridge-redact` boundary do not
  // scrape `textContent` into `content`/`label` at all (defense-in-depth
  // beside the emission scrub). `data-content-label` is developer-authored,
  // so it survives outside the CONTENT boundary but is dropped inside one
  // (a dev who wraps a subtree intends it hidden).
  // Single definition of the content label derivation so the initial
  // scrape and the `refreshScrapedText()` re-derivation cannot drift.
  const deriveContentLabel = (el: HTMLElement | SVGElement): string | undefined => {
    if (isContentRedacted(el)) return undefined;
    // A boundary BELOW `el` reads as the sentinel (§4.6, ancestor reads).
    const raw = textExcludingBoundaries(el)?.trim();
    const normalized = raw ? raw.replace(/\s+/g, ' ') : undefined;
    return (
      el.getAttribute('data-content-label') ||
      (normalized ? truncateCodePoints(normalized, 50) : undefined) ||
      undefined
    );
  };
  // Single definition of the content scrape so the initial read and the
  // `refreshScrapedText()` re-derivation cannot drift — the same shape
  // `deriveContentLabel` above uses, for the same reason.
  const deriveContent = (el: HTMLElement | SVGElement): string | undefined => {
    if (isContentRedacted(el)) return undefined;
    const raw = textExcludingBoundaries(el)?.trim();
    return raw ? raw.replace(/\s+/g, ' ') : undefined;
  };

  // The row's own id: under `preserveIdAcrossRemount` the registry files a node
  // whose fingerprint matches a recently removed row under that row's id, so
  // the id asked for is not always the id held.
  const registered = registry.registerContentElement(id, element, {
    contentType,
    contentMetadata: metadata,
    label: deriveContentLabel(element),
    // This function returns early for an element already holding its id, so the
    // scrape below never repeats for this node — see `registerElement`'s
    // `labelSource`.
    labelSource: () => deriveContentLabel(element),
    content: deriveContent(element),
    // …and `content` froze by the identical mechanism until this closure
    // existed: it was emitted beside a live-derived `text`, so one entry
    // could read `content: "Waiting for coord…"` next to
    // `text: "No work units in this window"`.
    contentSource: () => deriveContent(element),
  });
  return registered.id;
}
