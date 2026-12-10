/**
 * Text visibility (plan 2026-10-13-image-generation-and-visual-judgment,
 * Phase 16 step 1): hide every glyph, then restore EXACTLY.
 *
 * jsdom renders nothing, so these tests pin what is written and what is put
 * back — the DOM text and the computed styles — and the real-Chromium smoke
 * in ui-bridge-wrapper (`inject-cli-text-visibility-smoke.test.ts`) pins the
 * pixels.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TEXT_VISIBILITY_TTL_MS,
  resetTextVisibilityForTest,
  setTextVisibility,
  textHidden,
  validateTextVisibilityRequest,
  type TextVisibilityFailure,
  type TextVisibilityHideSuccess,
  type TextVisibilityRestore,
  type TextVisibilityShowSuccess,
} from './text-visibility';

beforeEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

afterEach(() => {
  resetTextVisibilityForTest();
  vi.useRealTimers();
});

function hide(extra: Record<string, unknown> = {}): TextVisibilityHideSuccess {
  const res = setTextVisibility({ hidden: true, ...extra });
  if (!res.success || !res.hidden) throw new Error(`hide failed: ${JSON.stringify(res)}`);
  return res;
}

function show(): TextVisibilityShowSuccess {
  const res = setTextVisibility({ hidden: false });
  if (!res.success || res.hidden) throw new Error(`show failed: ${JSON.stringify(res)}`);
  if (res.restore) expectVerdictFromCauses(res.restore, res.changed);
  return res;
}

/**
 * Whether every cause field of a restore is present. A restore another copy
 * of the SDK in the page made (an older one, under the same state schema) can
 * lack some, and this copy hands that one out as it is when nothing is hidden.
 */
function causeFieldsPresent(r: TextVisibilityRestore): boolean {
  return (
    typeof r.driftCount === 'number' &&
    typeof r.mismatchCount === 'number' &&
    typeof r.sheetStillAdopted === 'boolean' &&
    typeof r.sheetStillHasRules === 'boolean' &&
    typeof r.untrustedMarkers === 'number' &&
    typeof r.unrestorableMarkers === 'number'
  );
}

/** Every cause clear; `null` (unknown, never clear) when a cause field is absent. */
function causesClear(r: TextVisibilityRestore): boolean | null {
  if (!causeFieldsPresent(r)) return null;
  return (
    r.driftCount === 0 &&
    r.mismatchCount === 0 &&
    !r.sheetStillAdopted &&
    !r.sheetStillHasRules &&
    r.untrustedMarkers === 0 &&
    r.unrestorableMarkers === 0
  );
}

/**
 * Drift alone, read as a consumer tolerating drift must: drift, and every
 * OTHER cause field present and clear. `null` (unknown) when one is absent.
 */
function driftOnly(r: TextVisibilityRestore): boolean | null {
  if (!causeFieldsPresent(r)) return null;
  return (
    r.driftCount > 0 &&
    r.mismatchCount === 0 &&
    !r.sheetStillAdopted &&
    !r.sheetStillHasRules &&
    r.untrustedMarkers === 0 &&
    r.unrestorableMarkers === 0
  );
}

/**
 * A restore's verdict is its cause fields and nothing else (finding
 * feaccb18). Checked on every show in this file, so no scenario here makes a
 * restore unverified for a reason the reply does not name. A restore this
 * call made (`changed`) must carry every cause field; a last restore handed
 * out again may not, and then nothing can be concluded from its fields.
 */
function expectVerdictFromCauses(r: TextVisibilityRestore, madeByThisCall: boolean): void {
  const clear = causesClear(r);
  if (madeByThisCall) expect(clear, `cause fields missing: ${JSON.stringify(r)}`).not.toBeNull();
  if (clear !== null) expect(r.verified, JSON.stringify(r)).toBe(clear);
}

/** Every element's full computed style, as a comparable value. */
function computedSnapshot(root: ParentNode = document.body): Array<Record<string, string>> {
  return Array.from(root.querySelectorAll('*')).map((el) => {
    const cs = getComputedStyle(el);
    const out: Record<string, string> = {};
    for (let i = 0; i < cs.length; i++) {
      const prop = cs.item(i);
      out[prop] = `${cs.getPropertyValue(prop)}|${cs.getPropertyPriority(prop)}`;
    }
    return out;
  });
}

function inline(el: Element, prop: string): [string, string] {
  const style = (el as HTMLElement).style;
  return [style.getPropertyValue(prop), style.getPropertyPriority(prop)];
}

const PAGE = `
  <style>
    p.loud { color: rgb(200, 0, 0) !important; text-shadow: 1px 1px 2px black; }
    .boxed { border: 2px solid; color: rgb(10, 20, 30); }
    .fade { transition: color 0.3s ease; }
  </style>
  <section class="hero" style="background-image: url(/hero.png); padding: 4px">
    <h1 id="h" style="color: rgb(255, 255, 255) !important; margin: 0">Headline</h1>
    <p class="loud fade">Over the image</p>
    <button class="boxed" style="transition: color 1s, background-color 2s">Go</button>
    <span>no style attribute</span>
    <input id="in" placeholder="Search" value="typed">
    <svg width="40" height="20"><text id="t" x="0" y="15" style="fill: rgb(1, 2, 3)">svg</text>
      <path id="icon" d="M0 0" stroke="currentColor"></path></svg>
  </section>`;

// ---------------------------------------------------------------------------
// The core property: hide, then restore EXACTLY
// ---------------------------------------------------------------------------

