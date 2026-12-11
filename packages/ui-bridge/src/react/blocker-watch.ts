/**
 * Watchers for an `opacity: 0` ancestor whose lifting the discovery observers
 * cannot hear: `useAutoRegister`'s, and the injected seeder's
 * (`injected/seed-registry.ts` `observeAndSeed`).
 *
 * The discovery gates refuse an element an ancestor paints away
 * (`core/composed-tree.ts` `paintedAwayByAncestor`), and discovery reads a
 * refused element again when something it hears changes: an attribute under
 * its root (its `MutationObserver`), or, in the hook, an opacity transition or
 * a CSS animation ending under its root (capture-phase fade listeners). Three
 * kinds of change are outside all of that:
 *
 * - A STYLESHEET in `<head>` that hides a blocker anywhere, under the root or
 *   not. Anti-flicker snippets lift their hide this way: Adobe at.js removes
 *   the `<style>` it added (`body { opacity: 0 }`, or a region such as
 *   `#container-1 { opacity: 0 }`). Only the REMOVAL of a `<style>` or a
 *   stylesheet `<link>`, or a change to a `<link>`'s `disabled` or `href`
 *   attribute or either one's `media` attribute, is heard. An addition, and
 *   text a CSS-in-JS library appends to a `<style>`, are not: such a library
 *   may append as components mount, and a control an added rule reveals is
 *   read by the next scan. Disabling a `<style>` (its `disabled` property or
 *   its sheet's), or editing a sheet through the CSSOM, changes no attribute
 *   and is not heard either.
 * - A blocker that is the root itself or ABOVE it: `<body>` (the default
 *   root), `<html>` (Google Optimize's `async-hide` class), an app-shell
 *   element above a custom root. Each of the root's ancestors' attributes is
 *   observed, and the document's fade ends on those ancestors are heard.
 * - A blocker INSIDE a shadow tree: a light-DOM control slotted under a
 *   shadow-internal wrapper. The root's observer does not enter shadow trees,
 *   and a `transitionend` there is not composed, so it never reaches the root.
 *   The shadow root's attribute changes, a node added to or removed from it
 *   that is or holds a `<style>`, a `<link>` or a `<slot>` (a faded wrapper
 *   swapped for a new one), its fade ends, and its HOST's attributes (a
 *   `:host([open])` reveal) are heard. Text and other node churn is not.
 *
 * Each visibility pass hands its memo to {@link BlockerWatch.note}, which reads
 * the blockers from it with no style read (`opacityBlockers`) and arms the
 * watcher for each kind its blockers need: `<head>` for any blocker, the
 * ancestors for one at or above the root, a shadow root's for one inside it. A
 * notification calls `onChange` (the caller's rescan). A watcher is disarmed by
 * the first COMPLETE pass (one that read every candidate under the root) that
 * finds no blocker of its kind; a partial pass (a mutation batch, a flush)
 * reads too few candidates to prove one gone, so it only arms. A shadow
 * watcher whose host left the document is released by any pass. A page with
 * no ancestor refusal arms nothing.
 */

import { composedAncestry, opacityBlockers, shadowRootOf } from '../core/composed-tree';

export interface BlockerWatch {
  /**
   * Arm the watchers the blockers in `memo` (a visibility pass's memo) need,
   * release any shadow watcher whose host is disconnected, and when
   * `complete`, disarm each watcher no blocker needs.
   */
  note(memo: ReadonlyMap<Element, number> | undefined, complete: boolean): void;
  /** Disarm everything. */
  dispose(): void;
}

/**
 * Whether `event` is the end of a fade: an `animationend`, or a
 * `transitionend` of `opacity` (a `transform` or `color` transition ending
 * changes no visibility).
 */
export function isFadeEnd(event: Event): boolean {
  if (event.type === 'animationend') return true;
  return event.type === 'transitionend' && (event as TransitionEvent).propertyName === 'opacity';
}

const FADE_END_EVENTS = ['transitionend', 'animationend'] as const;

/** Listen for fade ends on `target` in the capture phase; returns the remover. */
function onFadeEnd(target: EventTarget, handler: (event: Event) => void): () => void {
  for (const type of FADE_END_EVENTS) target.addEventListener(type, handler, true);
  return () => {
    for (const type of FADE_END_EVENTS) target.removeEventListener(type, handler, true);
  };
}

const SHEET_SELECTOR = 'style, link[rel~="stylesheet"]';

/**
 * What a shadow tree can add or remove to change a slotted control's paint
 * chain: a stylesheet, or a `<slot>` (moved under a new wrapper).
 */
const SHADOW_NODE_SELECTOR = `${SHEET_SELECTOR}, slot`;

/** Whether `node` is, or holds, an element `selector` matches. */
function isOrHolds(node: Node, selector: string): boolean {
  if (node.nodeType !== 1 /* ELEMENT_NODE */) return false;
  const element = node as Element;
  return element.matches(selector) || element.querySelector(selector) !== null;
}

