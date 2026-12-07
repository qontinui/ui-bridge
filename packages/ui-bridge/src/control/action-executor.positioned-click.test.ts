/**
 * A click lands where it was aimed — the HTTP executor's door.
 *
 * Plan 2026-12-06-ui-bridge-positioned-click-never-reaches-a-canvas-handler,
 * Phase 1. Every test enters through `DefaultActionExecutor.executeAction`, the
 * door the HTTP server and the runner's IPC reach, and never through the shared
 * sequence in `control/pointer-input.ts`: a test of the helper alone would stay
 * green if a caller stopped using it.
 *
 * The defect: the executor's click ended with a native `element.click()`, whose
 * `click` carries clientX/clientY 0. R3F raycasts from that point, so a click
 * aimed at a mesh hit the canvas's top-left corner, and the action still
 * answered success. Its pointer events carried pointerId 0, which Chromium's
 * `setPointerCapture` rejects.
 *
 * jsdom has no layout, so the canvas's `getBoundingClientRect` is stubbed to a
 * NON-ZERO rect: a position bug cannot pass by landing at 0,0. jsdom has no
 * `PointerEvent` either; the polyfill below (the one `drag-sequence.test.ts`
 * uses) defaults `pointerId` to 0, so the id assertion can fail. jsdom has no
 * `setPointerCapture`: pointer capture is proven in real Chromium (Phase 2).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../core/registry';
import { isSdkDispatching } from '../core/sdk-dispatch';
import { DefaultActionExecutor } from './action-executor';
import { __resetForcedPseudoStateForTest, getForcedPseudoState } from './forced-hover';

if (typeof globalThis.PointerEvent !== 'function') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;
    readonly pressure: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pressure = init.pressure ?? 0;
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? '';
      this.isPrimary = init.isPrimary ?? false;
    }
  }
  (globalThis as { PointerEvent?: unknown }).PointerEvent = PointerEventPolyfill;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Point {
  x: number;
  y: number;
}

/** The canvas's border box: deliberately not at the origin. */
const RECT: Box = { left: 100, top: 50, width: 200, height: 120 };
/** `params.position`, from the border box's top-left. */
const AIM: Point = { x: 30, y: 40 };
/** rect + position. */
const AIMED: Point = { x: 130, y: 90 };
/** The centre: an unpositioned click's point. */
const CENTRE: Point = { x: 200, y: 110 };

function stubRect(el: Element, box: Box): void {
  const rect = {
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    width: box.width,
    height: box.height,
    right: box.left + box.width,
    bottom: box.top + box.height,
  };
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ ...rect, toJSON: () => rect }) as DOMRect,
  });
}

/** One event as the page saw it. */
interface Seen {
  type: string;
  x: number;
  y: number;
  button: number;
  buttons: number;
  detail: number;
  pointerId?: number;
}

const CLICK_TYPES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'];
const HOVER_TYPES = [
  'pointerover',
  'mouseover',
  'pointerenter',
  'mouseenter',
  'pointermove',
  'mousemove',
];

/** Records each event of `types` dispatched AT `el` (not bubbled up to it), in order. */
function record(el: EventTarget, types: readonly string[]): Seen[] {
  const seen: Seen[] = [];
  for (const type of types) {
    el.addEventListener(type, (e) => {
      if (e.target !== el) return;
      const m = e as MouseEvent & { pointerId?: number };
      seen.push({
        type,
        x: m.clientX,
        y: m.clientY,
        button: m.button,
        buttons: m.buttons,
        detail: m.detail,
        ...(type.startsWith('pointer') ? { pointerId: m.pointerId } : {}),
      });
    });
  }
  return seen;
}

/** The press: the primary button goes down (`buttons` 1 from here). */
function pressAt(at: Point, detail: number): Seen[] {
  return [
    { type: 'pointerdown', x: at.x, y: at.y, button: 0, buttons: 1, detail: 0, pointerId: 1 },
    { type: 'mousedown', x: at.x, y: at.y, button: 0, buttons: 1, detail },
  ];
}

/** The release and its click: no button is held any more (`buttons` 0). */
function releaseAt(at: Point, detail: number): Seen[] {
  return [
    { type: 'pointerup', x: at.x, y: at.y, button: 0, buttons: 0, detail: 0, pointerId: 1 },
    { type: 'mouseup', x: at.x, y: at.y, button: 0, buttons: 0, detail },
    { type: 'click', x: at.x, y: at.y, button: 0, buttons: 0, detail },
  ];
}

