/**
 * ARMING — plan 2026-12-04-ui-bridge-forget-only-removal-leaves-a-stray-bbox-tracker-and-two-test-files-unhealthy, Item 1.
 *
 * A bbox tracker writes only the row of the node it measures, and the
 * untracker `trackElementBbox` returns stops only the tracker it was returned
 * for. Ids move between registrars: a seeder row, or a content or media row
 * `preserveIdAcrossRemount` hands the id to, can take an id whose old node is
 * still tracked. The tracker used to write that node's rect onto the new
 * holder's row while the node was connected, and `undefined` once it left;
 * and an untracker keyed by id stopped whichever tracker held the id, so the
 * scanner forgetting a node stopped the tracker a `useUIElement` started on it.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { makeIntersectionObserverEntry } from './__fixtures__/intersection-entry';
import { trackElementBbox } from './bbox-tracker';

const SENTINEL = { x: 900, y: 900, width: 9, height: 9 };

describe('trackElementBbox: a tracker writes only the row of the node it measures', () => {
  let registry: UIBridgeRegistry;
  let container: HTMLDivElement;
  let tracked: HTMLButtonElement;
  let holder: HTMLDivElement;
  let control: HTMLButtonElement;
  const rects = new Map<Element, DOMRect>();
  const untrackers: Array<() => void> = [];
  let frame = 0;

  const track = (...args: Parameters<typeof trackElementBbox>) => {
    const untrack = trackElementBbox(...args);
    untrackers.push(untrack);
    return untrack;
  };

  /**
   * Fire a scroll and wait for the frame it schedules to have measured the
   * control row. Every tracker of a registry is measured in that one pass, so
   * once the control moved, the tracker under test has had its measure too.
   */
  const measureFrame = async () => {
    frame += 1;
    rects.set(control, new DOMRect(frame, 0, 10, 10));
    window.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(registry.getElement('ctl')?.bbox?.x).toBe(frame));
  };

  beforeEach(() => {
    // jsdom has no IntersectionObserver; make the eager fallback explicit.
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return rects.get(this) ?? new DOMRect(0, 0, 0, 0);
    });
    registry = new UIBridgeRegistry();
    container = document.createElement('div');
    document.body.appendChild(container);
    tracked = document.createElement('button');
    holder = document.createElement('div');
    control = document.createElement('button');
    container.append(tracked, holder, control);
    rects.set(tracked, new DOMRect(10, 20, 50, 30));
    rects.set(holder, new DOMRect(300, 300, 40, 40));

    registry.registerElement('ctl', control, { origin: 'auto' });
    track(registry, 'ctl', control, { lazy: true });
  });

  /** Register `x` on the tracked node and start the tracker under test. */
  const startTracking = () => {
    registry.registerElement('x', tracked, { origin: 'auto' });
    untrackers.push(trackElementBbox(registry, 'x', tracked, { lazy: true }));
    expect(registry.getElement('x')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
  };

  afterEach(() => {
    for (const untrack of untrackers.splice(0)) untrack();
    rects.clear();
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Another registrar takes `x` on `holder`, the way the injected seeder registers. */
  const takeId = () => {
    registry.registerElement('x', holder, { origin: 'auto' });
    registry.updateElementBbox('x', SENTINEL, true);
  };

  it("does not write its connected node's rect onto the row another node took", async () => {
    startTracking();
    takeId();
    await measureFrame();

    const row = registry.getElement('x');
    expect(row?.element).toBe(holder);
    expect(row?.bbox).toEqual(SENTINEL);
    expect(row?.visible).toBe(true);
  });

  it('does not write undefined onto the row another node took once its node leaves', async () => {
    startTracking();
    takeId();
    tracked.remove();
    await measureFrame();

    const row = registry.getElement('x');
    expect(row?.element).toBe(holder);
    expect(row?.bbox).toEqual(SENTINEL);
    expect(row?.visible).toBe(true);
  });

  it('control: a detached node that still holds its own row still clears its bbox', async () => {
    startTracking();
    tracked.remove();
    await measureFrame();

    expect(registry.getElement('x')?.element).toBe(tracked);
    expect(registry.getElement('x')?.bbox).toBeUndefined();
    expect(registry.getElement('x')?.visible).toBeUndefined();
  });

  it('keeps measuring when the id comes back to its node (a hidden route handed it back)', async () => {
    startTracking();
    takeId();
    await measureFrame();
    expect(registry.getElement('x')?.bbox).toEqual(SENTINEL);

    registry.registerElement('x', tracked, { origin: 'auto' });
    rects.set(tracked, new DOMRect(70, 80, 50, 30));
    await measureFrame();

    expect(registry.getElement('x')?.bbox).toEqual({ x: 70, y: 80, width: 50, height: 30 });
  });
});

describe('trackElementBbox: an untracker stops only the tracker it was returned for', () => {
  let registry: UIBridgeRegistry;
  let node: HTMLButtonElement;
  let control: HTMLButtonElement;
  const rects = new Map<Element, DOMRect>();
  const untrackers: Array<() => void> = [];
  let frame = 0;

  const measureFrame = async () => {
    frame += 1;
    rects.set(control, new DOMRect(frame, 0, 10, 10));
    window.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(registry.getElement('ctl')?.bbox?.x).toBe(frame));
  };

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return rects.get(this) ?? new DOMRect(0, 0, 0, 0);
    });
    registry = new UIBridgeRegistry();
    node = document.createElement('button');
    control = document.createElement('button');
    document.body.append(node, control);
    rects.set(node, new DOMRect(10, 20, 50, 30));
    registry.registerElement('ctl', control, { origin: 'auto' });
    untrackers.push(trackElementBbox(registry, 'ctl', control, { lazy: true }));
  });

  afterEach(() => {
    for (const untrack of untrackers.splice(0)) untrack();
    rects.clear();
    node.remove();
    control.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("the scanner's stale untracker does not stop the tracker a useUIElement started on the same node", async () => {
    // The scanner registers the node and starts its lazy tracker; then a
    // `useUIElement` takes the row on the same node and starts its own.
    registry.registerElement('x', node, { origin: 'auto' });
    const scannerUntrack = trackElementBbox(registry, 'x', node, { lazy: true });
    registry.registerElement('x', node, { origin: 'hook' });
    const hookUntrack = trackElementBbox(registry, 'x', node);
    untrackers.push(hookUntrack);

    // The scanner forgets the node.
    scannerUntrack();
    rects.set(node, new DOMRect(70, 80, 50, 30));
    await measureFrame();
    expect(registry.getElement('x')?.bbox).toEqual({ x: 70, y: 80, width: 50, height: 30 });

    // The current tracker's own untracker still stops it.
    hookUntrack();
    rects.set(node, new DOMRect(1, 2, 3, 4));
    await measureFrame();
    expect(registry.getElement('x')?.bbox).toEqual({ x: 70, y: 80, width: 50, height: 30 });
  });
});

