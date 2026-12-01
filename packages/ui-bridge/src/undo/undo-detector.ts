/**
 * Undo/Redo Detector
 *
 * Stateless on-demand DOM scanner for undo/redo availability.
 * Detects undo/redo buttons, menu items, and toolbar elements using:
 * - ARIA attributes (aria-label, aria-keyshortcuts)
 * - Title attributes
 * - Text content matching
 * - Common UI framework patterns
 * - document.execCommand probe (for contentEditable contexts)
 *
 * Follows the same stateless pattern as ModalDetector.
 */

import type { UndoElementInfo, UndoDetectorConfig } from './types';
import { classString } from '../core/class-name';
import { textExcludingBoundaries } from '../core/redaction';
import {
  hasExplicitAriaRole,
  isInteractionBlocked,
  readAriaLabelAttr,
  readInteractionBlockers,
  readTitleAttr,
} from '../core/a11y';
import { queryByNonRoleOrRole } from '../core/interactive';

// ---------------------------------------------------------------------------
// Selectors for common undo/redo patterns
// ---------------------------------------------------------------------------

/**
 * One way an undo/redo control is found: every element `query` matches that
 * `accept` (when given) also accepts. A rule on a role queries `[role]` and
 * decides the role with `hasExplicitAriaRole` (ARIA role tokens are
 * case-insensitive and the first recognised one wins), so `role="MenuItem"`
 * counts where a `[role="menuitem"]` attribute selector would not.
 */
interface UndoRule {
  query: string;
  accept?: (el: Element) => boolean;
}

const isMenuitem = (el: Element): boolean => hasExplicitAriaRole(el, 'menuitem');
const isButtonRole = (el: Element): boolean => hasExplicitAriaRole(el, 'button');

/** Rules for undo buttons/elements */
const UNDO_RULES: UndoRule[] = [
  // ARIA labels
  { query: 'button[aria-label*="undo" i]' },
  { query: '[role][aria-label*="undo" i]', accept: isMenuitem },
  { query: '[role][aria-label*="undo" i]', accept: isButtonRole },
  // Title attributes
  { query: 'button[title*="undo" i]' },
  { query: '[role][title*="undo" i]', accept: isMenuitem },
  // Data attributes
  { query: '[data-action="undo"]' },
  { query: '[data-command="undo"]' },
  { query: '[data-testid*="undo" i]' },
  // ARIA keyshortcuts
  { query: '[aria-keyshortcuts*="Control+z" i]' },
  { query: '[aria-keyshortcuts*="Meta+z" i]' },
];

