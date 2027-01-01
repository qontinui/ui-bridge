/**
 * The injected runtime installs the console capture — plan
 * 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 8 (D3 h1).
 *
 * The React provider installs a `BrowserEventCapture` and publishes it as
 * `window.__UI_BRIDGE__.browserCapture`; nothing under `src/injected/` did, so
 * an injected or exec-mode run on a page without the provider had no console
 * instrument at all. Enters where the injected population enters: the
 * bootstrap IIFE and the `window.__uiBridgeInjected.execute` it installs.
 *
 * The capture it installs must not record the SDK's own traffic (review fix
 * m4): the relay client's result POSTs and heartbeats go to the injected
 * `uiBridgeBase` (often `127.0.0.1:9876`, which the capture's default ignore
 * list does not name), and its diagnostics are `[UIBridge]`-prefixed
 * `console.error` calls.
 *
 * `vi.resetModules()` gives each test a fresh bootstrap (it is an IIFE that
 * runs on import), so the capture class is imported dynamically AFTER the reset
 * — the same module instance the bootstrap then uses.
 */

import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import type { BrowserEventCapture } from '../debug/browser-capture';
import type { AnyCapturedEvent, BrowserCaptureConfig } from '../debug/browser-capture-types';
import { bridgeGlobal, setBridgeGlobal } from '../core/__fixtures__/bridge-global';
import { stopTrackers } from '../react/UIBridgeProviderInit';
import { bootInjected, settleInjectedCase } from './injected-case-fence';

/** A `__UI_BRIDGE__` slot as the page holds it (unknown until narrowed). */
function realmField(name: 'browserCapture' | 'consoleCapture'): unknown {
  const root = bridgeGlobal();
  return typeof root === 'object' && root !== null ? Reflect.get(root, name) : undefined;
}

/**
 * The realm's published capture, narrowed by `instanceof` against the module
 * instance the bootstrap loaded (the dynamic import after `vi.resetModules()`
 * resolves to the same one), or `undefined` when none is published.
 */
async function realmCapture(): Promise<BrowserEventCapture | undefined> {
  const { BrowserEventCapture } = await import('../debug/browser-capture');
  const value = realmField('browserCapture');
  return value instanceof BrowserEventCapture ? value : undefined;
}

/** The message text of a captured event, when it carries one. */
function messageOf(e: AnyCapturedEvent): string {
  return String(e.type === 'console' ? e.message : undefined);
}

const realError = console.error;
const realWarn = console.warn;

/**
 * Each test re-imports the bootstrap cold (after `vi.resetModules()`), which
 * loads the whole dispatcher graph. A warm-up import keeps the transform cache
 * hot before the first test; the budget is the package's 30 s default, and the
 * file runs in the `injected-cold-boot` project (vitest.config.ts) so it is not
 * competing with the bulk suite for a worker.
 */
beforeAll(async () => {
  await import('../react/commandHandlers');
});
const realFetch = window.fetch;
const RELAY_BASE = 'http://127.0.0.1:9876/ui-bridge';

beforeEach(() => {
  vi.resetModules();
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  setBridgeGlobal(undefined);
  Reflect.deleteProperty(globalThis, '__UI_BRIDGE_RELAY_TRAFFIC__');
  console.error = () => undefined;
  console.warn = () => undefined;
});

afterEach(async () => {
  await settleInjectedCase();
  (await realmCapture())?.uninstall();
  setBridgeGlobal(undefined);
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  Reflect.deleteProperty(globalThis, '__UI_BRIDGE_RELAY_TRAFFIC__');
  setGlobalRegistry(new UIBridgeRegistry());
  console.error = realError;
  console.warn = realWarn;
  window.fetch = realFetch;
  vi.doUnmock('../relay/relay-client');
  vi.restoreAllMocks();
});

it('on a page with no provider, a console.error emitted after bootstrap is returned by getConsoleErrors', async () => {
  const { api } = await bootInjected(() => import('./bootstrap'));
  expect(api).toBeDefined();

  console.error('emitted after injection');

  const r = (await api.execute('getConsoleErrors', {})) as {
    success?: boolean;
    errors?: Array<{ message?: string }>;
  };
  expect(r.success).not.toBe(false);
  expect(r.errors?.some((e) => String(e.message).includes('emitted after injection'))).toBe(true);
});

