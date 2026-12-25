/**
 * `createHandlers` on a page whose `fetch` cannot be replaced: the control API
 * comes up, and what would watch the page's requests answers UNKNOWN.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandlers, type CreateHandlersConfig } from './handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

type Envelope = {
  success: boolean;
  code?: string;
  data?: { failureDetails?: { errorCode?: string } };
};
type H = ReturnType<typeof createHandlers>;

const descriptor = Object.getOwnPropertyDescriptor(window, 'fetch')!;
afterEach(() => {
  Object.defineProperty(window, 'fetch', descriptor);
  vi.restoreAllMocks();
});

/** A page that ignores a new `fetch`, or refuses it. */
function lockFetch(how: 'ignores' | 'refuses'): void {
  const original = window.fetch;
  Object.defineProperty(window, 'fetch', {
    configurable: true,
    get: () => original,
    ...(how === 'ignores' ? { set: () => {} } : {}),
  });
}

const build = (config: CreateHandlersConfig = {}) =>
  createHandlers(fakeRegistryLike(), makeActionExecutorLike(), config);

function expectUnknown(r: unknown, errorCode: string): void {
  const res = r as Envelope;
  expect(res.success).toBe(false);
  expect(res.data?.failureDetails?.errorCode).toBe(errorCode);
}

describe.each(['ignores', 'refuses'] as const)('on a page that %s a new fetch', (how) => {
  it.each([
    ['default config', {}],
    ['networkMonitoring: false', { networkMonitoring: false }],
  ] as Array<[string, CreateHandlersConfig]>)('comes up, %s', (_name, config) => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    lockFetch(how);
    expect(() => build(config)).not.toThrow();
  });

  it.each([
    ['getNetworkRequests', (h: H) => h.getNetworkRequests!({})],
    ['getNetworkRequestsInFlight', (h: H) => h.getNetworkRequestsInFlight!()],
    ['getNetworkRequest', (h: H) => h.getNetworkRequest!('a')],
    ['getNetworkChains', (h: H) => h.getNetworkChains!({})],
  ] as Array<[string, (h: H) => Promise<unknown>]>)('%s answers UNKNOWN', async (_name, read) => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    lockFetch(how);
    expectUnknown(await read(build()), 'CAPTURE_UNAVAILABLE');
  });

  it('has no idle detector to answer from', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    lockFetch(how);
    expectUnknown(await build().getIdleStatus!(), 'IDLE_DETECTOR_UNAVAILABLE');
  });
});

it('comes up where only XMLHttpRequest cannot be replaced', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const send = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'send')!;
  Object.defineProperty(XMLHttpRequest.prototype, 'send', { ...send, writable: false });
  try {
    expectUnknown(await build().getNetworkRequests!({}), 'CAPTURE_UNAVAILABLE');
  } finally {
    Object.defineProperty(XMLHttpRequest.prototype, 'send', send);
  }
});

it('still throws for an idle config that is wrong on any page', () => {
  expect(() => build({ idleDetection: { network: { ignorePatterns: ['['] } } })).toThrow();
});
