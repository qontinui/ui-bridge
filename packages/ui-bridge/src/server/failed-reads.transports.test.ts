/**
 * A page command that failed answers `success: false` and a code over the
 * relay, as the in-process handlers do: never a success whose payload holds
 * the error.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { relayIntoListener } from '../react/__tests__/relay-into-listener';
import { __resetRelayForTest } from '../react/commandHandlers';
import { getGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { createHandlers } from './handlers';

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  __resetRelayForTest();
});

const DOORS = {
  relay: relayIntoListener,
  'in-process': () =>
    createHandlers(getGlobalRegistry(), new DefaultActionExecutor(getGlobalRegistry()), {
      idleDetection: false,
    }),
};

describe.each(Object.entries(DOORS))('%s', (_door, open) => {
  it('getNetworkRequest: an id no request has', async () => {
    expect(await open().getNetworkRequest('req-none')).toMatchObject({
      success: false,
      error: 'Request not found: req-none',
      code: 'UB-ELEM-NOT-FOUND',
    });
  });

  it('getElementStateStyles: an id no element has', async () => {
    expect(await open().getElementStateStyles('no-such', {})).toMatchObject({
      success: false,
      error: 'Element not found: no-such',
      code: 'UB-ELEM-NOT-FOUND',
    });
  });
});

describe.each(Object.entries(DOORS))('%s · getClipboard', (_door, open) => {
  const stubClipboard = (readText: () => Promise<string>) =>
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } });

  afterEach(() => void Reflect.deleteProperty(navigator, 'permissions'));

  it('a denied read is refused, not "not found" and not a success', async () => {
    stubClipboard(() => Promise.reject(new DOMException('denied', 'NotAllowedError')));
    expect(await open().getClipboard()).toMatchObject({
      success: false,
      error: expect.stringMatching(/denied/),
      code: 'UB-ACTION-REJECTED',
    });
  });

  it('a permission that is denied is refused', async () => {
    stubClipboard(() => Promise.reject(new DOMException('denied', 'NotAllowedError')));
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: async () => ({ state: 'denied' }) },
    });
    expect(await open().getClipboard()).toMatchObject({
      success: false,
      code: 'UB-ACTION-REJECTED',
    });
  });

  it('a page without a clipboard says it has none', async () => {
    expect(await open().getClipboard()).toMatchObject({
      success: false,
      code: 'UB-UNSUPPORTED-ACTION',
    });
  });

  it('a denied write is refused', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
      },
    });
    expect(await open().setClipboard({ text: 'x' })).toMatchObject({
      success: false,
      code: 'UB-ACTION-REJECTED',
    });
  });

  it('an empty clipboard is still a success', async () => {
    stubClipboard(() => Promise.resolve(''));
    expect(await open().getClipboard()).toMatchObject({ success: true, data: { text: '' } });
  });
});
