/**
 * Unit tests for injected-mode DOM → registry seeding (plan §6).
 *
 * Verifies that `seedRegistryFromDom` populates a standalone
 * `UIBridgeRegistry` with the correct elements (live refs, labels, inferred
 * actions) from a bare DOM, and that the relay dispatcher driven over that
 * registry can `find` and `act` — including the OQ-1 residual check that
 * typing into a controlled React input fires its `onChange`.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { UIBridgeRegistry, setGlobalRegistry } from '../core/registry';
import { isGeometryElement } from '../core/geometry-element';
import { executeCommand } from '../react/commandHandlers';
import { seedRegistryFromDom, observeAndSeed } from './seed-registry';
import { bridgeAccessOver } from './bridge-access';
import { makeImage, stubBox } from '../react/__tests__/media-fixture';

function setBody(html: string): void {
  document.body.innerHTML = html;
}

/**
 * jsdom computes no layout: `offsetParent` is always null, so the
 * dispatcher's visibility gates (`offsetParent !== null`) reject every
 * element. Stub just `offsetParent` so the find/act paths exercise real
 * logic. We deliberately leave `getBoundingClientRect` at jsdom's zero rect:
 * a non-zero rect would push `computeState` into a viewport hit-test
 * (`elementFromPoint`) that jsdom can't satisfy — irrelevant to what these
 * tests assert.
 */
function makeVisible(el: HTMLElement): void {
  Object.defineProperty(el, 'offsetParent', { get: () => document.body, configurable: true });
}

function makeAllVisible(): void {
  document.body.querySelectorAll<HTMLElement>('*').forEach(makeVisible);
}

