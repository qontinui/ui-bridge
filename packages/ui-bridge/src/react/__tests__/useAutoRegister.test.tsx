/**
 * useAutoRegister Hook Tests
 *
 * Covers the auto-instrumentation hardening (Item 5):
 *
 * 1. Unwrapped interactive elements (button, input, a[href]) get
 *    `data-ui-bridge-id` stamped on the DOM so the SDK's attribute-poll
 *    fallback path can resolve them for bbox tracking.
 * 2. Each registration carries `origin: 'auto'` so snapshot consumers can
 *    distinguish scanner-discovered elements from explicit
 *    `useUIElement` hook registrations (which would be `origin: 'hook'`).
 * 3. Already-stamped attributes are not overwritten.
 * 4. Hidden inputs are excluded (the tightened selector).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { useAutoRegister } from '../useAutoRegister';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { waitForScan } from './scan-wait';

// Build a minimal-but-realistic bridge context: the hook only needs
// `registry`, plus optional `relationshipTracker`/`dragDropDetector`
// that it guards with `?.`. We pass those as `undefined` so the no-op
// branches run.
function createMockBridge(registry: UIBridgeRegistry): UIBridgeContextValue {
  return {
    registry,
    // The guarded paths in useAutoRegister short-circuit when these are
    // absent — perfect for a focused scanner test.
    relationshipTracker: undefined,
    dragDropDetector: undefined,
  } as unknown as UIBridgeContextValue;
}

// Mock UIBridgeProvider so the hook picks up our registry without needing
// the full provider tree.
let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

/**
 * The debounce window the remove-and-remount tests run inside. Their timers are
 * fake, so the window is never outrun however slowly the steps run.
 */
const REMOUNT_WINDOW_MS = 400;

/** The interactive pass waits {@link REMOUNT_WINDOW_MS}. */
function SlowHarness() {
  useAutoRegister({
    enabled: true,
    debounceMs: REMOUNT_WINDOW_MS,
    contentDiscovery: { enabled: false },
    mediaDiscovery: { enabled: false },
  });
  return null;
}

/** The content pass waits {@link REMOUNT_WINDOW_MS}. */
function SlowContentHarness() {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    contentDiscovery: { contentDebounceMs: REMOUNT_WINDOW_MS },
    mediaDiscovery: { enabled: false },
  });
  return null;
}

function AutoRegisterHarness() {
  useAutoRegister({
    enabled: true,
    // debounceMs = 0 so pending registrations flush on the next timer tick.
    debounceMs: 0,
    // Allow hidden elements to show up in the scan — we still want the
    // selector to filter `input[type=hidden]`, so this is the strictest
    // possible test of selector behaviour.
    includeHidden: true,
    // Content/media discovery off — Item 5 is about interactive elements.
    contentDiscovery: { enabled: false },
    mediaDiscovery: { enabled: false },
  });
  return null;
}

