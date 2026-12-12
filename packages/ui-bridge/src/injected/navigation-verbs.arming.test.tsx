/**
 * ARMING — plan 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case,
 * Phase 3: `getRoutes` and `navigateByAdapter`, which the relay already sends
 * to browser tabs, are answered by the page (D3, D4).
 *
 * Enters where exec mode's population enters: the injected bootstrap and the
 * `window.__uiBridgeInjected.execute` it installs. Before this phase both
 * rejected with `Unknown command action: …`.
 *
 * The adapter reaches the page through the slot
 * `window.__UI_BRIDGE__.navigationAdapter`, which `<UIBridgeProvider
 * navigation={…}>` sets while mounted and clears on unmount (last block).
 */

import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import {
  createNextjsAdapter,
  createReactRouterAdapter,
  type NavigationAdapter,
} from '../navigation/navigation-adapter';
import { CommandRelay } from '../server/command-relay';
import { createRelayHandlers } from '../server/relay-handlers';
import { createHandlers } from '../server/handlers';
import { DefaultActionExecutor } from '../control/action-executor';
import { UIBridgeProvider } from '../react/UIBridgeProvider';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';
import { bridgeRealm } from './__fixtures__/bridge-realm';
import { bootInjected, settleInjectedCase } from './injected-case-fence';

/** The page's `__UI_BRIDGE__` realm, created when absent (as the page's code does). */
function realm(): Record<string, unknown> {
  const existing = bridgeRealm();
  if (existing) return existing;
  const created: Record<string, unknown> = {};
  setBridgeGlobal(created);
  return created;
}

/**
 * The navigation slots on the page's `__UI_BRIDGE__`: a write is type-checked
 * against the slot's declared shape; a read comes back `unknown` (it is
 * whatever the page holds).
 */
const slots = {
  get navigationAdapter(): unknown {
    return bridgeRealm()?.navigationAdapter;
  },
  set navigationAdapter(value: NavigationAdapter) {
    realm().navigationAdapter = value;
  },
  get navigateHandler(): unknown {
    return bridgeRealm()?.navigateHandler;
  },
  set navigateHandler(value: (url: string) => void) {
    realm().navigateHandler = value;
  },
};

/** A fresh injected runtime over the current DOM. */
async function bootRuntime() {
  vi.resetModules();
  const { api } = await bootInjected(() => import('./bootstrap'));
  expect(api.ready).toBe(true);
  return api;
}

beforeEach(() => {
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  setBridgeGlobal(undefined);
  document.title = 'Fleet';
  window.history.pushState(null, '', '/fleet?tab=2#top');
});

afterEach(async () => {
  await settleInjectedCase();
  cleanup();
  delete window.__uiBridgeInjected;
  setBridgeGlobal(undefined);
  setGlobalRegistry(new UIBridgeRegistry());
  window.history.pushState(null, '', '/');
});