describe('hide and exact restore', () => {
  it('restores the DOM byte for byte and every computed style, !important included', () => {
    document.body.innerHTML = PAGE;
    const domBefore = document.body.innerHTML;
    const computedBefore = computedSnapshot();

    const hidden = hide();
    expect(hidden.changed).toBe(true);
    expect(document.body.innerHTML).not.toBe(domBefore);

    const shown = show();
    expect(shown.changed).toBe(true);
    expect(shown.restore).toMatchObject({
      trigger: 'request',
      elements: hidden.coverage.elements,
      exact: hidden.coverage.elements,
      propertyLevel: 0,
      detached: 0,
      drift: [],
      verified: true,
    });
    expect(document.body.innerHTML).toBe(domBefore);
    expect(computedSnapshot()).toEqual(computedBefore);
    // An element that had no style attribute has none again (not `style=""`).
    expect(document.querySelector('span')!.hasAttribute('style')).toBe(false);
    // The original inline !important is back with its priority.
    expect(inline(document.getElementById('h')!, 'color')).toEqual([
      'rgb(255, 255, 255)',
      'important',
    ]);
    expect(textHidden()).toBe(false);
  });

  it('writes the glyph values inline with !important on every element', () => {
    document.body.innerHTML = PAGE;
    const res = hide();
    expect(res.coverage).toMatchObject({ scope: 'document', svgText: 1, shadowRoots: 0 });
    const els = Array.from(document.body.querySelectorAll('*')).filter(
      (el) => el.localName !== 'style'
    );
    // body plus every rendered descendant.
    expect(res.coverage.elements).toBe(els.length + 1);
    for (const el of [document.body, ...els]) {
      expect(inline(el, 'color')).toEqual(['transparent', 'important']);
      expect(inline(el, '-webkit-text-fill-color')).toEqual(['transparent', 'important']);
      expect(inline(el, 'text-shadow')).toEqual(['none', 'important']);
      expect(inline(el, 'transition-property')).toEqual(['none', 'important']);
    }
    // An inline !important original is overridden, not left winning.
    expect(inline(document.getElementById('h')!, 'color')).toEqual(['transparent', 'important']);
    // A stylesheet !important rule loses to the inline !important.
    expect(getComputedStyle(document.querySelector('p')!).color).toBe('rgba(0, 0, 0, 0)');
    // SVG text: fill and stroke too; a non-text SVG graphic keeps its paint.
    const t = document.getElementById('t')!;
    expect(inline(t, 'fill')).toEqual(['transparent', 'important']);
    expect(inline(t, 'stroke')).toEqual(['transparent', 'important']);
    expect(inline(document.getElementById('icon')!, 'fill')[0]).not.toBe('transparent');
    // Non-glyph inline styles are untouched.
    expect(inline(document.querySelector('section')!, 'padding')).toEqual(['4px', '']);
  });

  it('pins currentColor-derived paint (a border) to the colour it had', () => {
    document.body.innerHTML = PAGE;
    const button = document.querySelector('button')!;
    const before = getComputedStyle(button).getPropertyValue('border-top-color');
    expect(before).not.toBe('');
    const res = hide();
    expect(res.coverage.pinned).toBeGreaterThan(0);
    expect(inline(button, 'border-top-color')).toEqual([before, 'important']);
    expect(getComputedStyle(button).getPropertyValue('border-top-color')).toBe(before);
  });

  it('hides gradient text (background-clip: text) by removing the background its glyphs are', () => {
    document.body.innerHTML = `<style>.grad { background-image: linear-gradient(red, blue);
      background-clip: text; -webkit-text-fill-color: transparent }</style>
      <h2 class="grad">Gradient</h2>`;
    const res = hide();
    expect(res.coverage.backgroundClipText).toBe(1);
    const h2 = document.querySelector('h2')!;
    expect(inline(h2, 'background-image')).toEqual(['none', 'important']);
    show();
    expect(h2.hasAttribute('style')).toBe(false);
  });

  it('walks open shadow roots and restores inside them', () => {
    document.body.innerHTML = '<div id="host"></div>';
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<p style="color: red">in shadow</p>';
    const p = root.querySelector('p')!;
    const res = hide();
    expect(res.coverage.shadowRoots).toBe(1);
    expect(inline(p, 'color')).toEqual(['transparent', 'important']);
    show();
    expect(p.getAttribute('style')).toBe('color: red');
  });

  it('leaves non-rendering elements alone', () => {
    document.body.innerHTML = '<script type="x">1</script><template><p>t</p></template><p>x</p>';
    hide();
    expect(document.querySelector('script')!.hasAttribute('style')).toBe(false);
    expect(document.querySelector('template')!.hasAttribute('style')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Idempotence
// ---------------------------------------------------------------------------

describe('idempotence', () => {
  it('a second hide writes nothing and re-arms the TTL', () => {
    vi.useFakeTimers();
    document.body.innerHTML = PAGE;
    const first = hide({ ttlMs: 5_000 });
    const domHidden = document.body.innerHTML;
    vi.advanceTimersByTime(1_000);
    const second = hide({ ttlMs: 5_000 });
    expect(second.changed).toBe(false);
    expect(second.hiddenAt).toBe(first.hiddenAt);
    expect(second.expiresAt).toBe(first.expiresAt + 1_000);
    expect(second.coverage).toEqual(first.coverage);
    expect(document.body.innerHTML).toBe(domHidden);
  });

  it('a show with nothing hidden writes nothing and reports the last restore', () => {
    document.body.innerHTML = PAGE;
    const before = document.body.innerHTML;
    const none = show();
    expect(none).toMatchObject({ changed: false, restore: null });
    hide();
    const first = show();
    const again = show();
    expect(again.changed).toBe(false);
    expect(again.restore).toEqual(first.restore);
    expect(document.body.innerHTML).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// TTL
// ---------------------------------------------------------------------------

describe('TTL auto-restore', () => {
  it('restores by itself when the TTL lapses, and the next show says so', () => {
    vi.useFakeTimers();
    document.body.innerHTML = PAGE;
    const before = document.body.innerHTML;
    const res = hide({ ttlMs: 1_000 });
    expect(res.ttlMs).toBe(1_000);
    vi.advanceTimersByTime(999);
    expect(textHidden()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(textHidden()).toBe(false);
    expect(document.body.innerHTML).toBe(before);
    const late = show();
    expect(late.changed).toBe(false);
    expect(late.restore).toMatchObject({ trigger: 'ttl', verified: true });
  });

  it('a repeated hide pushes the deadline out', () => {
    vi.useFakeTimers();
    document.body.innerHTML = PAGE;
    hide({ ttlMs: 1_000 });
    vi.advanceTimersByTime(800);
    hide({ ttlMs: 1_000 });
    vi.advanceTimersByTime(800);
    expect(textHidden()).toBe(true);
    vi.advanceTimersByTime(200);
    expect(textHidden()).toBe(false);
  });

  it('defaults the TTL when none is given', () => {
    document.body.innerHTML = '<p>x</p>';
    expect(hide().ttlMs).toBe(DEFAULT_TEXT_VISIBILITY_TTL_MS);
  });

  it('a show cancels the TTL, so it never fires on a later hide', () => {
    vi.useFakeTimers();
    document.body.innerHTML = PAGE;
    hide({ ttlMs: 1_000 });
    show();
    hide({ ttlMs: 5_000 });
    vi.advanceTimersByTime(1_500);
    expect(textHidden()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The app keeps running while text is hidden
// ---------------------------------------------------------------------------

const flushObservers = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('an app that writes while text is hidden', () => {
  it('adopts the app’s newer value, re-asserts the hide, and restores property by property', async () => {
    document.body.innerHTML = '<p style="color: red; margin: 1px">x</p>';
    const p = document.querySelector('p')!;
    hide();
    p.style.color = 'green';
    p.style.setProperty('padding', '3px');
    await flushObservers();
    expect(inline(p, 'color')).toEqual(['transparent', 'important']);
    const res = show();
    // <body> untouched by the app: exact; the <p> the app rewrote: property-level.
    expect(res.restore).toMatchObject({ exact: 1, propertyLevel: 1, drift: [], verified: true });
    expect(inline(p, 'color')).toEqual(['green', '']);
    expect(inline(p, 'margin')).toEqual(['1px', '']);
    expect(inline(p, 'padding')).toEqual(['3px', '']);
    expect(inline(p, '-webkit-text-fill-color')).toEqual(['', '']);
    expect(inline(p, 'transition-property')).toEqual(['', '']);
  });

  it('a property-level restore gives back an original !important with its priority', async () => {
    document.body.innerHTML = '<p style="color: red !important; text-shadow: 1px 1px blue">x</p>';
    const p = document.querySelector('p')!;
    hide();
    // The app touches a property this control does not own.
    p.style.setProperty('margin', '2px');
    await flushObservers();
    const res = show();
    expect(res.restore).toMatchObject({ propertyLevel: 1, verified: true });
    expect(inline(p, 'color')).toEqual(['red', 'important']);
    expect(inline(p, 'text-shadow')[1]).toBe('');
    expect(inline(p, 'text-shadow')[0]).toContain('blue');
    expect(inline(p, 'margin')).toEqual(['2px', '']);
  });

  it('a write the hide never saw is drift: left as the app set it, never verified', () => {
    document.body.innerHTML = '<p style="color: red">x</p>';
    const p = document.querySelector('p')!;
    hide();
    p.style.setProperty('color', 'green', 'important');
    const res = show();
    expect(res.restore).toMatchObject({
      propertyLevel: 1,
      driftCount: 1,
      drift: [{ tag: 'p', properties: ['color'] }],
      verified: false,
    });
    expect(inline(p, 'color')).toEqual(['green', 'important']);
    expect(inline(p, 'text-shadow')).toEqual(['', '']);
  });

  it('hides an element added while hidden, and restores it to no style at all', async () => {
    document.body.innerHTML = '<div id="list"></div>';
    hide();
    const li = document.createElement('p');
    li.textContent = 'late';
    document.getElementById('list')!.appendChild(li);
    await flushObservers();
    expect(inline(li, 'color')).toEqual(['transparent', 'important']);
    const res = show();
    expect(res.restore!.verified).toBe(true);
    expect(li.hasAttribute('style')).toBe(false);
  });

  it('an element detached while hidden is restored too, so re-inserting it shows its own style', () => {
    document.body.innerHTML = '<p id="m" style="color: red">modal</p><p>kept</p><i>x</i>';
    const m = document.getElementById('m')!;
    const i = document.querySelector('i')!;
    hide();
    m.remove();
    i.remove();
    const res = show();
    expect(res.restore).toMatchObject({ detached: 2, verified: true });
    document.body.appendChild(m);
    document.body.appendChild(i);
    expect(m.getAttribute('style')).toBe('color: red');
    expect(i.hasAttribute('style')).toBe(false);
  });

  it('a parent and its child appended in one task are each recorded once (H1)', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    hide();
    const d = document.createElement('div');
    document.getElementById('root')!.appendChild(d);
    const span = document.createElement('span');
    span.textContent = 'late';
    d.appendChild(span);
    await flushObservers();
    expect(inline(span, 'color')).toEqual(['transparent', 'important']);
    const res = show();
    expect(res.restore).toMatchObject({ verified: true, drift: [] });
    expect(span.hasAttribute('style')).toBe(false);
    expect(d.hasAttribute('style')).toBe(false);
  });

  it('a node moved twice in one task is recorded once (H1)', async () => {
    document.body.innerHTML = '<div id="a"></div><div id="b"></div>';
    const first = hide();
    const em = document.createElement('em');
    em.textContent = 'moved';
    document.getElementById('a')!.appendChild(em);
    document.getElementById('b')!.appendChild(em);
    await flushObservers();
    const again = hide();
    expect(again.coverage.elements).toBe(first.coverage.elements + 1);
    expect(again.coverage.lateAdded).toBe(1);
    show();
    expect(em.hasAttribute('style')).toBe(false);
  });

  it('pins a late element’s currentColor border to the colour it inherits, not the hide (L1)', async () => {
    document.head.innerHTML = '<style>.b { border: 2px solid }</style>';
    document.body.innerHTML = '<div id="r" style="color: rgb(0, 0, 255)"></div>';
    const r = document.getElementById('r')!;
    hide();
    const hiddenAttr = r.getAttribute('style');
    const late = document.createElement('span');
    late.className = 'b';
    r.appendChild(late);
    await flushObservers();
    expect(inline(late, 'border-top-color')).toEqual(['rgb(0, 0, 255)', 'important']);
    // The ancestor's colour was put back only for that read.
    expect(r.getAttribute('style')).toBe(hiddenAttr);
    const res = show();
    expect(res.restore).toMatchObject({ exact: 3, verified: true });
    expect(r.getAttribute('style')).toBe('color: rgb(0, 0, 255)');
  });

  it('covers a body the app swaps in while text is hidden (L3)', async () => {
    document.body.innerHTML = '<p>old</p>';
    hide();
    const fresh = document.createElement('body');
    fresh.innerHTML = '<p id="n">new</p>';
    document.documentElement.replaceChild(fresh, document.body);
    await flushObservers();
    const p = document.getElementById('n')!;
    expect(inline(p, 'color')).toEqual(['transparent', 'important']);
    // Elements of a body added after that are seen too: the new body is watched.
    const later = document.createElement('b');
    fresh.appendChild(later);
    await flushObservers();
    expect(inline(later, 'color')).toEqual(['transparent', 'important']);
    expect(show().restore).toMatchObject({ verified: true, detached: 2 });
    expect(p.hasAttribute('style')).toBe(false);
  });

  it('a repeated hide covers a swapped-in body the observer has not reported yet (L3)', () => {
    document.body.innerHTML = '<p>old</p>';
    const first = hide();
    const fresh = document.createElement('body');
    fresh.innerHTML = '<p id="n">new</p>';
    document.documentElement.replaceChild(fresh, document.body);
    const again = hide();
    expect(again.changed).toBe(true);
    expect(again.coverage.elements).toBe(first.coverage.elements + 2);
    expect(inline(document.getElementById('n')!, 'color')).toEqual(['transparent', 'important']);
  });
});

// ---------------------------------------------------------------------------
// A hide that throws part-way (L5)
// ---------------------------------------------------------------------------

describe('a hide that throws part-way', () => {
  it('reports rolledBack: null when the rollback throws too, and clears the state', () => {
    document.body.innerHTML = PAGE;
    const proto = Object.getPrototypeOf(document.body.style) as CSSStyleDeclaration;
    const real = proto.setProperty;
    const target = document.querySelector('button')!.style;
    const spy = vi.spyOn(proto, 'setProperty').mockImplementation(function (
      this: CSSStyleDeclaration,
      ...args: Parameters<CSSStyleDeclaration['setProperty']>
    ) {
      if (this === target) throw new Error('this element refuses every write');
      return real.apply(this, args);
    });
    let res: ReturnType<typeof setTextVisibility>;
    try {
      res = setTextVisibility({ hidden: true });
    } finally {
      spy.mockRestore();
    }
    expect(res).toMatchObject({ success: false, code: 'HIDE_FAILED', rolledBack: null });
    expect((res as TextVisibilityFailure).error).toContain('the rollback threw too');
    expect(textHidden()).toBe(false);
  });

  it('is rolled back before it answers, and nothing is left hidden', () => {
    document.body.innerHTML = PAGE;
    const before = document.body.innerHTML;
    // The prototype the elements' inline style objects actually use.
    const proto = Object.getPrototypeOf(document.body.style) as CSSStyleDeclaration;
    const real = proto.setProperty;
    // Throw once, on the hide's own write to one element part-way through
    // the page (jsdom's CSSOM also calls setProperty internally, so a plain
    // call count does not land on one of ours).
    const target = document.querySelector('button')!.style;
    let thrown = false;
    const spy = vi.spyOn(proto, 'setProperty').mockImplementation(function (
      this: CSSStyleDeclaration,
      ...args: Parameters<CSSStyleDeclaration['setProperty']>
    ) {
      if (!thrown && this === target && args[0] === 'text-shadow') {
        thrown = true;
        throw new Error('engine refused the write');
      }
      return real.apply(this, args);
    });
    let res: ReturnType<typeof setTextVisibility>;
    try {
      res = setTextVisibility({ hidden: true });
    } finally {
      spy.mockRestore();
    }
    expect(res).toMatchObject({
      success: false,
      code: 'HIDE_FAILED',
      rolledBack: { trigger: 'rollback', verified: true },
    });
    expect((res as TextVisibilityFailure).error).toContain('engine refused the write');
    expect(thrown).toBe(true);
    expect(textHidden()).toBe(false);
    expect(document.body.innerHTML).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// One state per page, not per SDK copy (L2)
// ---------------------------------------------------------------------------

describe('two copies of the module in one page', () => {
  it('a show through one copy restores a hide made through the other', async () => {
    vi.resetModules();
    const a = await import('./text-visibility');
    vi.resetModules();
    const b = await import('./text-visibility');
    expect(a.setTextVisibility).not.toBe(b.setTextVisibility);
    document.body.innerHTML = PAGE;
    const before = document.body.innerHTML;
    a.setTextVisibility({ hidden: true });
    expect(b.textHidden()).toBe(true);
    expect(b.setTextVisibility({ hidden: false })).toMatchObject({
      changed: true,
      restore: { verified: true },
    });
    expect(document.body.innerHTML).toBe(before);
    expect(a.textHidden()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// A copy of a hidden element (M-A)
// ---------------------------------------------------------------------------

describe('a copy of a hidden element', () => {
  it('takes the original of the element it was copied from, not the hide it carries', async () => {
    document.body.innerHTML =
      '<ul><li id="row" style="padding: 1px">row <span>child</span></li></ul>';
    hide();
    const row = document.getElementById('row')!;
    const copy = row.cloneNode(true) as HTMLElement;
    copy.id = 'row2';
    document.querySelector('ul')!.appendChild(copy);
    await flushObservers();
    // The copy is hidden too, under its own marker.
    expect(inline(copy, 'color')).toEqual(['transparent', 'important']);
    expect(inline(copy, '--qontinui-tv')[0]).not.toBe(inline(row, '--qontinui-tv')[0]);
    const again = hide();
    expect(again.coverage.clones).toBe(2);
    const res = show();
    expect(res.restore).toMatchObject({ verified: true, drift: [] });
    expect(copy.getAttribute('style')).toBe('padding: 1px');
    expect(copy.querySelector('span')!.hasAttribute('style')).toBe(false);
    expect(row.getAttribute('style')).toBe('padding: 1px');
  });

  it('keeps what the app changed on the copy as the copy’s own', async () => {
    document.body.innerHTML = '<p id="src" style="color: red">x</p>';
    hide();
    const copy = document.getElementById('src')!.cloneNode(true) as HTMLElement;
    copy.style.setProperty('margin', '3px');
    document.body.appendChild(copy);
    await flushObservers();
    show();
    expect(inline(copy, 'color')).toEqual(['red', '']);
    expect(inline(copy, 'margin')).toEqual(['3px', '']);
    expect(inline(copy, '--qontinui-tv')).toEqual(['', '']);
    expect(inline(copy, 'transition-property')).toEqual(['', '']);
  });

  it('a stale copy from an earlier hide is recorded without the hide it carries', () => {
    document.body.innerHTML =
      '<p id="old" style="padding: 2px; color: transparent !important; ' +
      'text-shadow: none !important; --qontinui-tv: gone-1">x</p>';
    const res = hide();
    expect(res.coverage.clones).toBe(1);
    show();
    const p = document.getElementById('old')!;
    expect(inline(p, 'padding')).toEqual(['2px', '']);
    expect(inline(p, 'color')).toEqual(['', '']);
    expect(inline(p, 'text-shadow')).toEqual(['', '']);
    expect(inline(p, '--qontinui-tv')).toEqual(['', '']);
  });

  it('a copy kept off the page and inserted after the restore is restored exactly by a later hide (L-D)', async () => {
    document.head.innerHTML =
      '<style>#row { border: 2px solid; background: rgb(200, 200, 200) }</style>';
    document.body.innerHTML =
      '<ul><li id="row">row</li><li id="styled" style="padding: 1px; font-family: &quot;Ünïcødé&quot;">s</li></ul>';
    const styledOriginal = document.getElementById('styled')!.getAttribute('style');
    hide();
    const keep = document.getElementById('row')!.cloneNode(true) as HTMLElement;
    const keepStyled = document.getElementById('styled')!.cloneNode(true) as HTMLElement;
    show();
    // Inserted after the restore: nothing is watching, so they carry the hide.
    document.querySelector('ul')!.append(keep, keepStyled);
    await flushObservers();
    expect(inline(keep, 'color')).toEqual(['transparent', 'important']);
    expect(inline(keep, 'border-top-color')[1]).toBe('important');
    const again = hide();
    expect(again.coverage.clones).toBe(2);
    expect(show().restore).toMatchObject({ verified: true, drift: [] });
    expect(keep.hasAttribute('style')).toBe(false);
    expect(keepStyled.getAttribute('style')).toBe(styledOriginal);
  });

  it('a stale copy the app restyled is restored per property from the original it carries (L-D)', async () => {
    document.head.innerHTML =
      '<style>#row { border: 2px solid; background: rgb(200, 200, 200) }</style>';
    document.body.innerHTML = '<ul><li id="row" style="padding: 1px">row</li></ul>';
    hide();
    const keep = document.getElementById('row')!.cloneNode(true) as HTMLElement;
    show();
    keep.style.setProperty('margin', '3px');
    document.querySelector('ul')!.append(keep);
    await flushObservers();
    hide();
    show();
    expect(inline(keep, 'padding')).toEqual(['1px', '']);
    expect(inline(keep, 'margin')).toEqual(['3px', '']);
    for (const prop of [
      'color',
      'border-top-color',
      'background-color',
      'transition-property',
      '--qontinui-tv',
    ]) {
      expect(inline(keep, prop), prop).toEqual(['', '']);
    }
  });

  it('a forged marker with a valid hash does not get its payload written (L-E)', async () => {
    const payload = 'position: fixed; inset: 0px; background: red; z-index: 99999';
    let binary = '';
    for (const byte of new TextEncoder().encode(payload)) binary += String.fromCharCode(byte);
    const forge = async (
      id: (real: string) => string
    ): Promise<{ copy: HTMLElement; restore: TextVisibilityShowSuccess['restore'] }> => {
      document.body.innerHTML = '<p id="src">x</p>';
      hide();
      const src = document.getElementById('src')!;
      const real = inline(src, '--qontinui-tv')[0];
      const copy = src.cloneNode(true) as HTMLElement;
      show();
      // The hide's own hash, a payload the forger chose.
      const hash = real.split(':')[2];
      copy.style.setProperty('--qontinui-tv', `${id(real)}:s${btoa(binary)}:${hash}`, 'important');
      document.body.appendChild(copy);
      await flushObservers();
      hide();
      return { copy, restore: show().restore };
    };
    // A prefix this page never issued: the payload is not trusted, and the
    // restore says it cannot vouch for that copy.
    const { copy: forged, restore } = await forge(() => 'forgedprefix-0');
    for (const prop of ['position', 'z-index', 'background-color', 'inset']) {
      expect(inline(forged, prop), prop).toEqual(['', '']);
    }
    expect(restore).toMatchObject({ untrustedMarkers: 1, verified: false });
    // Control: the hash itself is valid, so with an issued prefix the same
    // payload WOULD be restored. That residual needs a script in the page,
    // which can rewrite any style anyway.
    const control = await forge((real) => real.split(':')[0]!);
    expect(control.copy.getAttribute('style')).toBe(payload);
    expect(control.restore).toMatchObject({ untrustedMarkers: 0 });
  });

  it('a copy of an edited copy, inserted after the restore, is reported unrestorable', async () => {
    document.body.innerHTML = '<p id="src" style="color: rgb(1, 2, 3)">x</p>';
    hide();
    // A copy the app edits before inserting it: its record has no exact
    // original, so its own marker carries `u`.
    const edited = document.getElementById('src')!.cloneNode(true) as HTMLElement;
    edited.style.setProperty('margin', '3px');
    document.body.appendChild(edited);
    await flushObservers();
    expect(inline(edited, '--qontinui-tv')[0]).toMatch(/^[^:]+:u:/);
    // A copy of THAT copy, kept off the page through the restore.
    const second = edited.cloneNode(true) as HTMLElement;
    show();
    document.body.appendChild(second);
    await flushObservers();
    hide();
    expect(show().restore).toMatchObject({
      unrestorableMarkers: 1,
      untrustedMarkers: 0,
      verified: false,
    });
  });

  it('a stale copy from 70 hides ago is still trusted and restores exactly', async () => {
    document.body.innerHTML = '<p id="src" style="color: rgb(1, 2, 3)">x</p>';
    hide();
    const keep = document.getElementById('src')!.cloneNode(true) as HTMLElement;
    show();
    for (let i = 0; i < 70; i++) {
      hide();
      show();
    }
    document.body.appendChild(keep);
    await flushObservers();
    hide();
    expect(show().restore).toMatchObject({ untrustedMarkers: 0, propertyLevel: 0, verified: true });
    expect(keep.getAttribute('style')).toBe('color: rgb(1, 2, 3)');
  });

  it('a stale copy of a shorthand-styled element restores byte-exact (N-1)', async () => {
    document.body.innerHTML = '<div id="b" style="border: 2px solid; padding: 1px">b</div>';
    hide();
    const keep = document.getElementById('b')!.cloneNode(true) as HTMLElement;
    show();
    document.body.appendChild(keep);
    await flushObservers();
    hide();
    const res = show();
    expect(res.restore).toMatchObject({ propertyLevel: 0, verified: true });
    expect(keep.getAttribute('style')).toBe('border: 2px solid; padding: 1px');
  });

  it('the marker is gone after an exact restore', () => {
    document.body.innerHTML = '<p style="margin: 1px">x</p>';
    hide();
    expect(inline(document.querySelector('p')!, '--qontinui-tv')[0]).not.toBe('');
    show();
    expect(document.querySelector('p')!.getAttribute('style')).toBe('margin: 1px');
  });
});

// ---------------------------------------------------------------------------
// The repeated hide handles the app's pending mutations (NIT 2)
// ---------------------------------------------------------------------------

describe('a repeated hide', () => {
  it('handles mutations the observer has not reported yet instead of dropping them', () => {
    document.body.innerHTML = '<p id="p" style="color: red">x</p>';
    const first = hide();
    const p = document.getElementById('p')!;
    p.style.color = 'green';
    const late = document.createElement('b');
    document.body.appendChild(late);
    const again = hide();
    expect(again.changed).toBe(true);
    expect(again.coverage.elements).toBe(first.coverage.elements + 1);
    expect(inline(late, 'color')).toEqual(['transparent', 'important']);
    expect(inline(p, 'color')).toEqual(['transparent', 'important']);
    expect(show().restore).toMatchObject({ verified: true });
    expect(inline(p, 'color')).toEqual(['green', '']);
    expect(late.hasAttribute('style')).toBe(false);
  });

  it('counts a swapped-in body’s shadow root once (NIT 1)', async () => {
    document.body.innerHTML = '<p>old</p>';
    hide();
    const fresh = document.createElement('body');
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).innerHTML = '<p>in shadow</p>';
    fresh.appendChild(host);
    document.documentElement.replaceChild(fresh, document.body);
    await flushObservers();
    expect(hide().coverage.shadowRoots).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Which cause made a restore unverified (finding feaccb18)
// ---------------------------------------------------------------------------

/**
 * jsdom has no constructable stylesheets, so it never gets the pseudo-element
 * sheet (`coverage.pseudoStyleSheets: 0`). This installs the two platform
 * pieces the control reads — a `CSSStyleSheet` with `replaceSync` and
 * `cssRules` on the document's window, and `document.adoptedStyleSheets` —
 * behaving as the page a test describes. Returns the uninstall.
 */
function constructableSheets(
  page: { readoptsSheets?: boolean; refusesEmptySheet?: boolean } = {}
): () => void {
  const view = document.defaultView ?? window;
  const savedSheet = Object.getOwnPropertyDescriptor(view, 'CSSStyleSheet');
  class FakeSheet {
    cssRules: string[] = [];
    replaceSync(text: string): void {
      if (text === '' && page.refusesEmptySheet) throw new Error('NotAllowedError');
      this.cssRules = text.split('\n').filter((rule) => rule.trim() !== '');
    }
  }
  let adopted: unknown[] = [];
  Object.defineProperty(view, 'CSSStyleSheet', {
    configurable: true,
    writable: true,
    value: FakeSheet,
  });
  Object.defineProperty(document, 'adoptedStyleSheets', {
    configurable: true,
    get: () => adopted,
    // A page that re-adopts every sheet it was given (a design system
    // re-applying its own copy of the list) keeps the ones taken out.
    set: (next: unknown[]) => {
      adopted = page.readoptsSheets
        ? [...adopted.filter((sheet) => !next.includes(sheet)), ...next]
        : [...next];
    },
  });
  return () => {
    Reflect.deleteProperty(document, 'adoptedStyleSheets');
    if (savedSheet) Object.defineProperty(view, 'CSSStyleSheet', savedSheet);
    else Reflect.deleteProperty(view, 'CSSStyleSheet');
  };
}

describe('which cause made a restore unverified', () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => {
    uninstall?.();
    uninstall = null;
  });

  it('drift alone: driftCount is the only cause set, the sheet fields are clear', () => {
    uninstall = constructableSheets();
    document.body.innerHTML = '<p style="color: red">x</p>';
    const p = document.querySelector('p')!;
    // The sheet really was made and adopted, so "clear" below is measured.
    expect(hide().coverage.pseudoStyleSheets).toBe(1);
    p.style.setProperty('color', 'green', 'important');
    const res = show();
    expect(res.restore).toEqual(
      expect.objectContaining({
        driftCount: 1,
        drift: [{ tag: 'p', properties: ['color'] }],
        mismatchCount: 0,
        sheetStillAdopted: false,
        sheetStillHasRules: false,
        untrustedMarkers: 0,
        unrestorableMarkers: 0,
        verified: false,
      })
    );
    expect(driftOnly(res.restore!)).toBe(true);
    expect(document.adoptedStyleSheets).toEqual([]);
  });

  it('a last restore another same-schema copy made, without the new cause fields, reads as unknown', () => {
    // An older copy of the SDK in the page (same state schema, say an app
    // bundle beside the injected runtime) restored by its TTL, before these
    // fields existed: drift is the only cause it can name.
    // Typed, not cast: a restore without them is a valid TextVisibilityRestore.
    const older: TextVisibilityRestore = {
      trigger: 'ttl',
      elements: 3,
      exact: 2,
      propertyLevel: 1,
      detached: 0,
      drift: [{ tag: 'p', properties: ['color'] }],
      driftCount: 1,
      untrustedMarkers: 0,
      unrestorableMarkers: 0,
      verified: false,
      restoredAt: 1,
    };
    expect(textHidden()).toBe(false);
    const sl: unknown = Reflect.get(globalThis, Symbol.for('@qontinui/ui-bridge/text-visibility'));
    expect(sl).toMatchObject({ schema: 1 });
    if (typeof sl !== 'object' || sl === null) throw new Error('no text-visibility slot');
    Reflect.set(sl, 'lastRestore', older);
    const res = show();
    expect(res.changed).toBe(false);
    // Handed out as it is: nothing is filled in on its behalf.
    expect(res.restore).toBe(older);
    for (const field of ['mismatchCount', 'sheetStillAdopted', 'sheetStillHasRules']) {
      expect(res.restore, field).not.toHaveProperty(field);
    }
    // Only driftCount is non-zero, yet it is not drift alone: the sheet and
    // mismatch causes are unknown, and unknown is never clear.
    expect(driftOnly(res.restore!)).toBeNull();
    expect(causesClear(res.restore!)).toBeNull();
  });

  it('sheetStillAdopted: a page that puts the pseudo-element sheet back', () => {
    uninstall = constructableSheets({ readoptsSheets: true });
    document.body.innerHTML = '<p style="color: red">x</p>';
    const domBefore = document.body.innerHTML;
    expect(hide().coverage.pseudoStyleSheets).toBe(1);
    const res = show();
    expect(res.restore).toEqual(
      expect.objectContaining({
        sheetStillAdopted: true,
        sheetStillHasRules: false,
        driftCount: 0,
        mismatchCount: 0,
        verified: false,
      })
    );
    // Every inline style is back, which is why only the field tells this
    // restore apart from a drift-only one.
    expect(document.body.innerHTML).toBe(domBefore);
    expect(document.adoptedStyleSheets).toHaveLength(1);
  });

  it('sheetStillHasRules: a pseudo-element sheet the restore could not empty', () => {
    uninstall = constructableSheets({ refusesEmptySheet: true });
    document.body.innerHTML = '<p style="color: red">x</p>';
    expect(hide().coverage.pseudoStyleSheets).toBe(1);
    const res = show();
    expect(res.restore).toEqual(
      expect.objectContaining({
        sheetStillHasRules: true,
        sheetStillAdopted: false,
        driftCount: 0,
        mismatchCount: 0,
        verified: false,
      })
    );
    expect(document.adoptedStyleSheets).toEqual([]);
  });

  it('mismatchCount: an exact restore whose attribute does not read back', () => {
    // Page code that rewrites its own style attribute, synchronously, when it
    // is given this value back.
    class Restyling extends HTMLElement {
      static observedAttributes = ['style'];
      armed = false;
      attributeChangedCallback(_name: string, _old: string | null, value: string | null): void {
        if (this.armed && value === 'color: red') {
          this.setAttribute('style', 'color: red; outline-color: red');
        }
      }
    }
    customElements.define('tv-restyling', Restyling);
    document.body.innerHTML = '<tv-restyling style="color: red">x</tv-restyling>';
    const el = document.querySelector('tv-restyling') as Restyling;
    const hidden = hide();
    el.armed = true;
    const res = show();
    expect(res.restore).toEqual(
      expect.objectContaining({
        exact: hidden.coverage.elements,
        propertyLevel: 0,
        mismatchCount: 1,
        driftCount: 0,
        drift: [],
        sheetStillAdopted: false,
        sheetStillHasRules: false,
        verified: false,
      })
    );
    expect(el.getAttribute('style')).toBe('color: red; outline-color: red');
  });

  it('mismatchCount: a property-level restore whose owned property does not take', async () => {
    document.body.innerHTML = '<p style="color: red">x</p>';
    const p = document.querySelector('p')!;
    hide();
    // The app restyles it while hidden, so it is restored property by property.
    p.style.setProperty('padding', '3px');
    await flushObservers();
    // From here on, page code swallows inline writes of `color` on it.
    const setProperty = p.style.setProperty.bind(p.style);
    p.style.setProperty = (prop: string, value: string | null, priority?: string): void => {
      if (prop !== 'color') setProperty(prop, value, priority);
    };
    const res = show();
    expect(res.restore).toEqual(
      expect.objectContaining({
        propertyLevel: 1,
        mismatchCount: 1,
        driftCount: 0,
        drift: [],
        verified: false,
      })
    );
    expect(inline(p, 'color')).toEqual(['transparent', 'important']);
  });

  it('a clean restore has every cause clear', () => {
    uninstall = constructableSheets();
    document.body.innerHTML = PAGE;
    expect(hide().coverage.pseudoStyleSheets).toBe(1);
    expect(show().restore).toEqual(
      expect.objectContaining({
        driftCount: 0,
        mismatchCount: 0,
        sheetStillAdopted: false,
        sheetStillHasRules: false,
        untrustedMarkers: 0,
        unrestorableMarkers: 0,
        verified: true,
      })
    );
  });
});

// ---------------------------------------------------------------------------
// The slot carries a schema (L-B)
// ---------------------------------------------------------------------------

describe('a slot another copy owns under a different schema', () => {
  const KEY = Symbol.for('@qontinui/ui-bridge/text-visibility');
  afterEach(() => {
    Reflect.deleteProperty(globalThis, KEY);
  });

  it('is delegated to the functions the owning copy stored, never read here', () => {
    document.body.innerHTML = PAGE;
    const before = document.body.innerHTML;
    const answer = { success: true, hidden: true, changed: true, owner: 'other' };
    const handle = vi.fn(() => answer);
    Reflect.set(globalThis, KEY, {
      schema: 2,
      // Records this copy must not touch: reading them would throw.
      get state(): never {
        throw new Error('a foreign record was read');
      },
      lastRestore: null,
      handle,
      hidden: () => true,
    });
    expect(setTextVisibility({ hidden: true })).toBe(answer);
    expect(handle).toHaveBeenCalledWith({ hidden: true });
    expect(textHidden()).toBe(true);
    expect(document.body.innerHTML).toBe(before);
  });

  it('is refused, typed, when the owner left nothing to delegate to', () => {
    document.body.innerHTML = PAGE;
    const before = document.body.innerHTML;
    Reflect.set(globalThis, KEY, { state: { records: 'not ours' }, lastRestore: null });
    expect(setTextVisibility({ hidden: true })).toMatchObject({
      success: false,
      code: 'STATE_SCHEMA_MISMATCH',
    });
    // This copy cannot know, and says so rather than answering false.
    expect(textHidden()).toBeNull();
    expect(document.body.innerHTML).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe('validation', () => {
  it.each([
    [null, 'body must be a JSON object'],
    [[], 'body must be a JSON object'],
    [{}, 'hidden must be a boolean'],
    [{ hidden: 'yes' }, 'hidden must be a boolean'],
    [{ hidden: true, ttlMs: 10 }, 'ttlMs must be an integer'],
    [{ hidden: true, ttlMs: 1.5e3 + 0.5 }, 'ttlMs must be an integer'],
    [{ hidden: true, ttlMs: 10_000_000 }, 'ttlMs must be an integer'],
  ])('refuses %j', (raw, message) => {
    const res = setTextVisibility(raw) as TextVisibilityFailure;
    expect(res).toMatchObject({ success: false, code: 'INVALID_REQUEST' });
    expect(res.error).toContain(message);
    expect(textHidden()).toBe(false);
  });

  it('accepts the bounds', () => {
    expect(validateTextVisibilityRequest({ hidden: true, ttlMs: 1_000 })).toEqual({
      hidden: true,
      ttlMs: 1_000,
    });
  });

  it('does not validate ttlMs on a show (a show has no TTL)', () => {
    for (const ttlMs of ['x', -1, 10_000_000]) {
      expect(validateTextVisibilityRequest({ hidden: false, ttlMs })).toEqual({
        hidden: false,
        ttlMs: DEFAULT_TEXT_VISIBILITY_TTL_MS,
      });
    }
    document.body.innerHTML = '<p>x</p>';
    hide();
    expect(setTextVisibility({ hidden: false, ttlMs: 'x' })).toMatchObject({
      success: true,
      changed: true,
    });
  });
});
