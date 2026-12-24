/**
 * ARMING: what the provider watches the page with runs for as long as the app
 * is on the page, and no longer.
 *
 * In development, React's StrictMode cleans up the effects of what it has just
 * mounted and runs them again (React 19 leaves out what it hydrates). The provider
 * took its trackers down in that clean-up and never started them again. The bridge
 * then answered "no errors", "no toasts" and "no navigation", whatever happened. An
 * `<Activity>` did the same in production: it cleans the effects up when it hides
 * the app and runs them again when it shows it.
 *
 * It enters where a host enters: it renders the real provider and does what an
 * app does. What the trackers noticed is read from `window.__UI_BRIDGE__`, where
 * the relay's commands read it.
 */

import { Activity, StrictMode, useEffect, type ReactNode } from 'react';
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, waitFor } from '@testing-library/react';
import { UIBridgeProvider } from '../UIBridgeProvider';
import { useUIBridge } from '../useUIBridge';
import type { UIBridgeInternals } from '../UIBridgeProviderInit';
import { resetGlobalRegistry } from '../../core/registry';
import { bridgeGlobal, setBridgeGlobal } from '../../core/__fixtures__/bridge-global';
import type { NavigationEntry, RenderLogEntry } from '../../render-log/snapshot';

const answers204: typeof fetch = async () => new Response(null, { status: 204 });
const { pushState, replaceState } = history;
const ownFetch = Object.getOwnPropertyDescriptor(window, 'fetch');

/** Put a method of the page in place, as the page's own script would. */
function define(target: object, name: string, value: unknown, writable = true): void {
  Object.defineProperty(target, name, { configurable: true, writable, value });
}

beforeEach(() => {
  resetGlobalRegistry();
  setBridgeGlobal(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  define(window, 'fetch', answers204);
  history.replaceState(null, '', '/');
});

afterEach(async () => {
  await act(async () => cleanup());
  define(history, 'pushState', pushState);
  define(history, 'replaceState', replaceState);
  if (ownFetch) Object.defineProperty(window, 'fetch', ownFetch);
  else Reflect.deleteProperty(window, 'fetch');
  document.body.replaceChildren();
  vi.restoreAllMocks();
  resetGlobalRegistry();
  setBridgeGlobal(undefined);
});

/** What the bridge publishes for the page, as the relay reads it. */
type Published = Pick<
  UIBridgeInternals,
  'registry' | 'navigationTracker' | 'shortcutTracker' | 'toastCapture'
> & {
  browserCapture: NonNullable<UIBridgeInternals['browserCapture']>;
  providers: string[];
};
const published = () => bridgeGlobal() as Published;

/** The methods of the page that the provider's trackers replace while they run. */
const pageMethods = () => ({
  fetch: window.fetch,
  error: console.error,
  warn: console.warn,
  pushState: history.pushState,
  replaceState: history.replaceState,
});

let bridge: ReturnType<typeof useUIBridge> | null = null;
function App() {
  bridge = useUIBridge();
  return <p>Orders</p>;
}

/** An app logs an error, goes to another page, and shows a toast and a shortcut. */
async function work(mark: string): Promise<void> {
  await act(async () => {
    console.error(`error ${mark}`);
    history.pushState(null, '', `/${mark}`);
    const toast = document.createElement('div');
    toast.setAttribute('data-sonner-toast', '');
    toast.textContent = `toast ${mark}`;
    const button = document.createElement('button');
    button.setAttribute('aria-keyshortcuts', 'Control+S');
    button.textContent = `save ${mark}`;
    document.body.append(toast, button);
  });
  // The toast capture looks at the page in a timeout of its own. Without this wait a
  // read can come before it, and find no toast although the capture still runs.
  await new Promise((resolve) => setTimeout(resolve));
}

/** How often each tracker has noticed what {@link work} did. */
function noticed(mark: string) {
  const { browserCapture, navigationTracker, shortcutTracker, toastCapture } = published();
  const here = (url: string) => url.endsWith(`/${mark}`);
  return {
    errors: browserCapture
      .getByType('console')
      .filter((e) => e.type === 'console' && e.message === `error ${mark}`).length,
    captured: browserCapture
      .getByType('navigation')
      .filter((e) => e.type === 'navigation' && here(e.to)).length,
    navigations: navigationTracker.getRecentNavigations().filter((n) => here(n.to)).length,
    toasts: toastCapture.getActive().filter((t) => t.message === `toast ${mark}`).length,
    shortcuts: shortcutTracker.getShortcuts().filter((s) => s.description === `save ${mark}`)
      .length,
  };
}
const ONCE = { errors: 1, captured: 1, navigations: 1, toasts: 1, shortcuts: 1 };
const NEVER = { errors: 0, captured: 0, navigations: 0, toasts: 0, shortcuts: 0 };

const Plain = ({ children }: { children: ReactNode }) => <>{children}</>;
const PAGES = [
  ['an ordinary page', Plain],
  ['a page in StrictMode', StrictMode],
] as const;

it.each(PAGES)('on %s, each tracker notices what the app does, once', async (_, Mode) => {
  const onBrowserEvent = vi.fn();
  const changes = vi.fn();
  render(
    <Mode>
      <UIBridgeProvider onBrowserEvent={onBrowserEvent}>
        <App />
      </UIBridgeProvider>
    </Mode>
  );
  bridge?.registry?.on('navigation:change', changes);

  await work('orders');
  await waitFor(() => expect(noticed('orders')).toEqual(ONCE));
  expect(changes).toHaveBeenCalledTimes(1);
  expect(onBrowserEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'error orders' }));
  expect(published().providers).toEqual(
    expect.arrayContaining(['UIBridgeProvider', 'BrowserCapture', 'NavigationTracker'])
  );
});

