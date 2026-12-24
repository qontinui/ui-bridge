/**
 * A geometry-backed element holding an id the canvas it is drawn in also uses
 * (plans `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1, and
 * `2026-12-05-ui-bridge-scene-glass-never-occludes-and-forms-read-the-host-canvas`).
 *
 * An entity drawn in a canvas registers with that canvas as its host, so its
 * row's `element` IS the canvas. When the entity's id is one this hook gives the
 * canvas's own row (its media id, a derived content id, a `data-ui-bridge-id`
 * stamp, a `data-ui-bridge-content` id), the entity is another holder of that
 * id, never the canvas's own registration: the canvas numbers past it or waits
 * for it, as it would for another node, and no node is ever taken for the entity
 * re-rendered. A hook that read the entity's row as the canvas's own would leave
 * the canvas with no row, or release and register it again on every navigation.
 * Nor do the hook's relationship and drag-drop scans read the canvas under an id
 * an entity (or, as for any node, another node) has taken from it.
 *
 * Each hook files its relationship and drag-drop entries in the bridge's caches
 * under its own key, and one hook's refresh or withdrawal never touches another
 * hook's entries. When a hook files, refreshes and withdraws them is stated in
 * the hook, on its `refreshAutoDetected` callback, `scheduleAutoDetectedRefresh`
 * and auto-detected effect, to which the tracker's and the detector's
 * `refreshAutoDetected` docs point.
 */

import { StrictMode } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import type { BridgeEvent } from '../../core/types';
import { isGeometryRow } from '../../core/geometry-element';
import { DragDropDetector } from '../../drag-drop/drag-drop-detector';
import { RelationshipTracker } from '../../relationships/relationship-tracker';
import { generateContentId } from '../content-discovery';
import { useAutoRegister, type AutoRegisterOptions } from '../useAutoRegister';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeSceneHost, reading } from '../../core/__fixtures__/geometry-scene';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { waitForScan } from './scan-wait';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

/**
 * A component that calls `useHook`, the hook from one evaluation of its module,
 * with its `options` over these defaults.
 */
function harnessOf(useHook: typeof useAutoRegister) {
  return function Harness({ options }: { options?: AutoRegisterOptions }) {
    useHook({
      enabled: true,
      root: null,
      debounceMs: 0,
      contentDiscovery: { enabled: false, contentDebounceMs: 0 },
      mediaDiscovery: { enabled: true, mediaDebounceMs: 0 },
      ...options,
    });
    return null;
  };
}

/** A component that calls the hook this file imports. */
const AutoHarness = harnessOf(useAutoRegister);

/** A component that calls the hook from a new evaluation of its module. */
async function harnessOfNewEvaluation() {
  vi.resetModules();
  return harnessOf((await import('../useAutoRegister')).useAutoRegister);
}

/**
 * How many `MutationObserver`s are constructed while `run` runs. The hook
 * constructs one in each setup of its scan effect while it is enabled and its
 * bridge has a registry.
 */
function observersConstructedBy(run: () => void): number {
  const Native = globalThis.MutationObserver;
  let constructed = 0;
  globalThis.MutationObserver = class extends Native {
    constructor(callback: MutationCallback) {
      super(callback);
      constructed += 1;
    }
  };
  try {
    run();
  } finally {
    globalThis.MutationObserver = Native;
  }
  return constructed;
}

/** The canvas as an interactive row (a scene the user clicks into); media off. */
const INTERACTIVE_CANVAS: AutoRegisterOptions = {
  includeSelectors: ['canvas'],
  mediaDiscovery: { enabled: false },
};

/**
 * `INTERACTIVE_CANVAS` with a new media discovery object of the same values. A
 * rerender passing it re-runs the hook's scan effect, because `scanAndRegister`
 * depends on that object.
 */
const interactiveCanvasAnew = (): AutoRegisterOptions => ({
  ...INTERACTIVE_CANVAS,
  mediaDiscovery: { ...INTERACTIVE_CANVAS.mediaDiscovery },
});

/** The canvas as a discovered content row; media off. */
const CONTENT_CANVAS: AutoRegisterOptions = {
  contentDiscovery: { enabled: true, contentDebounceMs: 0, includeContentSelectors: ['canvas'] },
  mediaDiscovery: { enabled: false },
};

/**
 * A fixed wait. Under load, a timer the hook sets once the wait has begun, such
 * as the 0 ms debounce its observer's callback sets, can fire after the wait
 * ends. So no check right after it needs such a timer: a check that needs one
 * polls with `waitForScan` instead. A check after it that expects no change can
 * miss a wrong change that comes after the wait ends.
 */
const flush = () => new Promise((r) => setTimeout(r, 150));

const routeChange = () => window.dispatchEvent(new Event('ui-bridge-route-change'));

/** Any DOM mutation: the hook offers awaited ids after every mutation batch. */
const mutate = () => document.body.appendChild(document.createElement('div'));

/** Every id `element:unregistered` reports from now on. */
function collectUnregistered(registry: UIBridgeRegistry): string[] {
  const ids: string[] = [];
  registry.on('element:unregistered', (event) => {
    ids.push((event as BridgeEvent<{ id: string }>).data.id);
  });
  return ids;
}

/** A scene canvas, appended to `parent`, that the interactive scan files under `id`. */
function interactiveHost(id: string, parent?: HTMLElement): HTMLCanvasElement {
  const host = makeSceneHost(parent);
  host.setAttribute('data-ui-bridge-test-id', id);
  return host;
}

