/**
 * ARMING — plan 2026-10-13-image-generation-and-visual-judgment, Phase 16.
 *
 * Enters where the injected runtime's population enters: `observeAndSeed`, what
 * the injected bootstrap (the bundle inject-cli adds to a page) runs to keep its
 * registry live. Before this it registered interactive elements and media only,
 * so a page driven that way had no heading in its snapshot, and
 * `text_over_image_contrast` could measure a link over a hero image but never
 * the hero's own heading. Now a heading and a paragraph register as content, with
 * the fields and the id the React scanner gives them.
 *
 * It imports only modules that exist without the change, so with the production
 * hunks reverted it fails on its assertion, never on an import.
 */

import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { observeAndSeed, seedRegistryFromDom } from './seed-registry';
import { registerContentInRegistry } from '../react/content-discovery';
import { makeImage } from '../react/__tests__/media-fixture';
import { waitForScan } from '../react/__tests__/scan-wait';
import { reading } from '../core/__fixtures__/geometry-scene';

let stop: (() => void) | undefined;

// jsdom lays nothing out, and content discovery skips an element with no box.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    width: 100,
    height: 20,
    top: 0,
    left: 0,
    right: 100,
    bottom: 20,
    toJSON: () => ({}),
  });
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function contentRows(registry: UIBridgeRegistry) {
  return registry.getAllElements().filter((e) => e.category === 'content');
}

function seed(html: string): UIBridgeRegistry {
  document.body.innerHTML = html;
  const registry = new UIBridgeRegistry();
  stop = observeAndSeed(registry, document.body);
  return registry;
}

it('a hero heading and paragraph register as content, beside the link over the same image', () => {
  const registry = seed(`
    <div class="hero">
      <h1 id="headline">Build something remarkable</h1>
      <p>Text laid over a textured photograph</p>
      <a href="/guide">Read the guide</a>
    </div>`);
  const rows = contentRows(registry);
  expect(rows.map((e) => e.content).sort()).toEqual([
    'Build something remarkable',
    'Text laid over a textured photograph',
  ]);
  for (const row of rows) expect(row.actions).toEqual([]);
  // The link is still the interactive scanner's, and only that.
  const link = registry.getAllElements().filter((e) => e.element.tagName === 'A');
  expect(link).toHaveLength(1);
  expect(link[0].category).not.toBe('content');
});

it('a re-seed registers nothing twice, and text added later registers', async () => {
  const registry = seed('<h2>First</h2>');
  expect(contentRows(registry)).toHaveLength(1);
  const added = document.createElement('p');
  added.textContent = 'Second';
  document.body.appendChild(added);
  await waitForScan(() =>
    expect(
      contentRows(registry)
        .map((e) => e.content)
        .sort()
    ).toEqual(['First', 'Second'])
  );
});

it('a heading removed from the page leaves the registry', async () => {
  const registry = seed('<h2 id="gone">Gone soon</h2><h2>Stays</h2>');
  expect(contentRows(registry)).toHaveLength(2);
  document.getElementById('gone')!.remove();
  await waitForScan(() => expect(contentRows(registry).map((e) => e.content)).toEqual(['Stays']));
});

it('an element the interactive scan holds does not register again as content', () => {
  const registry = seed(
    '<li role="button" tabindex="0">Pick me</li><table><tr><td onclick="x()">Cell</td></tr></table>'
  );
  const byElement = new Map<Element, number>();
  for (const e of registry.getAllElements()) {
    byElement.set(e.element, (byElement.get(e.element) ?? 0) + 1);
  }
  // Both nodes hold a row: an empty registry would satisfy the loop below.
  expect(byElement.size).toBe(2);
  for (const count of byElement.values()) expect(count).toBe(1);
});

it('text with no box, or hidden by style, does not register', () => {
  const registry = seed(
    '<p style="display:none">Hidden</p><p style="visibility:hidden">Gone</p><p>Shown</p>'
  );
  expect(contentRows(registry).map((e) => e.content)).toEqual(['Shown']);
});

it('text inside a redaction boundary reaches no field of the row, the id included', () => {
  const registry = seed(
    '<div data-bridge-redact="true"><p>secret value</p><h2>secret heading</h2><div role="alert">Your OTP is 123456</div></div>'
  );
  const rows = contentRows(registry);
  expect(rows).toHaveLength(3);
  const leaked = /secret|otp|123456/i;
  for (const row of rows) {
    expect(row.content).toBeUndefined();
    expect(row.label).toBeUndefined();
    expect(row.id).not.toMatch(leaked);
    expect(JSON.stringify(row.contentMetadata ?? {})).not.toMatch(leaked);
  }
});