it("a provider's pre-existing capture is kept — the same object, and no second capture is installed", async () => {
  const { BrowserEventCapture } = await import('../debug/browser-capture');
  const providerCapture = new BrowserEventCapture();
  providerCapture.install();
  setBridgeGlobal({
    browserCapture: providerCapture,
    consoleCapture: providerCapture,
  });
  const install = vi.spyOn(BrowserEventCapture.prototype, 'install');

  const { api } = await bootInjected(() => import('./bootstrap'));
  expect(api).toBeDefined();

  expect(realmField('browserCapture')).toBe(providerCapture);
  expect(realmField('consoleCapture')).toBe(providerCapture);
  expect(install).not.toHaveBeenCalled();
});

it("the injected capture drops the SDK's own [UIBridge] / [ui-bridge] console diagnostics, and keeps the page's", async () => {
  const { api } = await bootInjected(() => import('./bootstrap'));
  const cap = (await realmCapture())!;

  console.warn('[ui-bridge] page enricher threw:', new Error('enricher'));
  console.warn('a page warning');
  const consoleMessages = cap.getByType('console').map(messageOf);
  expect(consoleMessages.some((m) => m.includes('a page warning'))).toBe(true);
  expect(consoleMessages.some((m) => m.includes('[ui-bridge]'))).toBe(false);

  console.error(
    '[UIBridge] Command result for command c1 was not delivered: 503 after 3 attempt(s)'
  );
  console.error('a page error');

  const r = (await api.execute('getConsoleErrors', {})) as {
    errors: Array<{ message?: string }>;
  };
  const messages = r.errors.map((e) => String(e.message));
  expect(messages.some((m) => m.includes('a page error'))).toBe(true);
  expect(messages.some((m) => m.includes('[UIBridge]'))).toBe(false);
});

it("the injected capture does not record the relay base's own endpoints as page network errors", async () => {
  // The relay client itself is stubbed: this test is about what the capture
  // records, and the real client would open a stream and post heartbeats.
  vi.doMock('../relay/relay-client', () => ({ startRelayClient: () => undefined }));
  window.fetch = (async () => new Response('busy', { status: 503 })) as typeof fetch;
  window.__uiBridgeInjectedConfig = { uiBridgeBase: RELAY_BASE };

  await bootInjected(() => import('./bootstrap'));
  const cap = (await realmCapture())!;

  await window.fetch(`${RELAY_BASE}/heartbeat`, { method: 'POST' });
  await window.fetch(`${RELAY_BASE}/commands`, { method: 'POST' });
  await window.fetch('http://127.0.0.1:9876/api/page-data');

  const urls = cap
    .getByType('network')
    .map((e) => String(e.type === 'network' ? e.requestUrl : undefined));
  expect(urls.some((u) => u.includes('/api/page-data'))).toBe(true);
  expect(urls.some((u) => u.endsWith('/heartbeat'))).toBe(false);
  expect(urls.some((u) => u.endsWith('/commands'))).toBe(false);
});

type ProviderInternals = ReturnType<
  (typeof import('../react/UIBridgeProviderInit'))['initializeUIBridge']
>;

/** Undo everything `initializeUIBridge` installed, as the provider's unmount does. */
function teardownProvider(internals: ProviderInternals | undefined): void {
  if (!internals) return;
  internals.renderLog?.stop();
  stopTrackers(internals);
  internals.changeObserver.destroy();
  internals.wsClient?.disconnect();
}

it('injection first, provider later: the provider retires the injected capture, so exactly one wrapper is active', async () => {
  const baseError = (..._args: unknown[]) => undefined;
  const baseFetch: typeof fetch = () => Promise.resolve(new Response('{}'));
  console.error = baseError;
  window.fetch = baseFetch;

  const { api } = await bootInjected(() => import('./bootstrap'));
  const injected = await realmCapture();
  expect(injected).toBeDefined();
  expect(console.error).not.toBe(baseError); // the injected capture wraps it

  const { initializeUIBridge } = await import('../react/UIBridgeProviderInit');
  let internals: ProviderInternals | undefined;
  try {
    internals = initializeUIBridge({ config: {}, features: {} });
    const providerCapture = internals.browserCapture as BrowserEventCapture;
    expect(providerCapture).not.toBe(injected);

    console.error('after the provider mounted');
    expect(
      providerCapture
        .getConsoleSince(0)
        .some((e) => String(e.message).includes('after the provider mounted'))
    ).toBe(true);
    expect(
      injected!.getConsoleSince(0).some((e) => String(e.message).includes('after the provider'))
    ).toBe(false);
  } finally {
    teardownProvider(internals);
  }
  // Undoing the provider's patches leaves no injected capture underneath it.
  // The request tracker of the idle waits stays until the runtime is disposed.
  expect(console.error).toBe(baseError);
  expect(window.fetch).not.toBe(baseFetch);
  api.dispose();
  expect(window.fetch).toBe(baseFetch);
});

