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
import { createSettleTracker } from './settle';
import { INSPECTOR_PANEL_ATTR } from '../core/inspector-panel';
import { makeImage } from '../react/__tests__/media-fixture';
import { waitForScan } from '../react/__tests__/scan-wait';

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

/**
 * The observing seeder hears a hide lift its observer cannot: a class on
 * `<html>` (above its root, `document.body`) and a stylesheet removed from
 * `<head>` (outside it). Both are anti-flicker shapes; on a static page nothing
 * else would ever reseed.
 */
describe('observeAndSeed: a hide lifted outside its root', () => {
  let registry: UIBridgeRegistry;
  let stop: (() => void) | null = null;
  const seeded = (element: Element) =>
    registry.getAllElements().some((entry) => entry.element === element);
  const headSheet = (css: string): HTMLStyleElement => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    return style;
  };

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
  });

  afterEach(() => {
    try {
      stop?.();
    } finally {
      stop = null;
      vi.restoreAllMocks();
      document.body.innerHTML = '';
      document.head.innerHTML = '';
      document.documentElement.removeAttribute('class');
    }
  });

  it('a heading hidden by a class on <html> is seeded once the class is removed', async () => {
    headSheet('.async-hide { opacity: 0; }');
    document.documentElement.classList.add('async-hide');
    const hidden = heading('Hidden heading', document.body);
    expect(getComputedStyle(document.documentElement).opacity).toBe('0');

    stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(seeded(hidden)).toBe(false);

    document.documentElement.classList.remove('async-hide');

    await waitForScan(() => expect(seeded(hidden)).toBe(true));
  });

  it('a heading a <head> style hides (#shell { opacity: 0 }) is seeded once the style is removed', async () => {
    const hide = headSheet('#shell { opacity: 0; }');
    const shell = document.createElement('div');
    shell.id = 'shell';
    document.body.appendChild(shell);
    const hidden = heading('Hidden heading', shell);

    stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(seeded(hidden)).toBe(false);

    hide.remove();
    expect(getComputedStyle(shell).opacity).not.toBe('0');

    await waitForScan(() => expect(seeded(hidden)).toBe(true));
  });

  it('the function it returns releases every observer and listener the watch armed', () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const listen = vi.spyOn(document, 'addEventListener');
    const unlisten = vi.spyOn(document, 'removeEventListener');
    headSheet('.async-hide { opacity: 0; }');
    document.documentElement.classList.add('async-hide');
    heading('Hidden heading', document.body);

    const stopNow = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(observe.mock.calls.map(([target]) => target)).toEqual(
      expect.arrayContaining([document.documentElement, document.head, document.body])
    );
    expect(listen).toHaveBeenCalled();

    stopNow();

    const disconnected = new Set(disconnect.mock.contexts);
    for (const observer of observe.mock.contexts) expect(disconnected.has(observer)).toBe(true);
    expect(unlisten.mock.calls).toEqual(listen.mock.calls);
  });
});