describe('injected execute("getRoutes")', () => {
  it('no adapter: the one current-page route, source window-location, complete false', async () => {
    const api = await bootRuntime();
    expect(await api.execute('getRoutes', {})).toEqual({
      routes: [{ name: 'Fleet', path: '/fleet' }],
      source: 'window-location',
      complete: false,
    });
  }, 30_000);

  it('a React Router adapter with routes: the flattened table, complete true', async () => {
    slots.navigationAdapter = createReactRouterAdapter({
      navigate: () => {},
      routes: [
        { path: '/', id: 'home' },
        { path: 'settings', id: 'settings', children: [{ path: 'profile', id: 'profile' }] },
      ],
    });
    const api = await bootRuntime();
    expect(await api.execute('getRoutes', {})).toEqual({
      routes: [
        { name: 'home', path: '/' },
        { name: 'settings', path: '/settings' },
        { name: 'profile', path: '/settings/profile' },
      ],
      source: 'adapter',
      complete: true,
    });
  }, 30_000);

  it('a React Router adapter with no routes: the current page, complete false', async () => {
    slots.navigationAdapter = createReactRouterAdapter({
      navigate: () => {},
      state: { location: { pathname: '/fleet' } },
    });
    const api = await bootRuntime();
    expect(await api.execute('getRoutes', {})).toEqual({
      routes: [{ name: 'Fleet', path: '/fleet' }],
      source: 'adapter',
      complete: false,
    });
  }, 30_000);

  it('a Next.js-shaped adapter: the current page, source adapter, complete false', async () => {
    slots.navigationAdapter = createNextjsAdapter({ push: () => {} });
    const api = await bootRuntime();
    expect(await api.execute('getRoutes', {})).toEqual({
      routes: [{ name: 'Fleet', path: '/fleet?tab=2' }],
      source: 'adapter',
      complete: false,
    });
  }, 30_000);

  it('a custom adapter declaring its table complete: complete true', async () => {
    slots.navigationAdapter = {
      getRoutes: () => [{ name: 'Only', path: '/only' }],
      navigate: async () => {},
      getCurrentRoute: () => ({ name: 'Only', path: '/only' }),
      isRouteTableComplete: () => true,
    };
    const api = await bootRuntime();
    expect(await api.execute('getRoutes', {})).toEqual({
      routes: [{ name: 'Only', path: '/only' }],
      source: 'adapter',
      complete: true,
    });
  }, 30_000);

  it('the in-process getRoutes answers the same builder (and the Next.js adapter is incomplete)', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, new DefaultActionExecutor(registry), {
      navigationAdapter: createNextjsAdapter({ push: () => {} }),
    });
    expect(await handlers.getRoutes()).toMatchObject({
      success: true,
      data: {
        routes: [{ name: 'Fleet', path: '/fleet?tab=2' }],
        source: 'adapter',
        complete: false,
      },
    });
    const bare = createHandlers(registry, new DefaultActionExecutor(registry));
    expect(await bare.getRoutes()).toMatchObject({
      success: true,
      data: {
        routes: [{ name: 'Fleet', path: '/fleet' }],
        source: 'window-location',
        complete: false,
      },
    });
  });
});

