/**
 * F1 — Soft-navigate mode.
 *
 * Unit tests for the `pageNavigate` handler in `executeCommand`.
 *
 * Hard / handler contract:
 *   - An explicit `mode: "hard"` (or the legacy `hard: true`) assigns
 *     `window.location.href` and never calls a registered navigate-handler;
 *     it answers `{ hard: true, mode: "hard" }`.
 *   - An omitted `mode` with a registered navigate-handler is a client-side
 *     push through that handler, and answers
 *     `{ mode: "soft", hard: false, clientSideNavigation: true }`.
 *   - An omitted `mode` with no handler assigns `window.location.href`.
 *   - `hard` in the response is the reload witness: `true` only when
 *     `window.location.href` was assigned.
 *
 * New `mode: "soft"` contract:
 *   - Calls `history.pushState` so `location.pathname` flips to the new URL.
 *   - Dispatches a synthetic `popstate` event so React Router v6 picks up
 *     the change.
 *   - Dispatches `ui-bridge:navigate` so non-router listeners can observe.
 *   - Does NOT wipe `window.<custom-globals>` (the whole point of F1).
 *   - Returns `{ hard: false, mode: "soft" }` in the result.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { bridgeGlobal, setBridgeGlobal } from '../core/__fixtures__/bridge-global';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

describe('executeCommand · pageNavigate · F1 soft-mode', () => {
  const originalPathname = window.location.pathname;

  beforeEach(() => {
    // Reset history to a known path so each test sees `/` first.
    window.history.pushState(null, '', '/');
    // Clear any global nav handler between runs.
    const g = bridgeGlobal();
    if (typeof g === 'object' && g !== null) Reflect.deleteProperty(g, 'navigateHandler');
  });

  afterEach(() => {
    window.history.pushState(null, '', originalPathname);
    // Drop any sentinel globals we set.
    Reflect.deleteProperty(window, '__test_token');
  });

  it('omitted mode falls back to hard navigation (back-compat)', async () => {
    // jsdom does not support assigning `window.location.href` to a path, so
    // we stub the setter to observe the assignment rather than letting it
    // throw.
    const hrefSetter = vi.fn();
    const locationProxy = new Proxy(window.location, {
      set(target, prop, value) {
        if (prop === 'href') {
          hrefSetter(value);
          return true;
        }
        Reflect.set(target, prop, value);
        return true;
      },
    });
    const origDescriptor = Object.getOwnPropertyDescriptor(window, 'location');
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: locationProxy,
    });

    try {
      const result = (await executeCommand('pageNavigate', { url: '/fleet' }, emptyBridge)) as {
        success: boolean;
        hard?: boolean;
        mode?: string;
      };
      expect(result.success).toBe(true);
      // Legacy body (no `hard`, no `navigateHandler`) should fall through to
      // the location.href branch.
      expect(hrefSetter).toHaveBeenCalledWith('/fleet');
      expect(result.hard).toBe(true);
      expect(result.mode).toBe('hard');
    } finally {
      if (origDescriptor) {
        Object.defineProperty(window, 'location', origDescriptor);
      }
    }
  });

  it('mode: "soft" calls pushState and fires popstate + ui-bridge:navigate', async () => {
    const popHandler = vi.fn();
    const bridgeHandler = vi.fn();
    window.addEventListener('popstate', popHandler);
    window.addEventListener('ui-bridge:navigate', bridgeHandler as EventListener);

    try {
      const pushSpy = vi.spyOn(window.history, 'pushState');
      const result = (await executeCommand(
        'pageNavigate',
        { url: '/fleet', mode: 'soft' },
        emptyBridge
      )) as {
        success: boolean;
        hard?: boolean;
        mode?: string;
        url?: string;
        clientSideNavigation?: boolean;
      };

      expect(result.success).toBe(true);
      expect(result.hard).toBe(false);
      expect(result.mode).toBe('soft');
      expect(result.clientSideNavigation).toBe(true);
      expect(pushSpy).toHaveBeenCalledWith(null, '', '/fleet');
      expect(popHandler).toHaveBeenCalledTimes(1);
      expect(bridgeHandler).toHaveBeenCalledTimes(1);
      // The observed location.pathname must match what React Router would see.
      expect(window.location.pathname).toBe('/fleet');
    } finally {
      window.removeEventListener('popstate', popHandler);
      window.removeEventListener('ui-bridge:navigate', bridgeHandler as EventListener);
    }
  });

  it('mode: "soft" preserves window.<custom-globals> (no wipe)', async () => {
    Reflect.set(window, '__test_token', 'abc');
    expect(Reflect.get(window, '__test_token')).toBe('abc');

    const result = (await executeCommand(
      'pageNavigate',
      { url: '/fleet', mode: 'soft' },
      emptyBridge
    )) as { success: boolean };

    expect(result.success).toBe(true);
    // The whole point of F1: injected window state must survive soft navigate.
    expect(Reflect.get(window, '__test_token')).toBe('abc');
  });

  it('mode: "soft" with absolute same-origin URL still pushes the pathname', async () => {
    const result = (await executeCommand(
      'pageNavigate',
      { url: `${window.location.origin}/fleet?x=1#hash`, mode: 'soft' },
      emptyBridge
    )) as { success: boolean; url?: string };

    expect(result.success).toBe(true);
    expect(result.url).toBe('/fleet?x=1#hash');
    expect(window.location.pathname).toBe('/fleet');
    expect(window.location.search).toBe('?x=1');
    expect(window.location.hash).toBe('#hash');
  });

  it('invalid mode string is rejected', async () => {
    const result = (await executeCommand(
      'pageNavigate',
      { url: '/fleet', mode: 'spa' },
      emptyBridge
    )) as { success: boolean; error?: string };

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/invalid mode/i);
  });
});

describe('executeCommand · pageNavigate · registered navigate-handler', () => {
  let hrefSetter: ReturnType<typeof vi.fn<(value: unknown) => void>>;
  let origDescriptor: PropertyDescriptor | undefined;
  let originalBridge: unknown;

  beforeEach(() => {
    window.history.pushState(null, '', '/');
    originalBridge = bridgeGlobal();
    // jsdom cannot assign `window.location.href` to a path, so observe the
    // assignment through a proxy instead.
    hrefSetter = vi.fn<(value: unknown) => void>();
    const locationProxy = new Proxy(window.location, {
      set(target, prop, value) {
        if (prop === 'href') {
          hrefSetter(value);
          return true;
        }
        Reflect.set(target, prop, value);
        return true;
      },
    });
    origDescriptor = Object.getOwnPropertyDescriptor(window, 'location');
    Object.defineProperty(window, 'location', { configurable: true, value: locationProxy });
  });

  afterEach(() => {
    if (origDescriptor) Object.defineProperty(window, 'location', origDescriptor);
    setBridgeGlobal(originalBridge);
  });

  it('an explicit mode: "hard" assigns location and never calls the handler', async () => {
    const handler = vi.fn();
    setBridgeGlobal({ navigateHandler: handler });

    const result = await executeCommand(
      'pageNavigate',
      { url: '/fleet', mode: 'hard' },
      emptyBridge
    );

    expect(handler).not.toHaveBeenCalled();
    expect(hrefSetter).toHaveBeenCalledWith('/fleet');
    expect(result).toMatchObject({ success: true, hard: true, mode: 'hard' });
    expect(result).not.toHaveProperty('clientSideNavigation');
  });

  it('hard: true assigns location and never calls the handler', async () => {
    const handler = vi.fn();
    setBridgeGlobal({ navigateHandler: handler });

    const result = await executeCommand('pageNavigate', { url: '/fleet', hard: true }, emptyBridge);

    expect(handler).not.toHaveBeenCalled();
    expect(hrefSetter).toHaveBeenCalledWith('/fleet');
    expect(result).toMatchObject({ success: true, hard: true, mode: 'hard' });
  });

  it('mode: "hard" beside hard: false still skips the handler and reloads', async () => {
    const handler = vi.fn();
    setBridgeGlobal({ navigateHandler: handler });

    const result = await executeCommand(
      'pageNavigate',
      { url: '/fleet', mode: 'hard', hard: false },
      emptyBridge
    );

    expect(handler).not.toHaveBeenCalled();
    expect(hrefSetter).toHaveBeenCalledWith('/fleet');
    expect(result).toMatchObject({ success: true, hard: true, mode: 'hard' });
  });

  it('an omitted mode whose handler throws falls through to a reload', async () => {
    const handler = vi.fn(() => {
      throw new Error('router not ready');
    });
    setBridgeGlobal({ navigateHandler: handler });

    const result = await executeCommand('pageNavigate', { url: '/fleet' }, emptyBridge);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(hrefSetter).toHaveBeenCalledWith('/fleet');
    expect(result).toMatchObject({ success: true, hard: true, mode: 'hard' });
    expect(result).not.toHaveProperty('clientSideNavigation');
  });

  it('an omitted mode with a cross-origin target reloads, the handler never called', async () => {
    const handler = vi.fn();
    setBridgeGlobal({ navigateHandler: handler });

    const result = await executeCommand(
      'pageNavigate',
      { url: 'https://other.example/fleet' },
      emptyBridge
    );

    expect(handler).not.toHaveBeenCalled();
    expect(hrefSetter).toHaveBeenCalledWith('https://other.example/fleet');
    expect(result).toMatchObject({ success: true, hard: true, mode: 'hard' });
  });

  it('an omitted mode still pushes through the handler, never assigning location', async () => {
    const handler = vi.fn();
    setBridgeGlobal({ navigateHandler: handler });

    await executeCommand('pageNavigate', { url: '/fleet' }, emptyBridge);

    expect(handler.mock.calls).toEqual([['/fleet']]);
    expect(hrefSetter).not.toHaveBeenCalled();
  });

  it('the handler path names the path that ran: mode "soft", hard false', async () => {
    setBridgeGlobal({ navigateHandler: vi.fn() });

    const result = (await executeCommand('pageNavigate', { url: '/fleet' }, emptyBridge)) as {
      success: boolean;
      url?: string;
      hard?: boolean;
      mode?: string;
      clientSideNavigation?: boolean;
    };

    expect(result.success).toBe(true);
    expect(result.url).toBe('/fleet');
    expect(result.mode).toBe('soft');
    expect(result.hard).toBe(false);
    expect(result.clientSideNavigation).toBe(true);
  });
});
