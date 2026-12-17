/**
 * The case fence (`injected-case-fence.ts`) against the REAL bootstrap: the
 * paths a stand-in runtime cannot reach — the relay client's own `execute`,
 * and the side effects a late import leaves on the page. Finding ac099467;
 * plan 2026-12-07-ui-bridge-injected-case-fence-residual-late-body-paths.
 *
 * The relay client is stubbed (`vi.doMock`, as in bootstrap.capture.test.ts):
 * the real one would open an SSE stream and post heartbeats. The stub keeps the
 * `execute` the bootstrap hands it, and a handle whose `stop` the test reads.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';
import { bridgeRealm } from './__fixtures__/bridge-realm';
import { bootInjected, settleInjectedCase } from './injected-case-fence';
import type { InjectedRuntimeApi } from './types';

const RELAY_BASE = 'http://127.0.0.1:9876/ui-bridge';

interface RelayStub {
  execute?: (action: string, payload: unknown) => Promise<unknown> | unknown;
  stop: ReturnType<typeof vi.fn>;
}

let relay: RelayStub;

function stubRelay(): void {
  relay = { stop: vi.fn() };
  vi.doMock('../relay/relay-client', () => ({
    startRelayClient: (config: { execute: RelayStub['execute'] }) => {
      relay.execute = config.execute;
      return {
        tabId: 'tab-1',
        streamId: undefined,
        forceReconnect: () => undefined,
        stop: relay.stop,
      };
    },
  }));
}

const realmOf = bridgeRealm;

/** Warm the transform cache once, so each cold import below is quick. */
beforeAll(async () => {
  await import('../react/commandHandlers');
});

beforeEach(() => {
  vi.resetModules();
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  setBridgeGlobal(undefined);
  document.body.innerHTML = '<button data-testid="go">Go</button>';
  stubRelay();
  window.__uiBridgeInjectedConfig = { uiBridgeBase: RELAY_BASE };
});

afterEach(async () => {
  await settleInjectedCase();
  (realmOf()?.browserCapture as { uninstall?: () => void } | undefined)?.uninstall?.();
  setBridgeGlobal(undefined);
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  setGlobalRegistry(new UIBridgeRegistry());
  document.body.innerHTML = '';
  vi.doUnmock('../relay/relay-client');
  vi.restoreAllMocks();
});

