/**
 * A click lands where it was aimed — the relay's door.
 *
 * Plan 2026-12-06-ui-bridge-positioned-click-never-reaches-a-canvas-handler,
 * Phase 1. Every test enters through `executeCommand` — `executeElementAction`,
 * the case qontinui-web and the runner's WS route reach, plus the relay's
 * `clickByText`, `clickBySelector` and NL (`aiExecute`) clicks — and never
 * through the shared sequence in `control/pointer-input.ts` directly. This
 * case is a separate DOM implementation from `DefaultActionExecutor` (it never
 * calls it), so the executor's tests prove nothing about it.
 *
 * The defect: the relay ignored `params.position` and always clicked the
 * element's centre, with `buttons: 1` on pointerup, mouseup and click (no
 * button is held after a release). Its doubleClick sent one positionless
 * `dblclick` and no clicks; its hoverClick clicked a `<details>` itself, which
 * toggles nothing; its hover sent no move, which R3F needs. And its click on a
 * `<details>` with no `<summary>` was refused but released a held hover,
 * although it touched nothing.
 *
 * jsdom has no layout, so `getBoundingClientRect` is stubbed to a NON-ZERO
 * rect, and no `PointerEvent`; the polyfill below (the one
 * `drag-sequence.test.ts` uses) defaults `pointerId` to 0, so the id assertion
 * can fail. Pointer capture is proven in real Chromium (Phase 2).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, cleanup } from '@testing-library/react';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { getGlobalRegistry } from '../core/registry';
import { isSdkDispatching } from '../core/sdk-dispatch';
import { __resetForcedPseudoStateForTest, getForcedPseudoState } from '../control/forced-hover';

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

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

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

/** The target's border box: deliberately not at the origin. */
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

/**
 * jsdom reports `offsetParent === null` for every element (no layout); the
 * relay's other gates read it, so stub it the way its other suites do.
 */
function visible<T extends HTMLElement>(el: T): T {
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  return el;
}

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

function pressAt(at: Point, detail: number): Seen[] {
  return [
    { type: 'pointerdown', x: at.x, y: at.y, button: 0, buttons: 1, detail: 0, pointerId: 1 },
    { type: 'mousedown', x: at.x, y: at.y, button: 0, buttons: 1, detail },
  ];
}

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

function moveAt(at: Point): Seen[] {
  return [
    { type: 'pointermove', x: at.x, y: at.y, button: -1, buttons: 0, detail: 0, pointerId: 1 },
    { type: 'mousemove', x: at.x, y: at.y, button: 0, buttons: 0, detail: 0 },
  ];
}

interface RelayResult {
  success?: boolean;
  error?: string;
  forcedHover?: { applied?: unknown; released?: unknown };
}

async function relay(
  id: string,
  action: string,
  params?: Record<string, unknown>
): Promise<RelayResult> {
  return (await executeCommand(
    'executeElementAction',
    { id, request: { action, ...(params ? { params } : {}) } },
    emptyBridge
  )) as RelayResult;
}

afterEach(async () => {
  await __resetForcedPseudoStateForTest();
  cleanup();
  getGlobalRegistry().clear();
  document.body.innerHTML = '';
});

