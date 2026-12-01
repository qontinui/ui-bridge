/**
 * A heartbeat is bounded and a stopped client says nothing — review round 1
 * of plan 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 3 (items 4 and 5).
 *
 * - Each beat (its POST and the read of its answer) is aborted after
 *   `HEARTBEAT_TIMEOUT_FACTOR` (1.5) × the interval, so one hung POST cannot
 *   hold `heartbeatInFlight` — and with it every later beat — forever. The
 *   hung beat is reported once, as a beat with no answer.
 * - `stop()` aborts an in-flight beat, and nothing a beat learns after
 *   `stop()` reaches `onError` (a refused ownership claim included).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startRelayClient } from './relay-client';
import { HEARTBEAT_TIMEOUT_FACTOR } from './heartbeat';

const T0 = Date.parse('2026-01-01T00:00:00Z');

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

/** A stream that stays open and sends nothing. */
function quietStream(): { getReader: () => ReadableStreamDefaultReader<Uint8Array> } {
  const stream = new ReadableStream<Uint8Array>({ start() {} });
  return { getReader: () => stream.getReader() };
}

type BeatBehaviour =
  | { kind: 'ok' }
  /** Never answers; rejects when its signal aborts (as a real fetch does). */
  | { kind: 'hang-honouring-signal' }
  /** Never answers and ignores its signal. */
  | { kind: 'hang-ignoring-signal' }
  /** Answers at once, but its body (an ownership refusal) takes `bodyMs` to read. */
  | { kind: 'slow-refusal-body'; bodyMs: number }
  /** A 2xx whose status arrives after `headersMs` and whose body takes `bodyMs` more (`null`: never). */
  | { kind: 'slow-ok'; headersMs: number; bodyMs: number | null };

describe('relay client · heartbeat bounds and stop() (review round 1)', () => {
  let beatTimes: number[];
  let signals: AbortSignal[];
  let errors: string[];
  let behaviourFor: (n: number) => BeatBehaviour;
  let stop: (() => void) | null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    beatTimes = [];
    signals = [];
    errors = [];
    behaviourFor = () => ({ kind: 'ok' });
    stop = null;
    vi.stubGlobal('fetch', (input: unknown, init?: { signal?: AbortSignal }) => {
      const url = String(input);
      if (url.includes('/commands/stream')) {
        return Promise.resolve({ ok: true, body: quietStream() } as unknown as Response);
      }
      if (url.includes('/heartbeat')) {
        const n = beatTimes.length;
        beatTimes.push(Date.now() - T0);
        if (init?.signal) signals.push(init.signal);
        const b = behaviourFor(n);
        if (b.kind === 'hang-ignoring-signal') return new Promise<Response>(() => {});
        if (b.kind === 'hang-honouring-signal') {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError'))
            );
          });
        }
        if (b.kind === 'slow-ok') {
          const { headersMs, bodyMs } = b;
          return new Promise<Response>((resolve) =>
            setTimeout(
              () =>
                resolve({
                  ok: true,
                  status: 200,
                  json: () =>
                    new Promise((resolveBody) => {
                      if (bodyMs === null) return;
                      setTimeout(
                        () => resolveBody({ success: true, data: { tabRegistered: false } }),
                        bodyMs
                      );
                    }),
                } as unknown as Response),
              headersMs
            )
          );
        }
        if (b.kind === 'slow-refusal-body') {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              new Promise((resolve) =>
                setTimeout(
                  () =>
                    resolve({
                      success: true,
                      data: {
                        ownershipAssigned: false,
                        ownerChangeRejected: 'OWNER_CHANGE_UNVERIFIED',
                      },
                    }),
                  b.bodyMs
                )
              ),
          } as unknown as Response);
        }
        return Promise.resolve(
          new Response(JSON.stringify({ success: true, data: { tabRegistered: true } }), {
            status: 200,
          })
        );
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

  async function until(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(T0 + ms - Date.now());
    await flush();
  }

  it('the bound is 1.5 intervals', () => {
    expect(HEARTBEAT_TIMEOUT_FACTOR).toBe(1.5);
  });

  it('a hung beat that honours its signal is aborted at 15 s, reported once, and beats resume', async () => {
    behaviourFor = (n) => (n === 0 ? { kind: 'hang-honouring-signal' } : { kind: 'ok' });
    await boot();
    await until(14_999);
    expect(signals[0].aborted).toBe(false);
    await until(15_000);
    expect(signals[0].aborted).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('no answer within 15000 ms');
    await until(20_000);
    expect(beatTimes).toEqual([0, 20_000]);
    expect(errors).toHaveLength(1);
  });

  it('a hung beat that ignores its signal still frees the loop at 15 s', async () => {
    behaviourFor = (n) => (n === 0 ? { kind: 'hang-ignoring-signal' } : { kind: 'ok' });
    await boot();
    await until(30_000);
    expect(beatTimes).toEqual([0, 20_000, 30_000]);
    expect(errors).toHaveLength(1);
  });

  it('every beat hanging → the loop keeps trying, reporting once per run', async () => {
    behaviourFor = () => ({ kind: 'hang-honouring-signal' });
    await boot();
    await until(60_000);
    // Each beat is freed 15 s after it started, and the next timer tick sends one.
    expect(beatTimes).toEqual([0, 20_000, 40_000, 60_000]);
    expect(errors).toHaveLength(1);
  });

  it('stop() during an in-flight beat aborts it, and no onError follows', async () => {
    behaviourFor = () => ({ kind: 'hang-honouring-signal' });
    await boot();
    await until(1_000);
    stop?.();
    stop = null;
    expect(signals[0].aborted).toBe(true);
    await until(60_000);
    expect(beatTimes).toEqual([0]);
    expect(errors).toEqual([]);
  });

  it('an ownership refusal read after stop() does not reach onError', async () => {
    behaviourFor = () => ({ kind: 'slow-refusal-body', bodyMs: 5_000 });
    await boot();
    await until(1_000);
    stop?.();
    stop = null;
    await until(10_000);
    expect(errors).toEqual([]);
  });

  it('the same refusal read while running is reported once (control)', async () => {
    behaviourFor = () => ({ kind: 'slow-refusal-body', bodyMs: 5_000 });
    await boot();
    await until(6_000);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('OWNER_CHANGE_UNVERIFIED');
  });

  it('stop() settles an in-flight beat at once: no bound timer is left pending', async () => {
    behaviourFor = () => ({ kind: 'hang-ignoring-signal' });
    await boot();
    await until(1_000);
    stop?.();
    stop = null;
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('a 2xx whose status arrives at 14 s and body 5 s later is not reported (the bound ends with the status)', async () => {
    behaviourFor = (n) =>
      n === 0 ? { kind: 'slow-ok', headersMs: 14_000, bodyMs: 5_000 } : { kind: 'ok' };
    await boot();
    await until(19_000);
    expect(errors).toEqual([]);
  });

  it('a 2xx whose body never arrives is reported once, distinctly — not as a refused beat', async () => {
    behaviourFor = () => ({ kind: 'slow-ok', headersMs: 0, bodyMs: null });
    await boot();
    await until(15_000);
    expect(errors).toEqual([
      "[UIBridge] Relay accepted this tab's heartbeat but its answer body did not arrive within 15000 ms; its recovery hints were skipped.",
    ]);
    await until(60_000);
    expect(beatTimes).toEqual([0, 20_000, 40_000, 60_000]);
    expect(errors).toHaveLength(1);
  });
});