describe('the request tracker of the idle waits', () => {
  it('starts at injection, so the first command knows a request the page sent before it', async () => {
    let answer: (response: Response) => void = () => {};
    window.fetch = () => new Promise<Response>((resolve) => (answer = resolve));
    const { api } = await bootInjected(() => import('./bootstrap'));

    const asked = window.fetch('http://app.test/api/ask', { method: 'POST' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await api.execute('getIdleSignalStatus', { signal: 'network' })).toMatchObject({
      pendingCount: 1,
      pendingRequests: [{ url: 'http://app.test/api/ask', method: 'POST', phase: 'headers' }],
    });
    answer(new Response('{}'));
    await asked;
    expect(await api.execute('getIdleSignalStatus', { signal: 'network' })).toMatchObject({
      pendingCount: 0,
    });
  });

  it('counts an answer whose body is still arriving', async () => {
    // jsdom reports no end of a body, and knows no response off the network.
    const reports: Array<(entry: object) => void> = [];
    class Timing {
      static supportedEntryTypes = ['resource'];
      constructor(callback: (list: { getEntries(): object[] }) => void) {
        reports.push((entry) => callback({ getEntries: () => [entry] }));
      }
      observe(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('PerformanceObserver', Timing);
    try {
      const ask = 'http://app.test/api/ask';
      let sentAt = 0;
      window.fetch = async () => {
        sentAt = performance.now();
        return Object.defineProperties(new Response(''), {
          url: { value: ask },
          bodyUsed: { value: true },
        });
      };
      const { api } = await bootInjected(() => import('./bootstrap'));
      await window.fetch(ask, { method: 'POST' });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(await api.execute('getIdleSignalStatus', { signal: 'network' })).toMatchObject({
        pendingCount: 1,
        pendingRequests: [{ url: ask, phase: 'body' }],
      });
      for (const report of reports) {
        report({ name: ask, startTime: sentAt, initiatorType: 'fetch' });
      }
      expect(await api.execute('getIdleSignalStatus', { signal: 'network' })).toMatchObject({
        pendingCount: 0,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('dispose() leaves a wrapper the page put on top, and restores the page’s own fetch otherwise', async () => {
    const baseFetch: typeof fetch = () => Promise.resolve(new Response('{}'));
    window.fetch = baseFetch;
    const baseSend = XMLHttpRequest.prototype.send;
    const { api } = await bootInjected(() => import('./bootstrap'));
    const under = window.fetch;
    const wrapper: typeof fetch = (input, init) => under(input, init);
    window.fetch = wrapper;

    api.dispose();
    expect(window.fetch).toBe(wrapper);
    expect((await window.fetch('http://app.test/data')).ok).toBe(true);
    expect(XMLHttpRequest.prototype.send).toBe(baseSend);
  });

  it('a page that locked its fetch still boots', async () => {
    const locked: typeof fetch = () => Promise.resolve(new Response('{}'));
    Object.defineProperty(window, 'fetch', { configurable: true, get: () => locked });
    try {
      const { api } = await bootInjected(() => import('./bootstrap'));
      expect(await api.execute('getControlSnapshot', {})).toBeDefined();
      api.dispose();
    } finally {
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        writable: true,
        value: locked,
      });
    }
  });
});

describe('injection first, then a fetch that cannot be replaced, provider later', () => {
  /** Runs `check` with a provider mounted after the page locked the `fetch` that the injected capture watches. */
  async function withLockedFetch(
    browserCaptureConfig: BrowserCaptureConfig | undefined,
    check: (injected: BrowserEventCapture, own: BrowserEventCapture | null) => void,
    set?: (value: unknown) => void
  ): Promise<void> {
    window.fetch = () => Promise.resolve(new Response('{}'));
    await bootInjected(() => import('./bootstrap'));
    const injected = (await realmCapture())!;

    const watchedFetch = window.fetch;
    Object.defineProperty(window, 'fetch', { configurable: true, get: () => watchedFetch, set });
    const { initializeUIBridge, exposeProviderOnWindow } =
      await import('../react/UIBridgeProviderInit');
    let internals: ProviderInternals | undefined;
    try {
      internals = initializeUIBridge({ config: {}, features: {}, browserCaptureConfig });
      exposeProviderOnWindow(internals);
      console.error('after the provider mounted');
      check(injected, internals.browserCapture);
    } finally {
      teardownProvider(internals);
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        writable: true,
        value: watchedFetch,
      });
    }
  }

  const consoleErrors = (capture: BrowserEventCapture) =>
    capture.getConsoleSince(0).map((e) => e.message);

  it.each<[string, ((value: unknown) => void) | undefined]>([
    ['a getter alone', undefined],
    [
      'a setter that throws',
      () => {
        throw new TypeError('fetch is locked');
      },
    ],
    ['a setter that ignores what it is given', () => {}],
  ])(
    'behind %s the provider cannot install its capture, so the injected one stays, and is still read',
    async (_how, set) => {
      await withLockedFetch(
        undefined,
        (injected, own) => {
          expect(own).toBeNull();
          expect(realmField('browserCapture')).toBe(injected);
          expect(realmField('consoleCapture')).toBe(injected);
          expect(consoleErrors(injected)).toEqual(['after the provider mounted']);
        },
        set
      );
    }
  );

  it('a provider that does not capture requests can, so the injected one is retired', async () => {
    await withLockedFetch({ network: false }, (injected, own) => {
      expect(own).not.toBeNull();
      expect(realmField('browserCapture')).toBe(own);
      expect(consoleErrors(own!)).toEqual(['after the provider mounted']);
      expect(consoleErrors(injected)).toEqual([]);
    });
  });
});

it('a third party that wrapped console.error and fetch after injection keeps its wrapper when the provider retires the injected capture', async () => {
  const baseCalls: string[] = [];
  const baseError = (...args: unknown[]) => void baseCalls.push(String(args[0]));
  // A failing answer, so the fetch path of every capture in the chain is exercised.
  const baseFetch: typeof fetch = () => Promise.resolve(new Response('{}', { status: 500 }));
  console.error = baseError;
  window.fetch = baseFetch;

  await bootInjected(() => import('./bootstrap'));
  const injected = await realmCapture();
  expect(injected).toBeDefined();

  // A third party (a dev overlay, an error reporter) wraps both AFTER injection.
  const thirdPartyCalls = { error: 0, fetch: 0 };
  const underError = console.error;
  const thirdPartyError = (...args: unknown[]) => {
    thirdPartyCalls.error++;
    underError.apply(console, args);
  };
  console.error = thirdPartyError;
  const underFetch = window.fetch;
  const thirdPartyFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    thirdPartyCalls.fetch++;
    return underFetch(input, init);
  }) as typeof fetch;
  window.fetch = thirdPartyFetch;

  const { initializeUIBridge } = await import('../react/UIBridgeProviderInit');
  let internals: ProviderInternals | undefined;
  try {
    internals = initializeUIBridge({ config: {}, features: {} });

    console.error('seen by everyone');
    await window.fetch('http://app.test/data');
    expect(thirdPartyCalls).toEqual({ error: 1, fetch: 1 });
    // The provider recorded the failed request once; the retired injected
    // capture under the third party recorded nothing.
    expect(internals.browserCapture?.getByType('network')).toHaveLength(1);
    expect(injected!.getByType('network')).toHaveLength(0);
    expect(baseCalls).toEqual(['seen by everyone']);
    expect(
      internals.browserCapture
        ?.getConsoleSince(0)
        .some((e) => String(e.message).includes('seen by everyone'))
    ).toBe(true);
    // The retired injected capture is a pass-through: it records nothing.
    expect(
      injected!.getConsoleSince(0).some((e) => String(e.message).includes('seen by everyone'))
    ).toBe(false);
  } finally {
    teardownProvider(internals);
  }
  // With the provider gone, the third party's wrappers are still installed.
  expect(console.error).toBe(thirdPartyError);
  expect(window.fetch).toBe(thirdPartyFetch);
});
