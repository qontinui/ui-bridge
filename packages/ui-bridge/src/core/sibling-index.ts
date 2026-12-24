/**
 * Where an element sits among its siblings, with a per-pass memo.
 *
 * Fingerprints (repeat-pattern detection) and identifiers (XPath positions,
 * `:nth-child` selectors) both locate an element among its parent's children.
 * Doing that by scanning `parent.children` for every element makes a loop over
 * N siblings quadratic — 500 `<td>` in one `<tr>` cost 7.6 s per snapshot under
 * jsdom, whose `HTMLCollection` proxy makes each scan expensive. Inside
 * {@link withSiblingIndexPass} each parent's children are indexed once and the
 * index is shared by every read in the pass; outside one, each read indexes the
 * parent afresh, which answers exactly the same.
 */

import { classString } from './class-name';
import { cssStringBody } from './selector-literals';

/**
 * An element's place in one grouping of its siblings: the group's members in
 * document order, and the element's 0-based index among them.
 */
export interface SiblingSlot {
  readonly group: readonly Element[];
  readonly index: number;
}

/**
 * A parent's children, indexed up to three ways. Each family is built on its
 * first read, so a read outside a pass scans the children only for what it
 * asks.
 */
interface ChildIndex {
  /** 0-based position among all children. */
  position?: Map<Element, number>;
  /** Slot among the children sharing its `tagName`. */
  byTag?: Map<Element, SiblingSlot>;
  /** Slot among the children sharing its `tagName` and class string. */
  byTagAndClass?: Map<Element, SiblingSlot>;
}

/**
 * The child-index memo of the synchronous pass in progress, or undefined
 * outside one. See {@link withSiblingIndexPass}.
 */
let activeChildIndexes: Map<Element, ChildIndex> | undefined;

/** An attribute `generateXPath` anchors on. */
export type AnchorAttribute = 'data-testid' | 'id';

/** Bearers per value of each anchor attribute in one tree, memoised for the pass. */
let activeAnchorCounts: Map<Node, Map<AnchorAttribute, Map<string, number>>> | undefined;

/**
 * Run `fn` (SYNCHRONOUSLY: never across an await or a yield, because the memo
 * holds one moment of the DOM) as one sibling-index pass. Every sibling read
 * inside it shares one index per parent, so a loop over N siblings indexes
 * their parent once instead of N times. Nested passes share the outermost
 * one's memo.
 */
export function withSiblingIndexPass<T>(fn: () => T): T {
  if (activeChildIndexes) return fn();
  activeChildIndexes = new Map();
  activeAnchorCounts = new Map();
  try {
    return fn();
  } finally {
    activeChildIndexes = undefined;
    activeAnchorCounts = undefined;
  }
}

/**
 * Whether at most one element under `element`'s root node carries `value` in
 * `attribute`, so that a `//` XPath step on it can only name one element.
 */
export function isUniqueAnchor(
  element: Element,
  attribute: AnchorAttribute,
  value: string
): boolean {
  const root = element.getRootNode() as Element | Document | DocumentFragment;
  if (!activeAnchorCounts) {
    return root.querySelectorAll(`[${attribute}="${cssStringBody(value)}"]`).length <= 1;
  }
  let byAttribute = activeAnchorCounts.get(root);
  if (!byAttribute) {
    byAttribute = new Map();
    activeAnchorCounts.set(root, byAttribute);
  }
  let counts = byAttribute.get(attribute);
  if (!counts) {
    counts = new Map();
    for (const bearer of Array.from(root.querySelectorAll(`[${attribute}]`))) {
      const v = bearer.getAttribute(attribute) as string;
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    byAttribute.set(attribute, counts);
  }
  return (counts.get(value) ?? 0) <= 1;
}

/** `parent`'s index in the pass memo, or a fresh one outside a pass. */
function childIndexOf(parent: Element): ChildIndex {
  if (!activeChildIndexes) return {};
  let index = activeChildIndexes.get(parent);
  if (!index) {
    index = {};
    activeChildIndexes.set(parent, index);
  }
  return index;
}

/** Group `parent`'s children by `key`, in document order. */
function groupChildren(
  parent: Element,
  key: (child: Element) => string
): Map<Element, SiblingSlot> {
  const groups = new Map<string, Element[]>();
  const slots = new Map<Element, SiblingSlot>();
  for (const child of Array.from(parent.children)) {
    const k = key(child);
    let group = groups.get(k);
    if (!group) {
      group = [];
      groups.set(k, group);
    }
    slots.set(child, { group, index: group.length });
    group.push(child);
  }
  return slots;
}

/** `child`'s 0-based position among all of `parent`'s children, or -1. */
export function childPosition(parent: Element, child: Element): number {
  const index = childIndexOf(parent);
  index.position ??= new Map(Array.from(parent.children, (c, i) => [c, i]));
  return index.position.get(child) ?? -1;
}

/** `child`'s slot among `parent`'s children with the same `tagName`. */
export function sameTagSlot(parent: Element, child: Element): SiblingSlot | undefined {
  const index = childIndexOf(parent);
  index.byTag ??= groupChildren(parent, (c) => c.tagName);
  return index.byTag.get(child);
}

/**
 * Separates the tag from the class string in a group key. No element name can
 * contain U+0000 (the parser replaces it and `createElement` rejects it), so
 * the first separator always ends the tag and two different (tag, class)
 * pairs never share a key — unlike a printable separator such as `|`, which a
 * parser-created tag like `<div|a>` may contain.
 */
const KEY_SEPARATOR = '\u0000';

/** `child`'s slot among `parent`'s children with the same `tagName` and class string. */
export function sameTagAndClassSlot(parent: Element, child: Element): SiblingSlot | undefined {
  const index = childIndexOf(parent);
  index.byTagAndClass ??= groupChildren(
    parent,
    (c) => `${c.tagName}${KEY_SEPARATOR}${classString(c)}`
  );
  return index.byTagAndClass.get(child);
}