describe('observeAndSeed: a stream of changes in a watched tree', () => {
  const DEBOUNCE_MS = 100;
  const TICK_MS = 40;
  let registry: UIBridgeRegistry;
  let stop: (() => void) | null = null;
  const seeded = (element: Element) =>
    registry.getAllElements().some((entry) => entry.element === element);

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    try {
      stop?.();
    } finally {
      stop = null;
      vi.useRealTimers();
      vi.restoreAllMocks();
      document.body.innerHTML = '';
    }
  });

  it('an attribute ticking faster than the debounce in a watched shadow tree does not postpone a reseed past one debounce', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<span id="tick"></span><div style="opacity: 0"><slot></slot></div>';
    const slottedHeading = heading('Slotted heading', host);
    const tick = shadow.getElementById('tick') as HTMLElement;

    stop = observeAndSeed(registry, document.body, { debounceMs: DEBOUNCE_MS });
    // The refused heading arms the shadow watcher, which hears the ticks.
    expect(seeded(slottedHeading)).toBe(false);
    let n = 0;
    const ticking = setInterval(() => tick.setAttribute('data-n', String(++n)), TICK_MS);
    try {
      await vi.advanceTimersByTimeAsync(5 * TICK_MS);

      const fresh = heading('Fresh heading', document.body);
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + TICK_MS);

      expect(seeded(fresh)).toBe(true);
    } finally {
      clearInterval(ticking);
    }
  });

  it('the same ticking does not hold the settle tracker to its cap: the page settles quietly within the quiet window plus one debounce', async () => {
    const QUIET_MS = 300;
    const CAP_MS = 2_000;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<span id="tick"></span><div style="opacity: 0"><slot></slot></div>';
    heading('Slotted heading', host);
    const tick = shadow.getElementById('tick') as HTMLElement;
    const control = document.createElement('button');
    control.textContent = 'Control';
    document.body.appendChild(control);

    const settle = createSettleTracker({ quietMs: QUIET_MS, timeoutMs: CAP_MS });
    settle.start();
    let reports = 0;
    stop = observeAndSeed(registry, document.body, {
      debounceMs: DEBOUNCE_MS,
      onSeed: (count) => {
        reports++;
        settle.noteSeed(count);
      },
    });
    let n = 0;
    const ticking = setInterval(() => tick.setAttribute('data-n', String(++n)), TICK_MS);
    try {
      await vi.advanceTimersByTimeAsync(QUIET_MS + DEBOUNCE_MS);

      // The watch's reseeds ran (the ticks are heard) and changed nothing, so
      // only the initial pass reported.
      expect(n).toBeGreaterThan(QUIET_MS / TICK_MS);
      expect(reports).toBe(1);
      expect(settle.settled).toBe(true);
      expect(settle.settledByTimeout).toBe(false);
    } finally {
      clearInterval(ticking);
      settle.dispose();
    }
  });

  it("a <body> change the seeder's own observer reseeds for still reports, though it registers nothing; the watch's ticks after it do not", async () => {
    const QUIET_MS = 300;
    const CAP_MS = 2_000;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<span id="tick"></span><div style="opacity: 0"><slot></slot></div>';
    heading('Slotted heading', host);
    const tick = shadow.getElementById('tick') as HTMLElement;
    const control = document.createElement('button');
    control.textContent = 'Control';
    document.body.appendChild(control);

    const settle = createSettleTracker({ quietMs: QUIET_MS, timeoutMs: CAP_MS });
    settle.start();
    let reports = 0;
    stop = observeAndSeed(registry, document.body, {
      debounceMs: DEBOUNCE_MS,
      onSeed: (count) => {
        reports++;
        settle.noteSeed(count);
      },
    });
    expect(reports).toBe(1);
    const rows = registry.getAllElements().length;

    // A class change under <body>: the observer's reseed, which seeds nothing
    // new, so only the observer having asked for it explains its report.
    control.classList.add('pressed');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + TICK_MS);
    expect(registry.getAllElements().length).toBe(rows);
    expect(reports).toBe(2);

    // The watch's reseeds after it are its own again: none reports.
    let n = 0;
    const ticking = setInterval(() => tick.setAttribute('data-n', String(++n)), TICK_MS);
    try {
      await vi.advanceTimersByTimeAsync(QUIET_MS + DEBOUNCE_MS);

      expect(n).toBeGreaterThan(QUIET_MS / TICK_MS);
      expect(reports).toBe(2);
      expect(settle.settled).toBe(true);
      expect(settle.settledByTimeout).toBe(false);
    } finally {
      clearInterval(ticking);
      settle.dispose();
    }
  });
});

/** A bubbling fade-end event; jsdom implements neither `TransitionEvent` nor `AnimationEvent`. */
const fadeEnd = (type: 'transitionend' | 'animationend', propertyName = 'opacity'): Event => {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, 'propertyName', { value: propertyName });
  return event;
};

/**
 * A fade under the seeder's own root that ends with no DOM mutation (the
 * wrapper's opacity comes from a rule, as a transition's end value or an
 * animation's last keyframe would): only the fade end can make it reseed.
 */
