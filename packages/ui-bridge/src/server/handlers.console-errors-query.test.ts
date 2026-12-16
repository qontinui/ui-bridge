/**
 * The direct transport's `getConsoleErrors` reads `limit`, `since`, `sinceId`
 * and `group` typed, so a caller passing the wire's strings reads as one
 * passing numbers (plan
 * 2026-12-16-console-errors-rejects-a-query-limit-and-verify-web-heartbeats-are-refused,
 * Phase 1). Before, a string `limit` handed `getConsoleRecent` its
 * options-object overload, so `errors` was a whole `ConsoleRecentResponse`
 * and `count` was `undefined`; a string `sinceId` failed the `number` test and
 * was ignored.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandlers } from './handlers';
import { BrowserEventCapture } from '../debug/browser-capture';
import { ErrorSnapshotBuffer } from '../debug/error-snapshot';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

/** The wire's strings, as a caller of `createHandlers` may pass them. */
function wire<T>(query: Record<string, string>): T {
  // type-boundary: the subject is the strings a query string arrives as,
  // which the handlers' typed `limit: number` (and the rest) forbid.
  return query as unknown as T;
}

type Flat = { errors: Array<{ message?: string }>; count: number; nextSinceId?: number };

describe('createHandlers · getConsoleErrors with string query values', () => {
  const realError = console.error;
  let cap: BrowserEventCapture;
  let handlers: ReturnType<typeof createHandlers>;

  beforeEach(() => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    for (let i = 0; i < 8; i++) console.error(`direct query-types error ${i}`);
    handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
      networkMonitoring: false,
      idleDetection: false,
      consoleCapture: cap,
    });
  });

  afterEach(() => {
    cap.uninstall();
    console.error = realError;
  });

  it('limit "5" answers an errors array of at most 5 with its count', async () => {
    const r = await handlers.getConsoleErrors(wire({ limit: '5' }));
    expect(r.success).toBe(true);
    const data = r.data as Flat;
    expect(Array.isArray(data.errors)).toBe(true);
    expect(data.errors.length).toBe(5);
    expect(data.count).toBe(5);
  });

  it('sinceId as a string is honoured as the cursor', async () => {
    const page = (await handlers.getConsoleErrors({ sinceId: 0, limit: 3 })).data as Flat;
    expect(page.errors).toHaveLength(3);
    expect(typeof page.nextSinceId).toBe('number');
    const rest = await handlers.getConsoleErrors(
      wire({ sinceId: String(page.nextSinceId), limit: '100' })
    );
    const data = rest.data as Flat;
    expect(data.errors).toHaveLength(5);
    expect(data.errors[0]).not.toEqual(page.errors[0]);
    expect(data.count).toBe(5);
  });

  it.each([
    [{ limit: 'abc' }, 'limit'],
    [{ limit: '0' }, 'limit'],
    [{ sinceId: '-2' }, 'sinceId'],
    [{ since: 'now' }, 'since'],
    [{ group: 'nope' }, 'group'],
  ])('%j is refused UB-VALIDATION-ERROR naming %s', async (query, key) => {
    const r = await handlers.getConsoleErrors(wire(query));
    expect(r.success).toBe(false);
    expect(r.code).toBe('UB-VALIDATION-ERROR');
    expect(r.error).toContain(`Query parameter "${key}"`);
  });

  it('limit "5" on getErrorSnapshots reaches the snapshot buffer as 5', async () => {
    const getRecent = vi.spyOn(ErrorSnapshotBuffer.prototype, 'getRecent');
    try {
      const r = await handlers.getErrorSnapshots(wire({ limit: '5' }));
      expect(r.success).toBe(true);
      expect(getRecent).toHaveBeenCalledTimes(1);
      expect(getRecent).toHaveBeenCalledWith(5);
    } finally {
      getRecent.mockRestore();
    }
  });

  it.each(['x', '0'])('limit %j on getErrorSnapshots is refused naming limit', async (limit) => {
    const refused = await handlers.getErrorSnapshots(wire({ limit }));
    expect(refused.code).toBe('UB-VALIDATION-ERROR');
    expect(refused.error).toContain('Query parameter "limit"');
  });
});
