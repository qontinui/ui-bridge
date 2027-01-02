/**
 * @vitest-environment jsdom
 *
 * Content and media discovery have their own gates. Both must keep a
 * `data-bridge-invisible` subtree out of the registry. jsdom lays out nothing,
 * so each element gets a box from a stubbed `getBoundingClientRect`; that stub
 * and a `getComputedStyle` spy record every element the gates read.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { seedRegistryFromDom } from '../../injected/seed-registry';
import { shouldRegisterContent } from '../content-discovery';
import { shouldRegisterMedia } from '../media-discovery';
import { useAutoRegister } from '../useAutoRegister';

const mockRegistry = new UIBridgeRegistry();

vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => ({ registry: mockRegistry }),
}));

function Harness() {
  useAutoRegister({ enabled: true, debounceMs: 0 });
  return null;
}

const rowOf = (node: Element) =>
  mockRegistry.getAllElements().find((e) => e.element === node) ??
  mockRegistry.getAllMediaElements().find((e) => e.element === node);

const make = (tag: string, attrs: Record<string, string> = {}, text = ''): HTMLElement => {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.textContent = text;
  return el;
};

const hidden = (child: HTMLElement): HTMLElement => {
  const banner = make('div', { 'data-bridge-invisible': 'true' });
  banner.append(child);
  return banner;
};

const read = new Set<Element>();

beforeEach(() => {
  mockRegistry.clear();
  read.clear();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    read.add(this);
    return new DOMRect(0, 0, 100, 20);
  });
  const computedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    read.add(el);
    return computedStyle(el, pseudo);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('the discovery gates refuse a data-bridge-invisible element before reading it', () => {
  it('content', () => {
    const p = make('p', {}, 'Banner text');
    document.body.append(hidden(p));

    expect(shouldRegisterContent(p)).toBe(false);
    expect(read.has(p)).toBe(false);
  });

  it('media', () => {
    const img = make('img', { alt: 'Banner' });
    document.body.append(hidden(img));

    expect(shouldRegisterMedia(img, {}, () => false)).toBe(false);
    expect(read.has(img)).toBe(false);
  });
});

describe('a data-bridge-invisible subtree gets no row', () => {
  const build = () => {
    const invisible = [
      make('p', {}, 'Banner text'),
      make('img', { alt: 'Banner image' }),
      make('button', {}, 'Dismiss'),
    ];
    for (const el of invisible) document.body.append(hidden(el));
    const shown = [
      make('p', {}, 'Page text'),
      make('img', { alt: 'Page image' }),
      make('button', {}, 'Save'),
    ];
    document.body.append(...shown);
    return { invisible, shown };
  };

  it('from useAutoRegister, semantic content included', async () => {
    const { invisible, shown } = build();
    const card = make('div', { 'data-ui-bridge-content': 'banner-card' }, 'Card');
    document.body.append(hidden(card));
    render(<Harness />);

    // One visible element of each kind proves each scanner has run.
    await vi.waitFor(
      () => {
        for (const el of shown) expect(rowOf(el)).toBeDefined();
      },
      { timeout: 3000 }
    );
    for (const el of [...invisible, card]) expect(rowOf(el)).toBeUndefined();
  });

  it('from the injected seeder', () => {
    const { invisible, shown } = build();

    seedRegistryFromDom(mockRegistry);

    for (const el of shown) expect(rowOf(el)).toBeDefined();
    for (const el of invisible) expect(rowOf(el)).toBeUndefined();
  });
});
