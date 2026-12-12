/**
 * Test-only typed stylesheet fakes (plan
 * `2026-12-10-ui-bridge-test-escape-census-counts-as-never-and-pins-boundaries-per-file`).
 *
 * jsdom parses no `@container`, `@scope`, `@import` or `@property`, and has no
 * cross-origin sheets, so the design-token tests hand the stylesheet walk rule
 * lists jsdom cannot produce. Each sheet here is a REAL `CSSStyleSheet` (from a
 * detached `<style>`), so it carries every member the type declares; only its
 * `cssRules` read is replaced. The list and the media query list are classes
 * implementing the DOM interfaces, so nothing is cast.
 */

export interface FakeSheetInit {
  /** The rules the walk reads, or a reader (one that throws models a cross-origin sheet). */
  cssRules?: readonly object[] | (() => readonly object[]);
  /** The sheet's media query text (e.g. `print`). */
  media?: string;
  /** Whether the sheet is disabled. */
  disabled?: boolean;
}

/** A real `CSSStyleSheet` whose `cssRules` are `init.cssRules`. */
export function fakeSheet(init: FakeSheetInit = {}): CSSStyleSheet {
  const owner = document.createElement('style');
  document.head.appendChild(owner);
  const sheet = owner.sheet;
  owner.remove();
  if (!sheet) throw new Error('fakeSheet: jsdom gave the <style> no sheet');
  // jsdom's sheet carries no working `MediaList`: state the one member the walk reads.
  if (init.media !== undefined) {
    Object.defineProperty(sheet, 'media', {
      configurable: true,
      value: { mediaText: init.media },
    });
  }
  if (init.disabled) sheet.disabled = true;
  const rules = init.cssRules ?? [];
  Object.defineProperty(sheet, 'cssRules', {
    configurable: true,
    get: typeof rules === 'function' ? rules : () => rules,
  });
  return sheet;
}

/** A sheet whose `cssRules` read throws `SecurityError`, as a cross-origin sheet's does. */
export function crossOriginSheet(): CSSStyleSheet {
  return fakeSheet({
    cssRules: () => {
      throw new DOMException('cross-origin stylesheet', 'SecurityError');
    },
  });
}

class FakeStyleSheetList implements StyleSheetList {
  [index: number]: CSSStyleSheet;
  readonly length: number;
  readonly #sheets: readonly CSSStyleSheet[];

  constructor(sheets: readonly CSSStyleSheet[]) {
    this.#sheets = sheets;
    this.length = sheets.length;
    sheets.forEach((sheet, i) => {
      this[i] = sheet;
    });
  }

  item(index: number): CSSStyleSheet | null {
    return this.#sheets[index] ?? null;
  }

  [Symbol.iterator]() {
    return this.#sheets.values();
  }
}

/** A `StyleSheetList` over `sheets`, for `vi.spyOn(document, 'styleSheets', 'get')`. */
export function styleSheetList(sheets: readonly CSSStyleSheet[]): StyleSheetList {
  return new FakeStyleSheetList(sheets);
}

class FakeMediaQueryList extends EventTarget implements MediaQueryList {
  onchange: MediaQueryList['onchange'] = null;

  constructor(
    readonly media: string,
    readonly matches: boolean
  ) {
    super();
  }

  addListener(): void {}

  removeListener(): void {}
}

/** A `window.matchMedia` whose answer for each query is `matches(query)`. */
export function fakeMatchMedia(
  matches: (query: string) => boolean
): (query: string) => MediaQueryList {
  return (query) => new FakeMediaQueryList(query, matches(query));
}
