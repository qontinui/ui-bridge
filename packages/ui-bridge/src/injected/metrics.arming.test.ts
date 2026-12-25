/**
 * ARMING: `getActionHistory` on an injected page lists the driver's actions
 * instead of refusing with `METRICS_UNAVAILABLE` — ui-bridge#831 follow-up
 * afac45f5. Entered through the runtime's own `execute`.
 *
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import { bootInjected, settleInjectedCase, type InjectedRuntime } from './injected-case-fence';
import type { InjectedRuntimeConfig } from './types';

/** jsdom has no layout: give a node a box so it reads as visible (and clickable). */
function withBox<T extends HTMLElement>(el: T): T {
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  el.getBoundingClientRect = () => new DOMRect(10, 20, 96, 32);
  return el;
}

function page(): void {
  const go = document.createElement('button');
  go.setAttribute('data-testid', 'go');
  go.textContent = 'Go';
  const name = document.createElement('input');
  name.setAttribute('data-testid', 'name');
  document.body.append(withBox(go), withBox(name));
}

async function boot(config?: InjectedRuntimeConfig): Promise<InjectedRuntime> {
  delete window.__uiBridgeInjected;
  window.__uiBridgeInjectedConfig = config;
  vi.resetModules();
  const { api } = await bootInjected(() => import('./bootstrap'));
  expect(api.ready).toBe(true);
  return api;
}

const realError = console.error;

afterEach(async () => {
  await settleInjectedCase();
  window.__uiBridgeInjected?.dispose();
  delete window.__uiBridgeInjectedConfig;
  setGlobalRegistry(new UIBridgeRegistry());
  document.body.innerHTML = '';
  console.error = realError;
});

const click = (api: InjectedRuntime, id = 'dom-go') =>
  api.execute('executeElementAction', { id, request: { action: 'click' } });

type Entry = { target: string; action: string; success: boolean };
const history = async (api: InjectedRuntime) => (await api.execute('getActionHistory')) as Entry[];

const REFUSED = {
  success: false,
  failureDetails: { errorCode: 'METRICS_UNAVAILABLE' },
};

describe('the injected runtime records the actions it runs', () => {
  it('lists a click in the history and counts it in the metrics', async () => {
    page();
    const api = await boot();
    await click(api);
    expect(await history(api)).toMatchObject([
      { type: 'element', target: 'dom-go', action: 'click', success: true },
    ]);
    expect(await history(api)).toHaveLength(1);
    expect(await api.execute('getMetrics')).toMatchObject({ totalActions: 1 });
  });

  it('keeps no typed value', async () => {
    page();
    const api = await boot();
    const secret = 'typed-secret-41c9';
    await api.execute('executeElementAction', {
      id: 'dom-name',
      request: { action: 'type', params: { text: secret } },
    });
    expect(document.querySelector('input')!.value).toBe(secret);
    expect(await history(api)).toMatchObject([{ target: 'dom-name', action: 'type' }]);
    expect(JSON.stringify(await history(api))).not.toContain(secret);
    expect(JSON.stringify(await api.execute('getMetrics'))).not.toContain(secret);
  });

  it('puts the action in a later error snapshot', async () => {
    console.error = () => undefined;
    page();
    const api = await boot();
    await click(api);
    console.error('after the click');
    expect(await api.execute('getErrorSnapshots')).toMatchObject({
      count: 1,
      snapshots: [{ recentActions: [{ target: 'dom-go', action: 'click', success: true }] }],
    });
  });

  it('refuses both reads with metrics: false, and says a snapshot cannot tell', async () => {
    console.error = () => undefined;
    page();
    const api = await boot({ metrics: false });
    await click(api);
    console.error('no collector');
    expect(await api.execute('getActionHistory')).toMatchObject(REFUSED);
    expect(await api.execute('getMetrics')).toMatchObject(REFUSED);
    expect(await api.execute('getErrorSnapshots')).toMatchObject({
      snapshots: [{ recentActions: null }],
    });
  });

  it('refuses both reads once another registry is the global one', async () => {
    page();
    const api = await boot();
    const own = getGlobalRegistry();
    await click(api);
    setGlobalRegistry(new UIBridgeRegistry());
    expect(await api.execute('getActionHistory')).toMatchObject(REFUSED);
    expect(await api.execute('getMetrics')).toMatchObject(REFUSED);
    setGlobalRegistry(own);
    expect(await history(api)).toHaveLength(1);
  });

  it('keeps the newest 1000 of 1001 actions', async () => {
    page();
    const api = await boot();
    getGlobalRegistry().registerElement('pane', withBox(document.createElement('div')), {
      type: 'custom',
      customActions: { nothing: { id: 'nothing', handler: () => undefined } },
    });
    await click(api);
    for (let i = 0; i < 1000; i++) {
      await api.execute('executeElementAction', { id: 'pane', request: { action: 'nothing' } });
    }
    const entries = await history(api);
    expect(entries).toHaveLength(1000);
    expect(entries.every((e) => e.target === 'pane')).toBe(true);
  });

  it('starts empty when injected again after dispose', async () => {
    page();
    const first = await boot();
    await click(first);
    expect(await history(first)).toHaveLength(1);
    await settleInjectedCase();
    first.dispose();

    const second = await boot();
    expect(await history(second)).toEqual([]);
  });
});