/** Rules for redo buttons/elements */
const REDO_RULES: UndoRule[] = [
  // ARIA labels
  { query: 'button[aria-label*="redo" i]' },
  { query: '[role][aria-label*="redo" i]', accept: isMenuitem },
  { query: '[role][aria-label*="redo" i]', accept: isButtonRole },
  // Title attributes
  { query: 'button[title*="redo" i]' },
  { query: '[role][title*="redo" i]', accept: isMenuitem },
  // Data attributes
  { query: '[data-action="redo"]' },
  { query: '[data-command="redo"]' },
  { query: '[data-testid*="redo" i]' },
  // ARIA keyshortcuts
  { query: '[aria-keyshortcuts*="Control+Shift+z" i]' },
  { query: '[aria-keyshortcuts*="Control+y" i]' },
  { query: '[aria-keyshortcuts*="Meta+Shift+z" i]' },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Check whether we're in a browser with a DOM */
function hasDom(): boolean {
  return typeof document !== 'undefined';
}

/**
 * Build a CSS selector that can target the given element.
 */
function buildSelector(el: Element): string {
  if (el.id) {
    return `#${CSS.escape(el.id)}`;
  }

  const testId = el.getAttribute('data-testid');
  if (testId) {
    return `[data-testid="${CSS.escape(testId)}"]`;
  }

  // Identity, not meaning: the raw attribute is what re-selects this element,
  // so it is kept as written.
  const role = el.getAttribute('role');
  const tag = el.tagName.toLowerCase();

  if (role) {
    const byRole = `${tag}[role="${CSS.escape(role)}"]`;
    const siblings = Array.from(document.querySelectorAll(byRole));
    if (siblings.length === 1) {
      return byRole;
    }
    const index = siblings.indexOf(el);
    return `${byRole}:nth-of-type(${index + 1})`;
  }

  const parent = el.parentElement;
  if (parent) {
    const sameTag = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
    if (sameTag.length === 1) {
      return tag;
    }
    const idx = sameTag.indexOf(el);
    return `${tag}:nth-of-type(${idx + 1})`;
  }

  return tag;
}

/**
 * Check if an element is disabled.
 */
function isDisabled(el: Element): boolean {
  // The shared reader/actor predicate: native `disabled`, `aria-disabled`, or
  // effective `pointer-events: none` — the control the click path would refuse.
  if (isInteractionBlocked(readInteractionBlockers(el))) return true;
  if (classString(el).toLowerCase().includes('disabled')) return true;
  return false;
}

/**
 * Extract label text from an element.
 */
function extractLabel(el: Element): string | undefined {
  const ariaLabel = readAriaLabelAttr(el);
  if (ariaLabel) return ariaLabel.trim();

  const title = readTitleAttr(el);
  if (title) return title.trim();

  // A boundary inside (or around) the control reads as the sentinel.
  const text = textExcludingBoundaries(el)?.trim();
  if (text && text.length < 100) return text;

  return undefined;
}

/**
 * Parse a description from an undo/redo label.
 * e.g., "Undo Typing" → "Typing", "Redo Delete" → "Delete"
 */
function parseDescription(label: string | undefined, type: 'undo' | 'redo'): string | undefined {
  if (!label) return undefined;

  const pattern = type === 'undo' ? /\bundo\s+(.+)/i : /\bredo\s+(.+)/i;

  const match = label.match(pattern);
  if (match?.[1]) {
    return match[1].trim();
  }

  return undefined;
}

/**
 * Find the best matching element from a set of rules.
 * Returns the first enabled element, or the first element if all are disabled.
 */
function findBestElement(rules: UndoRule[], type: 'undo' | 'redo'): UndoElementInfo | undefined {
  if (!hasDom()) return undefined;

  const seen = new Set<Element>();
  const elements: Element[] = [];

  for (const { query, accept } of rules) {
    try {
      const matches = Array.from(document.querySelectorAll(query));
      for (const el of matches) {
        if (accept && !accept(el)) continue;
        if (!seen.has(el)) {
          seen.add(el);
          elements.push(el);
        }
      }
    } catch {
      // Invalid selector — skip
    }
  }

  // Also scan for text content matches in buttons
  try {
    const buttons = queryByNonRoleOrRole(document, 'button', ['button', 'menuitem']);
    for (const btn of buttons) {
      if (seen.has(btn)) continue;
      const text = textExcludingBoundaries(btn)?.trim().toLowerCase() ?? '';
      if (type === 'undo' && (text === 'undo' || text.startsWith('undo '))) {
        seen.add(btn);
        elements.push(btn);
      } else if (type === 'redo' && (text === 'redo' || text.startsWith('redo '))) {
        seen.add(btn);
        elements.push(btn);
      }
    }
  } catch {
    // DOM access failed
  }

  if (elements.length === 0) return undefined;

  // Prefer enabled elements
  const enabled = elements.find((el) => !isDisabled(el));
  const best = enabled ?? elements[0];

  const label = extractLabel(best);
  return {
    selector: buildSelector(best),
    enabled: !isDisabled(best),
    label,
    parsedDescription: parseDescription(label, type),
  };
}

/**
 * Probe document.execCommand for undo/redo availability.
 * Works for contentEditable and basic form input contexts.
 *
 * Note: execCommand is deprecated but still widely supported.
 */
function probeExecCommand(): { undoAvailable: boolean; redoAvailable: boolean } {
  if (!hasDom()) return { undoAvailable: false, redoAvailable: false };

  try {
    return {
      undoAvailable: document.queryCommandEnabled('undo'),
      redoAvailable: document.queryCommandEnabled('redo'),
    };
  } catch {
    return { undoAvailable: false, redoAvailable: false };
  }
}

// ---------------------------------------------------------------------------
// Detection result (internal)
// ---------------------------------------------------------------------------

export interface UndoDetectionResult {
  /** Detected undo element info */
  undoElement?: UndoElementInfo;
  /** Detected redo element info */
  redoElement?: UndoElementInfo;
  /** Whether undo is available via execCommand */
  execCommandUndo: boolean;
  /** Whether redo is available via execCommand */
  execCommandRedo: boolean;
  /** Timestamp */
  timestamp: number;
}

// ---------------------------------------------------------------------------
// UndoDetector
// ---------------------------------------------------------------------------

export class UndoDetector {
  private readonly config: Required<Pick<UndoDetectorConfig, 'useExecCommand'>> & {
    customUndoSelectors: string[];
    customRedoSelectors: string[];
  };

  constructor(config: UndoDetectorConfig = {}) {
    this.config = {
      customUndoSelectors: config.customUndoSelectors ?? [],
      customRedoSelectors: config.customRedoSelectors ?? [],
      useExecCommand: config.useExecCommand ?? true,
    };
  }

  /**
   * Scan the DOM for undo/redo availability.
   */
  detect(): UndoDetectionResult {
    const now = Date.now();

    if (!hasDom()) {
      return {
        undoElement: undefined,
        redoElement: undefined,
        execCommandUndo: false,
        execCommandRedo: false,
        timestamp: now,
      };
    }

    const toRule = (query: string): UndoRule => ({ query });
    const allUndoRules = [...UNDO_RULES, ...this.config.customUndoSelectors.map(toRule)];
    const allRedoRules = [...REDO_RULES, ...this.config.customRedoSelectors.map(toRule)];

    const undoElement = findBestElement(allUndoRules, 'undo');
    const redoElement = findBestElement(allRedoRules, 'redo');

    let execCommandUndo = false;
    let execCommandRedo = false;
    if (this.config.useExecCommand) {
      const probe = probeExecCommand();
      execCommandUndo = probe.undoAvailable;
      execCommandRedo = probe.redoAvailable;
    }

    return {
      undoElement,
      redoElement,
      execCommandUndo,
      execCommandRedo,
      timestamp: now,
    };
  }
}
