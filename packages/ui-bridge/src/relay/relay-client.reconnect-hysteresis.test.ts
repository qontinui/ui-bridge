/**
 * One `tabRegistered: false` no longer reopens a healthy stream — plan
 * 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 6 (D4).
 *
 * A heartbeat can land on a relay instance that does not hold the tab's stream,
 * or read bus presence a moment stale, so a single `false` is not evidence the
 * stream dropped. The client reopens its stream only after
 * `UNREGISTERED_BEFORE_RECONNECT` (2) consecutive `false` answers; a `true` or
 * an omitted field resets the count. A stream that really died still fails its
 * own read and reconnects through the stream lifecycle, independent of this.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startRelayClient } from './relay-client';
import { UNREGISTERED_BEFORE_RECONNECT } from './heartbeat';

/** A stream that sends its `connected` event and then stays open. */
function openStreamBody(n: number): { getReader: () => ReadableStreamDefaultReader<Uint8Array> } {
  const frame = `data: ${JSON.stringify({ type: 'connected', streamId: `stream-${n}` })}\n\n`;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(frame));
    },
  });
  return { getReader: () => stream.getReader() };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

/** What the relay answers in `tabRegistered`: a boolean, or the field omitted. */
type Registered = boolean | 'omitted';

describe('relay client · reconnect hysteresis on tabRegistered: false (D4)', () => {
  let streamOpens: number;
  let answers: Registered[];
  let beats: number;
  let stop: (() => void) | null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    streamOpens = 0;
    beats = 0;
    answers = [];
    stop = null;
    vi.stubGlobal('fetch', (input: unknown) => {
      const url = String(input);
      if (url.includes('/commands/stream')) {
        streamOpens++;
        return Promise.resolve({
          ok: true,
          body: openStreamBody(streamOpens),
        } as unknown as Response);
      }
      if (url.includes('/heartbeat')) {
        const answer = answers[beats++] ?? true;
        const data: Record<string, unknown> = { received: true };
        if (answer !== 'omitted') data.tabRegistered = answer;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ success: true, data }),
        } as unknown as Response);
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as unknown as Response);
    });
  });

  afterEach(() => {
    stop?.();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** Boot (the boot beat is answer 0), then run `n` more timer beats. */
  async function run(script: Registered[], n: number): Promise<void> {
    answers = script;
    const client = startRelayClient({
      basePath: '/api/ui-bridge',
      execute: async () => ({ success: true }),
      heartbeatIntervalMs: 10_000,
      onError: () => {},
    });
    stop = () => client.stop();
    await flush();
    for (let i = 0; i < n; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      await flush();
    }
    expect(beats).toBe(n + 1);
  }

  it('the threshold is 2', () => {
    expect(UNREGISTERED_BEFORE_RECONNECT).toBe(2);
  });

  it('(5) one false → no reconnect', async () => {
    await run([false, true, true], 2);
    expect(streamOpens).toBe(1);
  });

  it('(6) two consecutive false → one reconnect', async () => {
    await run([false, false, true, true], 3);
    expect(streamOpens).toBe(2);
  });

  it('(7) false, true, false → no reconnect', async () => {
    await run([false, true, false, true], 3);
    expect(streamOpens).toBe(1);
  });

  it('false, omitted, false → no reconnect (an omitted field resets the count)', async () => {
    await run([false, 'omitted', false, true], 3);
    expect(streamOpens).toBe(1);
  });

  it('four consecutive false → two reconnects (the count restarts after one)', async () => {
    await run([false, false, false, false, true], 4);
    expect(streamOpens).toBe(3);
  });

  it('true only → no reconnect (control)', async () => {
    await run([true, true, true], 2);
    expect(streamOpens).toBe(1);
  });
});
