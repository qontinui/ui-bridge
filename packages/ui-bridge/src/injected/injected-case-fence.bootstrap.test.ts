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
import { setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import { bootInjected, settleInjectedCase } from './injected-case-fence';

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

function realmOf(): Record<string, unknown> | undefined {
  return (window as unknown as { __UI_BRIDGE__?: Record<string, unknown> }).__UI_BRIDGE__;
}

/** Warm the transform cache once, so each cold import below is quick. */
beforeAll(async () => {
  await import('../react/commandHandlers');
});

beforeEach(() => {
  vi.resetModules();
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  delete (window as unknown as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__;
  document.body.innerHTML = '<button data-testid="go">Go</button>';
  stubRelay();
  window.__uiBridgeInjectedConfig = { uiBridgeBase: RELAY_BASE };
});

afterEach(async () => {
  await settleInjectedCase();
  (realmOf()?.browserCapture as { uninstall?: () => void } | undefined)?.uninstall?.();
  delete (window as unknown as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__;
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  setGlobalRegistry(new UIBridgeRegistry());
  document.body.innerHTML = '';
  vi.doUnmock('../relay/relay-client');
  vi.restoreAllMocks();
});

describe('injected case fence · the real bootstrap', () => {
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
});
