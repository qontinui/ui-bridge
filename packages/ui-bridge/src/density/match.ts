/**
 * Matcher resolution: which items of a capture a targets matcher selects.
 *
 * Two halves, because the capture keeps no text. At CAPTURE time the adapter
 * evaluates every `text` field once ({@link evaluateDensityTextMatchers}) and
 * records the ids it matched under the matcher's hash. At RESOLUTION time
 * ({@link resolveDensityMatcher}) the structural fields — `ids`, `idPrefix`,
 * `idGlob`, `role`, `tag`, `within` — are applied to the capture, and a `text`
 * field is read back from that record.
 *
 * A matcher that selects nothing is UNRESOLVED, never an absence: the answer
 * may be on the page under an id the author mistyped, inside a redacted
 * subtree, or under a structure this capture has not resolved. The reason says
 * which.
 */

import type {
  DensityCapture,
  DensityMatcher,
  DensityTargets,
  DensityTextMatchRecord,
} from './schema';
import { hashDensityCanonical } from './hash';

// ARIA's role token rule lives here, beside the matcher that reads it, so
// `structure.ts` (which imports this module) and the matcher share one rule
// with no import cycle; `structure.ts` re-exports it.

/**
 * The recognised (non-abstract) ARIA roles, for reading a captured `role`
 * value by ARIA's token rule. A copy of `ARIA_ROLES` (`core/aria-role.ts`):
 * the density core imports nothing outside its directory
 * (`__tests__/core-boundary.test.ts`), and `__tests__/structure.test.ts` pins
 * the two sets equal.
 */
export const DENSITY_ARIA_ROLES: ReadonlySet<string> = new Set([
  'alert',
  'alertdialog',
  'application',
  'article',
  'banner',
  'blockquote',
  'button',
  'caption',
  'cell',
  'checkbox',
  'code',
  'columnheader',
  'combobox',
  'complementary',
  'contentinfo',
  'definition',
  'deletion',
  'dialog',
  'directory',
  'document',
  'emphasis',
  'feed',
  'figure',
  'form',
  'generic',
  'grid',
  'gridcell',
  'group',
  'heading',
  'image',
  'img',
  'insertion',
  'link',
  'list',
  'listbox',
  'listitem',
  'log',
  'main',
  'marquee',
  'math',
  'menu',
  'menubar',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'meter',
  'navigation',
  'none',
  'note',
  'option',
  'paragraph',
  'presentation',
  'progressbar',
  'radio',
  'radiogroup',
  'region',
  'row',
  'rowgroup',
  'rowheader',
  'scrollbar',
  'search',
  'searchbox',
  'separator',
  'slider',
  'spinbutton',
  'status',
  'strong',
  'subscript',
  'superscript',
  'switch',
  'tab',
  'table',
  'tablist',
  'tabpanel',
  'term',
  'textbox',
  'time',
  'timer',
  'toolbar',
  'tooltip',
  'tree',
  'treegrid',
  'treeitem',
]);

/**
 * A `role` attribute value read as ARIA reads it — lower-cased, the first
 * token that is a recognised role, else null — so `Navigation` and `x-custom
 * navigation` are navigation and `button navigation` is a button. The rule of
 * `ariaRoleFromAttr` (`core/aria-role.ts`), which this directory cannot import.
 */
export function densityRoleFromAttr(value: string): string | null {
  const tokens = densityAsciiFold(value).split(/[\t\n\f\r ]+/);
  return tokens.find((t) => DENSITY_ARIA_ROLES.has(t)) ?? null;
}

/**
 * Trimmed of ASCII whitespace and ASCII-lower-cased: ARIA's role match is
 * ASCII case-insensitive and splits on ASCII whitespace only. The rule of
 * `asciiFold` (`core/aria-role.ts`), which this directory cannot import.
 */