it('three cards with one heading are three rows, so one card cannot stand for all', () => {
  const registry = seed('<h3>Featured</h3><h3>Featured</h3><h3>Featured</h3>');
  const rows = contentRows(registry);
  expect(rows.map((e) => e.id).sort()).toEqual([
    'heading-3-featured',
    'heading-3-featured-2',
    'heading-3-featured-3',
  ]);
  expect(new Set(rows.map((e) => e.element)).size).toBe(3);
});

it('a heading identical to one removed takes its id, and nothing is registered twice', async () => {
  const registry = seed('<h3 id="a">Featured</h3><h3>Featured</h3>');
  const first = document.getElementById('a')!;
  const removedId = contentRows(registry).find((e) => e.element === first)!.id;
  first.remove();
  const added = document.createElement('h3');
  added.textContent = 'Featured';
  document.body.appendChild(added);
  // The row count is 2 before the scan too, so wait for the new node's row.
  await waitForScan(() => expect(contentRows(registry).map((e) => e.element)).toContain(added));
  const rows = contentRows(registry);
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map((e) => e.element)).size).toBe(2);
  expect(rows.find((e) => e.element === added)?.id).toBe(removedId);
});

it('a row seeded as content that becomes interactive is promoted, and can be clicked', async () => {
  const registry = seed('<table><tr><th id="sort">Name</th></tr></table>');
  const th = document.getElementById('sort')!;
  expect(registry.getAllElements().find((e) => e.element === th)?.category).toBe('content');
  // Only this attribute changes: nothing else would trigger the re-seed.
  th.setAttribute('role', 'button');
  await waitForScan(() => {
    const rows = registry.getAllElements().filter((e) => e.element === th);
    expect(rows).toHaveLength(1);
    expect(rows[0].category).not.toBe('content');
    expect(rows[0].actions).toContain('click');
  });
});

it('a promoted row keeps an id its author chose', async () => {
  const registry = seed('<table><tr><th id="t" data-content-id="total">Total</th></tr></table>');
  const th = document.getElementById('t')!;
  expect(registry.getElement('total')?.category).toBe('content');
  th.setAttribute('tabindex', '0');
  th.setAttribute('role', 'button');
  await waitForScan(() => {
    expect(registry.getElement('total')?.element).toBe(th);
    expect(registry.getElement('total')?.category).not.toBe('content');
  });
});

it("a promotion removes only its own content row: another node's row that has since taken the id stays", () => {
  document.body.innerHTML = '<table><tr><th id="t" data-content-id="total">Total</th></tr></table>';
  const th = document.getElementById('t')!;
  const registry = new UIBridgeRegistry();
  const tracked = new Map<HTMLElement, string>();
  seedRegistryFromDom(registry, document.body, { tracked });
  expect(registry.getElement('total')?.element).toBe(th);

  // Another registrar gives the id to another node; this seeder's mapping still names it.
  const other = document.createElement('p');
  other.setAttribute('data-content-id', 'total');
  other.textContent = '$5';
  document.body.appendChild(other);
  registry.unregisterElement('total', undefined, th);
  expect(registerContentInRegistry(registry, other)).toBe('total');
  expect(tracked.get(th)).toBe('total');

  th.setAttribute('tabindex', '0');
  th.setAttribute('role', 'button');
  seedRegistryFromDom(registry, document.body, { tracked });

  expect(registry.getElement('total')?.element).toBe(other);
  expect(registry.getElement('total')?.category).toBe('content');
  const promoted = registry.getAllElements().filter((e) => e.element === th);
  expect(promoted).toHaveLength(1);
  expect(promoted[0].id).toBe('total-2');
  expect(promoted[0].category).not.toBe('content');
  expect(tracked.get(th)).toBe('total-2');
});

