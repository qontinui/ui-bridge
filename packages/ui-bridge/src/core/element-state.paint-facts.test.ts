/**
 * Paint facts (`ElementState.paint`): composited opacity, text fill colour and
 * background-clip of a TEXT element, measured and served beside
 * `computedStyles.opacity`, which keeps the element's own value. Plan
 * 2026-11-02-text-over-image-contrast-cannot-see-what-the-snapshot-left-out,
 * Phase 4a. jsdom does not cascade stylesheets, so styles are set INLINE; it
 * also drops `-webkit-text-fill-color` and `background-clip` from
 * `getComputedStyle`, so those two are read through a stub.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { getElementState } from './element-state';
import { UIBridgeRegistry } from './registry';

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

/** `<div opacity=outer><p opacity=inner>text</p></div>` */
function nested(outer: string, inner: string, text = 'Hello'): HTMLElement {
  const div = document.createElement('div');
  div.style.opacity = outer;
  const p = document.createElement('p');
  p.style.opacity = inner;
  p.textContent = text;
  div.appendChild(p);
  document.body.appendChild(div);
  return p;
}

/** Make `getComputedStyle` report extra properties the jsdom cascade drops. */
function stubExtras(extras: Record<string, string>): void {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
    const style = real(el, pseudo);
    return new Proxy(style, {
      get(target, prop) {
        if (prop === 'getPropertyValue') {
          return (name: string) => extras[name] ?? target.getPropertyValue(name);
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  });
}

describe('ElementState.paint', () => {
  it('compositedOpacity is own x ancestors; computedStyles.opacity stays the own value', () => {
    const p = nested('0.5', '0.4');
    const state = getElementState(p);
    expect(state.paint?.compositedOpacity).toBe(0.2);
    expect(state.computedStyles?.opacity).toBe('0.4');
  });

  it('reads the fill colour and background-clip the browser computed', () => {
    const p = nested('1', '1');
    stubExtras({ '-webkit-text-fill-color': 'rgba(0, 0, 0, 0)', 'background-clip': 'text' });
    const state = getElementState(p);
    expect(state.paint).toEqual({
      compositedOpacity: 1,
      textFillColor: 'rgba(0, 0, 0, 0)',
      backgroundClip: 'text',
    });
  });

  it('leaves a fact the browser did not give out of the object (UNKNOWN, not a default)', () => {
    const state = getElementState(nested('1', '1'));
    expect(state.paint).toEqual({ compositedOpacity: 1 });
    expect('textFillColor' in (state.paint ?? {})).toBe(false);
    expect('backgroundClip' in (state.paint ?? {})).toBe(false);
  });

  it('a non-text element carries no paint facts', () => {
    const div = document.createElement('div');
    div.appendChild(document.createElement('span'));
    document.body.appendChild(div);
    expect(getElementState(div).paint).toBeUndefined();
  });

  it('a text element inside a data-bridge-redact boundary still reports style facts, never its text', () => {
    const p = nested('0.5', '0.5', 'secret-token');
    p.parentElement!.setAttribute('data-bridge-redact', 'true');
    const state = getElementState(p);
    expect(state.paint?.compositedOpacity).toBe(0.25);
    expect(JSON.stringify(state)).not.toContain('secret-token');
  });

  it('reaches the registry snapshot entry state', () => {
    const p = nested('0.5', '0.5');
    const registry = new UIBridgeRegistry();
    registry.registerElement('t', p, { type: 'custom' });
    const entry = registry.createSnapshot().elements.find((e) => e.id === 't');
    expect(entry?.state.paint?.compositedOpacity).toBe(0.25);
  });
});
