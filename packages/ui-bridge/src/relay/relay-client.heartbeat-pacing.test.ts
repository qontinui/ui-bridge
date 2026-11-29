/**
 * A heartbeat honours the server's pacing and its own throttle — plan
 * 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 3 (D5).
 *
 * - The timer goes through the same throttle as the stream's `ping`
 *   (`maybeSendHeartbeat`), narrowed by `HEARTBEAT_JITTER_MS` (1000) so a clock
 *   firing a few ms early is not skipped.
 * - A 429 / 503 carrying `Retry-After` silences BOTH clocks until it passes
 *   (clamped to `HEARTBEAT_MAX_SUPPRESS_MS`, 60 000).
 * - A non-2xx beat is reported through `onError` once per run of refusals, and
 *   the next 2xx re-arms the report.
 *
 * Fake timers drive the `setInterval`; a ping is pushed on the stub stream at
 * an exact clock reading, so every beat time below is a literal.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startRelayClient } from './relay-client';

const T0 = Date.parse('2026-01-01T00:00:00Z');

function controllableStream(): {
  body: { getReader: () => ReadableStreamDefaultReader<Uint8Array> };
  push: (frame: string) => void;
} {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    body: { getReader: () => stream.getReader() },
    push: (frame: string) => controller.enqueue(new TextEncoder().encode(frame)),
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

/** How the stub server answers the Nth heartbeat (0-based). */
type BeatAnswer = {
  status?: number;
  headers?: Record<string, string>;
  /** Hold the answer this many ms (fake-timer driven). */
  delayMs?: number;
};