it("an element whose held id now names another node's control, or no row, is seeded as new once it becomes a control", () => {
  document.body.innerHTML =
    '<div id="app"><table><tr>' +
    '<th id="t" data-content-id="total">Total</th><th id="u" data-content-id="sum">Sum</th>' +
    '</tr></table></div>';
  const app = document.getElementById('app')!;
  const [th, u] = ['t', 'u'].map((id) => document.getElementById(id)!);
  const registry = new UIBridgeRegistry();
  const tracked = new Map<HTMLElement, string>();
  seedRegistryFromDom(registry, app, { tracked });
  expect(registry.getElement('total')?.element).toBe(th);
  expect(registry.getElement('sum')?.element).toBe(u);

  // Another registrar gives `total` to a control outside the seeder's root, and
  // removes `sum`'s row outright; this seeder's mappings still name both ids.
  const control = document.createElement('button');
  control.textContent = 'Recalculate';
  document.body.appendChild(control);
  registry.unregisterElement('total', undefined, th);
  registry.registerElement('total', control, { label: 'Recalculate' });
  registry.unregisterElement('sum', undefined, u);
  for (const cell of [th, u]) {
    cell.setAttribute('tabindex', '0');
    cell.setAttribute('role', 'button');
  }
  seedRegistryFromDom(registry, app, { tracked });

  const rowsOf = (element: HTMLElement) =>
    registry.getAllElements().filter((e) => e.element === element);
  expect(registry.getElement('total')?.element).toBe(control);
  expect(rowsOf(th).map((e) => [e.id, e.category === 'content'])).toEqual([['total-2', false]]);
  expect(rowsOf(u).map((e) => [e.id, e.category === 'content'])).toEqual([['sum', false]]);
  expect(tracked.get(th)).toBe('total-2');
  expect(tracked.get(u)).toBe('sum');
});

it('a control whose row another registrar removed is seeded again under the id it had, not its data-content-id', () => {
  document.body.innerHTML =
    '<div id="app"><button id="b" data-content-id="total">Recalculate</button></div>';
  const app = document.getElementById('app')!;
  const button = document.getElementById('b')!;
  const registry = new UIBridgeRegistry();
  const tracked = new Map<HTMLElement, string>();
  seedRegistryFromDom(registry, app, { tracked });
  const first = tracked.get(button)!;
  expect(first).not.toBe('total');
  expect(registry.getElement(first)?.category).not.toBe('content');

  registry.unregisterElement(first, undefined, button);
  seedRegistryFromDom(registry, app, { tracked });

  expect(
    registry
      .getAllElements()
      .filter((e) => e.element === button)
      .map((e) => e.id)
  ).toEqual([first]);
});

it('a content element or an image whose row another registrar took or removed is seeded again', () => {
  document.body.innerHTML =
    '<div id="app"><h2 id="t" data-content-id="total">Total</h2><h2 id="p">Plain heading</h2></div>';
  const app = document.getElementById('app')!;
  const [authored, plain] = ['t', 'p'].map((id) => document.getElementById(id)!);
  const image = makeImage({ alt: 'Chart', src: '/chart.png', natural: [100, 100], parent: app });
  const registry = new UIBridgeRegistry();
  const tracked = new Map<HTMLElement, string>();
  seedRegistryFromDom(registry, app, { tracked });
  const plainId = tracked.get(plain)!;
  const imageId = tracked.get(image)!;
  expect(tracked.get(authored)).toBe('total');
  expect(registry.getElement(plainId)?.element).toBe(plain);
  expect(registry.getElement(imageId)?.element).toBe(image);

  // Another registrar gives `total` to a control outside the seeder's root, and
  // removes the plain heading's and the image's rows outright.
  const control = document.createElement('button');
  control.textContent = 'Recalculate';
  document.body.appendChild(control);
  registry.unregisterElement('total', undefined, authored);
  registry.registerElement('total', control, { label: 'Recalculate' });
  registry.unregisterElement(plainId, undefined, plain);
  registry.unregisterElement(imageId, undefined, image);
  seedRegistryFromDom(registry, app, { tracked });

  const contentRowsOf = (element: HTMLElement) =>
    registry.getAllElements().filter((e) => e.element === element && e.category === 'content');
  expect(contentRowsOf(plain)).toHaveLength(1);
  expect(registry.getAllMediaElements().filter((e) => e.element === image)).toHaveLength(1);
  // An authored id another live node holds is refused by design
  // (`registerContentInRegistry`), but the stale mapping is dropped, so the
  // heading gets its row once that holder leaves.
  expect(contentRowsOf(authored)).toEqual([]);
  expect(tracked.has(authored)).toBe(false);
  registry.unregisterElement('total', undefined, control);
  seedRegistryFromDom(registry, app, { tracked });
  expect(registry.getElement('total')?.element).toBe(authored);
});

