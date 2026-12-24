/**
 * The render log watches the page's navigation between its start and its stop,
 * and it can be started again: React's StrictMode does so right after a mount.
 */

import { expect, it, vi } from 'vitest';
import { createRenderLogManager, type NavigationEntry } from './snapshot';

it('logs each navigation once however often it was started, and none after it has stopped', async () => {
  const { pushState, replaceState } = history;
  history.replaceState(null, '', '/start');
  const log = createRenderLogManager({ captureChanges: false });
  const navigations = async () =>
    ((await log.getEntries({ type: 'navigation' })) as NavigationEntry[]).map(
      ({ data }) => `${data.navigationType} ${new URL(data.to).pathname}`
    );
  log.start();
  log.stop();
  log.start();

  history.pushState(null, '', '/orders');
  history.replaceState(null, '', '/orders/7');
  expect(await navigations()).toEqual(['push /orders', 'replace /orders/7']);

  log.stop();
  expect(history.pushState).toBe(pushState);
  expect(history.replaceState).toBe(replaceState);
  history.pushState(null, '', '/elsewhere');
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(await navigations()).toHaveLength(2);
});

it('starts nothing on a page that has locked its history, and starts once the page allows it', async () => {
  const { pushState } = history;
  const lock = (locked: boolean) =>
    Object.defineProperty(history, 'pushState', {
      configurable: true,
      writable: !locked,
      value: pushState,
    });
  const observe = vi.spyOn(MutationObserver.prototype, 'observe');
  const log = createRenderLogManager();

  lock(true);
  expect(() => log.start()).toThrow(TypeError);
  expect(observe).not.toHaveBeenCalled();
  expect(await log.getEntries()).toEqual([]);

  lock(false);
  log.start();
  history.pushState(null, '', '/allowed');
  log.stop();
  expect(observe).toHaveBeenCalledTimes(1);
  expect(await log.getEntries({ type: 'navigation' })).toHaveLength(1);
  observe.mockRestore();
});
