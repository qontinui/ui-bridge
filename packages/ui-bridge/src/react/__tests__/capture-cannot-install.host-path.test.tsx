/**
 * ARMING: an app that mounts `UIBridgeProvider` stays on the screen where the
 * browser capture cannot be installed.
 *
 * The provider installs its capture in its first render, and the capture
 * replaces `window.fetch`. Where a page has a `fetch` that cannot be replaced
 * (another script made it read-only, say), that assignment throws. It used to
 * throw out of the render, so the host lost its whole app to a diagnostic it
 * never asked for. The injected runtime already survived the same failure.
 *
 * A capture that another provider installed in time is left alone, and what it
 * recorded stays readable after it stopped: a crash of the app unmounts the
 * provider with it, and what led there is in that capture. What the relay's
 * commands do on such a page is in `../commandHandlers.lockedFetch.relay.test.ts`.
 *
 * It enters where a host enters: it renders the real provider, with nothing
 * mocked but the page's own `fetch`.
 */

import { useState } from 'react';
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, act } from '@testing-library/react';
import { UIBridgeProvider } from '../UIBridgeProvider';
import { executeCommand, type BridgeAccess } from '../commandHandlers';
import { useUIBridge } from '../useUIBridge';
import { resetGlobalRegistry } from '../../core/registry';
import { bridgeGlobal, setBridgeGlobal } from '../../core/__fixtures__/bridge-global';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
let ownFetch: PropertyDescriptor | undefined;

beforeEach(() => {
  resetGlobalRegistry();
  setBridgeGlobal(undefined);
  ownFetch = Object.getOwnPropertyDescriptor(window, 'fetch');
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  try {
    cleanup();
  } finally {
    if (ownFetch) Object.defineProperty(window, 'fetch', ownFetch);
    else Reflect.deleteProperty(window, 'fetch');
    vi.restoreAllMocks();
    resetGlobalRegistry();
    setBridgeGlobal(undefined);
  }
});

const answers204: typeof fetch = async () => new Response(null, { status: 204 });

/** From here on, the page's `fetch` is a getter alone: assigning to it throws. */
function lockFetch(pageFetch: typeof fetch = answers204): typeof fetch {
  Object.defineProperty(window, 'fetch', { configurable: true, get: () => pageFetch });
  return pageFetch;
}

/** A page whose `fetch` can be replaced, as on any ordinary page. */
function ordinaryFetch(): typeof fetch {
  Object.defineProperty(window, 'fetch', {
    configurable: true,
    writable: true,
    value: answers204,
  });
  return answers204;
}

let bridge: ReturnType<typeof useUIBridge> | null = null;
function App() {
  bridge = useUIBridge();
  return <button type="button">Save draft</button>;
}

/** The app in its provider: its button, registered as `save`, and the clicks it receives. */
function renderApp() {
  const view = render(
    <UIBridgeProvider>
      <App />
    </UIBridgeProvider>
  );
  const button = screen.getByRole('button', { name: 'Save draft' });
  const clicked = vi.fn();
  button.addEventListener('click', clicked);
  act(() => {
    bridge?.registry?.registerElement('save', button, { type: 'button', label: 'Save draft' });
  });
  return { view, clicked };
}

/** A command as the relay runs it in the page. */
const relayed = (action: string, payload: Record<string, unknown> = {}) =>
  act(() => executeCommand(action, payload, emptyBridge));

const unknown = (errorCode: string) => ({ success: false, failureDetails: { errorCode } });

it('the host app renders, and works with the bridge, where window.fetch cannot be replaced', async () => {
  const pageFetch = lockFetch();
  const pageError = console.error;
  const onBrowserEvent = vi.fn();

  const view = render(
    <UIBridgeProvider onBrowserEvent={onBrowserEvent}>
      <App />
    </UIBridgeProvider>
  );

  const button = screen.getByRole('button', { name: 'Save draft' });
  expect(window.fetch).toBe(pageFetch);
  expect(console.error).toBe(pageError); // the capture undid what it had patched
  // The page hears of it, but not as one of its own errors or warnings.
  expect(info).toHaveBeenCalledWith(
    expect.stringContaining('the provider could not install its browser capture'),
    expect.any(TypeError)
  );
  expect(warn).not.toHaveBeenCalled();

  const clicked = vi.fn();
  button.addEventListener('click', clicked);
  const result = await act(async () => {
    bridge?.registry?.registerElement('save', button, { type: 'button', label: 'Save draft' });
    return bridge?.executeAction('save', { action: 'click' });
  });
  // The answer says that nobody watched what the click caused in the browser.
  expect(result).toMatchObject({ success: true, browserEventsMeasured: false });
  expect(clicked).toHaveBeenCalledTimes(1);

  view.unmount(); // and its cleanup has nothing to uninstall
});

