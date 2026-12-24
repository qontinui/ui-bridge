/**
 * `watchHistory` is how every instrument watches the page's session history. It
 * can stop and start again, it gives the page its own methods back, and it never
 * takes a wrapper off that somebody else put on top.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchHistory } from './watch-history';

const { pushState, replaceState } = history;

beforeEach(() => {
  history.replaceState(null, '', '/start');
});

afterEach(() => {
  Object.defineProperty(history, 'pushState', {
    configurable: true,
    writable: true,
    value: pushState,
  });
  Object.defineProperty(history, 'replaceState', {
    configurable: true,
    writable: true,
    value: replaceState,
  });
});

/** The page makes a method of its `history` read-only, as it is now. */
function lock(method: 'pushState' | 'replaceState'): void {
  Object.defineProperty(history, method, {
    configurable: true,
    writable: false,
    value: history[method],
  });
}

const goBack = () => window.dispatchEvent(new PopStateEvent('popstate'));

it('reports each change of the session history, once the page has moved', () => {
  const seen: string[] = [];
  const stop = watchHistory((change) => seen.push(`${change} ${location.pathname}`));

  history.pushState(null, '', '/orders');
  history.replaceState(null, '', '/orders/7');
  goBack();
  const push = history.pushState;
  push(null, '', '/done'); // called without its object, as some code does
  stop();

  expect(seen).toEqual(['push /orders', 'replace /orders/7', 'pop /orders/7', 'push /done']);
});

it('gives the page its own methods back when it stops, and can start again', () => {
  const onChange = vi.fn();
  for (const round of [1, 2, 3]) {
    const stop = watchHistory(onChange);
    history.pushState(null, '', `/watched-${round}`);
    expect(onChange).toHaveBeenCalledTimes(round);

    stop();
    expect(history.pushState).toBe(pushState);
    expect(history.replaceState).toBe(replaceState);
    goBack();
    expect(onChange).toHaveBeenCalledTimes(round);
  }
});

it.each([
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
])('three watchers can stop in the order %i, %i, %i', async (...order) => {
  // Another entry point of the package has a copy of this module of its own.
  vi.resetModules();
  const other = await import('./watch-history');
  expect(other.watchHistory).not.toBe(watchHistory);

  const seen = [0, 0, 0];
  const stops = [watchHistory, other.watchHistory, watchHistory].map((watch, i) =>
    watch(() => seen[i]++)
  );
  for (const [stopped, i] of order.entries()) {
    history.pushState(null, '', `/${stopped}-stopped`);
    stops[i]();
  }
  // Each has seen what came until it stopped, and the page has its own methods back.
  expect(order.map((i) => seen[i])).toEqual([1, 2, 3]);
  expect(history.pushState).toBe(pushState);
  expect(history.replaceState).toBe(replaceState);
});

it('leaves a wrapper on top of it alone when it stops, and only forwards from below', () => {
  const onChange = vi.fn();
  const stop = watchHistory(onChange);
  const below = history.pushState;
  const router: History['pushState'] = (...args) => below.apply(history, args);
  history.pushState = router;

  stop();
  expect(history.pushState).toBe(router);
  expect(history.replaceState).toBe(replaceState); // nothing was on top of this one
  history.pushState(null, '', '/routed');
  expect(location.pathname).toBe('/routed');
  expect(onChange).not.toHaveBeenCalled();
});

it('throws, and changes nothing, on a page that has locked one of the two methods', () => {
  lock('replaceState');
  const onChange = vi.fn();

  expect(() => watchHistory(onChange)).toThrow(TypeError);
  expect(history.pushState).toBe(pushState);
  goBack();
  expect(onChange).not.toHaveBeenCalled();
});

it('stops quietly on a page that has locked the methods since', () => {
  const onChange = vi.fn();
  const stop = watchHistory(onChange);
  lock('pushState');

  expect(stop).not.toThrow();
  expect(history.replaceState).toBe(replaceState); // the other one still comes off
  history.pushState(null, '', '/still-works');
  expect(location.pathname).toBe('/still-works');
  expect(onChange).not.toHaveBeenCalled();
});

it('says what it misses where the page ignores that a method is replaced, and sees the rest', () => {
  const told = vi.spyOn(console, 'info').mockImplementation(() => {});
  Object.defineProperty(history, 'pushState', {
    configurable: true,
    get: () => pushState,
    set: () => {},
  });
  const seen: string[] = [];
  const stop = watchHistory((change) => seen.push(`${change} ${location.pathname}`));
  history.pushState(null, '', '/missed');
  history.replaceState(null, '', '/seen');
  stop();

  expect(seen).toEqual(['replace /seen']);
  expect(told).toHaveBeenCalledTimes(1);
  expect(told).toHaveBeenCalledWith(expect.stringContaining('navigations are missed'), 'pushState');
  told.mockRestore();
});
