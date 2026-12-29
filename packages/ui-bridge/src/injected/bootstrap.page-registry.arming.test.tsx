/**
 * ARMING: `window.__uiBridgeInjected.settled` / `.elementCount` describe the
 * registry that `getControlSnapshot` reads, on a page with its own provider.
 *
 * The runtime seeds its own registry from the DOM and installs it as the
 * global one. When the page hydrates, its `UIBridgeProvider` replaces the
 * global registry with a new, empty one, and every command reads that. A
 * runtime that kept describing its own registry reported "settled, 23
 * elements" over a snapshot of 0 (qontinui-web Style Gate run 52218740333).
 *
 * Boots the real bootstrap. The page side writes the global registry through
 * this file's own copy of `core/registry` (`vi.resetModules()` gives the
 * bootstrap another), as a page's bundle of the SDK does.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';
import { UIBridgeProvider } from '../react/UIBridgeProvider';
import { bridgeRealm } from './__fixtures__/bridge-realm';
import { bootInjected, settleInjectedCase, type InjectedRuntime } from './injected-case-fence';
import type { InjectedRuntimeConfig } from './types';

const QUIET = 500;
const CAP = 10_000;

/** Warm the transform cache once, so each cold import below is quick. */
beforeAll(async () => {
  await import('../react/commandHandlers');
});

let root: Root | undefined;

beforeEach(() => {
  vi.resetModules();
  // Before the boot, so the runtime's own timers are the faked ones.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  delete window.__uiBridgeInjected;
  setBridgeGlobal(undefined);
  document.body.innerHTML =
    '<div id="app"><button id="a">A</button><button id="b">B</button></div><div id="provider"></div>';
});