/**
 * A scene canvas, appended to `parent`, stamped with `id`, which an entity
 * holds: the hook observing `parent` queues it, and its batch registers nothing
 * (the canvas waits for the id) but still runs the hook's relationship and
 * drag-drop refreshes.
 */
function waitingHost(id: string, parent?: HTMLElement): HTMLCanvasElement {
  const host = makeSceneHost(parent);
  host.setAttribute('data-ui-bridge-id', id);
  return host;
}

/** A scene canvas the drag-drop detector reads as a drag source (`cursor-grab`), filed under `id`. */
function grabHost(id: string, parent?: HTMLElement): HTMLCanvasElement {
  const host = interactiveHost(id, parent);
  host.classList.add('cursor-grab');
  return host;
}

/**
 * A grab-cursor scene canvas stamped `id`, whose row another registrar (a
 * `useUIElement`) registers before the hook scans it: the hook records that
 * row without owning it, and files the canvas as a drag source.
 */
function foreignGrabHost(registry: UIBridgeRegistry, id: string): HTMLCanvasElement {
  const host = makeSceneHost();
  host.setAttribute('data-ui-bridge-id', id);
  host.classList.add('cursor-grab');
  registry.registerElement(id, host);
  return host;
}

/** Two sibling roots in the body, one for each of two hooks on one bridge. */
function twoRoots(): [HTMLDivElement, HTMLDivElement] {
  return [
    document.body.appendChild(document.createElement('div')),
    document.body.appendChild(document.createElement('div')),
  ];
}

/** Two hooks on the one mocked bridge, each observing its own root; A is mounted while `withA`. */
function TwoHooks({
  rootA,
  rootB,
  withA = true,
}: {
  rootA: HTMLElement;
  rootB: HTMLElement;
  withA?: boolean;
}) {
  return (
    <>
      {withA && <AutoHarness options={{ ...INTERACTIVE_CANVAS, root: rootA }} />}
      <AutoHarness options={{ ...INTERACTIVE_CANVAS, root: rootB }} />
    </>
  );
}

