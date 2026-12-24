/**
 * The relay's commands on a page whose `fetch` cannot be replaced.
 *
 * The relay replaces `window.fetch` on first use, in two places: the network
 * tracker behind its idle detector and its timeline, and the interceptor behind
 * `getNetworkRequests` and the stubs. Where the page has locked its `fetch` (a
 * getter alone, or read-only), that assignment throws. An element action then
 * failed with "Cannot set property fetch" before it ran, and the second read of
 * the page's requests answered "none".
 *
 * A command that needs the page's requests now answers UNKNOWN there, on every
 * call. Every other one works as it does on any page, with one difference that
 * its answer states: a diff without a timeline has no idle detector to settle
 * on, so it waits a fixed time.
 */

import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from './commandHandlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

const relayed = (action: string, payload: Record<string, unknown> = {}) =>
  executeCommand(action, payload, emptyBridge);

const unknown = (errorCode: string) => ({ success: false, failureDetails: { errorCode } });

let ownFetch: PropertyDescriptor | undefined;

beforeEach(() => {
  __resetRelayForTest();
  resetGlobalRegistry();
  ownFetch = Object.getOwnPropertyDescriptor(window, 'fetch');
  const pageFetch: typeof fetch = async () => new Response(null, { status: 204 });
  Object.defineProperty(window, 'fetch', { configurable: true, get: () => pageFetch });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  try {
    __resetRelayForTest();
  } finally {
    if (ownFetch) Object.defineProperty(window, 'fetch', ownFetch);
    else Reflect.deleteProperty(window, 'fetch');
    vi.restoreAllMocks();
    resetGlobalRegistry();
    document.body.replaceChildren();
  }
});

/** A button on the page, and the clicks it receives. */
function addButton() {
  const button = document.body.appendChild(document.createElement('button'));
  const clicked = vi.fn();
  button.addEventListener('click', clicked);
  return { button, clicked };
}

const register = (id: string, button: HTMLButtonElement) =>
  getGlobalRegistry().registerElement(id, button, { type: 'button', label: id });

it("an element action works there, and its diff does not claim the page's requests", async () => {
  const { button, clicked } = addButton();
  register('save', button);

  expect(
    await relayed('executeElementAction', { id: 'save', request: { action: 'click' } })
  ).toMatchObject({ success: true });
  expect(clicked).toHaveBeenCalledTimes(1);

  const diff = await relayed('executeWithDiff', {
    elementAction: { elementId: 'save', action: 'click' },
  });
  expect(diff).toMatchObject({ actionSuccess: true });
  expect(clicked).toHaveBeenCalledTimes(2);
  const { observedSources } = (diff as { timeline: { observedSources: string[] } }).timeline;
  expect(observedSources).toContain('snapshot-poll');
  expect(observedSources).not.toContain('network');

  // The page's console hears of it once, not with every command, and not as a
  // warning, which a capture that still records would take for the page's own.
  const told = vi
    .mocked(console.info)
    .mock.calls.filter(([first]) => String(first).includes("cannot watch this page's requests"));
  expect(told).toHaveLength(1);
  expect(console.warn).not.toHaveBeenCalled();
});

it('a diff that records no timeline there says that nothing told it when the page had settled', async () => {
  const { button } = addButton();
  register('save', button);
  const settle = { settleMinStable: 1, timeline: false };
  const request = { elementAction: { elementId: 'save', action: 'click' }, ...settle };

  const there = await relayed('executeWithDiff', request);
  expect(there).toMatchObject({ actionSuccess: true, settleMeasured: false });
  const inWords = await relayed('aiExecute', {
    instruction: 'click save',
    withDiff: true,
    ...settle,
  });
  expect(inWords).toMatchObject({ success: true, settleMeasured: false });

  // Control: on a page whose requests can be watched, it settles on them.
  __resetRelayForTest();
  Object.defineProperty(window, 'fetch', {
    configurable: true,
    writable: true,
    value: async () => new Response(null, { status: 204 }),
  });
  const elsewhere = await relayed('executeWithDiff', request);
  expect(elsewhere).toMatchObject({ actionSuccess: true, settleTimedOut: false });
  expect((elsewhere as { settleMeasured?: false }).settleMeasured).toBeUndefined();
});

it('an element action still waits there until the page has settled', async () => {
  const save = addButton();
  register('save', save.button);
  await relayed('executeElementAction', { id: 'save', request: { action: 'click' } });

  // The page renders one more button, and registers it a little later.
  const late = addButton();
  setTimeout(() => register('late', late.button), 50);
  expect(
    await relayed('executeElementAction', { id: 'late', request: { action: 'click' } })
  ).toMatchObject({ success: true });
  expect(late.clicked).toHaveBeenCalledTimes(1);
});

it('an element action that is to wait until the page is idle does not run there', async () => {
  const { button, clicked } = addButton();
  register('save', button);

  // Without the page's requests, whether it is idle is UNKNOWN. A retry would
  // meet the same page, so the refusal does not advise one.
  const refused = (await relayed('executeElementAction', {
    id: 'save',
    request: { action: 'click', waitAfter: 'idle' },
  })) as { success: boolean; error: string };
  expect(refused.success).toBe(false);
  expect(refused.error).toContain('on this page: its requests cannot be watched');
  expect(refused.error).not.toContain('Retry');
  expect(clicked).not.toHaveBeenCalled();
});

/** Every command that needs the page's requests answers UNKNOWN, the first time and after it. */
async function expectRequestsUnknown() {
  for (const call of ['first', 'second']) {
    for (const [read, payload] of [
      ['getNetworkRequests', {}],
      ['getNetworkRequestsInFlight', {}],
      ['getNetworkRequest', { id: 'req-1' }],
      ['waitForNetworkRequest', { timeout: 1 }],
    ] as const) {
      expect(await relayed(read, payload), `${read}, ${call} call`).toMatchObject(
        unknown('CAPTURE_UNAVAILABLE')
      );
    }
    expect(await relayed('waitForIdle', { timeout: 1 }), `waitForIdle, ${call} call`).toMatchObject(
      unknown('IDLE_DETECTOR_UNAVAILABLE')
    );
    // A stub that can answer nothing is refused, not registered.
    expect(
      await relayed('registerNetworkStub', { urlPattern: '/api', response: { body: '' } }),
      `registerNetworkStub, ${call} call`
    ).toMatchObject(unknown('CAPTURE_UNAVAILABLE'));
  }
  expect(await relayed('listNetworkStubs')).toMatchObject({ stubs: [] });
}

it("a read of the page's requests answers UNKNOWN there, on every call", async () => {
  await expectRequestsUnknown();
});

it("a read of the page's requests answers UNKNOWN where the page ignores the new fetch", async () => {
  Object.defineProperty(window, 'fetch', { set: () => {} });
  await expectRequestsUnknown();
});