describe('observeAndSeed: a fade end under its root', () => {
  let registry: UIBridgeRegistry;
  let stop: (() => void) | null = null;
  const seeded = (element: Element) =>
    registry.getAllElements().some((entry) => entry.element === element);
  /** A heading under an in-root wrapper a `<head>` rule holds at 0, refused at rest; then the rule lifts. */
  const ruleFadedHeading = () => {
    const sheet = document.createElement('style');
    sheet.textContent = '.fading { opacity: 0; }';
    document.head.appendChild(sheet);
    const wrapper = document.createElement('div');
    wrapper.className = 'fading';
    document.body.appendChild(wrapper);
    const faded = heading('Faded heading', wrapper);

    stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(seeded(faded)).toBe(false);

    // No mutation the observer or the watch hears: the rule's text changes.
    sheet.textContent = '.fading { opacity: 1; }';
    expect(getComputedStyle(wrapper).opacity).toBe('1');
    return { wrapper, faded };
  };

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
  });

  afterEach(() => {
    try {
      stop?.();
    } finally {
      stop = null;
      vi.restoreAllMocks();
      document.body.innerHTML = '';
      document.head.innerHTML = '';
    }
  });

  it('an opacity transitionend on the wrapper seeds its heading', async () => {
    const { wrapper, faded } = ruleFadedHeading();

    wrapper.dispatchEvent(fadeEnd('transitionend'));

    await waitForScan(() => expect(seeded(faded)).toBe(true));
  });

  it('an animationend on the wrapper seeds its heading', async () => {
    const { wrapper, faded } = ruleFadedHeading();

    wrapper.dispatchEvent(fadeEnd('animationend'));

    await waitForScan(() => expect(seeded(faded)).toBe(true));
  });

  it('a transform transitionend does not reseed; an opacity one then does', async () => {
    const { wrapper, faded } = ruleFadedHeading();

    wrapper.dispatchEvent(fadeEnd('transitionend', 'transform'));
    // Stays put (scan-wait.ts): the 0 ms debounce has long run by now.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seeded(faded)).toBe(false);

    wrapper.dispatchEvent(fadeEnd('transitionend'));
    await waitForScan(() => expect(seeded(faded)).toBe(true));
  });

  it('a fade end on an element no blocker holds does not reseed; one on the refusing blocker does', async () => {
    // A visible list item a hover fade runs on, present before the first seed.
    const item = document.createElement('li');
    item.textContent = 'Hover me';
    document.body.appendChild(item);
    const { wrapper, faded } = ruleFadedHeading();

    item.dispatchEvent(fadeEnd('transitionend'));
    // Stays put (scan-wait.ts): a reseed would have seeded the lifted heading.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seeded(faded)).toBe(false);

    wrapper.dispatchEvent(fadeEnd('transitionend'));
    await waitForScan(() => expect(seeded(faded)).toBe(true));
  });

  it('a fade end inside the inspector panel does not reseed, though the panel lies inside the refusing blocker', async () => {
    const sheet = document.createElement('style');
    sheet.textContent = 'body { opacity: 0; }';
    document.head.appendChild(sheet);
    const faded = heading('Faded heading', document.body);
    const panel = document.createElement('div');
    panel.setAttribute(INSPECTOR_PANEL_ATTR, '');
    const readout = document.createElement('span');
    panel.appendChild(readout);
    document.body.appendChild(panel);

    stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(seeded(faded)).toBe(false);
    sheet.textContent = 'body { opacity: 1; }';

    readout.dispatchEvent(fadeEnd('transitionend'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seeded(faded)).toBe(false);

    // The same blocker, outside the panel: heard.
    faded.dispatchEvent(fadeEnd('transitionend'));
    await waitForScan(() => expect(seeded(faded)).toBe(true));
  });

  it('a fade end a handler below the root stops is still heard: the listeners are in the capture phase', async () => {
    const { wrapper, faded } = ruleFadedHeading();
    wrapper.addEventListener('transitionend', (event) => event.stopPropagation());

    wrapper.dispatchEvent(fadeEnd('transitionend'));

    await waitForScan(() => expect(seeded(faded)).toBe(true));
  });

  it('the function it returns removes both fade-end listeners', () => {
    const listen = vi.spyOn(document.body, 'addEventListener');
    const unlisten = vi.spyOn(document.body, 'removeEventListener');
    const isFade = ([type]: unknown[]) => type === 'transitionend' || type === 'animationend';

    const stopNow = observeAndSeed(registry, document.body, { debounceMs: 0 });
    const added = listen.mock.calls.filter(isFade);
    expect(added.map(([type]) => type).sort()).toEqual(['animationend', 'transitionend']);

    stopNow();

    expect(unlisten.mock.calls.filter(isFade)).toEqual(expect.arrayContaining(added));
    expect(unlisten.mock.calls.filter(isFade)).toHaveLength(added.length);
  });
});