describe('useAutoRegister — attribute stamping', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = createMockBridge(registry);
  });

  afterEach(() => {
    cleanup();
    mockBridge = null;
    document.body.innerHTML = '';
  });

  it('stamps data-ui-bridge-id on three unwrapped interactive elements', async () => {
    // Fixture: a button, a text input, a link — none wrapped with useUIElement.
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <button type="button">Save</button>
      <input type="text" placeholder="Name" />
      <a href="/home">Home</a>
    `;
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);

    const button = fixture.querySelector('button')!;
    const input = fixture.querySelector('input')!;
    const link = fixture.querySelector('a')!;

    await waitForScan(() => {
      // Every interactive element got the fallback attribute.
      expect(button.getAttribute('data-ui-bridge-id')).toBeTruthy();
      expect(input.getAttribute('data-ui-bridge-id')).toBeTruthy();
      expect(link.getAttribute('data-ui-bridge-id')).toBeTruthy();
      // Three registrations landed in the registry.
      expect(registry.getAllElements().length).toBeGreaterThanOrEqual(3);
    });
    const elements = registry.getAllElements();

    // All scanner-discovered elements are tagged origin='auto' so downstream
    // consumers can filter them out of hook-only snapshots.
    for (const el of elements) {
      expect(el.origin).toBe('auto');
    }
  });

  it('does not overwrite a pre-existing data-ui-bridge-id', async () => {
    const fixture = document.createElement('div');
    const btn = document.createElement('button');
    btn.textContent = 'Already tagged';
    btn.setAttribute('data-ui-bridge-id', 'caller-assigned-id');
    fixture.appendChild(btn);
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);
    // The pass registers the button under the id it already carries; the
    // attribute is read only once that pass has run.
    await waitForScan(() => expect(registry.getElement('caller-assigned-id')?.element).toBe(btn));

    // Attribute survives — the scanner must never clobber a consumer-set id.
    expect(btn.getAttribute('data-ui-bridge-id')).toBe('caller-assigned-id');
  });

  it('registers author-tagged non-interactive containers via data-ui-bridge-id', async () => {
    // Productivity-stack §10 regression: a <section role="region"> carrying
    // data-ui-bridge-id should be discoverable via the SDK registry, not
    // just via raw DOM querySelector. Without this the runner's spec
    // assertions targeting container ids fail at verification time even
    // though the markers are in the DOM.
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <section
        role="region"
        aria-labelledby="region-heading"
        data-ui-bridge-id="productivity.coord-recommendations"
      >
        <h2 id="region-heading">Recommendations Queue</h2>
        <button>Refresh</button>
      </section>
    `;
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);

    const refreshButton = fixture.querySelector('button')!;
    const [tagged, refresh] = await waitForScan(() => {
      // The section itself must be in the registry under the author-supplied id.
      const row = registry.getElement('productivity.coord-recommendations');
      expect(row).toBeDefined();
      // The interactive child is still picked up alongside.
      const child = registry.getAllElements().find((e) => e.element === refreshButton);
      expect(child).toBeDefined();
      return [row, child] as const;
    });
    expect(tagged?.origin).toBe('auto');
    // No type clobbering — section falls through to 'generic' since
    // role="region" isn't in the type roleMap.
    expect(tagged?.type).toBe('generic');
    expect(refresh?.label).toBe('Refresh');
  });

  it('excludes hidden inputs from auto-registration', async () => {
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <input type="hidden" name="csrf" value="abc123" />
      <input type="text" placeholder="visible" />
    `;
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);

    const hidden = fixture.querySelector('input[type="hidden"]') as HTMLInputElement;
    const visible = fixture.querySelector('input[type="text"]') as HTMLInputElement;

    // Visible text input gets stamped as normal. The pass that stamps it is
    // the one that would have stamped the hidden input, so it settles both.
    await waitForScan(() => expect(visible.getAttribute('data-ui-bridge-id')).toBeTruthy());
    // Hidden inputs never appear in the snapshot — they have no
    // visual representation for a runner to grounding-click.
    expect(hidden.getAttribute('data-ui-bridge-id')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// persistWhileMounted — logically-persistent elements bypass the visibility
// gate. Covers sidebar navigation items that live inside a collapsible group
// (opacity:0 / max-height:0 during the collapsed state) but must stay in the
// registry so UI Bridge clients can still discover and drive them.
// ---------------------------------------------------------------------------

// Harness variant that does NOT set includeHidden — so the visibility gate is
// active. The `persistWhileMounted` option is the only thing that should let
// an opacity-0 element through.
function PersistHarness({ persistWhileMounted }: { persistWhileMounted?: boolean }) {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    contentDiscovery: { enabled: false },
    mediaDiscovery: { enabled: false },
    persistWhileMounted,
  });
  return null;
}

describe('useAutoRegister — id stability', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = createMockBridge(registry);
  });

  afterEach(() => {
    cleanup();
    mockBridge = null;
    document.body.innerHTML = '';
  });

  // A Radix `Tabs.List` renders `<div role="tablist">`. Its id is derived from
  // its kind, so the kind must stay `generic` or every pinned id is renamed.
  it('a Radix-style TabsList (div role=tablist) gets a generic-… id', async () => {
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <div role="tablist" aria-label="Settings" aria-orientation="horizontal">
        <button role="tab" aria-selected="true">General</button>
      </div>
    `;
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);

    const tablist = fixture.querySelector<HTMLElement>('[role="tablist"]')!;
    const registered = await waitForScan(() => {
      const row = registry.findByDOMElement(tablist);
      expect(row).toBeDefined();
      return row;
    });
    expect(registered?.type).toBe('generic');
    expect(registered?.id).toMatch(/^generic-/);
    expect(tablist.getAttribute('data-ui-bridge-id')).toMatch(/^generic-/);
  });
});

