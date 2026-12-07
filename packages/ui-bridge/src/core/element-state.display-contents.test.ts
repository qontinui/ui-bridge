/**
 * `display: contents` generates no box, so its own `opacity` fades nothing:
 * Chromium paints a child of a `display: contents; opacity: 0` wrapper in full.
 * The visibility verdict must read such a child as visible, while a child of a
 * boxed `opacity: 0` wrapper stays invisible.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { getElementState } from './element-state';

/** jsdom has no layout: give a node a box so it reads as visible. */
function withBox<T extends HTMLElement>(el: T): T {
  el.getBoundingClientRect = () =>
    ({
      x: 10,
      y: 10,
      width: 80,
      height: 24,
      top: 10,
      left: 10,
      right: 90,
      bottom: 34,
      toJSON: () => ({}),
    }) as DOMRect;
  return el;
}

function buttonUnder(display: string): HTMLButtonElement {
  const wrapper = document.createElement('div');
  wrapper.style.display = display;
  wrapper.style.opacity = '0';
  document.body.appendChild(wrapper);
  const el = withBox(document.createElement('button'));
  el.textContent = 'Save';
  wrapper.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('getElementState: an opacity-0 wrapper that draws no box', () => {
  it('a button under a display: contents; opacity: 0 wrapper reads visible', () => {
    expect(getComputedStyle(buttonUnder('contents').parentElement!).display).toBe('contents');
    expect(getElementState(buttonUnder('contents')).visible).toBe(true);
  });

  it('a button under a boxed opacity: 0 wrapper reads invisible', () => {
    expect(getElementState(buttonUnder('block')).visible).toBe(false);
  });
});