/**
 * A content or media candidate refused for its OWN `opacity: 0` (a delayed CSS
 * fade-in, fill-mode backwards): the gates refuse it before any ancestor is
 * read, so no blocker is recorded for it. jsdom runs no animation, so a
 * `<head>` rule's text stands for the animated value, and the end is
 * dispatched by hand; `seed-registry.fade-in.smoke.test.ts` has Chromium fire
 * it.
 */
describe("observeAndSeed: a fade-in of a candidate's own opacity", () => {
  let registry: UIBridgeRegistry;
  let stop: (() => void) | null = null;
  const seeded = (element: Element) =>
    registry.getAllElements().some((entry) => entry.element === element);
  const rules = (text: string): HTMLStyleElement => {
    const sheet = document.createElement('style');
    sheet.textContent = text;
    document.head.appendChild(sheet);
    return sheet;
  };
  /** Stays put (scan-wait.ts): long enough for a reseed at debounce 0. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
  });

  afterEach(() => {
    try {
      stop?.();
    } finally {
      stop = null;
      vi.restoreAllMocks();
      document.body.innerHTML = '';
      document.head.innerHTML = '';
    }
  });

  it('a heading with a delayed fade-in of its own is seeded when its fade ends', async () => {
    const sheet = rules('.delayed { opacity: 0; }');
    const own = heading('Delayed heading', document.body);
    own.className = 'delayed';
    stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(seeded(own)).toBe(false);

    sheet.textContent = '.delayed { opacity: 1; }';
    own.dispatchEvent(fadeEnd('animationend'));

    await waitForScan(() => expect(seeded(own)).toBe(true));
  });

  it('an image with a delayed fade-in of its own is seeded when its fade ends', async () => {
    const sheet = rules('.delayed { opacity: 0; }');
    const image = makeImage({
      alt: 'Delayed chart',
      src: '/delayed.png',
      natural: [100, 100],
      attrs: { class: 'delayed' },
    });
    stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(seeded(image)).toBe(false);

    sheet.textContent = '.delayed { opacity: 1; }';
    image.dispatchEvent(fadeEnd('animationend'));

    await waitForScan(() => expect(seeded(image)).toBe(true));
  });

  it.each(['heading', 'section'] as const)(
    'a section and its heading fading in one after the other, the %s first: the seed that refused the heading records the section, so the later end is heard',
    async (first) => {
      const sheet = rules('.section { opacity: 0; } .delayed { opacity: 0; }');
      const section = document.createElement('section');
      section.className = 'section';
      document.body.appendChild(section);
      const own = heading('Staggered heading', section);
      own.className = 'delayed';
      stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
      expect(seeded(own)).toBe(false);

      // The first fade ends while the other element still holds the heading at 0.
      sheet.textContent =
        first === 'heading'
          ? '.section { opacity: 0; } .delayed { opacity: 1; }'
          : '.section { opacity: 1; } .delayed { opacity: 0; }';
      (first === 'heading' ? own : section).dispatchEvent(fadeEnd('animationend'));
      await settle();
      expect(seeded(own)).toBe(false);

      sheet.textContent = '.section { opacity: 1; } .delayed { opacity: 1; }';
      (first === 'heading' ? section : own).dispatchEvent(fadeEnd('animationend'));

      await waitForScan(() => expect(seeded(own)).toBe(true));
    }
  );

  it("a fade end on the section around a heading refused for its own opacity does not reseed; the heading's own does", async () => {
    // A card's own hover fade around text it never reveals costs nothing.
    const sheet = rules('.reveal { opacity: 0; }');
    const section = document.createElement('section');
    document.body.appendChild(section);
    const own = heading('Revealed heading', section);
    own.className = 'reveal';
    stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(seeded(own)).toBe(false);

    sheet.textContent = '.reveal { opacity: 1; }';
    section.dispatchEvent(fadeEnd('transitionend'));
    await settle();
    expect(seeded(own)).toBe(false);

    own.dispatchEvent(fadeEnd('transitionend'));
    await waitForScan(() => expect(seeded(own)).toBe(true));
  });

  it('a fade end on a hover-revealed aria-hidden icon or paragraph does not reseed: no fade of its own could register it', async () => {
    // A heading under a rule-faded wrapper is the witness: only a reseed seeds it.
    const sheet = rules('.icon { opacity: 0; } .fading { opacity: 0; }');
    const icon = makeImage({
      alt: '',
      src: '/chevron.png',
      natural: [16, 16],
      attrs: { class: 'icon', 'aria-hidden': 'true' },
    });
    const decorativeParagraph = document.createElement('p');
    decorativeParagraph.className = 'icon';
    decorativeParagraph.setAttribute('aria-hidden', 'true');
    decorativeParagraph.textContent = 'Decorative paragraph';
    document.body.appendChild(decorativeParagraph);
    const wrapper = document.createElement('div');
    wrapper.className = 'fading';
    document.body.appendChild(wrapper);
    const witness = heading('Witness heading', wrapper);
    stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    expect(seeded(witness)).toBe(false);

    sheet.textContent = '.icon { opacity: 1; } .fading { opacity: 1; }';
    icon.dispatchEvent(fadeEnd('transitionend'));
    decorativeParagraph.dispatchEvent(fadeEnd('transitionend'));
    await settle();
    expect(seeded(witness)).toBe(false);
    expect(seeded(icon) || seeded(decorativeParagraph)).toBe(false);

    wrapper.dispatchEvent(fadeEnd('transitionend'));
    await waitForScan(() => expect(seeded(witness)).toBe(true));
  });
});

describe('observeAndSeed: fade ends under its root, over time', () => {
  const DEBOUNCE_MS = 100;
  let registry: UIBridgeRegistry;
  let stop: (() => void) | null = null;
  const seeded = (element: Element) =>
    registry.getAllElements().some((entry) => entry.element === element);
  /** A heading under an in-root wrapper a `<head>` rule holds at 0. */
  const ruleFaded = () => {
    const sheet = document.createElement('style');
    sheet.textContent = '.fading { opacity: 0; }';
    document.head.appendChild(sheet);
    const wrapper = document.createElement('div');
    wrapper.className = 'fading';
    document.body.appendChild(wrapper);
    return { sheet, wrapper, faded: heading('Faded heading', wrapper) };
  };

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    try {
      stop?.();
    } finally {
      stop = null;
      vi.useRealTimers();
      vi.restoreAllMocks();
      document.body.innerHTML = '';
      document.head.innerHTML = '';
    }
  });

  it('a stream of fade ends faster than the debounce does not postpone a reseed past one debounce', async () => {
    const STREAM_MS = 20;
    const { sheet, wrapper, faded } = ruleFaded();
    stop = observeAndSeed(registry, document.body, { debounceMs: DEBOUNCE_MS });
    expect(seeded(faded)).toBe(false);

    const streaming = setInterval(() => wrapper.dispatchEvent(fadeEnd('transitionend')), STREAM_MS);
    try {
      await vi.advanceTimersByTimeAsync(5 * STREAM_MS);
      // The fade lands with no mutation the seeder hears.
      sheet.textContent = '.fading { opacity: 1; }';
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + STREAM_MS);

      expect(seeded(faded)).toBe(true);
    } finally {
      clearInterval(streaming);
    }
  });

  it('fade-end reseeds that change nothing do not feed settle: the page settles quietly within the quiet window plus one debounce', async () => {
    const QUIET_MS = 300;
    const CAP_MS = 2_000;
    const SPACING_MS = 150;
    const { wrapper } = ruleFaded();
    const control = document.createElement('button');
    control.textContent = 'Control';
    document.body.appendChild(control);

    const settle = createSettleTracker({ quietMs: QUIET_MS, timeoutMs: CAP_MS });
    settle.start();
    let reports = 0;
    stop = observeAndSeed(registry, document.body, {
      debounceMs: DEBOUNCE_MS,
      onSeed: (count) => {
        reports++;
        settle.noteSeed(count);
      },
    });
    let fades = 0;
    const fading = setInterval(() => {
      fades++;
      wrapper.dispatchEvent(fadeEnd('transitionend'));
    }, SPACING_MS);
    try {
      await vi.advanceTimersByTimeAsync(QUIET_MS + DEBOUNCE_MS);

      expect(fades).toBeGreaterThan(1);
      expect(reports).toBe(1);
      expect(settle.settled).toBe(true);
      expect(settle.settledByTimeout).toBe(false);
    } finally {
      clearInterval(fading);
      settle.dispose();
    }
  });
});