describe('seedRegistryFromDom', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('registers interactive elements with live refs, labels, and inferred actions', () => {
    setBody(`
      <label for="email">Email address</label>
      <input id="email" type="text" />
      <button>Sign in</button>
      <a href="/help">Help</a>
      <div>not interactive</div>
    `);
    const registry = new UIBridgeRegistry();
    const result = seedRegistryFromDom(registry, document.body);

    expect(result.registered).toBeGreaterThanOrEqual(3);
    const all = registry.getAllElements();

    const input = all.find((e) => e.element.tagName === 'INPUT');
    expect(input).toBeDefined();
    // Live DOM ref carried through.
    expect(input!.element).toBe(document.getElementById('email'));
    // Label resolved via the associated <label for>.
    expect(input!.label).toBe('Email address');
    // Inferred input actions include type/clear.
    expect(input!.actions).toContain('type');
    expect(input!.actions).toContain('clear');

    const button = all.find((e) => e.element.tagName === 'BUTTON');
    expect(button?.label).toBe('Sign in');
    expect(button?.actions).toContain('click');
  });

  it('is idempotent across re-seeds with a shared tracked map (no duplicates)', () => {
    setBody(`<button>One</button><button>Two</button>`);
    const registry = new UIBridgeRegistry();
    const tracked = new Map<HTMLElement, string>();
    const first = seedRegistryFromDom(registry, document.body, { tracked });
    const second = seedRegistryFromDom(registry, document.body, { tracked });

    expect(first.registered).toBe(2);
    expect(second.registered).toBe(0); // already tracked
    expect(registry.getAllElements()).toHaveLength(2);
  });

  it('disambiguates colliding ids deterministically', () => {
    setBody(`<button>Save</button><button>Save</button>`);
    const registry = new UIBridgeRegistry();
    seedRegistryFromDom(registry, document.body);
    const ids = registry.getAllElements().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length); // all unique
    expect(ids.length).toBe(2);
  });

  it.each([
    ['interactive', `<canvas role="button" aria-label="Map" tabindex="0"></canvas>`],
    // jsdom lays nothing out: the box is stubbed, as the media tests below do.
    ['media', `<canvas></canvas>`],
  ])(
    'gives a canvas its %s row back once a geometry row takes the id the seeder gave it',
    (category, markup) => {
      setBody(markup);
      const canvas = document.querySelector('canvas') as HTMLCanvasElement;
      stubBox(canvas, 300, 150);
      const registry = new UIBridgeRegistry();
      const tracked = new Map<HTMLElement, string>();
      seedRegistryFromDom(registry, document.body, { tracked });
      const seeded = tracked.get(canvas);
      if (seeded === undefined) throw new Error('the first seed gave the canvas no row');
      expect(registry.getElement(seeded)?.category).toBe(category);
      // A geometry row (an entity drawn in the canvas) takes that id: its
      // `element` is the canvas it is drawn in, but the row is the entity's.
      registry.registerElement(seeded, canvas, {
        geometry: () => ({ rect: null, visible: false, inViewport: false }),
      });

      const reseed = seedRegistryFromDom(registry, document.body, { tracked });

      const own = registry
        .getAllElements()
        .filter((e) => e.element === canvas && !isGeometryElement(e))
        .map((e) => [e.id, e.category]);
      expect(reseed.registered).toBe(1);
      expect(own).toEqual([[tracked.get(canvas), category]]);
      expect(isGeometryElement(registry.getElement(seeded))).toBe(true);
    }
  );

  it('reads no id a geometry row takes over during the seed as the canvas’s own row', () => {
    setBody(`<button>Go</button><canvas role="button" aria-label="Map" tabindex="0"></canvas>`);
    const canvas = document.querySelector('canvas') as HTMLCanvasElement;
    const registry = new UIBridgeRegistry();
    // Another registrar's row for the canvas, which the seed's row index reads
    // as it begins.
    registry.registerElement('map', canvas, { label: 'Map' });
    // Hearing the seeder register the button, a listener registers a geometry
    // row (an entity drawn in the canvas) under that row's id.
    const off = registry.on<{ id: string }>('element:registered', (event) => {
      if (registry.getElement(event.data.id)?.element.tagName !== 'BUTTON') return;
      registry.registerElement('map', canvas, {
        geometry: () => ({ rect: null, visible: false, inViewport: false }),
      });
    });
    try {
      seedRegistryFromDom(registry, document.body);
    } finally {
      off();
    }

    const own = registry
      .getAllElements()
      .filter((e) => e.element === canvas && !isGeometryElement(e));
    expect(isGeometryElement(registry.getElement('map'))).toBe(true);
    expect(own.length).toBe(1);
  });

  it('reads an image again in the same seed once a listener removes the peer row that held it, when an entity took the id the seeder gave it', () => {
    setBody('<div id="app"></div>');
    const app = document.getElementById('app') as HTMLElement;
    const image = makeImage({ alt: 'Logo', src: '/logo.png', natural: [100, 100], parent: app });
    const registry = new UIBridgeRegistry();
    const tracked = new Map<HTMLElement, string>();
    seedRegistryFromDom(registry, app, { tracked });
    const seeded = tracked.get(image);
    if (seeded === undefined) throw new Error('the first seed gave the image no row');
    // An entity takes the image's id and a peer registers a row of its own for
    // it. Hidden, it is refused by the media gate before the gate asks who
    // holds it, so the seeder still maps it to the entity's id when the pass
    // asks whether another registrar's row is why it was refused.
    registry.registerElement(seeded, image, {
      geometry: () => ({ rect: null, visible: false, inViewport: false }),
    });
    registry.registerElement('peer-image', image, { label: 'Peer' });
    image.setAttribute('aria-hidden', 'true');
    // A later image, whose registration unhides it and removes the peer's row.
    const later = makeImage({ alt: 'Later', src: '/later.png', natural: [100, 100], parent: app });
    let fired = false;
    const off = registry.on<{ id: string }>('element:registered', (event) => {
      if (fired || registry.getElement(event.data.id)?.element !== later) return;
      fired = true;
      image.removeAttribute('aria-hidden');
      registry.unregisterElement('peer-image', undefined, image);
    });
    try {
      seedRegistryFromDom(registry, app, { tracked });
    } finally {
      off();
    }

    const own = registry
      .getAllElements()
      .filter((e) => e.element === image && !isGeometryElement(e))
      .map((e) => [e.id, e.category]);
    expect(fired).toBe(true);
    expect(own).toEqual([[tracked.get(image), 'media']]);
    expect(isGeometryElement(registry.getElement(seeded))).toBe(true);
  });
});

describe('executeCommand over a DOM-seeded registry (Tier 1)', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    document.body.innerHTML = '';
    registry = new UIBridgeRegistry();
    setGlobalRegistry(registry); // executeCommand reads the global registry
  });

  it('find resolves a seeded element by label', async () => {
    setBody(`
      <label for="email">Email</label>
      <input id="email" type="text" />
      <button>Continue</button>
    `);
    makeAllVisible();
    seedRegistryFromDom(registry, document.body);
    const bridge = bridgeAccessOver(registry);

    const res = (await executeCommand('find', { label: 'Email' }, bridge)) as {
      elements: Array<{ id: string }>;
      total: number;
    };
    expect(res.total).toBeGreaterThanOrEqual(1);
  });

  it('typing into a controlled React input fires its onChange (OQ-1 residual)', async () => {
    setBody(`<input id="name" type="text" />`);
    const input = document.getElementById('name') as HTMLInputElement;
    makeVisible(input);

    // Simulate a React-controlled input: install a _valueTracker and an
    // __reactProps$ onChange the dispatcher's `type` case targets.
    let observed = '';
    // React's own expando properties, which no DOM type declares.
    Reflect.set(input, '_valueTracker', { setValue: () => {} });
    Reflect.set(input, '__reactProps$test', {
      onChange: (e: { target: HTMLInputElement }) => {
        observed = e.target.value;
      },
    });

    seedRegistryFromDom(registry, document.body);
    const bridge = bridgeAccessOver(registry);
    const id = registry.getAllElements().find((e) => e.element === input)!.id;

    await executeCommand(
      'executeElementAction',
      { id, request: { action: 'type', text: 'Ada' } },
      bridge
    );

    expect(input.value).toBe('Ada');
    expect(observed).toBe('Ada'); // onChange fired with the new value
  });
});