/**
 * A stand-in for the browser's IntersectionObserver: it records the nodes it
 * observes and the ones it stops observing, and computes entries only for
 * observed nodes — an initial entry owed but not yet computed is dropped on
 * unobserve. (The browser can still deliver an entry it queued at a rendering
 * update before the unobserve; the tracker ignores such a late entry unless a
 * new tracker has re-observed the node. That tracker's viewport state is then
 * corrected by its own initial entry; the one measurement the late entry took
 * stays, as any off-screen lazy tracker's last bbox does.)
 *
 * Observing a node queues an initial entry for it, as the browser does for
 * every newly observed target; `flush` delivers the queue, reading whether
 * each node is in the viewport from `inViewport` at delivery time, the way
 * the browser computes it at its next rendering update rather than at
 * `observe`. Observing a node already observed is a no-op that queues
 * nothing. `fire` delivers an entry at once, for a node crossing the
 * viewport edge.
 */
class FakeIntersectionObserver implements IntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly root = null;
  readonly rootMargin = '0px';
  readonly scrollMargin = '0px';
  readonly thresholds: ReadonlyArray<number> = [0];
  /** The nodes the viewport currently contains. */
  static inViewport = new Set<Element>();
  readonly targets = new Set<Element>();
  readonly unobserved: Element[] = [];
  disconnects = 0;
  private readonly pending = new Set<Element>();

  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe(target: Element): void {
    if (this.targets.has(target)) return;
    this.targets.add(target);
    this.pending.add(target);
  }

  unobserve(target: Element): void {
    this.unobserved.push(target);
    this.targets.delete(target);
    this.pending.delete(target);
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  disconnect(): void {
    this.disconnects += 1;
    this.targets.clear();
    this.pending.clear();
  }

  /** Deliver the queued initial entries; returns how many were delivered. */
  flush(): number {
    const entries = [...this.pending].map((target) =>
      makeIntersectionObserverEntry(target, FakeIntersectionObserver.inViewport.has(target))
    );
    this.pending.clear();
    if (entries.length > 0) this.callback(entries, this);
    return entries.length;
  }

  fire(target: Element, isIntersecting: boolean): void {
    if (!this.targets.has(target)) return;
    const entry = makeIntersectionObserverEntry(target, isIntersecting);
    this.callback([entry], this);
  }
}