/** A node each of the seeder's three passes registers: a control, a heading, an image. */
const PEER_SHAPES = [
  [
    'an interactive',
    () => Object.assign(document.createElement('button'), { textContent: 'Recalculate' }),
  ],
  [
    'a content',
    () => Object.assign(document.createElement('h2'), { textContent: 'Quarterly results' }),
  ],
  ['a media', () => makeImage({ alt: 'Logo', src: '/logo.png', natural: [100, 100] })],
] as const;

/** `element` placed in a fresh `#app`, and a registry for it. */
function peerSetup(make: () => HTMLElement) {
  document.body.innerHTML = '<div id="app"></div>';
  const app = document.getElementById('app')!;
  const element = make();
  app.appendChild(element);
  return { app, element, registry: new UIBridgeRegistry() };
}

const rowIds = (registry: UIBridgeRegistry, element: Element) =>
  registry
    .getAllElements()
    .filter((e) => e.element === element)
    .map((e) => e.id);

let witnesses = 0;
/** Append a paragraph and wait until a reseed registers it: a reseed ran after what came before. */
async function reseeded(registry: UIBridgeRegistry, app: HTMLElement): Promise<void> {
  const witness = document.createElement('p');
  witness.textContent = `Witness ${++witnesses}`;
  app.appendChild(witness);
  await waitForScan(() => expect(rowIds(registry, witness)).toHaveLength(1));
}

it.each(PEER_SHAPES)(
  "%s element's peer row survives its node leaving and coming back: the seeder never prunes it",
  async (_kind, make) => {
    const { app, element, registry } = peerSetup(make);
    stop = observeAndSeed(registry, app, { debounceMs: 0 });
    const [seededId] = rowIds(registry, element);
    expect(seededId).toBeDefined();
    // A peer replaces the seeder's row with one of its own, and a reseed reads it.
    registry.unregisterElement(seededId, undefined, element);
    registry.registerElement('peer-row', element, { label: 'Peer' });
    await reseeded(registry, app);

    element.remove();
    await reseeded(registry, app);
    expect(registry.getElement('peer-row')?.element).toBe(element);

    app.appendChild(element);
    await reseeded(registry, app);
    expect(rowIds(registry, element)).toEqual(['peer-row']);
  }
);

it("a peer's content row for a <th> that gains a tabindex keeps its row: the seeder promotes only its own", async () => {
  const {
    app,
    element: th,
    registry,
  } = peerSetup(() => Object.assign(document.createElement('th'), { textContent: 'Revenue' }));
  const table = document.createElement('table');
  table.appendChild(document.createElement('tr')).appendChild(th);
  app.appendChild(table);
  stop = observeAndSeed(registry, app, { debounceMs: 0 });
  const [seededId] = rowIds(registry, th);
  expect(registry.getElement(seededId)?.category).toBe('content');
  registry.unregisterElement(seededId, undefined, th);
  registry.registerElement('peer-th', th, { label: 'Peer', category: 'content' });
  await reseeded(registry, app);

  th.setAttribute('tabindex', '0');
  await reseeded(registry, app);

  const rows = registry.getAllElements().filter((e) => e.element === th);
  expect(rows.map((e) => [e.id, e.category])).toEqual([['peer-th', 'content']]);
});

it.each(PEER_SHAPES)(
  '%s element a peer registers before the first seed gets no second row',
  async (_kind, make) => {
    const { app, element, registry } = peerSetup(make);
    registry.registerElement('peer-first', element, { label: 'Peer' });
    stop = observeAndSeed(registry, app, { debounceMs: 0 });
    await reseeded(registry, app);

    expect(rowIds(registry, element)).toEqual(['peer-first']);
  }
);

// The arming record names one plain `it` per guard: it resolves no `it.each`.
it('a heading a peer registers before the first seed gets no second row', async () => {
  const {
    app,
    element: heading,
    registry,
  } = peerSetup(() =>
    Object.assign(document.createElement('h2'), { textContent: 'Quarterly results' })
  );
  registry.registerElement('peer-first', heading, { label: 'Peer' });
  stop = observeAndSeed(registry, app, { debounceMs: 0 });
  await reseeded(registry, app);

  expect(rowIds(registry, heading)).toEqual(['peer-first']);
});

/**
 * Two elements of one kind, and a registry listener that gives the later one a
 * row of its own the moment the seeder registers the first: a row another
 * registrar adds during the seed.
 */