function clickAt(at: Point, detail = 1): Seen[] {
  return [...pressAt(at, detail), ...releaseAt(at, detail)];
}

function dblclickAt(at: Point): Seen {
  return { type: 'dblclick', x: at.x, y: at.y, button: 0, buttons: 0, detail: 2 };
}

/**
 * The boundary events, at one point: the pointer events carry `button` -1 (no
 * button changed state), as Chromium sends them; the mouse events carry 0.
 */
function enterAt(at: Point): Seen[] {
  return [
    { type: 'pointerover', x: at.x, y: at.y, button: -1, buttons: 0, detail: 0, pointerId: 1 },
    { type: 'mouseover', x: at.x, y: at.y, button: 0, buttons: 0, detail: 0 },
    { type: 'pointerenter', x: at.x, y: at.y, button: -1, buttons: 0, detail: 0, pointerId: 1 },
    { type: 'mouseenter', x: at.x, y: at.y, button: 0, buttons: 0, detail: 0 },
  ];
}

const AUX_TYPES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'contextmenu', 'auxclick'];

/**
 * A non-primary button's press and release at `at`, then the event it ends
 * with: `contextmenu` for the secondary (button 2, buttons bit 2), `auxclick`
 * for the auxiliary (button 1, buttons bit 4).
 */
function auxClickAt(at: Point, button: 1 | 2): Seen[] {
  const held = button === 2 ? 2 : 4;
  const last = button === 2 ? 'contextmenu' : 'auxclick';
  return [
    { type: 'pointerdown', x: at.x, y: at.y, button, buttons: held, detail: 0, pointerId: 1 },
    { type: 'mousedown', x: at.x, y: at.y, button, buttons: held, detail: 0 },
    { type: 'pointerup', x: at.x, y: at.y, button, buttons: 0, detail: 0, pointerId: 1 },
    { type: 'mouseup', x: at.x, y: at.y, button, buttons: 0, detail: 0 },
    { type: last, x: at.x, y: at.y, button, buttons: 0, detail: 0 },
  ];
}

/** The move that ends a hover: no button changed state (`button` -1 on the pointer event). */
function moveAt(at: Point): Seen[] {
  return [
    { type: 'pointermove', x: at.x, y: at.y, button: -1, buttons: 0, detail: 0, pointerId: 1 },
    { type: 'mousemove', x: at.x, y: at.y, button: 0, buttons: 0, detail: 0 },
  ];
}