describe('useAutoRegister — persistWhileMounted', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = createMockBridge(registry);
  });

  afterEach(() => {
    // The restore must run even when cleanup() throws, or it leaks into the
    // file's next test.
    try {
      cleanup();
    } finally {
      vi.useRealTimers();
      mockBridge = null;
      document.body.innerHTML = '';
    }
  });

  /**
   * Make `el`'s OWN opacity the only reason the visibility gate refuses it. The
   * gate reads the element's own computed `display`, `visibility` and
   * `opacity`, its box, and then the effective opacity of its paint-parent
   * chain (an `opacity: 0` ancestor refuses too, since `opacity` is not
   * inherited; a top-layer element is exempt). jsdom lays out nothing, so
   * without a box every element is refused for its 0×0 size. A test that
   * proves the OWN-opacity read keeps `el`'s ancestors opaque: under an
   * `opacity: 0` ancestor the ancestor arm would refuse it by itself.
   */
  function opacityZeroWithBox(el: HTMLElement): void {
    el.style.opacity = '0';
    el.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
  }

  it('registers opacity-0 elements when the hook option is set', async () => {
    // The group is styled like the runner's NavGroup collapsed state:
    // opacity:0 + max-height:0. The button has a box and its own opacity: 0, so
    // isElementVisible would refuse it for its opacity alone; persistWhileMounted
    // is what lets it past.
    const fixture = document.createElement('div');
    fixture.style.opacity = '0';
    fixture.style.maxHeight = '0';
    fixture.style.overflow = 'hidden';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Settings';
    opacityZeroWithBox(btn);
    fixture.appendChild(btn);
    document.body.appendChild(fixture);

    render(<PersistHarness persistWhileMounted />);

    await waitForScan(() => {
      expect(btn.getAttribute('data-ui-bridge-id')).toBeTruthy();
      expect(registry.getAllElements().length).toBeGreaterThanOrEqual(1);
    });
  });

  it('registers individual opacity-0 elements carrying data-ui-bridge-persist', async () => {
    // Per-element opt-in: global flag stays off, but a single element marks
    // itself persistent. The other opacity-0 sibling still gets rejected. The
    // fixture is opaque, so the sibling is refused for its OWN opacity alone.
    const fixture = document.createElement('div');
    const persistent = document.createElement('button');
    persistent.type = 'button';
    persistent.textContent = 'Keep me';
    persistent.setAttribute('data-ui-bridge-persist', 'true');
    opacityZeroWithBox(persistent);
    const skipped = document.createElement('button');
    skipped.type = 'button';
    skipped.textContent = 'Skip me';
    opacityZeroWithBox(skipped);
    fixture.appendChild(persistent);
    fixture.appendChild(skipped);
    document.body.appendChild(fixture);

    render(<PersistHarness />);

    await waitForScan(() => expect(persistent.getAttribute('data-ui-bridge-id')).toBeTruthy());
    // The sibling was refused by the same mount scan, so the pass that stamped
    // `persistent` had nothing queued for it.
    expect(skipped.getAttribute('data-ui-bridge-id')).toBeNull();
  });

  it('never registers a persistent element that left the DOM before the debounce flushed: its remounted twin keeps the id', async () => {
    // A table header button marked persistent is queued, then the table
    // unmounts (a loading state) and remounts within one debounce window.
    // Only the connected button may hold the test id; no `-1` twin appears.
    // The debounce runs on fake time, so the remove-and-remount lands inside
    // its window however long the steps between take.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const persistentButton = () => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Typ';
      btn.setAttribute('data-ui-bridge-test-id', 'documents.list.sort-type');
      btn.setAttribute('data-ui-bridge-persist', 'true');
      return btn;
    };
    render(<SlowHarness />);
    // Every node handed to the registry. The final holder alone cannot show the
    // detached node was refused: had it been registered, the hook's
    // `releaseIfDisplaced` would release it and the live node would take its id
    // within the same pass.
    const registerElement = vi.spyOn(registry, 'registerElement');

    const first = persistentButton();
    document.body.appendChild(first);
    // The observer's callback is a microtask: it queues `first` while it is
    // still connected. No fake time passes.
    await Promise.resolve();
    first.remove();
    const second = persistentButton();
    document.body.appendChild(second);
    await Promise.resolve();

    // One tick short of the window, the debounced pass has not run.
    vi.advanceTimersByTime(REMOUNT_WINDOW_MS - 1);
    expect(registry.getAllElements()).toHaveLength(0);
    vi.advanceTimersByTime(1);

    expect(registry.getElement('documents.list.sort-type')?.element).toBe(second);
    expect(registry.getElement('documents.list.sort-type-1')).toBeUndefined();
    expect(
      registry.getAllElements().filter((e) => e.id.startsWith('documents.list.sort-type'))
    ).toHaveLength(1);
    // The live node was registered; the detached one never was.
    const registeredNodes = registerElement.mock.calls.map(([, element]) => element);
    expect(registeredNodes).toContain(second);
    expect(registeredNodes).not.toContain(first);
  });

  it('keeps legacy behavior when the flag is off and element is not marked', async () => {
    // Baseline: opacity-0 element with no persist marker stays out of the
    // registry when the hook option is default-off. Protects the current
    // behavior consumers rely on. The fixture is opaque, so the button is
    // refused for its OWN opacity alone.
    const fixture = document.createElement('div');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Should skip';
    opacityZeroWithBox(btn);
    fixture.appendChild(btn);
    document.body.appendChild(fixture);

    render(<PersistHarness />);
    // Stays put: the mount scan refuses the button at the visibility gate and
    // queues nothing, so no debounced pass can register it later; a wait for
    // its absence would pass at once, so this keeps a fixed flush. The flush is
    // not vacuous: it outlasts the 0 ms debounce a regressed mount scan would
    // arm before it, so a gate regression is caught.
    await new Promise((r) => setTimeout(r, 5));

    expect(btn.getAttribute('data-ui-bridge-id')).toBeNull();
    expect(registry.getAllElements().length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Item 1 — semantic content registration via `data-ui-bridge-content`.
// Non-interactive cards/badges/pills that carry the attribute appear in the
// snapshot as `kind: "content"` entries with `content` set to the normalized
// textContent. The attribute value is the snapshot id verbatim.
// ---------------------------------------------------------------------------

describe('useAutoRegister — data-ui-bridge-content (Item 1)', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = createMockBridge(registry);
  });

  afterEach(() => {
    // The restore must run even when cleanup() throws, or it leaks into the
    // file's next test.
    try {
      cleanup();
    } finally {
      vi.useRealTimers();
      mockBridge = null;
      document.body.innerHTML = '';
    }
  });

  it('never registers a detached content node: a card remounted inside one debounce window keeps its id on the live node', async () => {
    // The content debounce runs on fake time, so the remove-and-remount lands
    // inside its window however long the steps between take.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const card = (text: string) => {
      const div = document.createElement('div');
      div.setAttribute('data-ui-bridge-content', 'documents.list.card-1');
      div.textContent = text;
      return div;
    };
    render(<SlowContentHarness />);
    // Every node handed to the registry. The final holder alone cannot show the
    // detached node was refused: had it been registered, the live node would
    // take its id over within the same pass.
    const registerElement = vi.spyOn(registry, 'registerElement');

    const first = card('alt');
    document.body.appendChild(first);
    // The observer's callback is a microtask: it queues `first` while it is
    // still connected. No fake time passes.
    await Promise.resolve();
    first.remove();
    const second = card('neu');
    document.body.appendChild(second);
    await Promise.resolve();

    // One tick short of the window, the debounced content pass has not run.
    vi.advanceTimersByTime(REMOUNT_WINDOW_MS - 1);
    expect(registry.getAllElements()).toHaveLength(0);
    vi.advanceTimersByTime(1);

    const row = registry.getElement('documents.list.card-1');
    expect(row?.element).toBe(second);
    expect(row?.content).toBe('neu');
    // The live node was registered; the detached one never was.
    const registeredNodes = registerElement.mock.calls.map(([, element]) => element);
    expect(registeredNodes).toContain(second);
    expect(registeredNodes).not.toContain(first);
  });

  it('registers a data-ui-bridge-content element as kind: "content" with normalized text', async () => {
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <div data-ui-bridge-content="registered-app:supervisor" data-ui-bridge-role="article">
        <span>Qontinui Supervisor</span>
        <span>   react   </span>
        <span>dashboard</span>
        <span>registered</span>
        <span>http://localhost:9875</span>
      </div>
    `;
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);
    // Content has its own debounce (250 ms by default).
    const registered = await waitForScan(() => {
      const row = registry.getElement('registered-app:supervisor');
      expect(row).toBeDefined();
      return row;
    });
    expect(registered?.category).toBe('content');
    expect(registered?.actions).toEqual([]);
    // Whitespace is collapsed and trimmed.
    expect(registered?.content).toBe(
      'Qontinui Supervisor react dashboard registered http://localhost:9875'
    );
    expect(registered?.role).toBe('article');
  });

  it('serializes kind="content" in snapshots and interactive siblings stay kind="interactive"', async () => {
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <div data-ui-bridge-content="card:a">Card A body</div>
      <button type="button">Interact</button>
    `;
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);
    const interactButton = fixture.querySelector('button')!;
    // The card registers on the content pass, the button on the interactive one.
    const interactRow = await waitForScan(() => {
      expect(registry.getElement('card:a')).toBeDefined();
      const row = registry.getAllElements().find((e) => e.element === interactButton);
      expect(row).toBeDefined();
      return row;
    });
    expect((interactRow?.label ?? '').toLowerCase()).toBe('interact');

    const snapshot = registry.createSnapshot();
    const card = snapshot.elements.find((e) => e.id === 'card:a');
    expect(card).toBeDefined();
    expect(card?.kind).toBe('content');
    expect(card?.category).toBe('content');
    expect(card?.content).toBe('Card A body');

    const btn = snapshot.elements.find((e) => e.id === interactRow?.id);
    expect(btn?.kind).toBe('interactive');
  });
});

