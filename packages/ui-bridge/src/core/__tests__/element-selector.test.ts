/**
 * `buildElementSelector` re-selects exactly the element it was built for: an
 * id or `data-testid` is used only when it is unique within the element's root
 * node, else the builder falls through to a unique form.
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (review round 2).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { buildElementSelector } from '../element-selector';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('buildElementSelector', () => {
  it('a data-testid shared by two elements in different parents re-selects each one', () => {
    document.body.innerHTML = `
      <section><div data-testid="row">a</div></section>
      <aside><div data-testid="row">b</div></aside>`;
    const [a, b] = Array.from(document.querySelectorAll('[data-testid="row"]'));
    for (const el of [a, b]) {
      const sel = buildElementSelector(el);
      expect(document.querySelectorAll(sel)).toHaveLength(1);
      expect(document.querySelector(sel)).toBe(el);
    }
  });

  it('a duplicated id falls through too', () => {
    document.body.innerHTML = `<p id="dup">a</p><span><p id="dup">b</p></span>`;
    const [a, b] = Array.from(document.querySelectorAll('p'));
    for (const el of [a, b]) {
      const sel = buildElementSelector(el);
      expect(document.querySelectorAll(sel)).toHaveLength(1);
      expect(document.querySelector(sel)).toBe(el);
    }
  });

  it('a unique id or data-testid is used as is', () => {
    document.body.innerHTML = `<div id="solo"></div><div data-testid="only"></div>`;
    expect(buildElementSelector(document.getElementById('solo')!)).toBe('#solo');
    expect(buildElementSelector(document.querySelector('[data-testid="only"]')!)).toBe(
      '[data-testid="only"]'
    );
  });

  it('uniqueness is judged within the shadow root the element lives in', () => {
    const host = document.createElement('div');
    document.body.innerHTML = '<div data-testid="row">outside</div>';
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<div data-testid="row">inside</div>';
    const inner = shadow.querySelector('div')!;
    const sel = buildElementSelector(inner);
    expect(sel).toBe('[data-testid="row"]');
    expect(shadow.querySelector(sel)).toBe(inner);
  });
});