function midSeedPeer(make: () => HTMLElement) {
  const { app, element: first, registry } = peerSetup(make);
  const later = make();
  app.appendChild(later);
  let fired = false;
  registry.on<{ id: string }>('element:registered', (event) => {
    if (fired || registry.getElement(event.data.id)?.element !== first) return;
    fired = true;
    registry.registerElement('peer-later', later, { label: 'Peer' });
  });
  return { app, first, later, registry, fired: () => fired };
}

it.each(PEER_SHAPES)(
  '%s element a registry listener registers during the seed gets no second row',
  async (_kind, make) => {
    const { app, first, later, registry, fired } = midSeedPeer(make);
    stop = observeAndSeed(registry, app, { debounceMs: 0 });
    expect(fired()).toBe(true);
    expect(rowIds(registry, first)).toHaveLength(1);
    expect(rowIds(registry, later)).toEqual(['peer-later']);

    await reseeded(registry, app);
    expect(rowIds(registry, later)).toEqual(['peer-later']);
  }
);

it('an image a registry listener registers during the seed, as the seeder registers the image before it, gets no second row', async () => {
  const { app, first, later, registry, fired } = midSeedPeer(() =>
    makeImage({ alt: 'Logo', src: '/logo.png', natural: [100, 100] })
  );
  stop = observeAndSeed(registry, app, { debounceMs: 0 });
  expect(fired()).toBe(true);
  expect(registry.getElement(rowIds(registry, first)[0])?.category).toBe('media');
  expect(rowIds(registry, later)).toEqual(['peer-later']);

  await reseeded(registry, app);
  expect(rowIds(registry, later)).toEqual(['peer-later']);
});

it('a canvas and an image hosting geometry entities each keep their own media row', () => {
  document.body.innerHTML =
    '<div id="app"><canvas id="scene" width="40" height="40"></canvas></div>';
  const app = document.getElementById('app')!;
  const canvas = document.getElementById('scene')!;
  const image = makeImage({ alt: 'Map', src: '/map.png', natural: [100, 100], parent: app });
  const registry = new UIBridgeRegistry();
  // A geometry row's element is only its host: the entities drawn there, not the node.
  for (const host of [canvas, image]) {
    registry.registerElement(`${host.tagName}:plot-1`, host, { geometry: () => reading() });
    registry.registerElement(`${host.tagName}:plot-2`, host, { geometry: () => reading() });
  }
  stop = observeAndSeed(registry, app, { debounceMs: 0 });

  for (const host of [canvas, image]) {
    const mediaRows = registry
      .getAllMediaElements()
      .filter((e) => e.element === host && e.geometry === undefined);
    expect(mediaRows).toHaveLength(1);
  }
});

it('a control and a heading whose peer rows are removed during the seed get their rows in that same seed', () => {
  document.body.innerHTML =
    '<div id="app"><button id="a">Apply</button><button id="b">Recalculate</button>' +
    '<h2 id="h">Quarterly results</h2></div>';
  const app = document.getElementById('app')!;
  const [first, control, heading] = ['a', 'b', 'h'].map((id) => document.getElementById(id)!);
  const registry = new UIBridgeRegistry();
  registry.registerElement('peer-b', control, { label: 'Peer' });
  registry.registerElement('peer-h', heading, { label: 'Peer' });
  let fired = false;
  registry.on<{ id: string }>('element:registered', (event) => {
    if (fired || registry.getElement(event.data.id)?.element !== first) return;
    fired = true;
    registry.unregisterElement('peer-b', undefined, control);
    registry.unregisterElement('peer-h', undefined, heading);
  });

  stop = observeAndSeed(registry, app, { debounceMs: 0 });

  expect(fired).toBe(true);
  const categoriesOf = (element: HTMLElement) =>
    registry
      .getAllElements()
      .filter((e) => e.element === element)
      .map((e) => e.category);
  expect(categoriesOf(control)).toEqual(['interactive']);
  expect(categoriesOf(heading)).toEqual(['content']);
});

