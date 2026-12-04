/**
 * The base a page paints on: ONE resolver shared by `contrast_meets_wcag`
 * (`vision/dom-assertions.ts`) and the quality metrics' backdrop reader
 * (`ai/design-backdrop.ts`), so the two cannot disagree about what is under
 * an all-transparent chain.
 *
 * The browser always paints the canvas: the root's background, else the
 * body's (one of them is propagated to the canvas), over the `Canvas` system
 * colour of the root's used `color-scheme`. A root or body background the DOM
 * cannot read (an image, an unparseable colour) is an unreadable base.
 */

import { compositeOver, parseColor, type RGBA } from '../specs/color-utils';

/** Chrome's `Canvas` system colours, light and dark. */
export const CANVAS_LIGHT: RGBA = { r: 255, g: 255, b: 255, a: 1 };
export const CANVAS_DARK: RGBA = { r: 18, g: 18, b: 18, a: 1 };

/** The style fields the canvas resolution reads. */
export type CanvasStyle = Pick<
  CSSStyleDeclaration,
  'backgroundColor' | 'backgroundImage' | 'colorScheme'
>;

/** Reads an element's computed style; lets a caller keep its own style cache. */
export type CanvasStyleReader = (el: Element) => CanvasStyle;

/**
 * The page base. `color`: an opaque colour, from the root's or body's own
 * background (composited over the scheme's Canvas colour) or, when neither
 * paints, the scheme's Canvas colour itself (`canvasDefault`). `unreadable`:
 * the root or body background is an image or a colour outside the colour
 * grammar.
 */
export type PageCanvas =
  | {
      kind: 'color';
      rgba: RGBA;
      from: 'root' | 'body' | 'canvasDefault';
      scheme: 'light' | 'dark';
    }
  | { kind: 'unreadable'; reason: 'image' | 'unparseable'; from: 'root' | 'body' };

/**
 * Whether a computed `background-image` paints an image. A browser computes
 * `none` for no image; an empty value (an environment that does not compute
 * the property, such as jsdom) is no image either.
 */
export function hasBackgroundImage(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const v = value.trim().toLowerCase();
  return v !== '' && v !== 'none';
}

/**
 * A computed `background-color` as a colour: an empty value (an environment
 * that does not compute the property) is transparent; anything else goes
 * through the one colour grammar, `null` when it is outside it. Shared by the
 * canvas resolution and the backdrop walk so both read `''` the same way.
 */
export function readBackgroundColor(value: unknown): RGBA | null {
  if (typeof value === 'string' && value.trim() === '') return { r: 0, g: 0, b: 0, a: 0 };
  return parseColor(value);
}

function defaultReader(doc: Document): CanvasStyleReader {
  const view = doc.defaultView ?? window;
  return (el) => view.getComputedStyle(el);
}

/** Whether the root's used colour scheme is dark (its `color-scheme`, else the meta tag). */
export function prefersDarkCanvas(
  doc: Document,
  readStyle: CanvasStyleReader = defaultReader(doc)
): boolean {
  let tokens = (readStyle(doc.documentElement).colorScheme ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0 || tokens.includes('normal')) {
    const meta = doc.querySelector('meta[name="color-scheme"]');
    tokens = (meta?.getAttribute('content') ?? '')
      .toLowerCase()
      .split(/[\s,]+/)
      .filter(Boolean);
  }
  const dark = tokens.includes('dark');
  const light = tokens.includes('light');
  if (dark && !light) return true;
  if (dark && light) {
    const view = doc.defaultView;
    return typeof view?.matchMedia === 'function'
      ? view.matchMedia('(prefers-color-scheme: dark)').matches
      : false;
  }
  return false;
}

/** The base the page paints on (see the module doc). */
export function pageCanvas(
  doc: Document,
  readStyle: CanvasStyleReader = defaultReader(doc)
): PageCanvas {
  const scheme = prefersDarkCanvas(doc, readStyle) ? 'dark' : 'light';
  const base = scheme === 'dark' ? CANVAS_DARK : CANVAS_LIGHT;
  const layers: Array<[Element | null, 'root' | 'body']> = [
    [doc.documentElement, 'root'],
    [doc.body, 'body'],
  ];
  for (const [el, from] of layers) {
    if (!el) continue;
    const st = readStyle(el);
    const bg = readBackgroundColor(st.backgroundColor);
    if (!bg) return { kind: 'unreadable', reason: 'unparseable', from };
    if (hasBackgroundImage(st.backgroundImage))
      return { kind: 'unreadable', reason: 'image', from };
    if (bg.a > 0) return { kind: 'color', rgba: compositeOver(bg, base), from, scheme };
  }
  return { kind: 'color', rgba: { ...base }, from: 'canvasDefault', scheme };
}