describe('trackElementBbox: lazy trackers driven by the IntersectionObserver', () => {
  let registry: UIBridgeRegistry;
  let node: HTMLButtonElement;
  let holder: HTMLDivElement;
  const rects = new Map<Element, DOMRect>();
  const untrackers: Array<() => void> = [];

  /** The registry's one shared IntersectionObserver. */
  const io = () => {
    const [observer] = FakeIntersectionObserver.instances;
    if (!observer) throw new Error('no IntersectionObserver was created');
    return observer;
  };

  /** `node` moves to `rect` and crosses into the viewport. */
  const enter = (rect: DOMRect) => {
    rects.set(node, rect);
    FakeIntersectionObserver.inViewport.add(node);
    io().fire(node, true);
  };

  const leave = () => {
    FakeIntersectionObserver.inViewport.delete(node);
    io().fire(node, false);
  };

  /** `node` sits in the viewport at `rect`, with no crossing to report. */
  const placeInViewport = (rect: DOMRect) => {
    rects.set(node, rect);
    FakeIntersectionObserver.inViewport.add(node);
  };

  beforeEach(() => {
    FakeIntersectionObserver.instances = [];
    FakeIntersectionObserver.inViewport.clear();
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return rects.get(this) ?? new DOMRect(0, 0, 0, 0);
    });
    registry = new UIBridgeRegistry();
    node = document.createElement('button');
    holder = document.createElement('div');
    document.body.append(node, holder);
  });

  afterEach(() => {
    for (const untrack of untrackers.splice(0)) untrack();
    rects.clear();
    node.remove();
    holder.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not write onto the row another node took when its node enters the viewport', () => {
    registry.registerElement('x', node, { origin: 'auto' });
    untrackers.push(trackElementBbox(registry, 'x', node, { lazy: true }));
    // The node starts off-screen: its initial entry reports it outside.
    expect(io().flush()).toBe(1);
    expect(registry.getElement('x')?.bbox).toBeUndefined();

    // Entering the viewport measures the node while it holds its row.
    enter(new DOMRect(10, 20, 50, 30));
    expect(registry.getElement('x')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });

    // Another node takes the id; the next entry must not land on its row.
    registry.registerElement('x', holder, { origin: 'auto' });
    registry.updateElementBbox('x', SENTINEL, true);
    leave();
    enter(new DOMRect(70, 80, 50, 30));

    expect(registry.getElement('x')?.element).toBe(holder);
    expect(registry.getElement('x')?.bbox).toEqual(SENTINEL);
    expect(registry.getElement('x')?.visible).toBe(true);
  });

  it("the registry's last tracker stopping disconnects the observer, and the next tracker gets a fresh one", () => {
    registry.registerElement('a', node, { origin: 'auto' });
    const untrackA = trackElementBbox(registry, 'a', node, { lazy: true });
    const first = io();
    untrackA();
    expect(first.disconnects).toBe(1);

    placeInViewport(new DOMRect(10, 20, 50, 30));
    untrackers.push(trackElementBbox(registry, 'a', node, { lazy: true }));
    expect(FakeIntersectionObserver.instances).toHaveLength(2);
    const second = FakeIntersectionObserver.instances[1];
    expect(second.flush()).toBe(1);
    expect(registry.getElement('a')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
  });

  it('stopping one of two trackers on a node leaves the other observed and measuring', () => {
    // Two rows on one node under two ids (an interactive row and a semantic
    // content row), each with its own lazy tracker.
    registry.registerElement('a', node, { origin: 'auto' });
    registry.registerElement('b', node, { origin: 'auto' });
    const untrackA = trackElementBbox(registry, 'a', node, { lazy: true });
    const untrackB = trackElementBbox(registry, 'b', node, { lazy: true });
    untrackers.push(untrackA, untrackB);
    // One initial entry for the node, however many trackers it carries.
    expect(io().flush()).toBe(1);

    enter(new DOMRect(10, 20, 50, 30));
    expect(registry.getElement('a')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
    expect(registry.getElement('b')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });

    // Stopping `a` keeps the node observed, so `b` still gets its entries.
    untrackA();
    expect(io().unobserved).not.toContain(node);
    leave();
    enter(new DOMRect(70, 80, 50, 30));
    expect(registry.getElement('b')?.bbox).toEqual({ x: 70, y: 80, width: 50, height: 30 });
    expect(registry.getElement('a')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });

    // Stopping the last tracker on the node stops observing it, once.
    untrackB();
    expect(io().unobserved.filter((t) => t === node)).toHaveLength(1);
  });

  it('a tracker joining a node already in the viewport measures without a new entry', () => {
    registry.registerElement('a', node, { origin: 'auto' });
    registry.registerElement('b', node, { origin: 'auto' });
    untrackers.push(trackElementBbox(registry, 'a', node, { lazy: true }));
    expect(io().flush()).toBe(1);
    enter(new DOMRect(10, 20, 50, 30));

    // The browser delivers no entry for a node it already observes.
    untrackers.push(trackElementBbox(registry, 'b', node, { lazy: true }));
    expect(registry.getElement('b')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
    expect(io().flush()).toBe(0);
  });

  it('a tracker joining between observe and the initial entry measures when that entry arrives', () => {
    registry.registerElement('a', node, { origin: 'auto' });
    registry.registerElement('b', node, { origin: 'auto' });
    placeInViewport(new DOMRect(10, 20, 50, 30));

    // `a` starts observing; its initial entry is queued, not yet delivered.
    untrackers.push(trackElementBbox(registry, 'a', node, { lazy: true }));
    expect(registry.getElement('a')?.bbox).toBeUndefined();

    // `b` joins before that entry arrives: no peer has seen the viewport yet,
    // and observing the node again queues no second entry.
    untrackers.push(trackElementBbox(registry, 'b', node, { lazy: true }));
    expect(registry.getElement('b')?.bbox).toBeUndefined();

    // The one initial entry reaches both trackers.
    expect(io().flush()).toBe(1);
    expect(registry.getElement('a')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
    expect(registry.getElement('b')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
  });

  it('a node re-observed after its last tracker stopped gets a fresh initial entry', () => {
    // A tracker on another node keeps the shared observer alive throughout.
    registry.registerElement('h', holder, { origin: 'auto' });
    untrackers.push(trackElementBbox(registry, 'h', holder, { lazy: true }));
    registry.registerElement('a', node, { origin: 'auto' });
    registry.registerElement('b', node, { origin: 'auto' });

    placeInViewport(new DOMRect(10, 20, 50, 30));
    const untrackA = trackElementBbox(registry, 'a', node, { lazy: true });
    untrackers.push(untrackA);
    expect(io().flush()).toBe(2);
    expect(registry.getElement('a')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });

    // The last tracker on the node stops, and the node is no longer observed.
    untrackA();
    expect(io().unobserved).toContain(node);

    // A new tracker observes the node afresh and measures from its own
    // initial entry, on the same shared observer.
    rects.set(node, new DOMRect(70, 80, 50, 30));
    untrackers.push(trackElementBbox(registry, 'b', node, { lazy: true }));
    expect(registry.getElement('b')?.bbox).toBeUndefined();
    expect(io().flush()).toBe(1);
    expect(FakeIntersectionObserver.instances).toHaveLength(1);
    expect(registry.getElement('b')?.bbox).toEqual({ x: 70, y: 80, width: 50, height: 30 });
  });

  it('the fake computes the initial entry at delivery: a node that enters the viewport before the entry is delivered is reported in it', () => {
    registry.registerElement('a', node, { origin: 'auto' });
    untrackers.push(trackElementBbox(registry, 'a', node, { lazy: true }));
    // Off-screen at observe, in the viewport by the rendering update: the
    // initial entry reports what holds when it is computed.
    placeInViewport(new DOMRect(10, 20, 50, 30));
    expect(io().flush()).toBe(1);
    expect(registry.getElement('a')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
  });

  it('an initial entry owed to a node is dropped when its tracker stops first', () => {
    // A tracker on another node keeps the shared observer alive.
    registry.registerElement('h', holder, { origin: 'auto' });
    untrackers.push(trackElementBbox(registry, 'h', holder, { lazy: true }));
    registry.registerElement('a', node, { origin: 'auto' });
    placeInViewport(new DOMRect(10, 20, 50, 30));
    const untrackA = trackElementBbox(registry, 'a', node, { lazy: true });
    untrackA();
    // Only the holder's entry is left to deliver; nothing measured `a`.
    expect(io().flush()).toBe(1);
    expect(registry.getElement('a')?.bbox).toBeUndefined();
  });

  it('stopping an eager tracker on a node leaves a lazy tracker on it observed and measuring', () => {
    registry.registerElement('a', node, { origin: 'auto' });
    registry.registerElement('b', node, { origin: 'auto' });
    const untrackA = trackElementBbox(registry, 'a', node);
    untrackers.push(untrackA, trackElementBbox(registry, 'b', node, { lazy: true }));
    expect(io().flush()).toBe(1);

    // Stopping the eager tracker leaves the node observed for the lazy one.
    untrackA();
    expect(io().unobserved).not.toContain(node);
    enter(new DOMRect(10, 20, 50, 30));
    expect(registry.getElement('b')?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
  });
});
