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

describe('relay · getClipboard', () => {
  const stubClipboard = (readText: () => Promise<string>) =>
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } });

  it('a denied read is refused, not "not found" and not a success', async () => {
    stubClipboard(() => Promise.reject(new DOMException('denied', 'NotAllowedError')));
    expect(await relayIntoListener().getClipboard()).toMatchObject({
      success: false,
      error: 'Clipboard access denied',
      code: 'UB-ACTION-REJECTED',
    });
  });

  it('an empty clipboard is still a success', async () => {
    stubClipboard(() => Promise.resolve(''));
    expect(await relayIntoListener().getClipboard()).toMatchObject({
      success: true,
      data: { text: '' },
    });
  });
});