it.each<[string, PropertyDescriptor]>([
  ['read-only', { value: answers204, writable: false }],
  [
    'behind a setter that throws',
    {
      get: () => answers204,
      set: () => {
        throw new TypeError('fetch is locked');
      },
    },
  ],
  ['behind a setter that ignores what it is given', { get: () => answers204, set: () => {} }],
])('the host app renders where window.fetch is %s', async (_how, descriptor) => {
  Object.defineProperty(window, 'fetch', { configurable: true, ...descriptor });
  renderApp();
  expect(info).toHaveBeenCalledTimes(1);
  expect(await relayed('getHealthReport')).toMatchObject(unknown('CAPTURE_UNAVAILABLE'));
});

it('the host app renders there even where the page has no usable console', () => {
  lockFetch();
  info.mockImplementation(() => {
    throw new Error('this page has no console.info');
  });
  renderApp();
  expect(info).toHaveBeenCalled();
});

it('a read of the browser events there answers UNKNOWN, not "none"', async () => {
  lockFetch();
  render(
    <UIBridgeProvider>
      <App />
    </UIBridgeProvider>
  );

  const root = bridgeGlobal() as { browserCapture?: unknown; providers?: string[] };
  expect(root.browserCapture).toBeUndefined();
  expect(root.providers).not.toContain('BrowserCapture');
  for (const read of ['getBrowserEvents', 'getConsoleErrors', 'getHealthReport']) {
    expect(await relayed(read), read).toMatchObject(unknown('CAPTURE_UNAVAILABLE'));
  }
  expect(await relayed('clearConsoleErrors')).toMatchObject({ cleared: false });
});

it('a provider that cannot install its capture leaves the one that still records', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  ordinaryFetch();
  const { view: first } = renderApp();
  lockFetch(window.fetch); // the page locks it once the first provider is in place

  render(<UIBridgeProvider>a second app</UIBridgeProvider>);
  console.error('logged with both providers mounted');
  const logged = [{ message: 'logged with both providers mounted' }];
  const read = await relayed('getConsoleErrors');
  expect(read).toMatchObject({ errors: logged });
  expect(read).not.toHaveProperty('recording');
  expect((bridgeGlobal() as { providers?: string[] }).providers).toContain('BrowserCapture');

  // Once the first provider is gone its capture records nothing more. What it
  // recorded is still told, and marked; that it holds nothing is not "no errors".
  await act(async () => first.unmount());
  render(<UIBridgeProvider>a third app</UIBridgeProvider>);
  expect((bridgeGlobal() as { providers?: string[] }).providers).not.toContain('BrowserCapture');
  expect(await relayed('getConsoleErrors')).toMatchObject({ errors: logged, recording: false });
  await relayed('clearConsoleErrors');
  expect(await relayed('getConsoleErrors')).toMatchObject(unknown('CAPTURE_UNAVAILABLE'));
  expect(await relayed('getHealthReport')).toMatchObject(unknown('CAPTURE_UNAVAILABLE'));
});

it('after a crash took the app and its provider away, what led there can still be read', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  ordinaryFetch();
  let crash = () => {};
  function Fragile() {
    const [broken, setBroken] = useState(false);
    crash = () => setBroken(true);
    if (broken) throw new Error('the orders list is not an array');
    return <p>Orders</p>;
  }
  const { container } = render(
    <UIBridgeProvider>
      <Fragile />
    </UIBridgeProvider>
  );
  console.error('GET /orders answered an object');
  await expect(act(async () => crash())).rejects.toThrow('the orders list is not an array');
  expect(container.innerHTML).toBe('');

  const held = expect.arrayContaining([
    expect.objectContaining({ message: 'GET /orders answered an object' }),
  ]);
  expect(await relayed('getHealthReport')).toMatchObject({
    status: expect.not.stringMatching('healthy'),
    recording: false,
  });
  expect(await relayed('getErrorReport')).toMatchObject({ recentErrors: held, recording: false });
});

it('control: where window.fetch can be replaced, the capture is installed and read', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const pageFetch = ordinaryFetch();
  const { clicked } = renderApp();

  expect(window.fetch).not.toBe(pageFetch);
  expect(info).not.toHaveBeenCalled();
  expect(await relayed('getHealthReport')).toMatchObject({
    status: 'healthy',
    breakdown: { crashes: 0, errors: 0 },
  });

  clicked.mockImplementation(() => console.error('the click failed'));
  const result = await act(async () => bridge?.executeAction('save', { action: 'click' }));
  expect(result?.consoleErrors?.map((e) => e.message)).toEqual(['the click failed']);
  expect(result).not.toHaveProperty('browserEventsMeasured');
  expect(await relayed('clearConsoleErrors')).toMatchObject({ cleared: true });
});
