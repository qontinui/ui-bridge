/**
 * The standalone server's `clickByText` / `clickBySelector` click as every
 * other door does: the shared positioned primary-click sequence of
 * `control/pointer-input.ts` (whose press focuses the target right after
 * `mousedown`, as a browser's does), never a native `el.click()`.
 *
 * Plan 2026-12-07-ui-bridge-633-follow-ups-pointer-capture-release-and-server-clicks,
 * Phase 4. Every test enters through the public handlers
 * (`createHandlers(...).clickByText` / `.clickBySelector`), and the same
 * requests are sent through the relay's twin cases (`executeCommand`), so the
 * two dispatchers are held to one sequence.
 *
 * jsdom has no layout, so `getBoundingClientRect` is stubbed to a NON-ZERO
 * rect, and no `PointerEvent`; the polyfill below defaults `pointerId` to 0,
 * so the id assertion can fail.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHandlers, type RegistryLike } from './handlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { isSdkDispatching } from '../core/sdk-dispatch';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

if (typeof globalThis.PointerEvent !== 'function') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? '';
      this.isPrimary = init.isPrimary ?? false;
    }
  }
  (globalThis as { PointerEvent?: unknown }).PointerEvent = PointerEventPolyfill;
}

function makeHandlers() {
  const reg = getGlobalRegistry();
  const registry: RegistryLike = {
    getAllElements: () => reg.getAllElements(),
    getElement: (id) => reg.getElement(id),
    getAllComponents: () => reg.getAllComponents(),
    getComponent: (id) => reg.getComponent(id),
    getComponentState: (id) => reg.getComponentState?.(id) ?? null,
    createSnapshot: () => reg.createSnapshot() as ReturnType<RegistryLike['createSnapshot']>,
  };
  return createHandlers(
    registry,
    makeActionExecutorLike({ executeAction: async () => ({ success: true }) })
  );
}

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** The target's border box: deliberately not at the origin. */
const RECT = { left: 100, top: 50, width: 200, height: 120 };
/** `position`, from the border box's top-left. */
const AIM = { x: 30, y: 40 };
/** rect + position. */
const AIMED = { x: 130, y: 90 };
/** The centre: an unpositioned click's point. */
const CENTRE = { x: 200, y: 110 };

const TYPES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'] as const;

interface Seen {
  type: string;
  x: number;
  y: number;
  pointerId?: number;
  scoped: boolean;
}

function expected(at: { x: number; y: number }): Seen[] {
  return TYPES.map((type) => ({
    type,
    x: at.x,
    y: at.y,
    ...(type.startsWith('pointer') ? { pointerId: 1 } : {}),
    scoped: true,
  }));
}

let target: HTMLButtonElement;
let other: HTMLInputElement;
let seen: Seen[];
let focusedAtPress: boolean[];
let focusedAtRelease: boolean[];

beforeEach(() => {
  resetGlobalRegistry();
  other = document.createElement('input');
  document.body.appendChild(other);
  other.focus();
  target = document.createElement('button');
  target.id = 'publish';
  target.textContent = 'Publish';
  document.body.appendChild(target);
  Object.defineProperty(target, 'offsetParent', {
    configurable: true,
    get: () => document.body,
  });
  const rect = new DOMRect(RECT.left, RECT.top, RECT.width, RECT.height);
  Object.defineProperty(target, 'getBoundingClientRect', {
    configurable: true,
    value: () => rect,
  });
  seen = [];
  focusedAtPress = [];
  focusedAtRelease = [];
  for (const type of TYPES) {
    target.addEventListener(type, (e) => {
      const m = e as MouseEvent & { pointerId?: number };
      seen.push({
        type,
        x: m.clientX,
        y: m.clientY,
        ...(type.startsWith('pointer') ? { pointerId: m.pointerId } : {}),
        scoped: isSdkDispatching(),
      });
    });
  }
  target.addEventListener('pointerdown', () => {
    focusedAtPress.push(document.activeElement === target);
  });
  target.addEventListener('pointerup', () => {
    focusedAtRelease.push(document.activeElement === target);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  target.remove();
  other.remove();
});

type Door = (body: Record<string, unknown>) => Promise<{ clicked?: boolean }>;

const DOORS: Record<string, { byText: Door; bySelector: Door }> = {
  'standalone server (createHandlers)': {
    byText: async (body) => (await makeHandlers().clickByText(body as { text: string })).data ?? {},
    bySelector: async (body) =>
      (await makeHandlers().clickBySelector(body as { selector: string })).data ?? {},
  },
  'relay (executeCommand)': {
    byText: async (body) =>
      (await executeCommand('clickByText', body, emptyBridge)) as { clicked?: boolean },
    bySelector: async (body) =>
      (await executeCommand('clickBySelector', body, emptyBridge)) as { clicked?: boolean },
  },
};

for (const [name, door] of Object.entries(DOORS)) {
  describe(`${name} clickByText / clickBySelector — the shared positioned primary click`, () => {
    const cases: Array<[string, () => Promise<{ clicked?: boolean }>, { x: number; y: number }]> = [
      [
        'clickByText at position',
        () => door.byText({ text: 'Publish', exact: true, position: AIM }),
        AIMED,
      ],
      ['clickByText at the centre', () => door.byText({ text: 'Publish', exact: true }), CENTRE],
      [
        'clickBySelector at position',
        () => door.bySelector({ selector: '#publish', position: AIM }),
        AIMED,
      ],
      ['clickBySelector at the centre', () => door.bySelector({ selector: '#publish' }), CENTRE],
    ];
    for (const [label, run, at] of cases) {
      it(`${label}: pointerdown/mousedown/pointerup/mouseup/click at the point, in the SDK scope, focused by the press, no native click()`, async () => {
        const nativeClick = vi.spyOn(HTMLElement.prototype, 'click');

        const result = await run();

        expect(result.clicked).toBe(true);
        expect(seen).toEqual(expected(at));
        expect(nativeClick).not.toHaveBeenCalled();
        expect(focusedAtPress).toEqual([false]);
        expect(focusedAtRelease).toEqual([true]);
        expect(document.activeElement).toBe(target);
      });
    }

    it('a prevented mousedown keeps focus where it was, and the five events still arrive at the point', async () => {
      target.addEventListener('mousedown', (e) => e.preventDefault());

      const result = await door.bySelector({ selector: '#publish', position: AIM });

      expect(result.clicked).toBe(true);
      expect(seen).toEqual(expected(AIMED));
      expect(document.activeElement).toBe(other);
    });
  });
}