describe('injected case fence · the real bootstrap', () => {
  it('a runtime disposed before DOMContentLoaded never starts when the event fires', async () => {
    // No body yet: the bootstrap defers start() to DOMContentLoaded.
    // type-boundary: `document.body` is typed `HTMLElement`, but before parsing reaches
    // <body> it is null at runtime — the not-yet-loaded page this case is about.
    const body = vi.spyOn(document, 'body', 'get').mockReturnValue(null as unknown as HTMLElement);
    let api: InjectedRuntimeApi;
    try {
      ({ api } = await bootInjected(() => import('./bootstrap')));
      expect(api.ready).toBe(false);
      api.dispose();
    } finally {
      body.mockRestore();
    }
    document.dispatchEvent(new Event('DOMContentLoaded'));
    expect(api.ready).toBe(false);
    expect(relay.execute).toBeUndefined();
  });

  it("a command the relay delivers after its case ended is refused, through the fence's execute", async () => {
    await bootInjected(() => import('./bootstrap'));
    expect(relay.execute).toBeTypeOf('function');
    // Inside the case the relay's execute runs.
    await expect(Promise.resolve(relay.execute!('getControlSnapshot', {}))).resolves.toBeDefined();

    await settleInjectedCase();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(Promise.resolve(relay.execute!('controlBatch', { actions: [] }))).rejects.toThrow(
      /after the case that booted this runtime ended/
    );
    warn.mockRestore();
  });

  it("a late import's observer, capture, relay and registry are gone before the next case boots", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let finishLate!: () => void;
    const gate = new Promise<void>((r) => (finishLate = r));
    let late:
      | { api: unknown; registry: UIBridgeRegistry; capture: unknown; relayStop: RelayStub['stop'] }
      | undefined;
    // Case 1's import is starved past the settle bound; its case ends.
    const lateBoot = bootInjected(async () => {
      await gate;
      await import('./bootstrap');
      // The boot rejects (its case ended), so it returns no handle: read what
      // the import installed straight off window, before the fence disposes it.
      late = {
        api: window.__uiBridgeInjected,
        registry: getGlobalRegistry(),
        capture: realmOf()?.browserCapture,
        relayStop: relay.stop,
      };
    });
    const stopped = expect(lateBoot).rejects.toThrow(/after the case that started it ended/);
    vi.useFakeTimers();
    try {
      const settling = settleInjectedCase();
      await vi.advanceTimersByTimeAsync(20_000);
      await settling;
    } finally {
      vi.useRealTimers();
    }

    // The import lands on the empty window, before case 2's bootstrap.
    finishLate();
    await stopped;
    expect(late?.api).toBeDefined();
    expect(late?.capture).toBeDefined();

    expect(window.__uiBridgeInjected).toBeUndefined();
    expect(late!.relayStop).toHaveBeenCalledTimes(1);
    expect(realmOf()?.browserCapture).toBeUndefined();
    expect(realmOf()?.consoleCapture).toBeUndefined();
    expect(realmOf()?.injectedBrowserCapture).toBeUndefined();
    expect(getGlobalRegistry()).not.toBe(late!.registry);
    // The observer is disconnected: new DOM reaches the late registry no more.
    const extra = document.createElement('button');
    extra.textContent = 'Later';
    document.body.append(extra);
    await new Promise((r) => setTimeout(r, 300));
    expect(late!.registry.getAllElements()).toHaveLength(0);

    // Case 2 boots its own runtime, with its own capture and relay.
    vi.resetModules();
    stubRelay();
    const { api: live } = await bootInjected(() => import('./bootstrap'));
    expect(live).not.toBe(late!.api);
    expect(live.ready).toBe(true);
    expect(realmOf()?.browserCapture).toBeDefined();
    expect(realmOf()?.browserCapture).not.toBe(late!.capture);
    expect(getGlobalRegistry()).not.toBe(late!.registry);
    expect(relay.stop).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // That the next getGlobalRegistry() after dispose is a fresh instance is
  // pinned above (`not.toBe(late!.registry)`); these two pin what dispose does
  // to the rows, through resetGlobalRegistryIfOwnedBy.
  it('dispose empties the global registry the injected runtime created', async () => {
    const { api } = await bootInjected(() => import('./bootstrap'));
    const owned = getGlobalRegistry();
    const row = document.createElement('button');
    row.textContent = 'Owned';
    document.body.append(row);
    owned.registerElement('owned-row', row);
    expect(owned.getElement('owned-row')).toBeDefined();

    api.dispose();
    expect(owned.getElement('owned-row')).toBeUndefined();
    expect(owned.getAllElements()).toHaveLength(0);
  });

  it("dispose leaves a provider's global registry that replaced the injected one, rows and all", async () => {
    const { api } = await bootInjected(() => import('./bootstrap'));
    // A provider mounted later and published its own registry.
    const provider = new UIBridgeRegistry();
    const row = document.createElement('button');
    row.textContent = 'Provider';
    document.body.append(row);
    provider.registerElement('provider-row', row);
    setGlobalRegistry(provider);

    api.dispose();
    expect(getGlobalRegistry()).toBe(provider);
    expect(provider.getElement('provider-row')).toBeDefined();
  });

  it('dispose is idempotent, and leaves a provider capture that replaced the injected one', async () => {
    const { api } = await bootInjected(() => import('./bootstrap'));
    const realm = realmOf()!;
    const injectedCapture = realm.browserCapture as { uninstall: () => void };
    expect(injectedCapture).toBeDefined();
    // A provider mounted later: it retired the injected capture and published its own.
    const { retireInjectedCapture } = await import('../debug/injected-capture');
    retireInjectedCapture();
    const providerCapture = { uninstall: vi.fn() };
    realm.browserCapture = providerCapture;
    realm.consoleCapture = providerCapture;

    api.dispose();
    api.dispose();
    expect(relay.stop).toHaveBeenCalledTimes(1);
    expect(window.__uiBridgeInjected).toBeUndefined();
    expect(realm.browserCapture).toBe(providerCapture);
    expect(realm.consoleCapture).toBe(providerCapture);
    expect(providerCapture.uninstall).not.toHaveBeenCalled();
    delete realm.browserCapture;
    delete realm.consoleCapture;
  });
});
