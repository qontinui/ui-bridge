/**
 * Replacing a method of the page's own objects, and saying so where the page
 * does not let it be replaced.
 *
 * The case that hides is a setter that ignores what it is given: the assignment
 * does nothing and does not throw. An instrument that took it for done would
 * report that the page makes no requests, so the last tests ask each of the SDK's
 * instruments for requests in turn. The relay's own and the console capture have
 * their tests beside them.
 */

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { putBackMethods, replaceMethod } from './replace-method';
import { BrowserEventCapture } from '../debug/browser-capture';
import { NetworkChainTracker } from '../debug/network-chain';
import { NetworkIdleDetector } from '../idle/network-idle';
import { NetworkRequestTracker } from '../network/tracker';
import { installStubFetchInterceptor } from '../network/stubs';

type Page = { greet: () => string };
const own = () => 'own';
const replacement = () => 'replacement';

describe('replaceMethod', () => {
  it('replaces the method, and what it returns puts the original back', () => {
    const page: Page = { greet: own };
    const putBack = replaceMethod(page, 'greet', replacement);
    expect(page.greet()).toBe('replacement');
    putBack();
    expect(page.greet).toBe(own);
  });

  it.each<[string, PropertyDescriptor]>([
    ['is read-only', { value: own, writable: false }],
    ['has a getter alone', { get: () => own }],
    ['has a setter that ignores what it is given', { get: () => own, set: () => {} }],
  ])('throws where the property %s, and leaves it as it was', (_how, descriptor) => {
    const page = Object.defineProperty<Page>({ greet: own }, 'greet', descriptor);
    expect(() => replaceMethod(page, 'greet', replacement)).toThrow(TypeError);
    expect(page.greet).toBe(own);
  });

  it('takes a setter that wraps what it is given for a replacement', () => {
    let current: () => string = own;
    const page = Object.defineProperty<Page>({ greet: own }, 'greet', {
      get: () => current,
      set: (next: () => string) => {
        current = () => `wrapped ${next()}`;
      },
    });
    replaceMethod(page, 'greet', replacement);
    expect(page.greet()).toBe('wrapped replacement');
  });
});

describe('putBackMethods', () => {
  it('puts back the newest first, so a method replaced twice ends as it was', () => {
    const page: Page = { greet: own };
    const undo = [
      replaceMethod(page, 'greet', replacement),
      replaceMethod(page, 'greet', () => 'second'),
    ];
    putBackMethods(undo);
    expect(page.greet).toBe(own);
    expect(undo).toEqual([]);
  });

  it('those that cannot be put back do not stop the others, and can be tried again in order', () => {
    const page: Page = { greet: own };
    const locked = (what: string) => () => {
      throw new TypeError(`${what} is locked`);
    };
    const [older, newer] = [locked('older'), locked('newer')];
    const undo = [older, replaceMethod(page, 'greet', replacement), newer];

    expect(() => putBackMethods(undo)).toThrow('newer is locked');
    expect(page.greet).toBe(own);
    expect(undo).toHaveLength(2);
    expect(undo[0]).toBe(older);
    expect(undo[1]).toBe(newer);
  });
});

const ownFetch = Object.getOwnPropertyDescriptor(window, 'fetch');
afterEach(() => {
  if (ownFetch) Object.defineProperty(window, 'fetch', ownFetch);
  else Reflect.deleteProperty(window, 'fetch');
});

describe('on a page whose fetch ignores being replaced', () => {
  beforeEach(() => {
    const pageFetch: typeof fetch = async () => new Response(null, { status: 204 });
    Object.defineProperty(window, 'fetch', {
      configurable: true,
      get: () => pageFetch,
      set: () => {},
    });
  });

  it.each<[string, () => void]>([
    ['the browser capture', () => new BrowserEventCapture().install()],
    ['the request tracker', () => new NetworkRequestTracker().install()],
    ['the idle detector', () => new NetworkIdleDetector().install()],
    ['the chain tracker', () => new NetworkChainTracker().install()],
    ['the stub matcher', installStubFetchInterceptor],
  ])('%s throws instead of taking itself for installed', (_what, install) => {
    expect(install).toThrow(TypeError);
  });
});

const xhr = XMLHttpRequest.prototype;
const pageMethods = () => [window.fetch, xhr.open, xhr.setRequestHeader, xhr.send];

it.each([
  ['the request tracker', 'open', () => new NetworkRequestTracker().install()],
  ['the request tracker', 'send', () => new NetworkRequestTracker().install()],
  ['the idle detector', 'open', () => new NetworkIdleDetector().install()],
  ['the idle detector', 'send', () => new NetworkIdleDetector().install()],
  ['the chain tracker', 'open', () => new NetworkChainTracker().install()],
  ['the chain tracker', 'setRequestHeader', () => new NetworkChainTracker().install()],
  ['the chain tracker', 'send', () => new NetworkChainTracker().install()],
] as const)(
  '%s throws, and patches nothing, on a page whose XMLHttpRequest ignores a new `%s`',
  (_what, key, install) => {
    const own = pageMethods();
    const original = Object.getOwnPropertyDescriptor(xhr, key)!;
    Object.defineProperty(xhr, key, {
      configurable: true,
      get: () => original.value,
      set: () => {},
    });
    try {
      expect(install).toThrow(TypeError);
      expect(pageMethods()).toEqual(own);
    } finally {
      Object.defineProperty(xhr, key, original);
    }
  }
);

it('the chain tracker gives the page its own methods back, if need be on a second try', () => {
  const own = pageMethods();
  const tracker = new NetworkChainTracker();
  tracker.install();
  for (const [i, method] of pageMethods().entries()) expect(method).not.toBe(own[i]);

  const lockFetch = (writable: boolean) =>
    Object.defineProperty(window, 'fetch', { configurable: true, writable, value: window.fetch });
  lockFetch(false);
  expect(() => tracker.uninstall()).toThrow(TypeError);
  lockFetch(true);
  tracker.uninstall();
  expect(pageMethods()).toEqual(own);
});
