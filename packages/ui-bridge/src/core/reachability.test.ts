import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { measureReachability } from './reachability';

/** The arms of the reachability reading, over a stubbed hit-test and geometry (jsdom has neither). */
type Hit = (x: number, y: number) => Element | null;

const realElementFromPoint = document.elementFromPoint;

function box(el: Element, x: number, y: number, w: number, h: number): void {
  el.getBoundingClientRect = () => new DOMRect(x, y, w, h);
}

function hitTest(hit: Hit): void {
  document.elementFromPoint = hit;
}

function el<T extends HTMLElement>(selector: string): T {
  return document.querySelector<T>(selector)!;
}

describe('measureReachability', () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<button id="target"><span id="inner">Save</span></button><div id="cover" data-ui-bridge-id="modal"></div>';
    box(el('#target'), 100, 100, 200, 40);
  });

  afterEach(() => {
    document.elementFromPoint = realElementFromPoint;
    document.body.innerHTML = '';
  });

  it('full cover is blocked, naming the cover', () => {
    hitTest(() => el('#cover'));
    expect(measureReachability(el('#target'))).toEqual({
      verdict: 'blocked',
      occludedBy: 'modal',
      occludedPct: 100,
      unmeasured: [],
    });
  });

  it("a label's text under the label's own control is reachable", () => {
    document.body.innerHTML =
      '<label><input id="cover" type="checkbox"><span id="target">Subscribe</span></label>';
    box(el('#target'), 100, 100, 200, 40);
    hitTest(() => el('#cover'));
    expect(measureReachability(el('#target')).verdict).toBe('reachable');
  });

  describe('a visually hidden radio whose pixel lies on a neighbour', () => {
    beforeEach(() => {
      document.body.innerHTML =
        '<input id="target" type="radio"><label id="own" for="target">Beta</label><label id="cover">Alpha</label>';
      box(el('#target'), 100, 100, 1, 1);
      box(el('#own'), 100, 200, 60, 20);
    });

    it('is reachable through its own label', () => {
      hitTest((_x, y) => (y < 150 ? el('#cover') : el('#own')));
      expect(measureReachability(el('#target')).verdict).toBe('reachable');
    });

    it('is blocked when its label is covered too', () => {
      hitTest(() => el('#cover'));
      expect(measureReachability(el('#target'))).toMatchObject({
        verdict: 'blocked',
        occludedBy: 'label#cover',
      });
    });

    it('is unknown with no label', () => {
      el('#own').remove();
      hitTest(() => el('#cover'));
      expect(measureReachability(el('#target'))).toMatchObject({
        verdict: 'unknown',
        arm: 'visually-hidden',
      });
    });
  });

  it('partial cover is reachable: one owned point is enough', () => {
    hitTest((x) => (x < 150 ? el('#inner') : el('#cover')));
    expect(measureReachability(el('#target')).verdict).toBe('reachable');
  });

  it('an ancestor hit does not block', () => {
    hitTest(() => document.body);
    expect(measureReachability(el('#target')).verdict).toBe('reachable');
  });

  it('null hits everywhere are unknown, not clear', () => {
    hitTest(() => null);
    const reading = measureReachability(el('#target'));
    expect(reading).toMatchObject({ verdict: 'unknown', arm: 'null-hit' });
    expect(reading.unmeasured).toHaveLength(9);
  });

  it('covered points beside null hits, with no owned point, are unknown', () => {
    hitTest((x) => (x < 150 ? null : el('#cover')));
    expect(measureReachability(el('#target'))).toMatchObject({
      verdict: 'unknown',
      arm: 'null-hit',
    });
  });

  it('no hit-test in the environment is unknown', () => {
    Reflect.set(document, 'elementFromPoint', undefined);
    expect(measureReachability(el('#target'))).toMatchObject({
      verdict: 'unknown',
      arm: 'no-hit-test',
    });
  });

  it('a zero-size box is unknown', () => {
    box(el('#target'), 100, 100, 0, 0);
    hitTest(() => el('#cover'));
    expect(measureReachability(el('#target'))).toMatchObject({
      verdict: 'unknown',
      arm: 'zero-rect',
    });
  });

  it('a box outside the viewport is off-screen', () => {
    box(el('#target'), 100, window.innerHeight + 500, 200, 40);
    hitTest(() => el('#cover'));
    expect(measureReachability(el('#target')).verdict).toBe('off-screen');
  });

  it('a checkbox whose point hits a sibling inside its own label is reachable', () => {
    document.body.innerHTML =
      '<label id="wrap"><input id="box" type="checkbox"><span id="drawn"></span></label>';
    box(el('#box'), 10, 10, 1, 1);
    hitTest(() => el('#drawn'));
    expect(measureReachability(el('#box')).verdict).toBe('reachable');
  });

  it('a hit on the host of the shadow tree holding the target is unknown', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const button = document.createElement('button');
    host.attachShadow({ mode: 'open' }).append(button);
    box(button, 10, 10, 20, 20);
    hitTest(() => host);
    expect(measureReachability(button)).toMatchObject({ verdict: 'unknown', arm: 'shadow-host' });
  });

  it('a canvas under a sibling layer of its own surface is unknown; under anything else it is blocked', () => {
    document.body.innerHTML =
      '<div><canvas id="text"></canvas><canvas id="links"></canvas></div><div id="cover"></div>';
    box(el('#text'), 10, 10, 200, 100);
    hitTest(() => el('#links'));
    expect(measureReachability(el('#text'))).toMatchObject({
      verdict: 'unknown',
      arm: 'canvas-layer',
    });
    hitTest(() => el('#cover'));
    expect(measureReachability(el('#text')).verdict).toBe('blocked');
  });

  it('a pointer-events:none target is unknown: the hit-test skips it', () => {
    el('#target').style.pointerEvents = 'none';
    hitTest(() => el('#cover'));
    expect(measureReachability(el('#target'))).toMatchObject({
      verdict: 'unknown',
      arm: 'pointer-events-none',
    });
  });

  it('a target scrolled out of its scroller is clipped, whatever the hit-test answers there', () => {
    document.body.innerHTML =
      '<div id="scroller" style="overflow-x: auto; overflow-y: auto"><button id="target"></button></div><footer id="cover"></footer>';
    const scroller = el('#scroller');
    box(scroller, 0, 0, 300, 50);
    Object.defineProperty(scroller, 'clientWidth', { value: 300 });
    Object.defineProperty(scroller, 'clientHeight', { value: 50 });
    Object.defineProperty(scroller, 'offsetWidth', { value: 300 });
    Object.defineProperty(scroller, 'offsetHeight', { value: 50 });
    box(el('#target'), 10, 200, 100, 30);
    hitTest(() => el('#cover'));
    expect(measureReachability(el('#target')).verdict).toBe('clipped');
  });

  it('an aim is the only sample', () => {
    hitTest((x) => (x < 150 ? el('#cover') : el('#target')));
    expect(measureReachability(el('#target'), { x: 110, y: 110 }).verdict).toBe('blocked');
    expect(measureReachability(el('#target'), { x: 280, y: 110 }).verdict).toBe('reachable');
  });

  it('a page embedded in another document cannot vouch for a clear point, but still sees a cover', () => {
    const parent = Object.getOwnPropertyDescriptor(window, 'parent');
    Object.defineProperty(window, 'parent', { configurable: true, value: {} });
    try {
      hitTest(() => el('#target'));
      expect(measureReachability(el('#target'))).toMatchObject({
        verdict: 'unknown',
        arm: 'embedding-frame',
      });
      hitTest(() => el('#cover'));
      expect(measureReachability(el('#target')).verdict).toBe('blocked');
    } finally {
      if (parent) Object.defineProperty(window, 'parent', parent);
    }
  });
});
