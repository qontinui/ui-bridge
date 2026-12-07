/**
 * The injected seeder's content and media gates under an `opacity: 0` ancestor
 * (plan
 * `2026-12-07-ui-bridge-auto-register-gate-admits-a-control-under-an-opacity-0-ancestor`):
 * it refuses what the ancestor paints away, as `useAutoRegister` does, and its
 * content and media loops each read their verdicts in ONE visibility pass, so a
 * shared ancestor's style is read once per loop rather than once per candidate.
 *
 * jsdom lays out nothing: every element gets a box from a stubbed
 * `getBoundingClientRect`, so the ancestor's opacity is the only reason one is
 * refused.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { observeAndSeed, seedRegistryFromDom } from './seed-registry';
import { makeImage } from '../react/__tests__/media-fixture';

const SIBLINGS = 5;

const heading = (text: string, parent: HTMLElement): HTMLHeadingElement => {
  const h = document.createElement('h2');
  h.textContent = text;
  parent.appendChild(h);
  return h;
};

const wrapper = (opacity?: string): HTMLDivElement => {
  const div = document.createElement('div');
  if (opacity !== undefined) div.style.opacity = opacity;
  document.body.appendChild(div);
  return div;
};

/** How many times `getComputedStyle` read `element` while `run` ran. */
const styleReadsOf = (element: Element, run: () => void): number => {
  const spy = vi.spyOn(window, 'getComputedStyle');
  run();
  const reads = spy.mock.calls.filter(([read]) => read === element).length;
  spy.mockRestore();
  return reads;
};

describe('seedRegistryFromDom: an opacity-0 ancestor', () => {
  let registry: UIBridgeRegistry;
  const seeded = (element: Element) =>
    registry.getAllElements().some((entry) => entry.element === element);

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('refuses a heading and an image under an opacity-0 wrapper, and seeds the ones beside it', () => {
    const faded = wrapper('0');
    const fadedHeading = heading('Faded heading', faded);
    const fadedImage = makeImage({
      alt: 'Faded',
      src: '/faded.png',
      natural: [100, 100],
      parent: faded,
    });
    const shownHeading = heading('Shown heading', document.body);
    const shownImage = makeImage({ alt: 'Shown', src: '/shown.png', natural: [100, 100] });

    seedRegistryFromDom(registry, document.body);

    expect(seeded(shownHeading)).toBe(true);
    expect(seeded(shownImage)).toBe(true);
    expect(seeded(fadedHeading)).toBe(false);
    expect(seeded(fadedImage)).toBe(false);
  });

  it('the observing seeder the bootstrap mounts refuses a heading under an opacity-0 wrapper on its first pass', () => {
    const faded = wrapper('0');
    const fadedHeading = heading('Faded heading', faded);
    const shownHeading = heading('Shown heading', document.body);

    const stop = observeAndSeed(registry, document.body);
    try {
      expect(seeded(shownHeading)).toBe(true);
      expect(seeded(fadedHeading)).toBe(false);
    } finally {
      stop();
    }
  });

  it('the content loop reads the wrapper of N sibling headings once, and seeds all N', () => {
    const shared = wrapper();
    const headings = Array.from({ length: SIBLINGS }, (_, i) => heading(`Heading ${i}`, shared));

    const reads = styleReadsOf(shared, () => seedRegistryFromDom(registry, document.body));

    for (const h of headings) expect(seeded(h)).toBe(true);
    expect(reads).toBe(1);
  });

  it('the media loop reads the wrapper of N sibling images once, and seeds all N', () => {
    const shared = wrapper();
    const images = Array.from({ length: SIBLINGS }, (_, i) =>
      makeImage({ alt: `Chart ${i}`, src: `/chart-${i}.png`, natural: [100, 100], parent: shared })
    );

    const reads = styleReadsOf(shared, () => seedRegistryFromDom(registry, document.body));

    for (const img of images) expect(seeded(img)).toBe(true);
    expect(reads).toBe(1);
  });
});