describe('relay client · heartbeat pacing (D5)', () => {
  let beatTimes: number[];
  let errors: string[];
  let answerFor: (n: number) => BeatAnswer;
  let stream: ReturnType<typeof controllableStream>;
  let stop: (() => void) | null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    beatTimes = [];
    errors = [];
    answerFor = () => ({});
    stop = null;
    stream = controllableStream();
    vi.stubGlobal('fetch', (input: unknown) => {
      const url = String(input);
      if (url.includes('/commands/stream')) {
        return Promise.resolve({ ok: true, body: stream.body } as unknown as Response);
      }
      if (url.includes('/heartbeat')) {
        const n = beatTimes.length;
        beatTimes.push(Date.now() - T0);
        const { status = 200, headers = {}, delayMs = 0 } = answerFor(n);
        const respond = () =>
          new Response(
            JSON.stringify(
              status === 200 ? { success: true, data: { tabRegistered: true } } : { code: 'X' }
            ),
            { status, headers: { 'content-type': 'application/json', ...headers } }
          );
        if (delayMs === 0) return Promise.resolve(respond());
        return new Promise<Response>((resolve) => setTimeout(() => resolve(respond()), delayMs));
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
  });

  afterEach(() => {
    stop?.();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function boot(): Promise<void> {
    const client = startRelayClient({
      basePath: '/api/ui-bridge',
      execute: async () => ({ success: true }),
      heartbeatIntervalMs: 10_000,
      onError: (message) => errors.push(message),
    });
    stop = () => client.stop();
    await flush();
  }

  /** Run the timers up to `ms` after boot. */
  async function until(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(T0 + ms - Date.now());
    await flush();
  }

  async function pingAt(ms: number): Promise<void> {
    await until(ms);
    stream.push(
      `event: ping\ndata: ${JSON.stringify({ type: 'ping', timestamp: Date.now() })}\n\n`
    );
    await flush();
  }

  it('(1) a timer firing 5 s after a ping-driven beat is throttled, not sent', async () => {
    // The boot beat is held 12 s, so the 10 s timer returns on the in-flight
    // beat; the ping at 15 s beats; the timer at 20 s must then wait.
    answerFor = (n) => (n === 0 ? { delayMs: 12_000 } : {});
    await boot();
    await pingAt(15_000);
    await until(29_999);
    expect(beatTimes).toEqual([0, 15_000]);
    await until(30_000);
    expect(beatTimes).toEqual([0, 15_000, 30_000]);
  });

  it('(2) a visible tab with pings every 15 s and the timer every 10 s beats at most 7 times a minute', async () => {
    answerFor = (n) => (n === 0 ? { delayMs: 12_000 } : {});
    await boot();
    for (const t of [15_000, 30_000, 45_000, 60_000]) await pingAt(t);
    expect(beatTimes).toEqual([0, 15_000, 30_000, 40_000, 50_000, 60_000]);
    expect(beatTimes.length).toBeLessThanOrEqual(7);
  });

  it('(3a) a ping arriving 5 ms before a full interval is not skipped (jitter allowance)', async () => {
    await boot();
    vi.setSystemTime(new Date(T0 + 9_995)); // clock moves, the timer queue does not
    stream.push(
      `event: ping\ndata: ${JSON.stringify({ type: 'ping', timestamp: Date.now() })}\n\n`
    );
    await flush();
    expect(beatTimes).toEqual([0, 9_995]);
  });

  it('(3b) a timer firing 5 ms early relative to the last beat is not skipped', async () => {
    await boot();
    // The wall clock steps back 5 ms after the boot beat started, so the
    // timer's firing reads 9 995 ms after it.
    vi.setSystemTime(new Date(T0 - 5));
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(beatTimes).toEqual([0, 9_995]);
  });

  it('(4) 429 Retry-After: 30 → no beat from either clock for 30 s, then beats resume', async () => {
    answerFor = (n) => (n === 0 ? { status: 429, headers: { 'Retry-After': '30' } } : {});
    await boot();
    await pingAt(15_000);
    await pingAt(25_000);
    await until(29_999);
    expect(beatTimes).toEqual([0]);
    await until(30_000);
    expect(beatTimes).toEqual([0, 30_000]);
    await until(40_000);
    expect(beatTimes).toEqual([0, 30_000, 40_000]);
  });

  it('(4b) 503 Retry-After as an HTTP-date 20 s ahead → silent for 20 s', async () => {
    answerFor = (n) =>
      n === 0
        ? { status: 503, headers: { 'Retry-After': new Date(T0 + 20_000).toUTCString() } }
        : {};
    await boot();
    await until(19_999);
    expect(beatTimes).toEqual([0]);
    await until(20_000);
    expect(beatTimes).toEqual([0, 20_000]);
  });

  it('(4c) a Retry-After of an hour silences the tab for at most 60 s (the clamp)', async () => {
    answerFor = (n) => (n === 0 ? { status: 429, headers: { 'Retry-After': '3600' } } : {});
    await boot();
    await until(59_999);
    expect(beatTimes).toEqual([0]);
    await until(60_000);
    expect(beatTimes).toEqual([0, 60_000]);
  });

  it('(4d) a 429 with no Retry-After keeps the ordinary cadence', async () => {
    answerFor = (n) => (n === 0 ? { status: 429 } : {});
    await boot();
    await until(10_000);
    expect(beatTimes).toEqual([0, 10_000]);
  });

  it('(5) five consecutive 500s → exactly one onError; a 200, then a 500 → a second', async () => {
    answerFor = (n) => (n < 5 ? { status: 500 } : n === 5 ? {} : { status: 500 });
    await boot();
    await until(40_000);
    expect(beatTimes).toEqual([0, 10_000, 20_000, 30_000, 40_000]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('HTTP 500');
    await until(50_000); // the 200
    expect(errors).toHaveLength(1);
    await until(60_000); // a 500 again
    expect(errors).toHaveLength(2);
    expect(errors[1]).toContain('HTTP 500');
  });

  it('(6) 200s only → no onError (control)', async () => {
    await boot();
    await until(60_000);
    expect(beatTimes).toEqual([0, 10_000, 20_000, 30_000, 40_000, 50_000, 60_000]);
    expect(errors).toEqual([]);
  });

  it('a stopped client beats no more', async () => {
    await boot();
    stop?.();
    stop = null;
    await until(30_000);
    expect(beatTimes).toEqual([0]);
  });
});
