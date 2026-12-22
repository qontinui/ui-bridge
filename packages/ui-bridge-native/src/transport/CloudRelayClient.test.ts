import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CloudRelayClient } from './CloudRelayClient';
import { NativeUIBridgeServer } from '../server/http-server';
import { NativeUIBridgeRegistry } from '../core/registry';
import { fakeExecutor } from '../control/__fixtures__/action-executor';

const platform = vi.hoisted(() => ({ OS: 'ios' }));

vi.mock('react-native', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>().catch(() => ({}));
  return { ...actual, Platform: platform };
});

/**
 * Cloud-relay WebSocket diagnostics.
 *
 * The relay used to log a failure as the raw event object. A DOM `CloseEvent`
 * (and React Native's stand-in) has no own enumerable properties, so the
 * observability capture's `JSON.stringify` rendered every tunnel death as an
 * empty `{}` in `/control/console-errors` — no close code, no reason, no target
 * URL. There was nothing in the record to distinguish "the relay rejected our
 * token" from "the phone lost its network".
 *
 * The device auth token rides the upgrade request, not the URL. The URL is
 * user-configurable, so naming it in a log is still only safe redacted.
 */

const RELAY_URL = 'wss://relay.qontinui.io/device-bridge';
const AUTH_TOKEN = 'super-secret-device-token';

interface FakeSocket {
  url: string;
  protocols?: string | string[];
  options?: { headers?: Record<string, string> };
  onopen: (() => void) | null;
  onmessage: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  readyState: number;
  send: (data: string) => void;
  close: () => void;
}

let sockets: FakeSocket[] = [];

class FakeWebSocket implements FakeSocket {
  static readonly OPEN = 1;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = 1;

  constructor(
    url: string,
    readonly protocols?: string | string[],
    readonly options?: { headers?: Record<string, string> }
  ) {
    this.url = url;
    sockets.push(this);
  }

  send(): void {
    /* no-op */
  }

  close(): void {
    /* no-op */
  }
}

function newClient(relayUrl: string = RELAY_URL): CloudRelayClient {
  return new CloudRelayClient({
    relayUrl,
    deviceId: 'device-1',
    authToken: AUTH_TOKEN,
    // No test here tunnels a request, so the server is never asked to answer.
    uiBridgeServer: new NativeUIBridgeServer(new NativeUIBridgeRegistry(), fakeExecutor()),
  });
}

// `redactRelayUrl` itself is unit-tested in `relay-logging.test.ts`, which owns
// the rule. What is asserted here is that this client APPLIES it at every log
// site — a different claim, and the one that regressed.

describe('CloudRelayClient — WebSocket failure diagnostics', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let originalWebSocket: unknown;

  beforeEach(() => {
    sockets = [];
    originalWebSocket = (globalThis as Record<string, unknown>).WebSocket;
    (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).WebSocket = originalWebSocket;
    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('names the close code, reason, wasClean and target URL on an unexpected close', () => {
    const client = newClient();
    client.start();
    const socket = sockets[0]!;

    socket.onclose?.({ code: 1006, reason: 'abnormal closure', wasClean: false });
    client.stop(); // clear the scheduled reconnect

    const message = String(warnSpy.mock.calls.at(-1)?.[0]);
    expect(message).toContain('code=1006');
    expect(message).toContain('reason=abnormal closure');
    expect(message).toContain('wasClean=false');
    expect(message).toContain(RELAY_URL);
  });

  it('reports UNKNOWN rather than `undefined` for fields the transport omitted', () => {
    const client = newClient();
    client.start();
    const socket = sockets[0]!;

    socket.onclose?.({});
    client.stop();

    const message = String(warnSpy.mock.calls.at(-1)?.[0]);
    expect(message).toContain('code=unknown');
    expect(message).toContain('reason=(none)');
    expect(message).toContain('wasClean=unknown');
    expect(message).not.toContain('undefined');
  });

  it('names the error message and target URL on onerror', () => {
    const client = newClient();
    client.start();
    const socket = sockets[0]!;

    // React Native's WebSocket delivers an error event carrying `message`.
    socket.onerror?.({ message: 'Connection reset by peer' });
    client.stop();

    const message = String(warnSpy.mock.calls.at(-1)?.[0]);
    expect(message).toContain('message=Connection reset by peer');
    expect(message).toContain(RELAY_URL);
  });

  it('still says something useful when the error event carries nothing at all', () => {
    const client = newClient();
    client.start();
    sockets[0]!.onerror?.({});
    client.stop();

    expect(String(warnSpy.mock.calls.at(-1)?.[0])).toContain('none reported by the transport');
  });

  it('never writes a credential to any log sink', () => {
    // The token is off the URL; a user-configured URL can still carry one.
    const client = newClient(`${RELAY_URL}?key=configured-secret`);
    client.start();
    const socket = sockets[0]!;
    socket.onerror?.({ message: 'boom' });
    socket.onclose?.({ code: 1008, reason: 'unauthorized', wasClean: true });
    client.stop();

    const emitted = [...warnSpy.mock.calls, ...logSpy.mock.calls].flat().map(String).join(' ');
    expect(emitted).not.toContain(AUTH_TOKEN);
    expect(emitted).not.toContain('configured-secret');
    expect(emitted).toContain('key=<redacted>');
    // …and the connection is still diagnosable from what IS emitted.
    expect(emitted).toContain('code=1008');
  });

  it('does not warn for a close we asked for', () => {
    const client = newClient();
    client.start();
    const socket = sockets[0]!;
    client.stop();

    // `stop()` nulls the handler on the live socket; a late frame from a socket
    // the client already released must not be reported as a failure either.
    socket.onclose?.({ code: 1000, reason: '', wasClean: true });
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('CloudRelayClient — the bearer stays off the URL', () => {
  let originalWebSocket: unknown;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sockets = [];
    originalWebSocket = (globalThis as Record<string, unknown>).WebSocket;
    (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).WebSocket = originalWebSocket;
    platform.OS = 'ios';
    warnSpy.mockRestore();
    logSpy.mockRestore();
  });

  it.each(['ios', 'android'])('sends an Authorization header on %s', (os) => {
    platform.OS = os;
    const client = newClient();
    client.start();

    expect(sockets[0]!.url).toBe(RELAY_URL);
    expect(sockets[0]!.options?.headers).toEqual({ Authorization: `Bearer ${AUTH_TOKEN}` });
    expect(sockets[0]!.protocols).toBeUndefined();
    client.stop();
  });

  it('offers the qontinui.bearer subprotocol pair on web', () => {
    platform.OS = 'web';
    const client = newClient();
    client.start();

    expect(sockets[0]!.url).toBe(RELAY_URL);
    expect(sockets[0]!.protocols).toEqual(['qontinui.bearer', AUTH_TOKEN]);
    client.stop();
  });

  it('retries, and never logs the token, when the constructor throws it back', () => {
    platform.OS = 'web';
    vi.useFakeTimers();
    let attempts = 0;
    (globalThis as Record<string, unknown>).WebSocket = class {
      constructor(_url: string, protocols?: string[]) {
        attempts += 1;
        throw new SyntaxError(`The subprotocol '${protocols?.[1]}' is invalid.`);
      }
    };
    const client = newClient();
    client.start();

    vi.advanceTimersByTime(2_000);
    expect(attempts).toBe(2);
    const emitted = [...warnSpy.mock.calls, ...logSpy.mock.calls].flat().map(String).join(' ');
    expect(emitted).toContain('SyntaxError');
    expect(emitted).not.toContain(AUTH_TOKEN);
    client.stop();
    vi.useRealTimers();
  });
});
