/**
 * `params.modifiers` through the HTTP executor's door
 * (`DefaultActionExecutor.executeAction`, what `POST /control/element/:id/action`
 * calls): a ctrl- or shift-click arrives with the modifier flags on EVERY event.
 * The per-verb matrix is `pointer-input.modifiers.test.ts`.
 *
 * Plan 2026-12-07-ui-bridge-positioned-click-follow-ups, Phase 4.
 */

import { it, expect, afterEach } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from './action-executor';
import { __resetForcedPseudoStateForTest } from './forced-hover';

// jsdom has no DragEvent; the sequence only builds one when it exists.
if (typeof (globalThis as { DragEvent?: unknown }).DragEvent === 'undefined') {
  (globalThis as { DragEvent?: unknown }).DragEvent = class DragEvent extends MouseEvent {};
}

const TYPES = [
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
  'dragstart',
  'dragover',
  'drop',
  'dragend',
];

function flagsOf(e: Event): string {
  const m = e as MouseEvent;
  return `${m.ctrlKey ? 'c' : '-'}${m.shiftKey ? 's' : '-'}${m.altKey ? 'a' : '-'}${m.metaKey ? 'm' : '-'}`;
}

afterEach(async () => {
  await __resetForcedPseudoStateForTest();
  document.body.innerHTML = '';
});

async function run(
  action: string,
  params?: Record<string, unknown>
): Promise<{ types: string[]; flags: Set<string> }> {
  const registry = new UIBridgeRegistry();
  const executor = new DefaultActionExecutor(registry);
  const el = document.createElement('button');
  document.body.appendChild(el);
  registry.registerElement('b', el, { type: 'button', label: 'B' });
  const types: string[] = [];
  const flags = new Set<string>();
  for (const type of TYPES) {
    el.addEventListener(type, (e) => {
      types.push(type);
      flags.add(flagsOf(e));
    });
  }
  const result = await executor.executeAction('b', {
    action,
    params:
      action === 'drag' ? { targetPosition: { x: 40, y: 40 }, html5: false, ...params } : params,
  } as never);
  expect(result.success, String(result.error)).toBe(true);
  return { types, flags };
}

it('click with ctrl+shift carries exactly those flags on every event', async () => {
  const { types, flags } = await run('click', { modifiers: { ctrl: true, shift: true } });
  expect(types).toContain('click');
  expect([...flags]).toEqual(['cs--']);
});

it('doubleClick with ctrl+shift carries exactly those flags on every event', async () => {
  const { types, flags } = await run('doubleClick', { modifiers: { ctrl: true, shift: true } });
  expect(types).toContain('dblclick');
  expect([...flags]).toEqual(['cs--']);
});

it('rightClick with ctrl+shift carries exactly those flags on every event', async () => {
  const { types, flags } = await run('rightClick', { modifiers: { ctrl: true, shift: true } });
  expect(types).toContain('contextmenu');
  expect([...flags]).toEqual(['cs--']);
});

it('middleClick with ctrl+shift carries exactly those flags on every event', async () => {
  const { types, flags } = await run('middleClick', { modifiers: { ctrl: true, shift: true } });
  expect(types).toContain('auxclick');
  expect([...flags]).toEqual(['cs--']);
});

it('hover with ctrl+shift carries exactly those flags on every event', async () => {
  const { types, flags } = await run('hover', { modifiers: { ctrl: true, shift: true } });
  expect(types).toContain('mousemove');
  expect([...flags]).toEqual(['cs--']);
});

it('hoverClick with ctrl+shift carries exactly those flags on every event', async () => {
  const { types, flags } = await run('hoverClick', { modifiers: { ctrl: true, shift: true } });
  expect(types).toContain('click');
  expect([...flags]).toEqual(['cs--']);
});

it('drag with ctrl+shift carries exactly those flags on every event', async () => {
  const { types, flags } = await run('drag', { modifiers: { ctrl: true, shift: true } });
  expect(types).toContain('mouseup');
  expect([...flags]).toEqual(['cs--']);
});

it('with no modifiers every flag is false', async () => {
  const { types, flags } = await run('click');
  expect(types).toContain('click');
  expect([...flags]).toEqual(['----']);
});

it('a single meta modifier on a click', async () => {
  const { flags } = await run('click', { modifiers: { meta: true } });
  expect([...flags]).toEqual(['---m']);
});

it('drag with html5 carries the flags on dragstart, dragover, drop and dragend too', async () => {
  const { types, flags } = await run('drag', {
    html5: true,
    modifiers: { alt: true },
  });
  for (const t of ['dragstart', 'dragover', 'drop', 'dragend']) expect(types).toContain(t);
  expect([...flags]).toEqual(['--a-']);
});

it('only a modifier that is exactly true is held', async () => {
  const { types, flags } = await run('click', {
    modifiers: { ctrl: 1, shift: 'true', alt: false, meta: true },
  });
  expect(types).toContain('click');
  expect([...flags]).toEqual(['---m']);
});

it('only a modifier that is exactly true is held on drag, HTML5 events included', async () => {
  const { types, flags } = await run('drag', {
    html5: true,
    modifiers: { ctrl: 1, shift: '1', alt: false, meta: true },
  });
  for (const t of ['mousedown', 'dragstart', 'drop', 'dragend']) expect(types).toContain(t);
  expect([...flags]).toEqual(['---m']);
});

it('only a modifier that is exactly true is held on drag, alt and meta included', async () => {
  const { types, flags } = await run('drag', {
    html5: true,
    modifiers: { ctrl: true, shift: false, alt: 1, meta: '1' },
  });
  for (const t of ['mousedown', 'dragstart', 'drop', 'dragend']) expect(types).toContain(t);
  expect([...flags]).toEqual(['c---']);
});

it('the string true is not held on drag, on any flag', async () => {
  const { types, flags } = await run('drag', {
    html5: true,
    modifiers: { ctrl: 'true', shift: 'true', alt: 'true', meta: 'true' },
  });
  for (const t of ['mousedown', 'dragstart', 'drop', 'dragend']) expect(types).toContain(t);
  expect([...flags]).toEqual(['----']);
});
