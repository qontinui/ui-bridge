/**
 * @vitest-environment jsdom
 */

/**
 * The interaction interceptor under its DEFAULT configuration: the one
 * `RecordingSessionManager` builds (`session-manager.ts`, only
 * `filterUnregistered` and `keystrokeCoalesceMs` passed), which captures
 * values. Passive capture runs the same class value-blind; these tests pin
 * what a recording session still gets.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { REDACTED_VALUE } from '../core/redaction';
import { InteractionInterceptor } from './interaction-interceptor';
import { getPointResolverErrorCount } from './pointer-attribution';
import type { InteractionEvent } from './types';

describe('InteractionInterceptor (default config, as RecordingSessionManager builds it)', () => {
  let registry: UIBridgeRegistry;
  let events: InteractionEvent[];
  let interceptor: InteractionInterceptor;

  /** Register a fresh `<input>` and attach it to the document. */
  const field = (id: string, type: string): HTMLInputElement => {
    const el = document.createElement('input');
    el.type = type;
    document.body.append(el);
    registry.registerElement(id, el, {
      type: type === 'checkbox' || type === 'radio' ? type : 'input',
    });
    return el;
  };

  /** One keystroke's worth of input: the field's value changes, then `input` fires. */
  const typeInto = (el: HTMLInputElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    registry = new UIBridgeRegistry();
    events = [];
    interceptor = new InteractionInterceptor(registry, (e) => events.push(e));
    interceptor.start();
  });

  afterEach(() => {
    interceptor.stop();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('records a checkbox toggle as exactly one check carrying "true", and no type', async () => {
    const box = field('remember-me', 'checkbox');

    box.click(); // the browser fires `input` and then `change` for the toggle
    await vi.advanceTimersByTimeAsync(500); // past every coalescing window

    expect(events.map((e) => ({ actionType: e.actionType, value: e.value }))).toEqual([
      { actionType: 'check', value: 'true' },
    ]);
  });

  it('records a radio choice as exactly one check carrying its value, and no type', async () => {
    const monthly = field('plan-monthly', 'radio');
    const yearly = field('plan-yearly', 'radio');
    monthly.name = 'plan';
    monthly.value = 'monthly';
    yearly.name = 'plan';
    yearly.value = 'yearly';

    yearly.click(); // the newly checked radio fires `input` and then `change`
    await vi.advanceTimersByTimeAsync(500);

    expect(
      events.map((e) => ({
        actionType: e.actionType,
        targetElementId: e.targetElementId,
        value: e.value,
      }))
    ).toEqual([{ actionType: 'check', targetElementId: 'plan-yearly', value: 'yearly' }]);
  });

  it('coalesces a run of keystrokes in a text field into one type carrying the field value', async () => {
    const name = field('display-name', 'text');

    typeInto(name, 'a');
    typeInto(name, 'ab');
    typeInto(name, 'abc');
    await vi.advanceTimersByTimeAsync(500);

    expect(events.map((e) => ({ actionType: e.actionType, value: e.value }))).toEqual([
      { actionType: 'type', value: 'abc' },
    ]);
  });

  it("scrubs a password field's typed value before it reaches the recorded event", async () => {
    const secret = field('password', 'password');

    typeInto(secret, 'hunter2');
    await vi.advanceTimersByTimeAsync(500);

    expect(events.map((e) => ({ actionType: e.actionType, value: e.value }))).toEqual([
      { actionType: 'type', value: REDACTED_VALUE },
    ]);
  });
});

/**
 * Pointer attribution (plan 2026-12-06-game-bridge-followups-scene-adapter,
 * Phase 11): a click inside a host that registered a point resolver is
 * recorded against the geometry row the resolver names. The resolver answering
 * `null` is the control: the click keeps its DOM attribution.
 */