describe('relay executeElementAction — a click lands where it was aimed', () => {
  let canvas: HTMLCanvasElement;

  beforeEach(() => {
    canvas = visible(document.createElement('canvas'));
    document.body.appendChild(canvas);
    stubRect(canvas, RECT);
    getGlobalRegistry().registerElement('scene', canvas, { type: 'canvas', label: 'Scene' });
  });

  it('a positioned click delivers every event at rect plus position, with pointerId 1 and buttons 0 after the press', async () => {
    const seen = record(canvas, CLICK_TYPES);

    const result = await relay('scene', 'click', { position: AIM });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(clickAt(AIMED));
  });

  it('an unpositioned click delivers every event at the centre', async () => {
    const seen = record(canvas, CLICK_TYPES);

    const result = await relay('scene', 'click');

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(clickAt(CENTRE));
  });

  it('doubleClick delivers two clicks (detail 1, then 2), then dblclick, at the aimed point', async () => {
    const seen = record(canvas, CLICK_TYPES);

    const result = await relay('scene', 'doubleClick', { position: AIM });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual([...clickAt(AIMED, 1), ...clickAt(AIMED, 2), dblclickAt(AIMED)]);
  });

  it('hoverClick ends its hover with pointermove then mousemove, then clicks, all at the aimed point', async () => {
    const seen = record(canvas, [...HOVER_TYPES, ...CLICK_TYPES]);

    const result = await relay('scene', 'hoverClick', { position: AIM });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual([...enterAt(AIMED), ...moveAt(AIMED), ...clickAt(AIMED)]);
  });

  it('hover sends the boundary events, then pointermove and mousemove, at the aimed point', async () => {
    const seen = record(canvas, HOVER_TYPES);

    const result = await relay('scene', 'hover', { position: AIM });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual([...enterAt(AIMED), ...moveAt(AIMED)]);
  });

  it("hover sends a hoverable ancestor its boundary events at the target's point, not at its own centre", async () => {
    const group = visible(document.createElement('div'));
    group.className = 'group';
    document.body.appendChild(group);
    group.appendChild(canvas);
    // The ancestor's own centre is (200, 150); the target's aimed point is (130, 90).
    stubRect(group, { left: 0, top: 0, width: 400, height: 300 });
    const atGroup = record(group, HOVER_TYPES);
    const atCanvas = record(canvas, HOVER_TYPES);

    const result = await relay('scene', 'hover', { position: AIM });

    expect(result.success, String(result.error)).toBe(true);
    // The ancestor gets `enter` only: the target's bubbling `over` is not
    // addressed to it, so it sees one `over` per entry, from the target.
    expect(atGroup).toEqual(enterAt(AIMED).filter((e) => !e.type.endsWith('over')));
    expect(atCanvas).toEqual([...enterAt(AIMED), ...moveAt(AIMED)]);
  });

  it('a positioned rightClick delivers the secondary press, release and contextmenu at rect plus position with pointerId 1', async () => {
    const seen = record(canvas, AUX_TYPES);

    const result = await relay('scene', 'rightClick', { position: AIM });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(auxClickAt(AIMED, 2));
  });

  it('a positioned middleClick delivers the auxiliary press, release and auxclick at rect plus position with pointerId 1', async () => {
    const seen = record(canvas, AUX_TYPES);

    const result = await relay('scene', 'middleClick', { position: AIM });

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(auxClickAt(AIMED, 1));
  });

  it('clickCount 3 delivers three clicks (detail 1, 2, 3), with the dblclick after the second', async () => {
    const seen = record(canvas, CLICK_TYPES);

    const result = await relay('scene', 'click', { position: AIM, clickCount: 3 });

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

    const result = await relay('scene', 'click', { position: AIM, holdDuration: HOLD_MS });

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

  /** What each verb dispatches at the target, aimed at `AIMED`. */
  const MODIFIER_SEQUENCES: Record<string, Seen[]> = {
    click: clickAt(AIMED),
    doubleClick: [...clickAt(AIMED, 1), ...clickAt(AIMED, 2), dblclickAt(AIMED)],
    rightClick: auxClickAt(AIMED, 2),
    middleClick: auxClickAt(AIMED, 1),
    hover: [...enterAt(AIMED), ...moveAt(AIMED)],
    hoverClick: [...enterAt(AIMED), ...moveAt(AIMED), ...clickAt(AIMED)],
  };

  for (const [verb, sequence] of Object.entries(MODIFIER_SEQUENCES)) {
    it(`a ${verb} with params.modifiers (shift) carries shiftKey on every dispatched event`, async () => {
      const types = [...new Set([...HOVER_TYPES, ...CLICK_TYPES, ...AUX_TYPES])];
      const seen: Array<{
        type: string;
        shift: boolean;
        ctrl: boolean;
        alt: boolean;
        meta: boolean;
      }> = [];
      for (const type of types) {
        canvas.addEventListener(type, (e) => {
          if (e.target !== canvas) return;
          const m = e as MouseEvent;
          seen.push({ type, shift: m.shiftKey, ctrl: m.ctrlKey, alt: m.altKey, meta: m.metaKey });
        });
      }

      const result = await relay('scene', verb, { position: AIM, modifiers: { shift: true } });

      expect(result.success, String(result.error)).toBe(true);
      expect(seen).toEqual(
        sequence.map((e) => ({ type: e.type, shift: true, ctrl: false, alt: false, meta: false }))
      );
    });
  }
});

describe('relay executeElementAction — hoverClick takes the click arm, as the executor does', () => {
  it('hoverClick on a <details> toggles it through its <summary>', async () => {
    document.body.innerHTML = '<details id="more"><summary>More</summary>body</details>';
    const details = visible(document.getElementById('more') as HTMLDetailsElement);
    getGlobalRegistry().registerElement('more', details, { type: 'generic', label: 'More' });

    const result = await relay('more', 'hoverClick');

    expect(result.success, String(result.error)).toBe(true);
    expect(details.open).toBe(true);
  });

  it('hoverClick on a <details> hovers and clicks at one point, measured from its <summary>', async () => {
    document.body.innerHTML = '<details id="more"><summary>More</summary>body</details>';
    const details = visible(document.getElementById('more') as HTMLDetailsElement);
    const summary = visible(details.querySelector('summary') as HTMLElement);
    // Different origins: a hover measured from the <details> and a click
    // measured from the <summary> would land apart.
    stubRect(details, { left: 20, top: 40, width: 300, height: 200 });
    stubRect(summary, { left: 60, top: 90, width: 120, height: 24 });
    getGlobalRegistry().registerElement('more', details, { type: 'generic', label: 'More' });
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
      const result = await relay('more', 'hoverClick', {
        position: { x: 10, y: 6 },
        settleTimeoutMs: 0,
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
    const details = visible(document.getElementById('bare') as HTMLDetailsElement);
    getGlobalRegistry().registerElement('bare', details, { type: 'generic', label: 'Bare' });
    const seen = record(details, [...HOVER_TYPES, ...CLICK_TYPES]);
    // Every attribute write during the action, so a hover that was forced and
    // then released still shows.
    const mutations: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const r of records) if (r.attributeName) mutations.push(r.attributeName);
    });
    observer.observe(document.documentElement, { attributes: true, subtree: true });

    const result = await relay('bare', 'hoverClick');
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

  for (const action of ['click', 'doubleClick'] as const) {
    it(`a ${action} the click arm refuses touched nothing, so it keeps a held hover, as the executor's does`, async () => {
      const card = visible(document.createElement('div'));
      card.textContent = 'Card';
      document.body.appendChild(card);
      getGlobalRegistry().registerElement('card', card, { type: 'generic', label: 'Card' });
      document.body.insertAdjacentHTML('beforeend', '<details id="bare">body</details>');
      const details = visible(document.getElementById('bare') as HTMLDetailsElement);
      getGlobalRegistry().registerElement('bare', details, { type: 'generic', label: 'Bare' });

      const hovered = await relay('card', 'hover');
      expect(hovered.success, String(hovered.error)).toBe(true);
      expect(getForcedPseudoState()).not.toBeNull();

      const refused = await relay('bare', action);

      expect(refused.success).toBe(false);
      expect(String(refused.error)).toMatch(/toggle/);
      expect(getForcedPseudoState()).not.toBeNull();
    });
  }
});

describe('relay clickByText / clickBySelector / NL click — the same sequence, at the centre', () => {
  let target: HTMLButtonElement;

  beforeEach(() => {
    target = visible(document.createElement('button'));
    target.id = 'publish';
    target.textContent = 'Publish';
    document.body.appendChild(target);
    stubRect(target, RECT);
  });

  it('clickBySelector clicks at the centre, with pointerId 1 and buttons 0 after the press', async () => {
    const seen = record(target, CLICK_TYPES);

    const result = (await executeCommand(
      'clickBySelector',
      { selector: '#publish' },
      emptyBridge
    )) as { clicked?: boolean };

    expect(result.clicked).toBe(true);
    expect(seen).toEqual(clickAt(CENTRE));
  });

  it('clickByText clicks at the centre, with pointerId 1 and buttons 0 after the press', async () => {
    const seen = record(target, CLICK_TYPES);

    const result = (await executeCommand(
      'clickByText',
      { text: 'Publish', exact: true },
      emptyBridge
    )) as { clicked?: boolean };

    expect(result.clicked).toBe(true);
    expect(seen).toEqual(clickAt(CENTRE));
  });

  it('an NL click (aiExecute) clicks at the centre, with pointerId 1 and buttons 0 after the press', async () => {
    getGlobalRegistry().registerElement('publish-button', target, {
      type: 'button',
      label: 'Publish',
      actions: ['click'],
    });
    const seen = record(target, CLICK_TYPES);

    const result = (await executeCommand(
      'aiExecute',
      { instruction: 'click Publish' },
      emptyBridge
    )) as { success?: boolean; error?: string };

    expect(result.success, String(result.error)).toBe(true);
    expect(seen).toEqual(clickAt(CENTRE));
  });
});

describe('relay executeElementAction — what a dispatched click must keep doing', () => {
  it('focuses the target after an un-prevented mousedown, as a real press would', async () => {
    const button = visible(document.createElement('button'));
    button.textContent = 'Go';
    document.body.appendChild(button);
    getGlobalRegistry().registerElement('go', button, { type: 'button', label: 'Go' });
    const focusedAtPress: boolean[] = [];
    // Focus follows `mousedown`: not yet at `pointerdown`, there by `mouseup`.
    const focusedAtPointerdown: boolean[] = [];
    button.addEventListener('pointerdown', () => {
      focusedAtPointerdown.push(document.activeElement === button);
    });
    button.addEventListener('mouseup', () => {
      focusedAtPress.push(document.activeElement === button);
    });

    const result = await relay('go', 'click');

    expect(result.success, String(result.error)).toBe(true);
    expect(focusedAtPointerdown).toEqual([false]);
    expect(focusedAtPress).toEqual([true]);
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
    const button = visible(container.querySelector('button')!);
    getGlobalRegistry().registerElement('go', button, { type: 'button', label: 'Go' });

    const result = await relay('go', 'click');

    expect(result.success, String(result.error)).toBe(true);
    expect(clicks).toBe(1);
  });

  it("a click on a <span> inside an <a href> fires the anchor's click listener exactly once", async () => {
    document.body.innerHTML = '<a id="link" href="#target"><span id="label">Open</span></a>';
    const anchor = document.getElementById('link')!;
    const span = visible(document.getElementById('label')!);
    let anchorClicks = 0;
    anchor.addEventListener('click', (e) => {
      anchorClicks += 1;
      e.preventDefault();
    });
    getGlobalRegistry().registerElement('label', span, { type: 'link', label: 'Open' });

    const result = await relay('label', 'click');

    expect(result.success, String(result.error)).toBe(true);
    expect(anchorClicks).toBe(1);
  });

  it('a click toggles a checkbox exactly once', async () => {
    const box = visible(document.createElement('input'));
    box.type = 'checkbox';
    document.body.appendChild(box);
    let changes = 0;
    box.addEventListener('change', () => {
      changes += 1;
    });
    getGlobalRegistry().registerElement('agree', box, { type: 'checkbox', label: 'Agree' });

    const result = await relay('agree', 'click');

    expect(result.success, String(result.error)).toBe(true);
    expect(box.checked).toBe(true);
    expect(changes).toBe(1);
  });

  it('a click on a <details> toggles it through its <summary>', async () => {
    document.body.innerHTML = '<details id="more"><summary>More</summary>body</details>';
    const details = visible(document.getElementById('more') as HTMLDetailsElement);
    getGlobalRegistry().registerElement('more', details, { type: 'generic', label: 'More' });

    const result = await relay('more', 'click');

    expect(result.success, String(result.error)).toBe(true);
    expect(details.open).toBe(true);
  });

  it('a disabled control is refused before anything is dispatched', async () => {
    const button = visible(document.createElement('button'));
    button.disabled = true;
    button.textContent = 'Save';
    document.body.appendChild(button);
    stubRect(button, RECT);
    const seen = record(button, [...HOVER_TYPES, ...CLICK_TYPES]);
    getGlobalRegistry().registerElement('save', button, { type: 'button', label: 'Save' });

    const result = await relay('save', 'click', { position: AIM });

    expect(result.success).toBe(false);
    expect(seen).toEqual([]);
  });
});
