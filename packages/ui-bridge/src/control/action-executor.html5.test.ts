/**
 * `params.html5` on `drag` through the HTTP executor's door
 * (`DefaultActionExecutor.executeAction`, what
 * `POST /control/element/:id/action` calls on a server with no relay; a
 * relay-backed server answers that route through the React relay). The relay
 * reads the same param (`react/commandHandlers.ts`), and
 * `react/commandHandlers.drag.test.ts` tests it there. The two differ only
 * when it is unset or `null`: the executor leaves the HTML5 drag events out,
 * and the relay adds them
 * (`docs-site/docs/api/control-endpoints.md`, `drag`'s `html5`).
 */

import { it, expect, afterEach } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from './action-executor';

// jsdom has no DragEvent; the sequence builds the HTML5 events only where one exists.
if (typeof (globalThis as { DragEvent?: unknown }).DragEvent === 'undefined') {
  (globalThis as { DragEvent?: unknown }).DragEvent = class DragEvent extends MouseEvent {};
}

const HTML5 = ['dragstart', 'dragover', 'drop', 'dragend'];

// Every document listener a test adds is bound to this, so none leaks into the next test.
let listeners = new AbortController();

afterEach(() => {
  listeners.abort();
  listeners = new AbortController();
  document.body.innerHTML = '';
});

/**
 * Drags one step with `params` merged in. Returns the `mousedown` that shows the
 * drag ran, followed by the HTML5 drag events it dispatched, in order.
 */
async function eventsOf(params: Record<string, unknown>): Promise<string[]> {
  const registry = new UIBridgeRegistry();
  const executor = new DefaultActionExecutor(registry);
  const el = document.createElement('div');
  document.body.appendChild(el);
  registry.registerElement('src', el, { type: 'generic' });
  const seen: string[] = [];
  for (const type of ['mousedown', ...HTML5]) {
    document.addEventListener(type, () => seen.push(type), { signal: listeners.signal });
  }
  const result = await executor.executeAction('src', {
    action: 'drag',
    params: {
      targetPosition: { x: 40, y: 40 },
      steps: 1,
      holdDelay: 0,
      releaseDelay: 0,
      ...params,
    },
  } as never);
  expect(result.success, String(result.error)).toBe(true);
  return seen;
}

it.each([
  ['unset', {}],
  ['null', { html5: null }],
  ['false', { html5: false }],
  ['0', { html5: 0 }],
])('drag with html5 %s dispatches no HTML5 drag event', async (_label, params) => {
  expect(await eventsOf(params)).toEqual(['mousedown']);
});

it.each([
  ['true', { html5: true }],
  ['1', { html5: 1 }],
])(
  'drag with html5 %s dispatches dragstart, dragover, drop and dragend',
  async (_label, params) => {
    expect(await eventsOf(params)).toEqual(['mousedown', ...HTML5]);
  }
);
