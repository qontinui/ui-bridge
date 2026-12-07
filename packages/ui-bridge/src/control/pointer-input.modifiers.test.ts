/**
 * `params.modifiers` on every pointer verb: each single modifier and one
 * combination, for `click`, `doubleClick`, `rightClick`, `middleClick`, `hover`,
 * `hoverClick` and `drag`, asserted on EVERY event the verb dispatches, and with
 * no modifiers all four flags are false.
 *
 * Plan 2026-12-07-ui-bridge-positioned-click-follow-ups, Phase 4.
 */

import { describe, it, expect, afterEach } from 'vitest';
import type { KeyModifiers } from '../core/key-events';
import {
  dispatchHoverEnterChain,
  dispatchMiddleClick,
  dispatchRightClick,
  primaryClick,
} from './pointer-input';
import { performDragSequence } from './drag-sequence';

// jsdom has no `PointerEvent`: the module then sends MouseEvents of the same
// type, which carry the same four flags. Polyfill so the PointerEvent arm runs.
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

type Flags = { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean };

const MOUSE_TYPES = [
  'pointerdown',
  'mousedown',
  'pointerup',
  'mouseup',
  'click',
  'dblclick',
  'contextmenu',
  'auxclick',
  'pointerover',
  'mouseover',
  'pointerenter',
  'mouseenter',
  'pointermove',
  'mousemove',
];

function record(el: HTMLElement): Array<{ type: string; flags: Flags }> {
  const seen: Array<{ type: string; flags: Flags }> = [];
  for (const type of MOUSE_TYPES) {
    el.addEventListener(type, (e) => {
      const m = e as MouseEvent;
      seen.push({
        type,
        flags: { ctrl: m.ctrlKey, shift: m.shiftKey, alt: m.altKey, meta: m.metaKey },
      });
    });
  }
  return seen;
}

function expected(modifiers: KeyModifiers | undefined): Flags {
  return {
    ctrl: modifiers?.ctrl === true,
    shift: modifiers?.shift === true,
    alt: modifiers?.alt === true,
    meta: modifiers?.meta === true,
  };
}

const CASES: Array<[string, KeyModifiers | undefined]> = [
  ['none', undefined],
  ['empty', {}],
  ['ctrl', { ctrl: true }],
  ['shift', { shift: true }],
  ['alt', { alt: true }],
  ['meta', { meta: true }],
  ['ctrl+shift', { ctrl: true, shift: true }],
  ['a false flag is not held', { ctrl: false, shift: true }],
];

function el(): HTMLButtonElement {
  const b = document.createElement('button');
  document.body.appendChild(b);
  return b;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe.each(CASES)('modifiers: %s', (_name, modifiers) => {
  const flags = expected(modifiers);

  function assertAll(seen: Array<{ type: string; flags: Flags }>, types: string[]): void {
    expect(seen.map((s) => s.type)).toEqual(types);
    for (const s of seen) expect(s.flags, s.type).toEqual(flags);
  }

  it('click: every event of the sequence', async () => {
    const b = el();
    const seen = record(b);
    await primaryClick(b, { modifiers });
    assertAll(seen, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  });

  it('doubleClick: both clicks and the dblclick', async () => {
    const b = el();
    const seen = record(b);
    await primaryClick(b, { modifiers, clickCount: 2 });
    assertAll(seen, [
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
      'dblclick',
    ]);
  });

  it('rightClick: the press, the release and the contextmenu', () => {
    const b = el();
    const seen = record(b);
    dispatchRightClick(b, { modifiers });
    assertAll(seen, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'contextmenu']);
  });

  it('middleClick: the press, the release and the auxclick', () => {
    const b = el();
    const seen = record(b);
    dispatchMiddleClick(b, { modifiers });
    assertAll(seen, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'auxclick']);
  });

  it('hover: the enter chain and the move', () => {
    const b = el();
    const seen = record(b);
    dispatchHoverEnterChain(b, { modifiers });
    assertAll(seen, [
      'pointerover',
      'mouseover',
      'pointerenter',
      'mouseenter',
      'pointermove',
      'mousemove',
    ]);
  });

  it('hoverClick: the hover and then the click carry the same flags', async () => {
    const b = el();
    const seen = record(b);
    dispatchHoverEnterChain(b, { modifiers });
    await primaryClick(b, { modifiers });
    expect(seen.length).toBe(11);
    for (const s of seen) expect(s.flags, s.type).toEqual(flags);
  });

  it('drag: the down, every move and the up', async () => {
    const source = el();
    source.draggable = true;
    const seen = record(source);
    await performDragSequence(
      source,
      { targetPosition: { x: 40, y: 40 }, html5: false, modifiers },
      () => null
    );
    const types = new Set(seen.map((s) => s.type));
    expect(types.has('pointerdown') && types.has('pointermove') && types.has('mouseup')).toBe(true);
    for (const s of seen) expect(s.flags, s.type).toEqual(flags);
  });
});