const isOrHoldsSheet = (node: Node): boolean => isOrHolds(node, SHEET_SELECTOR);
const isOrHoldsShadowNode = (node: Node): boolean => isOrHolds(node, SHADOW_NODE_SELECTOR);

/**
 * Watch `<head>` for a stylesheet that may have hidden a blocker going away:
 * a `<style>` or stylesheet `<link>` removed, a `<link>`'s `disabled` or
 * `href` attribute changed, or either one's `media` attribute. Additions,
 * text changes, and a `<style>` disabled through its property or its sheet
 * (no attribute changes) are not heard.
 */
function armHead(head: HTMLHeadElement, onChange: () => void): () => void {
  const observer = new MutationObserver((records) => {
    const lifts = records.some((record) =>
      record.type === 'attributes'
        ? (record.target as Element).matches(SHEET_SELECTOR)
        : Array.from(record.removedNodes).some(isOrHoldsSheet)
    );
    if (lifts) onChange();
  });
  observer.observe(head, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'media', 'href'],
  });
  return () => observer.disconnect();
}

/** Watch the root's ancestors' attributes, and the document's fade ends on them. */
function armAboveRoot(root: HTMLElement | SVGElement, onChange: () => void): () => void {
  const ancestors = composedAncestry(root).slice(1);
  const observer = new MutationObserver(onChange);
  for (const ancestor of ancestors) observer.observe(ancestor, { attributes: true });
  const removeFadeEnd = onFadeEnd(root.ownerDocument, (event) => {
    if (isFadeEnd(event) && ancestors.includes(event.target as Element)) onChange();
  });
  return () => {
    observer.disconnect();
    removeFadeEnd();
  };
}

/**
 * Watch a shadow root: its attribute changes, a node that is or holds a
 * `<style>`, `<link>` or `<slot>` added to or removed from it, its host's
 * attributes, and its (non-composed) fade ends.
 */
function armShadowRoot(shadow: ShadowRoot, onChange: () => void): () => void {
  const observer = new MutationObserver((records) => {
    const reveals = records.some(
      (record) =>
        record.type === 'attributes' ||
        Array.from(record.addedNodes).some(isOrHoldsShadowNode) ||
        Array.from(record.removedNodes).some(isOrHoldsShadowNode)
    );
    if (reveals) onChange();
  });
  observer.observe(shadow, { attributes: true, childList: true, subtree: true });
  observer.observe(shadow.host, { attributes: true });
  const removeFadeEnd = onFadeEnd(shadow, (event) => {
    if (isFadeEnd(event)) onChange();
  });
  return () => {
    observer.disconnect();
    removeFadeEnd();
  };
}

/** The watch for discovery rooted at `root`; `onChange` runs on any notification. */
export function createBlockerWatch(
  root: HTMLElement | SVGElement,
  onChange: () => void
): BlockerWatch {
  let disarmHead: (() => void) | null = null;
  let disarmAbove: (() => void) | null = null;
  const shadows = new Map<ShadowRoot, () => void>();

  return {
    note(memo, complete) {
      // A removed host's shadow tree is not held, whatever pass this is.
      for (const [shadow, disarm] of shadows) {
        if (shadow.host.isConnected) continue;
        disarm();
        shadows.delete(shadow);
      }

      let above = false;
      const inShadows = new Set<ShadowRoot>();
      const blockers = memo ? opacityBlockers(memo) : [];
      let ancestry: Set<Element> | undefined;
      for (const blocker of blockers) {
        // Below the root: the root observer and fade listeners hear it.
        if (blocker !== root && root.contains(blocker)) continue;
        const shadow = shadowRootOf(blocker);
        if (shadow) {
          if (shadow.host.isConnected) inShadows.add(shadow);
          continue;
        }
        ancestry ??= new Set(composedAncestry(root));
        if (ancestry.has(blocker)) above = true;
      }

      const head = root.ownerDocument.head;
      if (blockers.length > 0 && !disarmHead && head) {
        disarmHead = armHead(head, onChange);
      } else if (complete && blockers.length === 0 && disarmHead) {
        disarmHead();
        disarmHead = null;
      }

      if (above && !disarmAbove) {
        disarmAbove = armAboveRoot(root, onChange);
      } else if (complete && !above && disarmAbove) {
        disarmAbove();
        disarmAbove = null;
      }

      for (const shadow of inShadows) {
        if (!shadows.has(shadow)) shadows.set(shadow, armShadowRoot(shadow, onChange));
      }
      if (complete) {
        for (const [shadow, disarm] of shadows) {
          if (inShadows.has(shadow)) continue;
          disarm();
          shadows.delete(shadow);
        }
      }
    },
    dispose() {
      disarmHead?.();
      disarmHead = null;
      disarmAbove?.();
      disarmAbove = null;
      for (const disarm of shadows.values()) disarm();
      shadows.clear();
    },
  };
}