it('a seed leaves no registry listener behind, when it completes and when a registration throws', () => {
  document.body.innerHTML = '<div id="app"><button>Apply</button></div>';
  const app = document.getElementById('app')!;
  const registry = new UIBridgeRegistry();
  const realOn = registry.on.bind(registry);
  let subscribed = 0;
  let live = 0;
  vi.spyOn(registry, 'on').mockImplementation(((
    type: Parameters<typeof realOn>[0],
    listener: Parameters<typeof realOn>[1]
  ) => {
    const off = realOn(type, listener);
    subscribed++;
    live++;
    let released = false;
    return () => {
      if (!released) live--;
      released = true;
      off();
    };
  }) as typeof registry.on);
  const tracked = new Map<HTMLElement, string>();

  seedRegistryFromDom(registry, app, { tracked });
  expect(subscribed).toBeGreaterThan(0);
  expect(live).toBe(0);

  const later = document.createElement('button');
  later.textContent = 'Recalculate';
  app.appendChild(later);
  vi.spyOn(registry, 'registerElement').mockImplementationOnce(() => {
    throw new Error('registration failed');
  });
  const before = subscribed;
  expect(() => seedRegistryFromDom(registry, app, { tracked })).toThrow('registration failed');
  expect(subscribed).toBeGreaterThan(before);
  expect(live).toBe(0);
});

it('a node two peer rows hold, whose first row is removed during the seed, keeps the second and gets no row from the seeder', () => {
  document.body.innerHTML =
    '<div id="app"><button id="a">Apply</button><button id="x">Recalculate</button>' +
    '<h2 id="h">Quarterly results</h2></div>';
  const app = document.getElementById('app')!;
  const [first, control, heading] = ['a', 'x', 'h'].map((id) => document.getElementById(id)!);
  const registry = new UIBridgeRegistry();
  for (const [element, name] of [
    [control, 'x'],
    [heading, 'h'],
  ] as const) {
    registry.registerElement(`peer-${name}1`, element, { label: 'Peer' });
    registry.registerElement(`peer-${name}2`, element, { label: 'Peer' });
  }
  let fired = false;
  registry.on<{ id: string }>('element:registered', (event) => {
    if (fired || registry.getElement(event.data.id)?.element !== first) return;
    fired = true;
    registry.unregisterElement('peer-x1', undefined, control);
    registry.unregisterElement('peer-h1', undefined, heading);
  });

  stop = observeAndSeed(registry, app, { debounceMs: 0 });

  expect(fired).toBe(true);
  expect(rowIds(registry, control)).toEqual(['peer-x2']);
  expect(rowIds(registry, heading)).toEqual(['peer-h2']);
});

it('an image refused while a peer row held it gets its row in the same seed once a listener removes that row', () => {
  document.body.innerHTML = '<div id="app"></div>';
  const app = document.getElementById('app')!;
  const first = makeImage({ alt: 'First', src: '/first.png', natural: [100, 100], parent: app });
  const image = makeImage({ alt: 'Logo', src: '/logo.png', natural: [100, 100], parent: app });
  const registry = new UIBridgeRegistry();
  registry.registerElement('peer-image', image, { label: 'Peer' });
  let fired = false;
  registry.on<{ id: string }>('element:registered', (event) => {
    if (fired || registry.getElement(event.data.id)?.element !== first) return;
    fired = true;
    registry.unregisterElement('peer-image', undefined, image);
  });

  stop = observeAndSeed(registry, app, { debounceMs: 0 });

  expect(fired).toBe(true);
  expect(registry.getAllMediaElements().filter((e) => e.element === image)).toHaveLength(1);
});

it('images a listener releases during the seed are read again only up to the media cap', () => {
  document.body.innerHTML = '<div id="app"></div><div id="outside"></div>';
  const app = document.getElementById('app')!;
  const outside = document.getElementById('outside')!;
  const registry = new UIBridgeRegistry();
  // 198 media rows outside the root: the cap of 200 leaves room for two.
  for (let i = 0; i < 198; i++) {
    const image = makeImage({
      alt: `Pre ${i}`,
      src: `/pre${i}.png`,
      natural: [100, 100],
      parent: outside,
    });
    registry.registerElement(`pre-${i}`, image, { label: 'Pre', category: 'media' });
  }
  const first = makeImage({ alt: 'First', src: '/first.png', natural: [100, 100], parent: app });
  const held = [0, 1, 2].map((i) =>
    makeImage({ alt: `Held ${i}`, src: `/held${i}.png`, natural: [100, 100], parent: app })
  );
  held.forEach((image, i) => registry.registerElement(`peer-${i}`, image, { label: 'Peer' }));
  let fired = false;
  registry.on<{ id: string }>('element:registered', (event) => {
    if (fired || registry.getElement(event.data.id)?.element !== first) return;
    fired = true;
    held.forEach((image, i) => registry.unregisterElement(`peer-${i}`, undefined, image));
  });

  seedRegistryFromDom(registry, app, { tracked: new Map() });

  expect(fired).toBe(true);
  expect(registry.getAllMediaElements()).toHaveLength(200);
  expect(rowIds(registry, first)).toHaveLength(1);
  expect(held.map((image) => rowIds(registry, image).length)).toEqual([1, 0, 0]);
});