describe('injected execute("navigateByAdapter")', () => {
  it("{page:'settings'}, no adapter: exactly pageNavigate — the navigateHandler gets /settings", async () => {
    const navigateHandler = vi.fn((url: string) => window.history.pushState(null, '', url));
    slots.navigateHandler = navigateHandler;
    const api = await bootRuntime();
    const answer = await api.execute('navigateByAdapter', { page: 'settings' });
    expect(navigateHandler).toHaveBeenCalledTimes(1);
    expect(navigateHandler).toHaveBeenCalledWith('/settings');
    expect(answer).toEqual({ navigated: true, route: { name: 'Fleet', path: '/settings' } });
  }, 30_000);

  it("{page:'settings'}, an adapter: adapter.navigate('settings'), answered with its current route", async () => {
    const navigate = vi.fn(async (_target: string) => {});
    const navigateHandler = vi.fn();
    slots.navigateHandler = navigateHandler;
    slots.navigationAdapter = {
      getRoutes: () => [],
      navigate,
      getCurrentRoute: () => ({ name: 'Settings', path: '/app/settings' }),
    };
    const api = await bootRuntime();
    const answer = await api.execute('navigateByAdapter', { page: 'settings' });
    expect(navigate).toHaveBeenCalledWith('settings');
    expect(navigateHandler).not.toHaveBeenCalled();
    expect(answer).toEqual({ navigated: true, route: { name: 'Settings', path: '/app/settings' } });
  }, 30_000);

  it('a missing page is a returned INVALID_REQUEST', async () => {
    const api = await bootRuntime();
    expect(await api.execute('navigateByAdapter', {})).toMatchObject({
      success: false,
      error: 'navigateByAdapter: "page" must be a non-empty string',
      failureDetails: { errorCode: 'INVALID_REQUEST' },
    });
  }, 30_000);

  it("{page:'javascript:alert(1)'}: INVALID_URL_PROTOCOL on both sides, and nothing navigates", async () => {
    const message =
      'Dangerous URL protocol rejected: "javascript:". Only http, https, and relative paths are allowed.';
    const navigate = vi.fn(async () => {});
    const navigateHandler = vi.fn();
    slots.navigateHandler = navigateHandler;
    slots.navigationAdapter = {
      getRoutes: () => [],
      navigate,
      getCurrentRoute: () => ({ name: 'x', path: '/x' }),
    };

    // The page.
    const api = await bootRuntime();
    expect(await api.execute('navigateByAdapter', { page: 'javascript:alert(1)' })).toMatchObject({
      success: false,
      error: message,
      failureDetails: { errorCode: 'INVALID_URL_PROTOCOL', message },
    });

    // The relay: refused before it reaches any tab.
    const relay = new CommandRelay({
      globalPrefix: `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`,
      proactiveSnapshot: false,
    });
    const seen: string[] = [];
    relay.subscribeToCommands((cmd) => {
      seen.push(cmd.action);
    }, 'tab-a');
    try {
      expect(
        await createRelayHandlers(relay).navigateByAdapter({ page: 'javascript:alert(1)' })
      ).toMatchObject({ success: false, error: message, code: 'UB-VALIDATION-ERROR' });
    } finally {
      relay.destroy();
    }

    expect(seen).toEqual([]);
    expect(navigate).not.toHaveBeenCalled();
    expect(navigateHandler).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/fleet');
  }, 30_000);

  it('the browser pageNavigate refusal now carries its code under failureDetails', async () => {
    const api = await bootRuntime();
    expect(await api.execute('pageNavigate', { url: 'javascript:alert(1)' })).toMatchObject({
      success: false,
      failureDetails: { errorCode: 'INVALID_URL_PROTOCOL' },
    });
    expect(await api.execute('pageNavigate', { url: 'ftp://x' })).toMatchObject({
      success: false,
      error: 'Invalid URL protocol "ftp:". Only http, https, and relative paths are allowed.',
      failureDetails: { errorCode: 'INVALID_URL_PROTOCOL' },
    });
    expect(await api.execute('pageNavigate', { url: 'http://[' })).toMatchObject({
      success: false,
      failureDetails: { errorCode: 'INVALID_URL_FORMAT' },
    });
  }, 30_000);

  it('the in-process navigateByAdapter with no adapter goes through its own pageNavigate', async () => {
    const navigateHandler = vi.fn();
    slots.navigateHandler = navigateHandler;
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, new DefaultActionExecutor(registry));
    const pageNavigate = vi.spyOn(handlers, 'pageNavigate').mockResolvedValue({
      success: true,
      data: { success: true, url: '/settings', timestamp: 1 },
      timestamp: 1,
    });
    const result = await handlers.navigateByAdapter({ page: 'settings' });
    expect(pageNavigate).toHaveBeenCalledWith({ url: '/settings' });
    expect(result).toMatchObject({
      success: true,
      data: { navigated: true, route: { name: 'Fleet', path: '/fleet?tab=2#top' } },
    });
  });
});

describe('<UIBridgeProvider navigation={…}>', () => {
  it('sets the page slot on mount, swaps it on change, and clears it on unmount', () => {
    const first = createNextjsAdapter({ push: () => {} });
    const second = createNextjsAdapter({ push: () => {} });
    const view = render(
      <UIBridgeProvider navigation={first}>
        <span />
      </UIBridgeProvider>
    );
    expect(slots.navigationAdapter).toBe(first);
    view.rerender(
      <UIBridgeProvider navigation={second}>
        <span />
      </UIBridgeProvider>
    );
    expect(slots.navigationAdapter).toBe(second);
    view.unmount();
    expect(slots.navigationAdapter).toBeUndefined();
  });
});