function densityAsciiFold(value: string): string {
  return value
    .replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')
    .replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * The spelling a captured item's `role` is stored in: the first recognised
 * token, else the value trimmed and lower-cased (so an unrecognised custom role
 * is kept, in one spelling), else null for an empty value. Every density reader
 * of `DensityItem.role` (classify, affordances, repeats, structure) then
 * compares one spelling. The rule of `roleAttrForMatching` (`core/aria-role.ts`).
 */
export function densityRoleForMatching(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = densityAsciiFold(value);
  if (trimmed === '') return null;
  return densityRoleFromAttr(trimmed) ?? trimmed;
}

/** The key a matcher's `text` evaluation is stored under: the hash of its RFC 8785 form. */
export function densityMatcherKey(matcher: DensityMatcher): string {
  return hashDensityCanonical(matcher);
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Whether `text` satisfies a matcher's `text` field: the collapsed needle is a substring of the collapsed text. */
export function densityTextSatisfies(text: string, needle: string): boolean {
  return collapse(text).includes(collapse(needle));
}

function visitMatcher(matcher: DensityMatcher, out: DensityMatcher[]): void {
  if (matcher.text !== undefined) out.push(matcher);
  if (matcher.within) visitMatcher(matcher.within, out);
}

/**
 * Every matcher in `targets` that carries a `text` field — in `classify`,
 * `blocks`, every ask's `answer`, and nested under `within` — once each, in
 * document order.
 */
export function collectDensityTextMatchers(targets: DensityTargets): DensityMatcher[] {
  const found: DensityMatcher[] = [];
  for (const c of targets.classify) visitMatcher(c.match, found);
  for (const b of targets.blocks) visitMatcher(b.match, found);
  for (const role of targets.roles) {
    for (const ask of role.asks) {
      if (ask.answer === null) continue;
      const answers = Array.isArray(ask.answer) ? ask.answer : [ask.answer];
      for (const m of answers) visitMatcher(m, found);
    }
  }
  const seen = new Set<string>();
  return found.filter((m) => {
    const key = densityMatcherKey(m);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Capture-time evaluation of `text` fields. `texts` holds each item's text,
 * or `null` where it could not be read (a redacted item): those are counted in
 * `unevaluated`, so an empty `ids` list beside a nonzero count is never read
 * as "the text is not on the page".
 */
export function evaluateDensityTextMatchers(
  texts: ReadonlyArray<{ id: string; text: string | null }>,
  matchers: readonly DensityMatcher[]
): Record<string, DensityTextMatchRecord> {
  const out: Record<string, DensityTextMatchRecord> = {};
  const unevaluated = texts.filter((t) => t.text === null).length;
  for (const m of matchers) {
    if (m.text === undefined) continue;
    const needle = m.text;
    out[densityMatcherKey(m)] = {
      ids: texts
        .filter((t) => t.text !== null && densityTextSatisfies(t.text, needle))
        .map((t) => t.id),
      unevaluated,
    };
  }
  return out;
}

/** Why a matcher selected nothing that can be relied on. */
export type DensityUnresolvedReason =
  /** Every field was evaluable and together they selected no item. */
  | 'no-match'
  /** The matcher has a `text` field this capture did not evaluate (it was taken without these targets). */
  | 'text-not-captured'
  /** The matcher has `within`, and this capture's parent links are not resolved. */
  | 'structure-not-resolved';

export type DensityMatchResult =
  | {
      status: 'resolved';
      /** Matched item ids, in capture order. Never empty. */
      ids: string[];
      /** Items the other fields select whose text was unreadable when a `text` field was evaluated; they may also match. */
      textUnevaluated: number;
    }
  | { status: 'unresolved'; reason: DensityUnresolvedReason; textUnevaluated: number };

function globToRegExp(glob: string): RegExp {
  let source = '^';
  for (const ch of glob) {
    if (ch === '*') source += '.*';
    else if (ch === '?') source += '.';
    else source += ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  // `u`: `?` is one character (code point), not one UTF-16 unit.
  return new RegExp(source + '$', 'su');
}

/** Apply `matcher` to `capture`. */
export function resolveDensityMatcher(
  capture: DensityCapture,
  matcher: DensityMatcher
): DensityMatchResult {
  let textUnevaluated = 0;
  let ownUnevaluated = 0;
  let innerUnevaluated = 0;
  let textIds: Set<string> | null = null;
  if (matcher.text !== undefined) {
    const record = capture.textMatches[densityMatcherKey(matcher)];
    if (!record) return { status: 'unresolved', reason: 'text-not-captured', textUnevaluated: 0 };
    textIds = new Set(record.ids);
    ownUnevaluated = record.unevaluated;
    textUnevaluated = ownUnevaluated;
  }

  let withinIds: Set<string> | null = null;
  if (matcher.within) {
    if (!capture.structureResolved) {
      return { status: 'unresolved', reason: 'structure-not-resolved', textUnevaluated };
    }
    const inner = resolveDensityMatcher(capture, matcher.within);
    // A container whose text was unread may hold items this matcher selects,
    // so its count carries out whole.
    innerUnevaluated = inner.textUnevaluated;
    textUnevaluated = Math.max(textUnevaluated, innerUnevaluated);
    if (inner.status === 'unresolved') {
      return { status: 'unresolved', reason: inner.reason, textUnevaluated };
    }
    withinIds = new Set(inner.ids);
  }

  const parentOf = new Map<string, string | null>();
  for (const item of capture.items) parentOf.set(item.id, item.parent);
  const hasAncestorIn = (id: string, set: Set<string>): boolean => {
    const seen = new Set<string>();
    let cur = parentOf.get(id) ?? null;
    while (cur !== null && !seen.has(cur)) {
      if (set.has(cur)) return true;
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
    return false;
  };

  const idSet = matcher.ids ? new Set(matcher.ids) : null;
  const glob = matcher.idGlob !== undefined ? globToRegExp(matcher.idGlob) : null;
  // `item.role` is stored by `densityRoleForMatching`, and the declared role is
  // read by the same rule (core's `requestedRole` is the same function on both
  // sides), so a role a capture REPORTS finds its own item again: `Navigation`
  // and `x-custom navigation` both name navigation. The schema refuses a blank
  // declared role.
  const role = matcher.role !== undefined ? densityRoleForMatching(matcher.role) : undefined;
  // Every field but `text`: what the item is, and where.
  const structural = (item: DensityCapture['items'][number]): boolean => {
    if (idSet && !idSet.has(item.id)) return false;
    if (matcher.idPrefix !== undefined && !item.id.startsWith(matcher.idPrefix)) return false;
    if (glob && !glob.test(item.id)) return false;
    if (role !== undefined && (role === null || item.role !== role)) return false;
    if (matcher.tag !== undefined && item.tag !== matcher.tag.toLowerCase()) return false;
    if (withinIds && !hasAncestorIn(item.id, withinIds)) return false;
    return true;
  };
  const ids = capture.items
    .filter((item) => structural(item) && (textIds === null || textIds.has(item.id)))
    .map((item) => item.id);
  if (textIds !== null && ownUnevaluated > 0) {
    // Only an unread item the other fields select could also match: a
    // redacted item elsewhere on the page says nothing about this matcher.
    // An item's text was unread exactly when its `chars` is null; the
    // record's count stays the ceiling.
    const unread = capture.items.filter((item) => item.chars === null && structural(item)).length;
    textUnevaluated = Math.max(Math.min(ownUnevaluated, unread), innerUnevaluated);
  }

  return ids.length > 0
    ? { status: 'resolved', ids, textUnevaluated }
    : { status: 'unresolved', reason: 'no-match', textUnevaluated };
}

/**
 * Apply each of `matchers` (an ask's `answer` list). `ids` is the union of the
 * resolved members in capture order; `results` keeps every member's own answer,
 * so a caller can tell a list that resolved in full from one that resolved in
 * part.
 */
export function resolveDensityMatchers(
  capture: DensityCapture,
  matchers: readonly DensityMatcher[]
): { ids: string[]; results: DensityMatchResult[] } {
  const results = matchers.map((m) => resolveDensityMatcher(capture, m));
  const union = new Set<string>();
  for (const r of results) if (r.status === 'resolved') r.ids.forEach((id) => union.add(id));
  return { ids: capture.items.filter((i) => union.has(i.id)).map((i) => i.id), results };
}