describe('seedRegistryFromDom — media (the injected runtime sees images)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it("registers media through the React scanner's own registration", async () => {
    const hero = makeImage({
      alt: 'Hero',
      src: '/hero.png',
      natural: [400, 200],
      rendered: [200, 100],
    });
    makeImage({ alt: 'Hero', src: '/hero-b.png', natural: [10, 10] });
    const registry = new UIBridgeRegistry();
    setGlobalRegistry(registry);

    const result = seedRegistryFromDom(registry, document.body);

    expect(result.registered).toBe(2);
    // The same ids, collision rule included, as useAutoRegister assigns.
    expect(
      registry
        .getAllMediaElements()
        .map((e) => e.id)
        .sort()
    ).toEqual(['img-hero', 'img-hero-2']);
    expect(registry.getElement('img-hero')?.element).toBe(hero);

    // And the relay dispatcher answers a media find from them, with the envelope.
    const found = (await executeCommand(
      'find',
      { mediaOnly: true, skipSettle: true },
      bridgeAccessOver(registry)
    )) as { elements: Array<{ id: string; mediaMetadata?: { status?: string } }> };
    expect(found.elements.map((e) => e.id).sort()).toEqual(['img-hero', 'img-hero-2']);
    expect(found.elements.every((e) => e.mediaMetadata?.status === 'measured')).toBe(true);
  });

  it('is idempotent across re-seeds (media included)', () => {
    makeImage({ alt: 'One', src: '/one.png', natural: [1, 1] });
    const registry = new UIBridgeRegistry();
    const tracked = new Map<HTMLElement, string>();
    seedRegistryFromDom(registry, document.body, { tracked });
    const second = seedRegistryFromDom(registry, document.body, { tracked });

    expect(second.registered).toBe(0);
    expect(registry.getAllMediaElements()).toHaveLength(1);
  });

  it('a <picture> is ONE row: its <img>, typed picture, with the <source> list', () => {
    const picture = document.createElement('picture');
    picture.innerHTML = '<source srcset="/hero.avif" type="image/avif" />';
    document.body.appendChild(picture);
    makeImage({ alt: 'Hero', src: '/hero.jpg', natural: [800, 600], parent: picture });
    const registry = new UIBridgeRegistry();

    seedRegistryFromDom(registry, document.body);

    const media = registry.getAllMediaElements();
    expect(media).toHaveLength(1);
    expect(media[0].element.tagName).toBe('IMG');
    expect(media[0].type).toBe('picture');
    const facts =
      media[0].mediaMetadata?.status === 'measured' ? media[0].mediaMetadata.value : undefined;
    expect(facts?.mediaType).toBe('picture');
    expect(facts?.sources).toEqual([{ srcset: '/hero.avif', type: 'image/avif' }]);
  });
});

describe('observeAndSeed', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('seeds immediately and returns a working disconnect', () => {
    setBody(`<button>Now</button>`);
    const registry = new UIBridgeRegistry();
    const stop = observeAndSeed(registry, document.body);
    expect(registry.getAllElements().length).toBeGreaterThanOrEqual(1);
    // Disconnect must not throw and must be idempotent.
    expect(() => {
      stop();
      stop();
    }).not.toThrow();
  });

  it('flushPending runs a waiting re-seed at once, and nothing when none waits', async () => {
    setBody(`<button>Now</button>`);
    const registry = new UIBridgeRegistry();
    let seeds = 0;
    // A debounce this test never waits out: only the flush can re-seed.
    const stop = observeAndSeed(registry, document.body, {
      debounceMs: 60_000,
      onSeed: () => {
        seeds += 1;
      },
    });
    try {
      stop.flushPending();
      expect(seeds).toBe(1);

      const late = document.createElement('button');
      late.textContent = 'Late';
      document.body.appendChild(late);
      await Promise.resolve(); // the observer's own microtask
      const labels = () => registry.getAllElements().map((e) => e.label);
      expect(labels()).not.toContain('Late');

      stop.flushPending();
      expect(labels()).toContain('Late');
      expect(seeds).toBe(2);
      stop.flushPending();
      expect(seeds).toBe(2);
    } finally {
      stop();
    }
  });
});
