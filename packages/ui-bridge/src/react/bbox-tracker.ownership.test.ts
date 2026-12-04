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