describe('DefaultActionExecutor — a click lands where it was aimed', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let canvas: HTMLCanvasElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    stubRect(canvas, RECT);
    registry.registerElement('scene', canvas, { type: 'canvas', label: 'Scene' });
  });

  afterEach(async () => {
    await __resetForcedPseudoStateForTest();
    canvas.remove();
    document.body.innerHTML = '';
  });

  it('a positioned click delivers every event at rect plus position with pointerId 1', async () => {
    const seen = record(canvas, CLICK_TYPES);

    const result = await executor.executeAction('scene', {
      action: 'click',
      params: { position: AIM },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(clickAt(AIMED));
  });

  it('an unpositioned click delivers every event at the centre', async () => {
    const seen = record(canvas, CLICK_TYPES);

    const result = await executor.executeAction('scene', { action: 'click' });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(clickAt(CENTRE));
  });

  it('doubleClick delivers two clicks (detail 1, then 2), then dblclick, at the aimed point', async () => {
    const seen = record(canvas, CLICK_TYPES);

    const result = await executor.executeAction('scene', {
      action: 'doubleClick',
      params: { position: AIM },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual([...clickAt(AIMED, 1), ...clickAt(AIMED, 2), dblclickAt(AIMED)]);
  });

  it('hoverClick ends its hover with pointermove then mousemove, then clicks, all at the aimed point', async () => {
    const seen = record(canvas, [...HOVER_TYPES, ...CLICK_TYPES]);

    const result = await executor.executeAction('scene', {
      action: 'hoverClick',
      params: { position: AIM },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual([...enterAt(AIMED), ...moveAt(AIMED), ...clickAt(AIMED)]);
  });

  it('hover sends the boundary events, then pointermove and mousemove, at the aimed point', async () => {
    const seen = record(canvas, HOVER_TYPES);

    const result = await executor.executeAction('scene', {
      action: 'hover',
      params: { position: AIM },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual([...enterAt(AIMED), ...moveAt(AIMED)]);
  });

  it("hover sends a hoverable ancestor its boundary events at the target's point, not at its own centre", async () => {
    const group = document.createElement('div');
    group.className = 'group';
    document.body.appendChild(group);
    group.appendChild(canvas);
    // The ancestor's own centre is (200, 150); the target's aimed point is (130, 90).
    stubRect(group, { left: 0, top: 0, width: 400, height: 300 });
    const atGroup = record(group, HOVER_TYPES);
    const atCanvas = record(canvas, HOVER_TYPES);

    const result = await executor.executeAction('scene', {
      action: 'hover',
      params: { position: AIM },
    });

    expect(result.success, String(result.error)).toBe(true);
    // The ancestor gets `enter` only: the target's bubbling `over` is not
    // addressed to it, so it sees one `over` per entry, from the target.
    expect(atGroup).toEqual(enterAt(AIMED).filter((e) => !e.type.endsWith('over')));
    expect(atCanvas).toEqual([...enterAt(AIMED), ...moveAt(AIMED)]);
  });

  it('a positioned rightClick delivers the secondary press, release and contextmenu at rect plus position with pointerId 1', async () => {
    const seen = record(canvas, AUX_TYPES);

    const result = await executor.executeAction('scene', {
      action: 'rightClick',
      params: { position: AIM },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(auxClickAt(AIMED, 2));
  });

  it('a positioned middleClick delivers the auxiliary press, release and auxclick at rect plus position with pointerId 1', async () => {
    const seen = record(canvas, AUX_TYPES);

    const result = await executor.executeAction('scene', {
      action: 'middleClick',
      params: { position: AIM },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(auxClickAt(AIMED, 1));
  });

  it('clickCount 3 delivers three clicks (detail 1, 2, 3), with the dblclick after the second', async () => {
    const seen = record(canvas, CLICK_TYPES);

    const result = await executor.executeAction('scene', {
      action: 'click',
      params: { position: AIM, clickCount: 3 },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual([
      ...clickAt(AIMED, 1),
      ...clickAt(AIMED, 2),
      dblclickAt(AIMED),
      ...clickAt(AIMED, 3),
    ]);
  });

  it('holdDuration holds the press: the release comes only after the hold, and each half runs in its own sdkDispatch scope', async () => {
    const HOLD_MS = 80;
    const timeline: Array<{ type: string; t: number; scoped: boolean }> = [];
    // Sampled by a timer that fires DURING the hold, between the two scopes.
    const betweenScopes: boolean[] = [];
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      canvas.addEventListener(type, () => {
        timeline.push({ type, t: performance.now(), scoped: isSdkDispatching() });
        if (type === 'pointerdown') {
          setTimeout(() => betweenScopes.push(isSdkDispatching()), HOLD_MS / 4);
        }
      });
    }

    const result = await executor.executeAction('scene', {
      action: 'click',
      params: { position: AIM, holdDuration: HOLD_MS },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(timeline.map((e) => e.type)).toEqual([
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
    ]);
    // A timer can fire a millisecond early against performance.now(); the
    // margin is far below the hold, so a sequence with no hold still fails.
    expect(timeline[2].t - timeline[1].t).toBeGreaterThanOrEqual(HOLD_MS - 5);
    expect(timeline.map((e) => e.scoped)).toEqual([true, true, true, true, true]);
    expect(betweenScopes).toEqual([false]);
  });
});

describe('DefaultActionExecutor — what a dispatched click must keep doing', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
  });

  afterEach(async () => {
    cleanup();
    await __resetForcedPseudoStateForTest();
    document.body.innerHTML = '';
  });

  it('an unpositioned click on a React button fires its onClick once', async () => {
    let clicks = 0;
    const { container } = render(
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            clicks += 1;
          },
        },
        'Go'
      )
    );
    const button = container.querySelector('button')!;
    registry.registerElement('go', button, { type: 'button', label: 'Go' });

    const result = await executor.executeAction('go', { action: 'click' });

    expect(result.success, String(result.error)).toBe(true);
    expect(clicks).toBe(1);
  });

  it("a click on a <span> inside an <a href> fires the anchor's click listener exactly once", async () => {
    document.body.innerHTML = '<a id="link" href="#target"><span id="label">Open</span></a>';
    const anchor = document.getElementById('link')!;
    const span = document.getElementById('label')!;
    let anchorClicks = 0;
    anchor.addEventListener('click', (e) => {
      anchorClicks += 1;
      e.preventDefault();
    });
    registry.registerElement('label', span, { type: 'link', label: 'Open' });

    const result = await executor.executeAction('label', { action: 'click' });

    expect(result.success, String(result.error)).toBe(true);
    expect(anchorClicks).toBe(1);
  });

  it('a click toggles a checkbox exactly once', async () => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    document.body.appendChild(box);
    let changes = 0;
    box.addEventListener('change', () => {
      changes += 1;
    });
    registry.registerElement('agree', box, { type: 'checkbox', label: 'Agree' });

    const result = await executor.executeAction('agree', { action: 'click' });

    expect(result.success, String(result.error)).toBe(true);
    expect(box.checked).toBe(true);
    expect(changes).toBe(1);
  });

  it('a click on a <details> toggles it through its <summary>', async () => {
    document.body.innerHTML = '<details id="more"><summary>More</summary>body</details>';
    const details = document.getElementById('more') as HTMLDetailsElement;
    registry.registerElement('more', details, { type: 'generic', label: 'More' });

    const result = await executor.executeAction('more', { action: 'click' });

    expect(result.success, String(result.error)).toBe(true);
    expect(details.open).toBe(true);
  });

  it('hoverClick on a <details> hovers and clicks at one point, measured from its <summary>', async () => {
    document.body.innerHTML = '<details id="more"><summary>More</summary>body</details>';
    const details = document.getElementById('more') as HTMLDetailsElement;
    const summary = details.querySelector('summary') as HTMLElement;
    // The two boxes have different origins, so a hover measured from the
    // <details> and a click measured from the <summary> land apart.
    stubRect(details, { left: 20, top: 40, width: 300, height: 200 });
    stubRect(summary, { left: 60, top: 90, width: 120, height: 24 });
    registry.registerElement('more', details, { type: 'generic', label: 'More' });
    // Every hover event and the press/click, recorded wherever they land; the
    // listeners are removed when the test ends.
    const types = ['pointerover', 'mouseover', 'pointermove', 'mousemove', 'pointerdown', 'click'];
    const points: Record<string, Point[]> = Object.fromEntries(types.map((t) => [t, []]));
    const listening = new AbortController();
    for (const type of types) {
      document.addEventListener(
        type,
        (e) => {
          const m = e as MouseEvent;
          points[type].push({ x: m.clientX, y: m.clientY });
        },
        { capture: true, signal: listening.signal }
      );
    }

    try {
      const result = await executor.executeAction('more', {
        action: 'hoverClick',
        params: { position: { x: 10, y: 6 }, settleTimeoutMs: 0 },
      });

      expect(result.success, String(result.error)).toBe(true);
      expect(details.open).toBe(true);
      expect(points.click).toEqual([{ x: 70, y: 96 }]);
      for (const type of types) {
        expect(points[type].length, type).toBeGreaterThan(0);
        for (const at of points[type]) expect(at, type).toEqual({ x: 70, y: 96 });
      }
    } finally {
      listening.abort();
    }
  });

  it('hoverClick on a <details> with no <summary> is refused, naming toggle, before any hover is forced', async () => {
    document.body.innerHTML = '<details id="bare">body</details>';
    const details = document.getElementById('bare') as HTMLDetailsElement;
    registry.registerElement('bare', details, { type: 'generic', label: 'Bare' });
    const seen = record(details, [...HOVER_TYPES, ...CLICK_TYPES]);
    // Every attribute write during the action, so a hover that was forced and
    // then released still shows.
    const mutations: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const r of records) if (r.attributeName) mutations.push(r.attributeName);
    });
    observer.observe(document.documentElement, { attributes: true, subtree: true });

    const result = await executor.executeAction('bare', {
      action: 'hoverClick',
      params: { settleTimeoutMs: 0 },
    });
    mutations.push(...observer.takeRecords().map((r) => r.attributeName ?? ''));
    observer.disconnect();

    expect(result.success).toBe(false);
    expect(String(result.error)).toMatch(/toggle/);
    expect(result.forcedHover).toBeUndefined();
    expect(getForcedPseudoState()).toBeNull();
    expect(mutations.filter((name) => name.startsWith('data-ui-bridge-pseudo-'))).toEqual([]);
    expect(details.open).toBe(false);
    expect(seen).toEqual([]);
  });

  it('a disabled control is refused before anything is dispatched', async () => {
    const button = document.createElement('button');
    button.disabled = true;
    button.textContent = 'Save';
    document.body.appendChild(button);
    stubRect(button, RECT);
    const seen = record(button, [...HOVER_TYPES, ...CLICK_TYPES]);
    registry.registerElement('save', button, { type: 'button', label: 'Save' });

    const result = await executor.executeAction('save', {
      action: 'click',
      params: { position: AIM },
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/disabled/i);
    expect(seen).toEqual([]);
  });
});