// ---------------------------------------------------------------------------
// Item 2 — `<details>` auto-register. A <details> element is discoverable
// as an interactive entry with a `toggle` action and a stable
// `details-<summary-slug>` id.
// ---------------------------------------------------------------------------

describe('useAutoRegister — <details> auto-register (Item 2)', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = createMockBridge(registry);
  });

  afterEach(() => {
    cleanup();
    mockBridge = null;
    document.body.innerHTML = '';
  });

  it('auto-registers a <details> with id derived from <summary> and a toggle action', async () => {
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <details>
        <summary>Advanced: per-stage controls</summary>
        <p>Hidden body content</p>
      </details>
    `;
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);

    const id = 'details-advanced-per-stage-controls';
    const registered = await waitForScan(() => {
      const row = registry.getElement(id);
      expect(row).toBeDefined();
      return row;
    });
    expect(registered?.actions).toContain('toggle');
    expect(registered?.origin).toBe('auto');
  });

  it('disambiguates repeated summary slugs with numeric suffixes', async () => {
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <details><summary>Stage config</summary><p>one</p></details>
      <details><summary>Stage config</summary><p>two</p></details>
    `;
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);

    await waitForScan(() => {
      expect(registry.getElement('details-stage-config')).toBeDefined();
      expect(registry.getElement('details-stage-config-1')).toBeDefined();
    });
  });
});

