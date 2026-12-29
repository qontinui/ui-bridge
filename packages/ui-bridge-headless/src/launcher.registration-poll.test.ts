/**
 * Registration-poll auth (U4).
 *
 * The `<uiBridgeBase>/tabs` poll runs in NODE, not in the page — so it needs the
 * bearer separately from the page-side relay client. Without it, an auth-gated
 * relay answers 401, which the poll loop cannot distinguish from "no tab yet":
 * it spins to the deadline and reports `tabId: null`. The tab HAD registered;
 * only the poll was anonymous — making a healthy launch look broken.
 */

import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { waitForUiBridgeRegistration } from './launcher.js';
import { fakeFetch, jsonResponse, silenceWrites, writtenBy } from './__fixtures__/relay-fetch.js';

const BASE = 'http://relay.local/api/ui-bridge';

/** Stub `fetch`: 401 unless a bearer is presented, mimicking a gated relay. */
function gatedRelay(validToken: string, tabId = 'tab-42') {
  const { fetch: stub, calls } = fakeFetch(({ headers }) =>
    headers.Authorization !== `Bearer ${validToken}`
      ? jsonResponse({}, 401)
      : jsonResponse({ data: { tabs: [{ tabId }] } })
  );
  return { stub, calls };
}

describe('waitForUiBridgeRegistration · auth (U4)', () => {
  const realFetch = globalThis.fetch;
  let stderr: ReturnType<typeof silenceWrites>;

  /** Everything the poll wrote to stderr, flattened. */
  const stderrText = (): string => writtenBy(stderr).join('');

  beforeEach(() => {
    stderr = silenceWrites(process.stderr);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    stderr.mockRestore();
    vi.restoreAllMocks();
  });

  it('THE FIX: with the auth token, a gated relay reports the REAL tabId', async () => {
    const { stub, calls } = gatedRelay('tok-abc', 'tab-real');
    globalThis.fetch = stub;

    const result = await waitForUiBridgeRegistration(BASE, 2_000, { authToken: 'tok-abc' });

    expect(result).toEqual({ tabId: 'tab-real', ok: true });
    expect(calls[0]!.url).toBe(`${BASE}/tabs`);
    expect(calls[0]!.headers.Authorization).toBe('Bearer tok-abc');
  });

  it('REGRESSION: without the token, the gated relay 401s → tabId null (the reported bug)', async () => {
    const { stub } = gatedRelay('tok-abc');
    globalThis.fetch = stub;

    const result = await waitForUiBridgeRegistration(BASE, 600);

    expect(result).toEqual({ tabId: null, ok: false });
    // …and the 401 is surfaced rather than masquerading as "no tab registered".
    const written = stderrText();
    expect(written).toContain('401');
    expect(written).toContain('--auth-token');
  });

  it('forwards X-Caller-User-Id so per-user tab scoping returns the caller OWN tab', async () => {
    const { stub, calls } = gatedRelay('tok-abc', 'tab-mine');
    globalThis.fetch = stub;

    const result = await waitForUiBridgeRegistration(BASE, 2_000, {
      authToken: 'tok-abc',
      callerUserId: 'alice',
    });

    expect(result.tabId).toBe('tab-mine');
    expect(calls[0]!.headers['X-Caller-User-Id']).toBe('alice');
  });

  it('an UNgated relay still works with no auth (anonymous poll, unchanged)', async () => {
    globalThis.fetch = fakeFetch(() =>
      jsonResponse({ data: { tabs: [{ tabId: 'tab-open' }] } })
    ).fetch;

    const result = await waitForUiBridgeRegistration(BASE, 2_000);
    expect(result).toEqual({ tabId: 'tab-open', ok: true });
  });

  it('a rejected token says so explicitly', async () => {
    const { stub } = gatedRelay('tok-good');
    globalThis.fetch = stub;

    const result = await waitForUiBridgeRegistration(BASE, 600, { authToken: 'tok-BAD' });

    expect(result.ok).toBe(false);
    expect(stderrText()).toContain('auth token was rejected');
  });
});

describe('waitForUiBridgeRegistration · waits no timer accepts as given', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it.each([1_500.5, 2 ** 31, 2 ** 32, Number.POSITIVE_INFINITY])(
    'still polls when the wait is %s ms',
    async (timeoutMs) => {
      const { fetch: stub, calls } = fakeFetch(({ signal }) => {
        signal?.throwIfAborted();
        return jsonResponse({ data: { tabs: [{ tabId: 'tab-open' }] } });
      });
      globalThis.fetch = stub;

      const result = await waitForUiBridgeRegistration(BASE, timeoutMs);

      expect(result).toEqual({ tabId: 'tab-open', ok: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(calls[0]!.signal?.aborted).toBe(false);
    },
    5_000
  );
});

describe('waitForUiBridgeRegistration · a relay that never answers', () => {
  let server: Server | undefined;

  /** A real relay on a free port, so the platform's own `fetch` does the waiting. */
  async function relay(listener: RequestListener): Promise<string> {
    const started = createServer(listener);
    server = started;
    await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(started.address() as AddressInfo).port}`;
  }

  afterEach(async () => {
    const started = server;
    server = undefined;
    if (!started) return;
    started.closeAllConnections();
    await new Promise((resolve) => started.close(resolve));
  });

  it('gives up at the deadline when the request is accepted and never answered', async () => {
    let requests = 0;
    const base = await relay(() => {
      requests += 1;
    });

    const startedAt = Date.now();
    expect(await waitForUiBridgeRegistration(base, 600)).toEqual({ tabId: null, ok: false });
    // Under the 500 ms retry pause that used to follow the last request.
    expect(Date.now() - startedAt).toBeLessThan(600 + 450);
    expect(requests).toBe(1);
  }, 5_000);

  it('gives up at the deadline when the headers arrive and the body never ends', async () => {
    const base = await relay((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"data":');
    });

    expect(await waitForUiBridgeRegistration(base, 600)).toEqual({ tabId: null, ok: false });
  }, 5_000);
});