describe('useAutoRegister: a geometry entity holding an id its canvas also uses', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    mockBridge = null;
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  it("keeps the canvas's numbered media row across a route-change reset", async () => {
    const host = makeSceneHost();
    registry.registerElement('canvas-scene', host, { geometry: () => reading() });
    render(<AutoHarness />);
    await waitForScan(() => expect(registry.getElement('canvas-scene-2')?.element).toBe(host));

    const unregistered = collectUnregistered(registry);
    routeChange();
    await flush();

    expect(unregistered).toEqual([]);
    expect(registry.getElement('canvas-scene-2')?.element).toBe(host);
    expect(isGeometryRow(registry.getElement('canvas-scene'))).toBe(true);
  });

  it("files the canvas again on a route change after an entity took its media row's id", async () => {
    const host = makeSceneHost();
    render(<AutoHarness />);
    await waitForScan(() => expect(registry.getElement('canvas-scene')?.element).toBe(host));
    // An entity drawn in the canvas registers under the canvas's own media id.
    registry.registerElement('canvas-scene', host, { geometry: () => reading() });

    routeChange();

    await waitForScan(() => expect(registry.getElement('canvas-scene-2')?.element).toBe(host));
    expect(isGeometryRow(registry.getElement('canvas-scene'))).toBe(true);
  });

  it("keeps the canvas's numbered content row across a route-change reset", async () => {
    const host = makeSceneHost();
    host.textContent = 'Fallback text';
    const base = generateContentId(host);
    registry.registerElement(base, host, { geometry: () => reading() });
    render(<AutoHarness options={CONTENT_CANVAS} />);
    await waitForScan(() => expect(registry.getElement(`${base}-2`)?.element).toBe(host));

    const unregistered = collectUnregistered(registry);
    routeChange();
    await flush();

    expect(unregistered).toEqual([]);
    expect(registry.getElement(`${base}-2`)?.element).toBe(host);
    expect(isGeometryRow(registry.getElement(base))).toBe(true);
  });

  it('a canvas stamped with the id an entity drawn in it holds waits for it, and takes it when the entity leaves', async () => {
    const host = makeSceneHost();
    host.setAttribute('data-ui-bridge-id', 'viewport');
    registry.registerElement('viewport', host, { geometry: () => reading() });
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await flush();
    expect(isGeometryRow(registry.getElement('viewport'))).toBe(true);

    registry.unregisterElement('viewport');
    mutate();

    await waitForScan(() => expect(registry.getElement('viewport')?.element).toBe(host));
    expect(isGeometryRow(registry.getElement('viewport'))).toBe(false);
  });

  it('a canvas whose data-ui-bridge-content id an entity drawn in it holds takes it when the entity leaves', async () => {
    const host = makeSceneHost();
    host.setAttribute('data-ui-bridge-content', 'viewport');
    registry.registerElement('viewport', host, { geometry: () => reading() });
    render(<AutoHarness options={{ mediaDiscovery: { enabled: false } }} />);
    await flush();
    expect(isGeometryRow(registry.getElement('viewport'))).toBe(true);

    registry.unregisterElement('viewport');
    mutate();

    await waitForScan(() => expect(registry.getElement('viewport')?.element).toBe(host));
    expect(registry.getElement('viewport')?.category).toBe('content');
  });

  it('never takes a canvas that reads like the entity’s host for the entity re-rendered', async () => {
    const first = interactiveHost('viewport');
    registry.registerElement('viewport', first, { geometry: () => reading() });
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(registry.getElement('viewport-1')?.element).toBe(first));
    // An identical canvas, filed in a later flush.
    const second = interactiveHost('viewport');
    await waitForScan(() => expect(registry.getElement('viewport-2')?.element).toBe(second));

    registry.unregisterElement('viewport');
    mutate();
    await flush();

    // Neither canvas is the entity re-rendered: both keep their numbers.
    expect(registry.getElement('viewport')).toBeUndefined();
    expect(registry.getElement('viewport-1')?.element).toBe(first);
    expect(registry.getElement('viewport-2')?.element).toBe(second);
  });

  it('a numbered canvas re-inserted while an entity drawn in it holds the base id takes the base back when the entity leaves', async () => {
    // A page swap: `incoming`, identical to `outgoing`, is filed as `viewport-1`
    // and waits to take `viewport` when `outgoing` leaves.
    const outgoing = interactiveHost('viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(registry.getElement('viewport')?.element).toBe(outgoing));
    const incoming = interactiveHost('viewport');
    await waitForScan(() => expect(registry.getElement('viewport-1')?.element).toBe(incoming));

    // An entity drawn in `incoming` takes `viewport` before `outgoing` leaves.
    registry.registerElement('viewport', incoming, { geometry: () => reading() });
    outgoing.remove();
    await flush();
    // `incoming` is moved (removed and inserted again) under its numbered stamp.
    incoming.remove();
    await flush();
    document.body.appendChild(incoming);
    await waitForScan(() => expect(registry.getElement('viewport-1')?.element).toBe(incoming));

    registry.unregisterElement('viewport');
    mutate();

    await waitForScan(() => expect(registry.getElement('viewport')?.element).toBe(incoming));
    expect(registry.getElement('viewport-1')).toBeUndefined();
  });

  it('stops listing the canvas as a drag source under the id an entity drawn in it took', async () => {
    const detector = new DragDropDetector();
    mockBridge = makeUIBridgeContextValue({ registry, dragDropDetector: detector });
    const sources = () => detector.getDragSources().map((s) => [s.id, s.label]);
    // A canvas with a grab cursor (OrbitControls with `cursorStyle = 'grab'`).
    const host = interactiveHost('viewport');
    host.classList.add('cursor-grab');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(sources()).toEqual([['viewport', 'Scene']]));

    // An entity drawn in the canvas takes its id; another canvas registers, so
    // the hook scans its rows again.
    registry.registerElement('viewport', host, { geometry: () => reading() });
    const other = interactiveHost('other');
    await waitForScan(() => expect(registry.getElement('other')?.element).toBe(other));

    expect(sources()).toEqual([]);
  });

  it('stops relating the canvas’s ARIA references to the id an entity drawn in it took', async () => {
    const tracker = new RelationshipTracker();
    mockBridge = makeUIBridgeContextValue({ registry, relationshipTracker: tracker });
    const relationships = () => tracker.getRelationships().map((r) => [r.source, r.target, r.type]);
    const host = interactiveHost('viewport');
    host.setAttribute('aria-describedby', 'scene-help');
    const help = interactiveHost('help');
    help.id = 'scene-help';
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(relationships()).toEqual([['help', 'viewport', 'describes']]));

    // An entity drawn in the canvas takes its id; another canvas registers, so
    // the hook scans its rows again.
    registry.registerElement('viewport', host, { geometry: () => reading() });
    const other = interactiveHost('other');
    await waitForScan(() => expect(registry.getElement('other')?.element).toBe(other));

    expect(relationships()).toEqual([]);
  });

  it('stops listing the canvas as a drag source when an entity took the id of every row the hook scans', async () => {
    const detector = new DragDropDetector();
    mockBridge = makeUIBridgeContextValue({ registry, dragDropDetector: detector });
    const sources = () => detector.getDragSources().map((s) => [s.id, s.label]);
    const host = interactiveHost('viewport');
    host.classList.add('cursor-grab');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(sources()).toEqual([['viewport', 'Scene']]));

    // An entity drawn in the canvas, the hook's only row, takes its id. The
    // batch that handles a waiting canvas keeps that row and scans no pair.
    registry.registerElement('viewport', host, { geometry: () => reading() });
    waitingHost('viewport');
    await flush();

    expect(sources()).toEqual([]);
  });

  it('stops listing the canvas as a drag source after a route change leaves the hook no row', async () => {
    const detector = new DragDropDetector();
    mockBridge = makeUIBridgeContextValue({ registry, dragDropDetector: detector });
    const sources = () => detector.getDragSources().map((s) => [s.id, s.label]);
    const host = interactiveHost('viewport');
    host.classList.add('cursor-grab');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(sources()).toEqual([['viewport', 'Scene']]));

    // An entity drawn in the canvas, the hook's only row, takes its id. The
    // route change drops that row, and the canvas, stamped with the id, waits
    // for it.
    registry.registerElement('viewport', host, { geometry: () => reading() });
    routeChange();
    await flush();

    expect(sources()).toEqual([]);
    expect(isGeometryRow(registry.getElement('viewport'))).toBe(true);
  });

  it('stops relating the canvas’s ARIA references when an entity took the id of every row the hook scans', async () => {
    const tracker = new RelationshipTracker();
    mockBridge = makeUIBridgeContextValue({ registry, relationshipTracker: tracker });
    const relationships = () => tracker.getRelationships().map((r) => [r.source, r.target, r.type]);
    const host = interactiveHost('viewport');
    host.setAttribute('aria-describedby', 'scene-help');
    const help = interactiveHost('help');
    help.id = 'scene-help';
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(relationships()).toEqual([['help', 'viewport', 'describes']]));

    // An entity drawn in each canvas takes that canvas's id. The batch that
    // handles a waiting canvas keeps both rows and scans no pair.
    registry.registerElement('viewport', host, { geometry: () => reading() });
    registry.registerElement('help', help, { geometry: () => reading() });
    waitingHost('viewport');
    await flush();

    expect(relationships()).toEqual([]);
  });

  it('stops relating the canvas’s ARIA references after a route change leaves the hook no row', async () => {
    const tracker = new RelationshipTracker();
    mockBridge = makeUIBridgeContextValue({ registry, relationshipTracker: tracker });
    const relationships = () => tracker.getRelationships().map((r) => [r.source, r.target, r.type]);
    const host = interactiveHost('viewport');
    host.setAttribute('aria-describedby', 'scene-help');
    const help = interactiveHost('help');
    help.id = 'scene-help';
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(relationships()).toEqual([['help', 'viewport', 'describes']]));

    // An entity drawn in each canvas takes that canvas's id. The route change
    // drops both rows, and each canvas, stamped with its id, waits for it.
    registry.registerElement('viewport', host, { geometry: () => reading() });
    registry.registerElement('help', help, { geometry: () => reading() });
    routeChange();
    await flush();

    expect(relationships()).toEqual([]);
    expect(isGeometryRow(registry.getElement('viewport'))).toBe(true);
  });

  it('stops listing the canvas as a drag source under the id a DOM node took', async () => {
    const detector = new DragDropDetector();
    mockBridge = makeUIBridgeContextValue({ registry, dragDropDetector: detector });
    const sources = () => detector.getDragSources().map((s) => [s.id, s.label]);
    const host = interactiveHost('viewport');
    host.classList.add('cursor-grab');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(sources()).toEqual([['viewport', 'Scene']]));

    // A section takes the canvas's id; another canvas registers, so the hook
    // scans its rows again.
    const section = document.body.appendChild(document.createElement('section'));
    registry.registerElement('viewport', section);
    const other = interactiveHost('other');
    await waitForScan(() => expect(registry.getElement('other')?.element).toBe(other));

    expect(sources()).toEqual([]);
  });

  it('stops relating the canvas’s ARIA references to the id a DOM node took', async () => {
    const tracker = new RelationshipTracker();
    mockBridge = makeUIBridgeContextValue({ registry, relationshipTracker: tracker });
    const relationships = () => tracker.getRelationships().map((r) => [r.source, r.target, r.type]);
    const host = interactiveHost('viewport');
    host.setAttribute('aria-describedby', 'help');
    const help = interactiveHost('help');
    help.id = 'help';
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(relationships()).toEqual([['help', 'viewport', 'describes']]));

    // A section takes the canvas's id; another canvas registers, so the hook
    // scans its rows again.
    const section = document.body.appendChild(document.createElement('section'));
    registry.registerElement('viewport', section);
    const other = interactiveHost('other');
    await waitForScan(() => expect(registry.getElement('other')?.element).toBe(other));

    expect(relationships()).toEqual([]);
  });

  it('keeps the drag source another hook on the bridge filed when a hook that filed nothing scans', async () => {
    const detector = new DragDropDetector();
    mockBridge = makeUIBridgeContextValue({ registry, dragDropDetector: detector });
    const sources = () => detector.getDragSources().map((s) => [s.id, s.label]);
    const [rootA, rootB] = twoRoots();
    interactiveHost('viewport', rootA).classList.add('cursor-grab');
    render(<TwoHooks rootA={rootA} rootB={rootB} />);
    await waitForScan(() => expect(sources()).toEqual([['viewport', 'Scene']]));

    // An entity holds `held`, drawn in a canvas neither hook observes. A canvas
    // stamped with `held` lands in B's root: B's batch registers nothing and
    // scans no pair.
    registry.registerElement('held', makeSceneHost(), { geometry: () => reading() });
    waitingHost('held', rootB);
    await flush();

    expect(sources()).toEqual([['viewport', 'Scene']]);
  });

  it('keeps the ARIA relationships another hook on the bridge filed when a hook that filed nothing scans', async () => {
    const tracker = new RelationshipTracker();
    mockBridge = makeUIBridgeContextValue({ registry, relationshipTracker: tracker });
    const relationships = () => tracker.getRelationships().map((r) => [r.source, r.target, r.type]);
    const [rootA, rootB] = twoRoots();
    interactiveHost('viewport', rootA).setAttribute('aria-describedby', 'scene-help');
    interactiveHost('help', rootA).id = 'scene-help';
    render(<TwoHooks rootA={rootA} rootB={rootB} />);
    await waitForScan(() => expect(relationships()).toEqual([['help', 'viewport', 'describes']]));

    // An entity holds `held`, drawn in a canvas neither hook observes. A canvas
    // stamped with `held` lands in B's root: B's batch registers nothing and
    // scans no pair.
    registry.registerElement('held', makeSceneHost(), { geometry: () => reading() });
    waitingHost('held', rootB);
    await flush();

    expect(relationships()).toEqual([['help', 'viewport', 'describes']]);
  });
});

