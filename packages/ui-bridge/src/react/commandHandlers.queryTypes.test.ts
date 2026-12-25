/**
 * A GET query reaches the tab as strings: every value of
 * `GET /control/console-errors?limit=5` is the string `"5"`. The tab sink
 * reads those values typed, so a numeric string is its number and anything
 * else is refused `INVALID_REQUEST` naming the key — never a silent misread.
 *
 * Before this, `getConsoleErrors({ limit: '5' })` handed `"5"` to
 * `BrowserEventCapture.getConsoleRecent`, which took its options-object
 * overload and answered a `ConsoleRecentResponse`, so `errors.slice` threw
 * (`errors.slice is not a function`, `UB-UNKNOWN-ERROR`). Plan
 * 2026-12-16-console-errors-rejects-a-query-limit-and-verify-web-heartbeats-are-refused,
 * Phase 1.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from './commandHandlers';
import { BrowserEventCapture } from '../debug/browser-capture';
import { attachErrorSnapshots } from '../debug/error-state';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

// The tab's network interceptor wraps `window.fetch` once per module and keeps
// the fetch it found, so the fake goes in before any command installs it: odd
// calls answer 200, even calls 404.
let fetchCalls = 0;
window.fetch = (async () => {
  fetchCalls += 1;
  return new Response('x', { status: fetchCalls % 2 === 0 ? 404 : 200 });
}) as typeof fetch;

type Refusal = {
  success: false;
  error: string;
  failureDetails: { errorCode: string; message: string };
};

function expectRefusal(result: unknown, key: string): void {
  const r = result as Refusal;
  expect(r.success).toBe(false);
  expect(r.failureDetails.errorCode).toBe('INVALID_REQUEST');
  expect(r.error).toContain(`"${key}"`);
  expect(r.failureDetails.message).toBe(r.error);
}

describe('tab sink · query values arrive as strings', () => {
  let cap: BrowserEventCapture;
  const realError = console.error;

  beforeEach(() => {
    __resetRelayForTest();
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    attachErrorSnapshots(cap, {
      getRegistry: () => ({ getAllElements: () => [] }),
      getRecentActions: () => undefined,
    });
    cap.install();
    setBridgeGlobal({ browserCapture: cap });
    for (let i = 0; i < 8; i++) console.error(`query-types error ${i}`);
  });

  afterEach(() => {
    cap.uninstall();
    console.error = realError;
    setBridgeGlobal({});
    __resetRelayForTest();
  });

  it('getConsoleErrors { limit: "5" } answers an errors array of at most 5', async () => {
    const r = (await executeCommand('getConsoleErrors', { limit: '5' }, emptyBridge)) as {
      errors: unknown[];
    };
    expect(Array.isArray(r.errors)).toBe(true);
    expect(r.errors.length).toBeGreaterThan(0);
    expect(r.errors.length).toBeLessThanOrEqual(5);
  });

  it('getErrorSnapshots { limit: "5" } answers a snapshots array', async () => {
    const r = (await executeCommand('getErrorSnapshots', { limit: '5' }, emptyBridge)) as {
      snapshots: unknown[];
    };
    expect(Array.isArray(r.snapshots)).toBe(true);
    expect(r.snapshots.length).toBeGreaterThan(0);
    expect(r.snapshots.length).toBeLessThanOrEqual(5);
  });

  it('getConsoleErrors { group: "false" } answers the flat list', async () => {
    const r = (await executeCommand('getConsoleErrors', { group: 'false' }, emptyBridge)) as {
      errors?: unknown[];
      groups?: unknown[];
    };
    expect(Array.isArray(r.errors)).toBe(true);
    expect(r.groups).toBeUndefined();
  });

  it('getConsoleErrors { group: "true" } answers groups', async () => {
    const r = (await executeCommand('getConsoleErrors', { group: 'true' }, emptyBridge)) as {
      groups?: unknown[];
    };
    expect(Array.isArray(r.groups)).toBe(true);
  });

  it.each([
    ['getConsoleErrors', { limit: 'abc' }, 'limit'],
    ['getConsoleErrors', { limit: '-1' }, 'limit'],
    ['getConsoleErrors', { limit: '0' }, 'limit'],
    ['getConsoleErrors', { limit: '2.5' }, 'limit'],
    ['getConsoleErrors', { since: 'yesterday' }, 'since'],
    ['getConsoleErrors', { group: 'maybe' }, 'group'],
    ['getErrorSnapshots', { limit: 'abc' }, 'limit'],
    ['getErrorSnapshots', { limit: '0' }, 'limit'],
    ['getNetworkChains', { limit: '0' }, 'limit'],
    ['getBrowserEvents', { limit: '0' }, 'limit'],
    ['getTimeline', { limit: '0' }, 'limit'],
    ['getNetworkRequests', { status: 'abc' }, 'status'],
    ['getNetworkRequests', { failuresOnly: 'nope' }, 'failuresOnly'],
    ['getNetworkRequests', { limit: 'x' }, 'limit'],
    ['getNetworkRequests', { limit: '0' }, 'limit'],
  ] as const)('%s %j is refused INVALID_REQUEST naming the key', async (action, payload, key) => {
    expectRefusal(await executeCommand(action, { ...payload }, emptyBridge), key);
  });
});

describe('tab sink · getNetworkRequests reads status and failuresOnly typed', () => {
  beforeAll(async () => {
    setBridgeGlobal({});
    // Installs the interceptor; then one 200 and one 404 are recorded.
    await executeCommand('getNetworkRequests', {}, emptyBridge);
    await window.fetch('http://example.test/a');
    await window.fetch('http://example.test/b');
  });

  it('?status=404 keeps the 404 row only', async () => {
    const r = (await executeCommand('getNetworkRequests', { status: '404' }, emptyBridge)) as {
      requests: Array<{ status?: number }>;
    };
    expect(r.requests.length).toBeGreaterThan(0);
    expect(r.requests.every((q) => q.status === 404)).toBe(true);
  });

  it('?failuresOnly=false does not filter to failures', async () => {
    const r = (await executeCommand(
      'getNetworkRequests',
      { failuresOnly: 'false' },
      emptyBridge
    )) as { requests: Array<{ status?: number }> };
    expect(r.requests.some((q) => q.status === 200)).toBe(true);
  });

  it('?failuresOnly=true keeps the failures only', async () => {
    const r = (await executeCommand(
      'getNetworkRequests',
      { failuresOnly: 'true' },
      emptyBridge
    )) as { requests: Array<{ status?: number }> };
    expect(r.requests.length).toBeGreaterThan(0);
    expect(r.requests.every((q) => q.status === 404)).toBe(true);
  });
});