it('in StrictMode, a request that the app began during the mount is recorded when it fails', async () => {
  const fail: Array<(reason: Error) => void> = [];
  define(window, 'fetch', () => new Promise((_, reject) => fail.push(reject)));
  const load = () => void window.fetch('https://orders.test/list').catch(() => {});
  function Loader() {
    useEffect(load, []);
    return null;
  }
  render(
    <StrictMode>
      <UIBridgeProvider>
        <Loader />
      </UIBridgeProvider>
    </StrictMode>
  );
  expect(fail).toHaveLength(2); // React runs the effect twice

  await act(async () => fail.forEach((reject) => reject(new TypeError('connection lost'))));
  expect(published().browserCapture.getByType('network')).toHaveLength(2);
});

it.each(PAGES)('on %s, the page has its own methods back after the unmount', async (_, Mode) => {
  const own = pageMethods();
  const onBrowserEvent = vi.fn();
  const view = render(
    <Mode>
      <UIBridgeProvider features={{ renderLog: true }} onBrowserEvent={onBrowserEvent}>
        <App />
      </UIBridgeProvider>
    </Mode>
  );
  await act(async () => {}); // the render log starts a microtask after the mount
  for (const [name, method] of Object.entries(pageMethods())) {
    expect(method, name).not.toBe(Reflect.get(own, name));
  }

  await act(async () => view.unmount());
  expect(pageMethods()).toEqual(own);
  await work('elsewhere');
  expect(noticed('elsewhere')).toEqual(NEVER);
  expect(published().providers).toEqual([]);
  published().browserCapture.reportReactError(new Error('late'), {});
  expect(onBrowserEvent).not.toHaveBeenCalled();
});

it.each(PAGES)('on %s, the render log runs while its feature is on', async (_, Mode) => {
  const app = (renderLog: boolean) => (
    <Mode>
      <UIBridgeProvider features={{ renderLog }}>
        <App />
      </UIBridgeProvider>
    </Mode>
  );
  const view = render(app(true));
  const visited: string[] = [];
  for (const [path, renderLog] of [
    ['on', true],
    ['off', false],
    ['on-again', true],
  ] as const) {
    await act(async () => view.rerender(app(renderLog)));
    await work(path);
    await waitFor(() => expect(noticed(path)).toEqual(ONCE)); // the trackers run on
  }
  for (const entry of (await bridge?.getRenderLogEntries()) as RenderLogEntry[]) {
    if (entry.type !== 'navigation') continue;
    visited.push(new URL((entry as NavigationEntry).data.to).pathname);
  }
  expect(visited).toEqual(['/on', '/on-again']);
});

it('with a provider inside another, the page has the trackers of the inner one after the mount', async () => {
  render(
    <UIBridgeProvider>
      <UIBridgeProvider>
        <App />
      </UIBridgeProvider>
    </UIBridgeProvider>
  );
  await act(async () => {});
  expect(bridge?.registry).toBeTruthy();
  expect(published().registry).toBe(bridge?.registry);
});

/** Apps that an `<Activity>` each hides and shows, with a provider and a render log of their own. */
function Screens({ mounted, shown = '' }: { mounted: string[]; shown?: string }) {
  return mounted.map((name) => (
    <Activity key={name} mode={shown.includes(name) ? 'visible' : 'hidden'}>
      <UIBridgeProvider features={{ renderLog: true }} onBrowserEvent={onScreenEvent}>
        <App />
      </UIBridgeProvider>
    </Activity>
  ));
}
const onScreenEvent = vi.fn();

