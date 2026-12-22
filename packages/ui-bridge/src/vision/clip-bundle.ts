/**
 * The clip measurer as a browser script, built to one self-contained IIFE
 * (`dist/vision/clip.global.js`, published as `./vision/clip.global.js`). A
 * producer that hands vision-core a snapshot of a page injects it (Playwright
 * `addInitScript` / `addScriptTag`) and sends each element's entry as its
 * `clip`, so the snapshot carries the very measurement the tab's `no_clipping`
 * reads.
 *
 * It installs one function and reads nothing until it is called.
 */

import {
  boxOf,
  clipOf,
  elementName,
  wireClipOf,
  type StyleReader,
  type WireClip,
} from './clip-measure';

declare global {
  interface Window {
    /**
     * Measure the clip of every element in the document carrying
     * `idAttribute`, keyed by its value. The first element wins on a duplicate
     * id, and an empty id is no id. An element that generates no box is `{}`:
     * nothing clips it, so vision-core does not compare it even where the
     * snapshot holds a stale box for it.
     */
    __uiBridgeMeasureClips?: (idAttribute: string) => Record<string, WireClip>;
  }
}

window.__uiBridgeMeasureClips = (idAttribute) => {
  const styles = new Map<Element, CSSStyleDeclaration>();
  const style: StyleReader = (el) => {
    let st = styles.get(el);
    if (!st) {
      st = window.getComputedStyle(el);
      styles.set(el, st);
    }
    return st;
  };
  const describe = (el: Element): string =>
    elementName(el, el.getAttribute(idAttribute) || undefined);
  const clips = new Map<string, WireClip>();
  for (const el of document.querySelectorAll(`[${CSS.escape(idAttribute)}]`)) {
    const id = el.getAttribute(idAttribute);
    if (!id || clips.has(id)) continue;
    clips.set(id, wireClipOf(boxOf(el) ? clipOf(el, { style, describe }) : null));
  }
  return Object.fromEntries(clips);
};