describe("useAutoRegister: each hook's relationship and drag-drop entries", () => {
  let registry: UIBridgeRegistry;
  let detector: DragDropDetector;
  /** The ids `getDragSources()` lists, sorted. */
  const dragSources = () =>
    detector
      .getDragSources()
      .map((s) => s.id)
      .sort();

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    detector = new DragDropDetector();
    mockBridge = makeUIBridgeContextValue({ registry, dragDropDetector: detector });
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    mockBridge = null;
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  it("lists both hooks' canvases, and drops only A's when an entity takes A's only id", async () => {
    const [rootA, rootB] = twoRoots();
    const a = grabHost('a-view', rootA);
    grabHost('b-view', rootB);
    render(<TwoHooks rootA={rootA} rootB={rootB} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view', 'b-view']));

    // An entity drawn in A's canvas takes its only id, and A batches again: a
    // canvas stamped with that id lands in A's root and waits for it.
    registry.registerElement('a-view', a, { geometry: () => reading() });
    waitingHost('a-view', rootA);
    await flush();

    expect(dragSources()).toEqual(['b-view']);
  });

  it("keeps B's canvas when an entity takes A's only id and a route change follows", async () => {
    const [rootA, rootB] = twoRoots();
    const a = grabHost('a-view', rootA);
    grabHost('b-view', rootB);
    render(<TwoHooks rootA={rootA} rootB={rootB} />);
    // B, mounted second, files last.
    await waitForScan(() => expect(registry.getElement('b-view')).toBeDefined());
    await flush();

    registry.registerElement('a-view', a, { geometry: () => reading() });
    await flush();
    // A's route change forgets its canvas and queues it again; the canvas waits
    // for the id, so A has no pair.
    routeChange();
    await flush();

    expect(dragSources()).toEqual(['b-view']);
  });

  it("keeps A's canvases when B, whose last refresh filed no pair, batches again", async () => {
    const [rootA, rootB] = twoRoots();
    grabHost('a-view', rootA);
    const b = grabHost('b-view', rootB);
    render(<TwoHooks rootA={rootA} rootB={rootB} />);
    await waitForScan(() => expect(registry.getElement('b-view')).toBeDefined());
    await flush();

    // An entity takes B's only id, and B batches with no pair: B still holds its
    // canvas's row in its map, but scans no pair.
    registry.registerElement('b-view', b, { geometry: () => reading() });
    waitingHost('b-view', rootB);
    await flush();
    // A files again.
    grabHost('a-two', rootA);
    await waitForScan(() => expect(dragSources()).toEqual(['a-two', 'a-view']));

    // B batches again, still with no pair.
    waitingHost('b-view', rootB);
    await flush();

    expect(dragSources()).toEqual(['a-two', 'a-view']);
  });

  it('drops the canvas when an entity takes its id and no batch follows', async () => {
    const host = grabHost('viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    registry.registerElement('viewport', host, { geometry: () => reading() });

    await waitForScan(() => expect(dragSources()).toEqual([]));
  });

  it('drops the canvas when another registrar gives its id to a DOM node and no batch follows', async () => {
    // In the DOM before the hook mounts, so no mutation after it runs a scan.
    const section = document.body.appendChild(document.createElement('section'));
    grabHost('viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    // The row it replaces gets no `element:unregistered`, and the section is no
    // node the hook pairs with the id: only the event naming an id the hook
    // filed tells it the pair is gone.
    registry.registerElement('viewport', section);

    await waitForScan(() => expect(dragSources()).toEqual([]));
    expect(registry.getElement('viewport')?.element).toBe(section);
  });

  it('files a stamped canvas that takes its id when the entity drawn in it leaves, with no batch after', async () => {
    const host = waitingHost('viewport');
    host.classList.add('cursor-grab');
    registry.registerElement('viewport', host, { geometry: () => reading() });
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await flush();
    expect(dragSources()).toEqual([]);

    // The entity leaves, and a mutation hands its id to the waiting canvas. No
    // batch of interactive registrations follows, so the hand-over itself must
    // queue the refresh that files the canvas.
    registry.unregisterElement('viewport');
    mutate();
    await waitForScan(() => expect(registry.getElement('viewport')?.element).toBe(host));
    await flush();

    expect(dragSources()).toEqual(['viewport']);
  });

  it('files a stamped canvas that takes its id when another registrar lets it go, with no batch after', async () => {
    const holder = document.body.appendChild(document.createElement('div'));
    registry.registerElement('viewport', holder);
    const host = waitingHost('viewport');
    host.classList.add('cursor-grab');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await flush();
    expect(registry.getElement('viewport')?.element).toBe(holder);
    expect(dragSources()).toEqual([]);

    registry.unregisterElement('viewport');
    mutate();
    await waitForScan(() => expect(registry.getElement('viewport')?.element).toBe(host));
    await flush();

    expect(dragSources()).toEqual(['viewport']);
  });

  it('files a stamped canvas that a scan prune hands its id, with no batch after', async () => {
    const host = waitingHost('viewport');
    host.classList.add('cursor-grab');
    registry.registerElement('viewport', host, { geometry: () => reading() });
    const view = render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await flush();
    expect(dragSources()).toEqual([]);

    // The entity leaves with no DOM mutation, and the rerender's scan prune
    // hands its id to the waiting canvas: no mutation and no batch follow. The
    // rerender passes interactiveCanvasAnew(), so the scan effect re-runs, and
    // its setup constructs the hook's observer again, the one observer the
    // rerender constructs.
    registry.unregisterElement('viewport');
    const constructed = observersConstructedBy(() =>
      view.rerender(<AutoHarness options={interactiveCanvasAnew()} />)
    );
    expect(constructed).toBe(1);
    expect(registry.getElement('viewport')?.element).toBe(host);
    await flush();

    expect(dragSources()).toEqual(['viewport']);
  });

  it('drops a canvas whose row another registrar unregisters while the canvas stays', async () => {
    const host = foreignGrabHost(registry, 'viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    // The registrar that owns the row (a `useUIElement` unmounting) removes it
    // while the canvas stays in the DOM: the hook forgets nothing and no batch
    // runs, so only the `element:unregistered` event tells it the pair is gone.
    registry.unregisterElement('viewport', undefined, host);
    await flush();

    expect(host.isConnected).toBe(true);
    expect(registry.getElement('viewport')).toBeUndefined();
    expect(dragSources()).toEqual([]);
  });

  it('files a canvas again when the registrar that owns its row registers it again, with no batch after', async () => {
    const host = foreignGrabHost(registry, 'viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));
    registry.unregisterElement('viewport', undefined, host);
    await flush();
    expect(dragSources()).toEqual([]);

    // The owner registers the row again on the node, which stayed in the DOM
    // (its component mounting again). The id is no longer filed and no batch
    // runs: only the event for a row on a node the hook still pairs with the
    // id tells it the pair is back.
    registry.registerElement('viewport', host);
    await flush();

    expect(registry.getElement('viewport')?.element).toBe(host);
    expect(dragSources()).toEqual(['viewport']);
  });

  it('runs no refresh when an entity holding a dropped canvas’s id registers again', async () => {
    const host = grabHost('viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));
    registry.registerElement('viewport', host, { geometry: () => reading() });
    await waitForScan(() => expect(dragSources()).toEqual([]));
    await flush();
    const refresh = vi.spyOn(detector, 'refreshAutoDetected');

    // The entity registers again, once in each of three tasks (its declaration
    // changed). Its row is drawn in a node the hook still pairs with the id,
    // but it is not that node's own row, so no refresh could file a pair
    // under the id.
    for (let i = 0; i < 3; i++) {
      registry.registerElement('viewport', host, { geometry: () => reading() });
      await flush();
    }

    expect(refresh).not.toHaveBeenCalled();
    expect(dragSources()).toEqual([]);
  });

  it('files a canvas again when the entity that took its id leaves and the lookup falls back to its row in another window', async () => {
    // Another registrar (a `useUIElement` in a window-scoped tree) holds the
    // canvas's row in a second window: the hook records it and files the canvas.
    const host = makeSceneHost();
    host.setAttribute('data-ui-bridge-id', 'viewport');
    host.classList.add('cursor-grab');
    registry.registerElement('viewport', host, { windowLabel: 'popout' });
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    // An entity drawn in the canvas takes the id in the default window, which a
    // lookup that names no window reads first: the canvas is dropped.
    registry.registerElement('viewport', host, { geometry: () => reading() });
    await waitForScan(() => expect(dragSources()).toEqual([]));

    // The entity leaves. The id is not filed and no batch runs, and the lookup
    // falls back to the canvas's row in the second window: only the event
    // after which the id names a pair a refresh would file tells the hook the
    // pair is back.
    registry.unregisterElement('viewport');
    await flush();

    expect(registry.getElement('viewport')?.element).toBe(host);
    expect(dragSources()).toEqual(['viewport']);
  });

  it('drops a hidden canvas that a route change releases while queuing nothing', async () => {
    const host = grabHost('viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    host.style.display = 'none';
    await flush();
    routeChange();

    await waitForScan(() => expect(dragSources()).toEqual([]));
    expect(registry.getElement('viewport')).toBeUndefined();
  });

  it('drops a canvas that leaves the DOM', async () => {
    const host = grabHost('viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    host.remove();

    await waitForScan(() => expect(dragSources()).toEqual([]));
  });

  it('drops a canvas whose row another registrar owns once a route change forgets it', async () => {
    // Another registrar (a `useUIElement`) owns the row under the canvas's
    // stamp: the hook records the row without owning it, and files the canvas.
    const host = foreignGrabHost(registry, 'viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    // Hidden, the canvas is not a row a fresh scan registers: the route change
    // forgets it, and unregisters nothing, because the row is not the hook's.
    const unregistered = collectUnregistered(registry);
    host.style.display = 'none';
    await flush();
    routeChange();
    await flush();

    expect(unregistered).toEqual([]);
    expect(registry.getElement('viewport')?.element).toBe(host);
    expect(dragSources()).toEqual([]);
  });

  it('drops a canvas whose row another registrar owns once the scan cleanup forgets it', async () => {
    const host = foreignGrabHost(registry, 'viewport');
    const view = render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    // The canvas leaves the DOM, and before the observer reports it the scan
    // effect re-runs: the rerender passes interactiveCanvasAnew(). The cleanup
    // drops the observer's pending records and forgets the canvas, and
    // unregisters nothing, because the row is not the hook's. The setup
    // constructs the hook's observer again, the one observer the rerender
    // constructs.
    const unregistered = collectUnregistered(registry);
    host.remove();
    const constructed = observersConstructedBy(() =>
      view.rerender(<AutoHarness options={interactiveCanvasAnew()} />)
    );
    expect(constructed).toBe(1);
    await flush();

    expect(unregistered).toEqual([]);
    expect(registry.getElement('viewport')?.element).toBe(host);
    expect(dragSources()).toEqual([]);
  });

  it('drops a canvas whose row another registrar owns once the scan prune forgets it', async () => {
    const host = foreignGrabHost(registry, 'viewport');
    const harness = (enabled: boolean) => (
      <AutoHarness options={{ ...INTERACTIVE_CANVAS, enabled }} />
    );
    const view = render(harness(true));
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    // Disabled, the hook keeps the still-connected canvas in its map and
    // observes nothing, so the canvas leaving the DOM goes unreported. Enabled
    // again, the setup files the canvas from the map, and the scan's prune
    // forgets it, unregistering nothing, because the row is not the hook's.
    view.rerender(harness(false));
    await flush();
    host.remove();
    const unregistered = collectUnregistered(registry);
    view.rerender(harness(true));
    await flush();

    expect(unregistered).toEqual([]);
    expect(registry.getElement('viewport')?.element).toBe(host);
    expect(dragSources()).toEqual([]);
  });

  it('drops a canvas whose row another registrar owns once it leaves the DOM', async () => {
    const host = foreignGrabHost(registry, 'viewport');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    // The removal batch forgets the canvas and unregisters nothing, because the
    // row is not the hook's: no registry event names the id, so only the
    // removal's own refresh drops the entry.
    const unregistered = collectUnregistered(registry);
    host.remove();
    await flush();

    expect(unregistered).toEqual([]);
    expect(registry.getElement('viewport')?.element).toBe(host);
    expect(dragSources()).toEqual([]);
  });

  it("withdraws a hook's drag sources when it unmounts, and leaves another hook's", async () => {
    const [rootA, rootB] = twoRoots();
    grabHost('a-view', rootA);
    grabHost('b-view', rootB);
    const view = render(<TwoHooks rootA={rootA} rootB={rootB} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view', 'b-view']));

    // A unmounts. Its canvas stays in the DOM, so its row stays registered.
    view.rerender(<TwoHooks rootA={rootA} rootB={rootB} withA={false} />);
    await flush();

    expect(dragSources()).toEqual(['b-view']);
    expect(registry.getElement('a-view')).toBeDefined();
  });

  it("keeps A's drag sources when B, mounted after the hook's module is evaluated again, leaves", async () => {
    // A Fast Refresh edit to the hook's module evaluates it again while A is
    // mounted, and B, mounted after the edit, calls the hook from that
    // evaluation. A and B are each the first hook of their evaluation, so a
    // count kept in the module, or a slot that each evaluation sets back to
    // zero, would give both one key: B would file over A's entries, and then
    // withdraw them.
    const [rootA, rootB] = twoRoots();
    grabHost('a-view', rootA);
    grabHost('b-view', rootB);
    const HarnessA = await harnessOfNewEvaluation();
    render(<HarnessA options={{ ...INTERACTIVE_CANVAS, root: rootA }} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view']));
    const HarnessB = await harnessOfNewEvaluation();
    const b = render(<HarnessB options={{ ...INTERACTIVE_CANVAS, root: rootB }} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view', 'b-view']));

    b.unmount();
    await flush();

    expect(dragSources()).toEqual(['a-view']);
  });

  it("keeps A's drag sources when B leaves, the hook's module evaluated again before A mounted", async () => {
    // nextSourceKey's doc says that in one realm no two calls return the same
    // key, however many times the module is evaluated. Here both evaluations
    // precede the first draw, so a count read from the slot when the module is
    // evaluated, like a count kept in the module, would give A and B one key:
    // B would file over A's entries, and then withdraw them.
    const [rootA, rootB] = twoRoots();
    grabHost('a-view', rootA);
    grabHost('b-view', rootB);
    const HarnessA = await harnessOfNewEvaluation();
    const HarnessB = await harnessOfNewEvaluation();
    render(<HarnessA options={{ ...INTERACTIVE_CANVAS, root: rootA }} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view']));
    const b = render(<HarnessB options={{ ...INTERACTIVE_CANVAS, root: rootB }} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view', 'b-view']));

    b.unmount();
    await flush();

    expect(dragSources()).toEqual(['a-view']);
  });

  it("keeps C's drag sources when B leaves, C mounted from the first evaluation after B drew from the second", async () => {
    // Draws from two evaluations of the module interleave: A draws from the
    // first, B from the second, then C from the first again. A count that each
    // evaluation reads from the slot at its first draw, keeps in the module and
    // writes back to the slot on each draw would give C the key B drew: C would
    // file over B's entries, and B, leaving, would withdraw C's.
    const [rootA, rootB] = twoRoots();
    const rootC = document.body.appendChild(document.createElement('div'));
    grabHost('a-view', rootA);
    grabHost('b-view', rootB);
    grabHost('c-view', rootC);
    const HarnessA = await harnessOfNewEvaluation();
    const HarnessB = await harnessOfNewEvaluation();
    render(<HarnessA options={{ ...INTERACTIVE_CANVAS, root: rootA }} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view']));
    const b = render(<HarnessB options={{ ...INTERACTIVE_CANVAS, root: rootB }} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view', 'b-view']));
    render(<HarnessA options={{ ...INTERACTIVE_CANVAS, root: rootC }} />);
    await waitForScan(() => expect(dragSources()).toEqual(['a-view', 'b-view', 'c-view']));

    b.unmount();
    await flush();

    expect(dragSources()).toEqual(['a-view', 'c-view']);
  });

  it("withdraws a hook's ARIA relationships when it unmounts, and leaves another hook's", async () => {
    const tracker = new RelationshipTracker();
    mockBridge = makeUIBridgeContextValue({ registry, relationshipTracker: tracker });
    const relationships = () =>
      tracker
        .getRelationships()
        .map((r) => `${r.source} ${r.type} ${r.target}`)
        .sort();
    const [rootA, rootB] = twoRoots();
    interactiveHost('a-view', rootA).setAttribute('aria-describedby', 'a-help-node');
    interactiveHost('a-help', rootA).id = 'a-help-node';
    interactiveHost('b-view', rootB).setAttribute('aria-describedby', 'b-help-node');
    interactiveHost('b-help', rootB).id = 'b-help-node';
    const view = render(<TwoHooks rootA={rootA} rootB={rootB} />);
    await waitForScan(() =>
      expect(relationships()).toEqual(['a-help describes a-view', 'b-help describes b-view'])
    );

    view.rerender(<TwoHooks rootA={rootA} rootB={rootB} withA={false} />);
    await flush();

    expect(relationships()).toEqual(['b-help describes b-view']);
  });

  it('files nothing from a refresh still queued when the hook unmounts', async () => {
    const host = grabHost('viewport');
    grabHost('other');
    const probe = grabHost('probe');
    const view = render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['other', 'probe', 'viewport']));

    // An entity taking a filed id queues a refresh on a microtask: the canvas is
    // still listed in the same task, and is dropped after one microtask turn.
    registry.registerElement('probe', probe, { geometry: () => reading() });
    expect(dragSources()).toEqual(['other', 'probe', 'viewport']);
    await Promise.resolve();
    expect(dragSources()).toEqual(['other', 'viewport']);

    // An entity takes a filed id, which queues a refresh on a microtask, and the
    // hook unmounts in the same task: the refresh has not run before the
    // unmount (both canvases are still listed), and the cleanup withdraws the
    // hook's entries before it runs. That refresh must not file the remaining
    // canvas again: nothing would ever withdraw it.
    registry.registerElement('viewport', host, { geometry: () => reading() });
    expect(dragSources()).toEqual(['other', 'viewport']);
    view.unmount();
    expect(dragSources()).toEqual([]);
    await flush();

    expect(dragSources()).toEqual([]);
  });

  it('runs one queued refresh for all the requests made in one task', async () => {
    const viewport = grabHost('viewport');
    const one = grabHost('one');
    const two = grabHost('two');
    render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['one', 'two', 'viewport']));
    await flush();
    const refresh = vi.spyOn(detector, 'refreshAutoDetected');

    // Entities take two filed ids in one task. Each element:registered event
    // asks for a refresh, and the second request shares the microtask the
    // first one queued, so the entries are refreshed once, for both.
    registry.registerElement('one', one, { geometry: () => reading() });
    registry.registerElement('two', two, { geometry: () => reading() });
    expect(refresh).not.toHaveBeenCalled();
    await Promise.resolve();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(dragSources()).toEqual(['viewport']);

    // A request made after that refresh ran queues another.
    registry.registerElement('viewport', viewport, { geometry: () => reading() });
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(dragSources()).toEqual([]);
  });

  it('withdraws from a detector it is no longer handed, and files in the one it is', async () => {
    grabHost('viewport');
    const view = render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));
    const first = detector;
    detector = new DragDropDetector();
    // Only the detector changes: the relationship tracker stays the same
    // object, so the rerender changes no other dependency of the effect.
    if (mockBridge === null) throw new Error('the describe hands the hook a bridge');
    mockBridge = { ...mockBridge, dragDropDetector: detector };

    // The effect's cleanup withdraws from the detector it was handed, and its
    // next setup files in the new one, both in the rerender.
    view.rerender(<AutoHarness options={INTERACTIVE_CANVAS} />);
    expect(first.getDragSources()).toEqual([]);
    expect(dragSources()).toEqual(['viewport']);
  });

  it('withdraws from a tracker it is no longer handed, and files in the one it is', async () => {
    let tracker = new RelationshipTracker();
    mockBridge = makeUIBridgeContextValue({ registry, relationshipTracker: tracker });
    const relationshipsOf = (t: RelationshipTracker) =>
      t.getRelationships().map((r) => `${r.source} ${r.type} ${r.target}`);
    interactiveHost('viewport').setAttribute('aria-describedby', 'help-node');
    interactiveHost('help').id = 'help-node';
    const view = render(<AutoHarness options={INTERACTIVE_CANVAS} />);
    await waitForScan(() => expect(relationshipsOf(tracker)).toEqual(['help describes viewport']));
    const first = tracker;
    tracker = new RelationshipTracker();
    // Only the tracker changes: the drag-drop detector stays the same object,
    // so the rerender changes no other dependency of the effect.
    if (mockBridge === null) throw new Error('the test hands the hook a bridge');
    mockBridge = { ...mockBridge, relationshipTracker: tracker };

    // The effect's cleanup withdraws from the tracker it was handed, and its
    // next setup files in the new one, both in the rerender.
    view.rerender(<AutoHarness options={INTERACTIVE_CANVAS} />);
    expect(relationshipsOf(first)).toEqual([]);
    expect(relationshipsOf(tracker)).toEqual(['help describes viewport']);
  });

  it('files the canvas as a drag source when the hook mounts under StrictMode', async () => {
    grabHost('viewport');
    render(
      <StrictMode>
        <AutoHarness options={INTERACTIVE_CANVAS} />
      </StrictMode>
    );

    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));
    await flush();
    expect(dragSources()).toEqual(['viewport']);
  });

  it('withdraws its drag sources while disabled, and files them again when enabled again', async () => {
    grabHost('viewport');
    const harness = (enabled: boolean) => (
      <AutoHarness options={{ ...INTERACTIVE_CANVAS, enabled }} />
    );
    const view = render(harness(true));
    await waitForScan(() => expect(dragSources()).toEqual(['viewport']));

    view.rerender(harness(false));
    await flush();
    expect(dragSources()).toEqual([]);

    // The canvas kept its row, so no batch registers it again: only the hook's
    // setup files it.
    view.rerender(harness(true));
    await flush();
    expect(dragSources()).toEqual(['viewport']);
  });
});