afterEach(async () => {
  vi.useRealTimers();
  await settleInjectedCase();
  window.__uiBridgeInjected?.dispose();
  if (root) act(() => root?.unmount());
  root = undefined;
  (bridgeRealm()?.browserCapture as { uninstall?: () => void } | undefined)?.uninstall?.();
  setBridgeGlobal(undefined);
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  setGlobalRegistry(new UIBridgeRegistry());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function boot(config: InjectedRuntimeConfig = {}): Promise<InjectedRuntime> {
  window.__uiBridgeInjectedConfig = { settleQuietMs: QUIET, settleTimeoutMs: CAP, ...config };
  const { api } = await bootInjected(() => import('./bootstrap'));
  return api;
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function register(registry: UIBridgeRegistry, id: string): void {
  registry.registerElement(id, document.getElementById(id) as HTMLElement, { type: 'button' });
}

async function snapshotIds(api: InjectedRuntime): Promise<string[]> {
  const snapshot = (await api.execute('getControlSnapshot', { skipSettle: true })) as {
    elements: Array<{ id: string }>;
  };
  return snapshot.elements.map((e) => e.id);
}

describe('settle follows the registry commands read', () => {
  it('a provider that mounts after settling, and registers late, un-settles the runtime until its elements are quiet', async () => {
    const api = await boot();
    await wait(QUIET + 200);
    expect(api.settled).toBe(true);
    expect(api.elementCount).toBe(2);

    const injected = getGlobalRegistry();
    root = createRoot(document.getElementById('provider') as HTMLElement);
    act(() => root?.render(<UIBridgeProvider>{null}</UIBridgeProvider>));
    const page = getGlobalRegistry();
    expect(page).not.toBe(injected);

    // What a driver would snapshot now is empty, and the runtime says so.
    expect(await snapshotIds(api)).toEqual([]);
    expect(api.elementCount).toBe(0);
    expect(api.settled).toBe(false);
    // An empty registry does not go quiet into settled.
    await wait(QUIET * 4);
    expect(api.settled).toBe(false);

    register(page, 'a');
    await wait(QUIET - 100);
    register(page, 'b'); // a later registration restarts the quiet window
    await wait(QUIET - 100);
    expect(api.settled).toBe(false);
    await wait(100);
    expect(api.settled).toBe(true);
    expect(api.settledByTimeout).toBe(false);
    expect(api.elementCount).toBe(2);
    expect(api.registrySource).toBe('page');
    expect(await snapshotIds(api)).toEqual(['a', 'b']);
  });

  it('whenSettled waits for the page registry that replaced the injected one', async () => {
    const api = await boot();
    await wait(QUIET);
    const page = new UIBridgeRegistry();
    setGlobalRegistry(page);
    await wait(0);

    const settled = api.whenSettled();
    register(page, 'a');
    await wait(QUIET);
    await expect(settled).resolves.toMatchObject({
      settled: true,
      settledByTimeout: false,
      elementCount: 1,
      registrySource: 'page',
    });
  });

  it('whenSettled on a settled runtime keeps its source when the page takes over in the same task', async () => {
    const api = await boot();
    await wait(QUIET);
    const settled = api.whenSettled();
    setGlobalRegistry(new UIBridgeRegistry());
    await expect(settled).resolves.toMatchObject({
      settled: true,
      elementCount: 2,
      registrySource: 'injected',
    });
  });

  it('an own-DOM seed pass after the swap reports the page registry, not the injected one', async () => {
    const api = await boot();
    const page = new UIBridgeRegistry();
    setGlobalRegistry(page);
    document.getElementById('app')?.appendChild(document.createElement('button'));
    await wait(QUIET * 2);
    expect(api.elementCount).toBe(0);
    expect(api.settled).toBe(false);
  });

  it('a page registry that stays empty settles at the original cap, flagged', async () => {
    const api = await boot();
    await wait(4_000);
    expect(api.settled).toBe(true);
    setGlobalRegistry(new UIBridgeRegistry());
    await wait(CAP - 4_000 - 1);
    expect(api.settled).toBe(false);
    await wait(1);
    expect(api.settled).toBe(true);
    expect(api.settledByTimeout).toBe(true);
    expect(api.expectSatisfied).toBe(false);
  });

  it('expectSelector does not vouch for an empty page registry', async () => {
    const api = await boot({ expectSelector: '#a' });
    setGlobalRegistry(new UIBridgeRegistry());
    await wait(QUIET * 4);
    expect(api.settled).toBe(false);
    register(getGlobalRegistry(), 'a');
    await wait(QUIET);
    expect(api.settled).toBe(true);
  });

  it('re-asserting the same page registry does not un-settle', async () => {
    const api = await boot();
    const page = new UIBridgeRegistry();
    register(page, 'a');
    setGlobalRegistry(page);
    await wait(QUIET);
    expect(api.settled).toBe(true);
    setGlobalRegistry(page);
    expect(api.settled).toBe(true);
  });

  it('without a page provider the runtime settles on its own registry', async () => {
    const api = await boot();
    await wait(QUIET);
    expect(api).toMatchObject({ settled: true, elementCount: 2, registrySource: 'injected' });
  });

  it('dispose leaves the page registry installed and stops following it', async () => {
    const api = await boot();
    const page = new UIBridgeRegistry();
    const stops: Array<ReturnType<typeof vi.fn>> = [];
    const on = page.on.bind(page);
    vi.spyOn(page, 'on').mockImplementation((type, listener) => {
      const stop = vi.fn(on(type, listener));
      stops.push(stop);
      return stop;
    });
    setGlobalRegistry(page);
    const slot = () =>
      Object.getOwnPropertyDescriptor(globalThis, Symbol.for('@qontinui/ui-bridge/globalRegistry'));
    expect(slot()?.get).toBeDefined();
    api.dispose();
    // The slot is a plain property again, and no listener is left on the page.
    expect(slot()).toMatchObject({ value: page, writable: true });
    expect(stops).toHaveLength(2);
    for (const stop of stops) expect(stop).toHaveBeenCalledTimes(1);
    expect(getGlobalRegistry()).toBe(page);
    register(page, 'a');
    await wait(CAP);
    expect(api.settled).toBe(false);
    const next = new UIBridgeRegistry();
    setGlobalRegistry(next);
    expect(getGlobalRegistry()).toBe(next);
  });
});

describe('expectPageRegistry', () => {
  it('does not settle on the injected registry before a provider mounts', async () => {
    const api = await boot({ expectPageRegistry: true });
    // The injected registry is long quiet, and no provider has mounted yet.
    await wait(QUIET * 6);
    expect(api.settled).toBe(false);
    expect(api.registrySource).toBe('injected');

    const page = new UIBridgeRegistry();
    setGlobalRegistry(page);
    await wait(QUIET * 2);
    expect(api.settled).toBe(false);
    register(page, 'a');
    await wait(QUIET);
    expect(api.settled).toBe(true);
    expect(api.settledByTimeout).toBe(false);
    expect(api.registrySource).toBe('page');
  });

  it('on the cap, says that no page registry appeared', async () => {
    const api = await boot({ expectPageRegistry: true });
    const settled = api.whenSettled(CAP * 2);
    await wait(CAP);
    await expect(settled).resolves.toEqual({
      settled: true,
      settledByTimeout: true,
      expectSatisfied: false,
      elementCount: 2,
      registrySource: 'injected',
    });
  });
});