// ---------------------------------------------------------------------------
// Item 10 — `data-ui-bridge-test-id` wins over the derived id so authors
// can pin a stable id that survives placeholder/label text drift.
// ---------------------------------------------------------------------------

describe('useAutoRegister — data-ui-bridge-test-id alias (Item 10)', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = createMockBridge(registry);
  });

  afterEach(() => {
    cleanup();
    mockBridge = null;
    document.body.innerHTML = '';
  });

  it('uses data-ui-bridge-test-id verbatim when present, ignoring the derived id', async () => {
    const fixture = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'number';
    input.placeholder = 'e.g. 7000'; // would derive input-eg-7000 without the alias
    input.setAttribute('data-ui-bridge-test-id', 'discovery-port-input');
    fixture.appendChild(input);
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);

    // Alias id wins.
    await waitForScan(() => expect(registry.getElement('discovery-port-input')).toBeDefined());
    // The would-be derived id never lands in the registry: the input's one
    // registration is the alias row above.
    expect(registry.getElement('input-eg-7000')).toBeUndefined();
  });

  it('falls back to derived id when the alias attribute is empty', async () => {
    const fixture = document.createElement('div');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Save Settings';
    btn.setAttribute('data-ui-bridge-test-id', '   '); // empty / whitespace-only
    fixture.appendChild(btn);
    document.body.appendChild(fixture);

    render(<AutoRegisterHarness />);

    // Whitespace-only attribute falls through to the slug derivation.
    await waitForScan(() => expect(registry.getElement('button-save-settings')).toBeDefined());
  });
});