it('an <Activity> stops the trackers when it hides the app, and starts them when it shows it', async () => {
  const own = pageMethods();
  const view = render(<Screens mounted={['a']} shown="a" />);
  const show = (shown?: string) =>
    act(async () => view.rerender(<Screens mounted={['a']} shown={shown} />));
  await work('first');
  await waitFor(() => expect(noticed('first')).toEqual(ONCE));

  for (const round of [1, 2]) {
    await show(undefined);
    expect(pageMethods()).toEqual(own);
    expect(published().providers).toEqual([]);
    await work(`hidden-${round}`);
    expect(noticed(`hidden-${round}`)).toEqual(NEVER);

    await show('a');
    expect(published().providers).toContain('BrowserCapture');
    onScreenEvent.mockClear();
    await work(`shown-${round}`);
    await waitFor(() => expect(noticed(`shown-${round}`)).toEqual(ONCE));
    expect(onScreenEvent).toHaveBeenCalledWith(
      expect.objectContaining({ message: `error shown-${round}` })
    );
  }
  expect(noticed('first')).toMatchObject({ errors: 1, navigations: 1, toasts: 1 });
});

it('two apps that take turns do not pile their patches up, and the page has the shown one', async () => {
  const view = render(<Screens mounted={['a']} shown="a" />);
  const first = published().browserCapture;
  const show = (shown?: string) =>
    act(async () => view.rerender(<Screens mounted={['a', 'b']} shown={shown} />));
  await show('b');
  const second = published().browserCapture;
  expect(second).not.toBe(first);

  await show('a');
  await show(undefined);
  const settled = pageMethods();
  for (const shown of ['b', 'a', 'b']) {
    await show(shown);
    expect(published().browserCapture).toBe(shown === 'a' ? first : second);
  }
  await work('turns');
  await waitFor(() => expect(noticed('turns')).toEqual(ONCE));
  await show(undefined);
  expect(pageMethods()).toEqual(settled);
});

it('an app whose capture cannot start again leaves the page the one that records', async () => {
  const view = render(<Screens mounted={['a']} shown="a" />);
  const show = (shown: string) =>
    act(async () => view.rerender(<Screens mounted={['a', 'b']} shown={shown} />));
  await show('b');
  const recording = published().browserCapture;
  define(window, 'fetch', window.fetch, false);

  await show('ab');
  expect(published().browserCapture).toBe(recording);
  await work('beside');
  await waitFor(() => expect(noticed('beside')).toEqual(ONCE));
});

it('a provider that replaces another is the one the page has and lists', async () => {
  const view = render(<UIBridgeProvider key="one">one</UIBridgeProvider>);
  const before = published().browserCapture;
  await act(async () => view.rerender(<UIBridgeProvider key="two">two</UIBridgeProvider>));

  expect(published().browserCapture).not.toBe(before);
  expect(before.isInstalled).toBe(false);
  expect(published().providers).toContain('BrowserCapture');
  await work('replaced');
  await waitFor(() => expect(noticed('replaced')).toEqual(ONCE));
});

it.each([
  ['fetch', { navigations: 1 }, ['its browser capture again']],
  [
    'history',
    { navigations: 0 },
    ['its browser capture again', 'all its trackers again', 'its render log'],
  ],
] as const)(
  'an app shown again on a page that has locked its %s since stays there, with the trackers that can run',
  async (locked, { navigations }, notStarted) => {
    const view = render(<Screens mounted={['a']} shown="a" />);
    await act(async () => view.rerender(<Screens mounted={['a']} />));
    if (locked === 'fetch') define(window, 'fetch', answers204, false);
    else define(history, 'pushState', pushState, false);

    await act(async () => view.rerender(<Screens mounted={['a']} shown="a" />));
    expect(view.getByText('Orders').style.display).toBe('');
    expect(vi.mocked(console.info).mock.calls).toEqual(
      notStarted.map((what) => [
        `[ui-bridge] the provider could not start ${what}:`,
        expect.any(TypeError),
      ])
    );
    expect(published().browserCapture.isInstalled).toBe(false);
    expect(published().providers).not.toContain('BrowserCapture');
    await work('locked');
    await waitFor(() =>
      expect(noticed('locked')).toEqual({ ...NEVER, navigations, toasts: 1, shortcuts: 1 })
    );
  }
);
