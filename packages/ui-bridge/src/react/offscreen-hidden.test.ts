/**
 * N5 — `isOffscreenHidden` reads React's offscreen marker: an inline
 * `display: none` with priority `important` on the node or an ancestor.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { isOffscreenHidden } from './offscreen-hidden';

const hide = (el: HTMLElement) => el.style.setProperty('display', 'none', 'important');

afterEach(() => {
  document.body.innerHTML = '';
});

describe('isOffscreenHidden', () => {
  it('reads the marker on the element itself', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    expect(isOffscreenHidden(el)).toBe(false);
    hide(el);
    expect(isOffscreenHidden(el)).toBe(true);
  });

  it('reads the marker on an ancestor', () => {
    const root = document.createElement('section');
    const mid = document.createElement('div');
    const leaf = document.createElement('span');
    mid.appendChild(leaf);
    root.appendChild(mid);
    document.body.appendChild(root);
    hide(root);
    expect(isOffscreenHidden(leaf)).toBe(true);
  });

  it('crosses a shadow root to its host', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const inner = document.createElement('button');
    shadow.appendChild(inner);
    document.body.appendChild(host);
    expect(isOffscreenHidden(inner)).toBe(false);
    hide(host);
    expect(isOffscreenHidden(inner)).toBe(true);
  });

  it('reads a portal-like subtree by its own top node, not by where it is mounted', () => {
    // A portal's top host node is marked by React directly; its DOM parent is
    // not inside the hidden route.
    const portalTop = document.createElement('div');
    const leaf = document.createElement('a');
    portalTop.appendChild(leaf);
    document.body.appendChild(portalTop);
    hide(portalTop);
    expect(isOffscreenHidden(leaf)).toBe(true);
    // A detached subtree carries its own marker too.
    const detached = document.createElement('div');
    const child = document.createElement('p');
    detached.appendChild(child);
    hide(detached);
    expect(isOffscreenHidden(child)).toBe(true);
  });

  it('does not read display:none without important, or other hiding, as the marker', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    el.style.display = 'none';
    expect(isOffscreenHidden(el)).toBe(false);
    el.style.display = '';
    el.hidden = true;
    expect(isOffscreenHidden(el)).toBe(false);
    el.hidden = false;
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('inert', '');
    expect(isOffscreenHidden(el)).toBe(false);
  });

  it('clears when the marker is lifted, as React unhideInstance does', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    hide(el);
    el.style.display = '';
    expect(isOffscreenHidden(el)).toBe(false);
  });
});