it('an id a listener registers during the seed is not the one the seeder derives for a later control', () => {
  document.body.innerHTML =
    '<div id="app"><button id="a">Apply</button><button id="c">Recalculate</button></div>';
  const app = document.getElementById('app')!;
  const [first, later] = ['a', 'c'].map((id) => document.getElementById(id)!);
  // The id the seeder derives for the later control, read from a seed of its own.
  const probe = new UIBridgeRegistry();
  seedRegistryFromDom(probe, app);
  const derived = rowIds(probe, later)[0];
  expect(derived).toBeDefined();
  const outside = document.createElement('div');
  document.body.appendChild(outside);
  const registry = new UIBridgeRegistry();
  let fired = false;
  registry.on<{ id: string }>('element:registered', (event) => {
    if (fired || registry.getElement(event.data.id)?.element !== first) return;
    fired = true;
    registry.registerElement(derived, outside, { label: 'Peer' });
  });

  stop = observeAndSeed(registry, app, { debounceMs: 0 });

  expect(fired).toBe(true);
  expect(registry.getElement(derived)?.element).toBe(outside);
  expect(rowIds(registry, later)).toEqual([`${derived}-2`]);
});

it.each(PEER_SHAPES)(
  '%s element a peer re-registers under an id of its own keeps that one row',
  (_kind, make) => {
    document.body.innerHTML = '<div id="app"></div>';
    const app = document.getElementById('app')!;
    const element = make();
    app.appendChild(element);
    const registry = new UIBridgeRegistry();
    const tracked = new Map<HTMLElement, string>();
    seedRegistryFromDom(registry, app, { tracked });
    const seededId = tracked.get(element)!;
    expect(registry.getElement(seededId)?.element).toBe(element);

    registry.unregisterElement(seededId, undefined, element);
    registry.registerElement('peer-row', element, { label: 'Peer' });
    seedRegistryFromDom(registry, app, { tracked });
    seedRegistryFromDom(registry, app, { tracked });

    const rows = registry.getAllElements().filter((e) => e.element === element);
    expect(rows.map((e) => e.id)).toEqual(['peer-row']);
  }
);

it('an authored content id does not rename a control that was never a content row', () => {
  const registry = seed(
    '<p data-content-id="total">$5</p><button data-content-id="total">Recalculate</button>'
  );
  const total = registry.getElement('total');
  expect(total?.element.tagName).toBe('P');
  const button = registry.getAllElements().find((e) => e.element.tagName === 'BUTTON');
  expect(button?.id).not.toBe('total');
});

// Seeding 600 cells is linear since content discovery reads a cell's column from
// `cellIndex` (plan 2026-12-01-ui-bridge-dom-seed-cost-grows-with-page-size): measured
// 0.9 s locally, from 8.1 s (18.6 s on a CI runner), so the default bound holds it.
it('when the cap binds, a heading below a large table still gets its row', () => {
  const cells = Array.from({ length: 600 }, (_, i) => `<td>Cell ${i}</td>`).join('');
  const registry = seed(`<table><tr>${cells}</tr></table><h1>Hero heading</h1>`);
  const rows = contentRows(registry);
  expect(rows).toHaveLength(500);
  expect(rows.some((e) => e.content === 'Hero heading')).toBe(true);
});

it('content does not arm settle: a text splash is not the page having arrived', () => {
  document.body.innerHTML = '<h1>Loading…</h1><p>Please wait</p>';
  const registry = new UIBridgeRegistry();
  const counts: number[] = [];
  stop = observeAndSeed(registry, document.body, { onSeed: (n) => counts.push(n) });
  expect(contentRows(registry)).toHaveLength(2);
  expect(counts).toEqual([0]);
  stop();
  document.body.innerHTML = '<h1>Ready</h1><button>Go</button>';
  const counts2: number[] = [];
  stop = observeAndSeed(new UIBridgeRegistry(), document.body, { onSeed: (n) => counts2.push(n) });
  expect(counts2).toEqual([1]);
});
