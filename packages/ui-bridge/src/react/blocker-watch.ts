/**
 * Watchers for an `opacity: 0` ancestor that `useAutoRegister`'s observer and
 * fade listeners cannot hear.
 *
 * The discovery gates refuse an element an ancestor paints away
 * (`core/composed-tree.ts` `paintedAwayByAncestor`), and the hook re-reads a
 * refused element when something it hears changes: an attribute under its
 * root (the `MutationObserver`), or an opacity transition or a CSS animation
 * ending under its root (the capture-phase fade listeners). Two places on a
 * paint-parent chain are outside all of that:
 *
 * - The root itself, or ABOVE it: `<body>` (the default root), `<html>`, or
 *   an app-shell element above a custom root. An anti-flicker snippet hides
 *   the page that way: a class on `<html>`, or a `<style>body{opacity:0}</style>`
 *   in `<head>` that is later removed. The root's own attributes are observed,
 *   but a stylesheet change in `<head>` is not.
 * - INSIDE a shadow tree: a light-DOM control slotted under a shadow-internal
 *   wrapper. The observer does not enter shadow trees, and a `transitionend`
 *   there is not composed, so it never reaches the root.
 *
 * Each visibility pass hands its memo to {@link BlockerWatch.note}, which reads
 * the blockers from it with no style read (`opacityBlockers`) and arms a
 * watcher for each such place a blocker sits in. A watcher's notification
 * calls `onChange` (the hook's debounced full rescan). A watcher is disarmed by
 * the first COMPLETE pass (one that read every candidate under the root) that
 * finds no blocker in its place; a partial pass (a mutation batch, a flush)
 * reads too few candidates to prove one gone, so it only arms. A page with no
 * such refusal arms nothing.
 */

import { composedAncestry, opacityBlockers, shadowRootOf } from '../core/composed-tree';

export interface BlockerWatch {
  /**
   * Arm a watcher for each place outside the root's light subtree that holds a
   * blocker in `memo` (a visibility pass's memo), and when `complete`, disarm
   * each watcher whose place holds none.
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

/**
 * Watch the root's ancestors (each one's attributes), `<head>` (a stylesheet
 * added, removed or edited) and the document's fade ends on those ancestors.
 */
function armAboveRoot(root: HTMLElement, onChange: () => void): () => void {
  const doc = root.ownerDocument;
  const ancestors = composedAncestry(root).slice(1);
  const observer = new MutationObserver(onChange);
  for (const ancestor of ancestors) observer.observe(ancestor, { attributes: true });
  if (doc.head) {
    observer.observe(doc.head, { childList: true, subtree: true, characterData: true });
  }
  const removeFadeEnd = onFadeEnd(doc, (event) => {
    if (isFadeEnd(event) && ancestors.includes(event.target as Element)) onChange();
  });
  return () => {
    observer.disconnect();
    removeFadeEnd();
  };
}

/** Watch everything in `shadow`: its mutations and its (non-composed) fade ends. */
function armShadowRoot(shadow: ShadowRoot, onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(shadow, {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true,
  });
  const removeFadeEnd = onFadeEnd(shadow, (event) => {
    if (isFadeEnd(event)) onChange();
  });
  return () => {
    observer.disconnect();
    removeFadeEnd();
  };
}

/** The watch for the hook rooted at `root`; `onChange` runs on any notification. */
export function createBlockerWatch(root: HTMLElement, onChange: () => void): BlockerWatch {
  let disarmAbove: (() => void) | null = null;
  const shadows = new Map<ShadowRoot, () => void>();

  return {
    note(memo, complete) {
      let above = false;
      const inShadows = new Set<ShadowRoot>();
      const blockers = memo ? opacityBlockers(memo) : [];
      if (blockers.length > 0) {
        let ancestry: Set<Element> | undefined;
        for (const blocker of blockers) {
          // Below the root: the root observer and fade listeners hear it.
          if (blocker !== root && root.contains(blocker)) continue;
          const shadow = shadowRootOf(blocker);
          if (shadow) {
            inShadows.add(shadow);
            continue;
          }
          ancestry ??= new Set(composedAncestry(root));
          if (ancestry.has(blocker)) above = true;
        }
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
      disarmAbove?.();
      disarmAbove = null;
      for (const disarm of shadows.values()) disarm();
      shadows.clear();
    },
  };
}