describe('InteractionInterceptor pointer attribution (a click on a canvas entity)', () => {
  let registry: UIBridgeRegistry;
  let events: InteractionEvent[];
  let interceptor: InteractionInterceptor;
  let canvas: HTMLCanvasElement;
  let pageErrors: unknown[];
  const onPageError = (e: ErrorEvent) => pageErrors.push(e.error ?? e.message);

  type Resolve = (clientX: number, clientY: number) => string | null;
  const withResolver = (host: HTMLElement, resolve: Resolve): (() => void) =>
    registry.registerPointResolver(host, resolve);

  /** A geometry row drawn in `host` (a reader, and no node of its own). */
  const entity = (id: string, host: HTMLElement) =>
    registry.registerElement(id, host, {
      geometry: () => ({
        rect: { x: 100, y: 50, width: 40, height: 30 },
        visible: true,
        inViewport: true,
      }),
    });

  /** A canvas at (10, 20), 800 x 600, in the document, registered as nothing. */
  const hostCanvas = (): HTMLCanvasElement => {
    const el = document.createElement('canvas');
    el.getBoundingClientRect = () => new DOMRect(10, 20, 800, 600);
    document.body.append(el);
    return el;
  };

  const clickAt = (el: HTMLElement, clientX: number, clientY: number) =>
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY }));

  const recorded = () =>
    events.map((e) => ({
      actionType: e.actionType,
      targetElementId: e.targetElementId,
      ...('point' in e ? { point: e.point } : {}),
    }));

  beforeEach(() => {
    vi.useFakeTimers();
    registry = new UIBridgeRegistry();
    events = [];
    pageErrors = [];
    window.addEventListener('error', onPageError);
    canvas = hostCanvas();
    registry.registerElement('scene-host', canvas);
    entity('scene:city:plot-3', canvas);
    interceptor = new InteractionInterceptor(registry, (e) => events.push(e));
    interceptor.start();
  });

  afterEach(() => {
    interceptor.stop();
    window.removeEventListener('error', onPageError);
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('records a click inside the host against the geometry row its resolver names, with the canvas-relative point', () => {
    withResolver(canvas, () => 'scene:city:plot-3');
    clickAt(canvas, 130, 85);

    expect(recorded()).toEqual([
      { actionType: 'click', targetElementId: 'scene:city:plot-3', point: { x: 120, y: 65 } },
    ]);
    expect(events[0].targetElement).toBe(canvas);
  });

  it('control: a resolver answering null keeps the host attribution, with no point', () => {
    withResolver(canvas, () => null);
    clickAt(canvas, 130, 85);

    expect(recorded()).toEqual([{ actionType: 'click', targetElementId: 'scene-host' }]);
  });

  it('a resolver that throws keeps the host attribution, counts the throw, and nothing reaches the page', () => {
    withResolver(canvas, () => {
      throw new Error('resolver exploded');
    });
    clickAt(canvas, 130, 85);

    expect(recorded()).toEqual([{ actionType: 'click', targetElementId: 'scene-host' }]);
    expect(pageErrors).toEqual([]);
    expect(getPointResolverErrorCount(registry)).toBe(1);
  });

  it("ignores a resolver's answer that names a DOM row, keeping the host attribution", () => {
    const panel = document.createElement('div');
    document.body.append(panel);
    registry.registerElement('side-panel', panel);
    withResolver(canvas, () => 'side-panel');
    clickAt(canvas, 130, 85);

    expect(recorded()).toEqual([{ actionType: 'click', targetElementId: 'scene-host' }]);
  });

  it("ignores a resolver's answer that names another host's geometry row", () => {
    const other = hostCanvas();
    entity('scene:other:plot-1', other);
    withResolver(canvas, () => 'scene:other:plot-1');
    clickAt(canvas, 130, 85);

    expect(recorded()).toEqual([{ actionType: 'click', targetElementId: 'scene-host' }]);
  });

  it('keeps a registered DOM control inside the host as the target of its own click', () => {
    // A wrapper host holding an unregistered drawing surface and a
    // registered HUD button over it.
    const wrapper = document.createElement('div');
    const surface = document.createElement('canvas');
    const button = document.createElement('button');
    wrapper.append(surface, button);
    document.body.append(wrapper);
    entity('scene:hud:plot-3', wrapper);
    registry.registerElement('hud-buy', button);
    withResolver(wrapper, () => 'scene:hud:plot-3');
    clickAt(button, 130, 85);
    clickAt(surface, 130, 85);

    expect(recorded().map((e) => e.targetElementId)).toEqual(['hud-buy', 'scene:hud:plot-3']);
  });

  it('restores the host attribution once the resolver is disposed', () => {
    const dispose = withResolver(canvas, () => 'scene:city:plot-3');
    clickAt(canvas, 130, 85);
    dispose();
    clickAt(canvas, 130, 85);

    expect(recorded().map((e) => e.targetElementId)).toEqual(['scene:city:plot-3', 'scene-host']);
  });

  /** A wrapper at (5, 6) holding `canvas`, as an app passes it to a scene as its host. */
  const wrapperAround = (inner: HTMLElement): HTMLDivElement => {
    const wrapper = document.createElement('div');
    wrapper.getBoundingClientRect = () => new DOMRect(5, 6, 900, 700);
    document.body.append(wrapper);
    wrapper.append(inner);
    return wrapper;
  };

  it("attributes an event dispatched on a row's own wrapper host to the entity the row-less canvas inside it resolves, with the point from the wrapper", () => {
    // Where the SDK's pointer verbs land: on the row's element, the wrapper.
    // The canvas inside carries no row of its own, as a scene hosted on a
    // wrapper registers it (`scene-runtime.ts`): its entity rows on the
    // wrapper, its resolver on the canvas.
    const surface = hostCanvas();
    const wrapper = wrapperAround(surface);
    entity('scene:wrapped:plot-3', wrapper);
    withResolver(surface, () => 'scene:wrapped:plot-3');
    clickAt(wrapper, 130, 85);

    expect(recorded()).toEqual([
      { actionType: 'click', targetElementId: 'scene:wrapped:plot-3', point: { x: 125, y: 79 } },
    ]);
    expect(events[0].targetElement).toBe(wrapper);
  });

  it('does not attribute an event on a wrapper host to its entity when the canvas inside it carries rows of its own, recording what the DOM walk records', () => {
    // Geometry rows on both: the canvas carries `scene:city:plot-3`, so the
    // innermost geometry host holding the resolver's host is the canvas, and
    // its resolver may name only the canvas's rows. The wrapper's own DOM row
    // is what the DOM walk records for an event on it.
    const wrapper = wrapperAround(canvas);
    entity('scene:wrapped:plot-3', wrapper);
    registry.registerElement('wrapper-row', wrapper);
    const dispose = withResolver(canvas, () => 'scene:wrapped:plot-3');
    clickAt(wrapper, 130, 85);
    dispose();
    clickAt(wrapper, 130, 85);

    const [withTheResolver, domWalk] = recorded();
    expect(domWalk).toEqual({ actionType: 'click', targetElementId: 'wrapper-row' });
    expect(withTheResolver).toEqual(domWalk);
  });

  it('does not attribute an event on a node holding the resolver host to a row drawn on another node', () => {
    // The row's element is the canvas, not the node the event targets.
    const wrapper = wrapperAround(canvas);
    registry.registerElement('wrapper-row', wrapper);
    withResolver(canvas, () => 'scene:city:plot-3');
    clickAt(wrapper, 130, 85);

    expect(recorded()).toEqual([{ actionType: 'click', targetElementId: 'wrapper-row' }]);
  });

  it("does not ask the canvas's resolver about a click on the wrapper's padding, outside the canvas", () => {
    const wrapper = wrapperAround(canvas);
    entity('scene:wrapped:plot-3', wrapper);
    registry.registerElement('wrapper-row', wrapper);
    let asked = 0;
    withResolver(canvas, () => {
      asked++;
      return 'scene:wrapped:plot-3';
    });
    // (7, 8) is inside the wrapper at (5, 6) and outside the canvas at (10, 20).
    clickAt(wrapper, 7, 8);

    expect(recorded()).toEqual([{ actionType: 'click', targetElementId: 'wrapper-row' }]);
    expect(asked).toBe(0);
  });

  it('asks no resolver for a click on a container above a canvas that is no geometry row host', () => {
    const container = wrapperAround(canvas);
    registry.registerElement('layout', container);
    let asked = 0;
    withResolver(canvas, () => {
      asked++;
      throw new Error('a resolver asked about an unrelated click');
    });
    clickAt(container, 130, 85);

    expect(recorded()).toEqual([{ actionType: 'click', targetElementId: 'layout' }]);
    expect(asked).toBe(0);
    expect(getPointResolverErrorCount(registry)).toBe(0);
  });

  it('asks the innermost host containing the target, not an outer one', () => {
    const outer = document.createElement('div');
    document.body.append(outer);
    outer.append(canvas);
    entity('scene:outer:ground', outer);
    withResolver(outer, () => 'scene:outer:ground');
    withResolver(canvas, () => 'scene:city:plot-3');
    clickAt(canvas, 130, 85);

    expect(recorded().map((e) => e.targetElementId)).toEqual(['scene:city:plot-3']);
  });

  it("does not attribute a click on a canvas with rows of its own to an outer host's entity its resolver names, recording what the DOM walk records", () => {
    // Nested hosts, geometry rows on both: the canvas carries
    // `scene:city:plot-3`, the outer host another scene's entity.
    const outer = document.createElement('div');
    document.body.append(outer);
    outer.append(canvas);
    entity('scene:outer:ground', outer);
    const dispose = withResolver(canvas, () => 'scene:outer:ground');
    clickAt(canvas, 130, 85);
    dispose();
    clickAt(canvas, 130, 85);

    const [withTheResolver, domWalk] = recorded();
    expect(domWalk).toEqual({ actionType: 'click', targetElementId: 'scene-host' });
    expect(withTheResolver).toEqual(domWalk);
  });

  it("control: attributes a click on a row-less canvas inside a wrapper host to the wrapper's entity its resolver names, with the point from the wrapper", () => {
    // `scene-recording.test.tsx`'s wrapper-hosted scene, in core: the entity
    // rows on the wrapper, the resolver on a canvas that carries no row.
    const surface = hostCanvas();
    const wrapper = wrapperAround(surface);
    entity('scene:wrapped:plot-3', wrapper);
    registry.registerElement('wrapper-row', wrapper);
    withResolver(surface, () => 'scene:wrapped:plot-3');
    clickAt(surface, 130, 85);

    expect(recorded()).toEqual([
      { actionType: 'click', targetElementId: 'scene:wrapped:plot-3', point: { x: 125, y: 79 } },
    ]);
    expect(events[0].targetElement).toBe(wrapper);
  });

  it("does not let a row-less canvas inside a nested wrapper name the outer wrapper's entity, on a click or on an event on the outer wrapper, recording what the DOM walk records", () => {
    // Two wrappers carrying rows, the inner one around a canvas that carries
    // none: the innermost geometry host holding the canvas is the inner
    // wrapper, so the canvas's resolver may name only the inner wrapper's rows.
    const surface = hostCanvas();
    const inner = wrapperAround(surface);
    const outer = wrapperAround(inner);
    entity('scene:outer:ground', outer);
    registry.registerElement('outer-row', outer);
    entity('scene:inner:plot-1', inner);
    registry.registerElement('inner-row', inner);
    const dispose = withResolver(surface, () => 'scene:outer:ground');
    clickAt(surface, 130, 85);
    clickAt(outer, 130, 85);
    dispose();
    clickAt(surface, 130, 85);
    clickAt(outer, 130, 85);

    const [canvasClick, outerEvent, canvasDomWalk, outerDomWalk] = recorded();
    expect([canvasDomWalk, outerDomWalk]).toEqual([
      { actionType: 'click', targetElementId: 'inner-row' },
      { actionType: 'click', targetElementId: 'outer-row' },
    ]);
    expect([canvasClick, outerEvent]).toEqual([canvasDomWalk, outerDomWalk]);
  });
});
