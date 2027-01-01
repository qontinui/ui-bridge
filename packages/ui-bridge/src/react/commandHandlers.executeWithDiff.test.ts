/**
 * `executeWithDiff` on the RELAY path carries the action's verdict.
 *
 * THE DEFECT these tests pin down: the relay dispatcher answered
 * `executeWithDiff` with `{ actionResult, diff }` — no `actionSuccess` and no
 * `success`. `relayCommand`'s inner-failure lift (`readRelayInnerFailure`)
 * keys on a literal `success: false`, so it never fired: an action that failed
 * reached every caller (the runner's `/ui-bridge/sdk/ai/execute-with-diff`
 * passes the body straight through) as an outer success.
 *
 * The in-process producer (`ChangeTracker.executeWithDiff`) already emitted
 * `actionSuccess`; the relay payload now emits the same field, and a false
 * verdict is reported the way every other relay command reports failure.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  executeCommand,
  __peekRelayChangeTrackerForTest,
  __resetRelayForTest,
  __relayTrackerBuildCountForTest,
  __peekRelayNetworkTrackerForTest,
  type BridgeAccess,
  startRelayNetworkTracking,
} from './commandHandlers';
import { CompositeIdleDetector } from '../idle';
import {
  registerRelayTrafficBase,
  getRelayTrafficBases,
  isRelayOwnTraffic,
} from '../relay/relay-traffic';
import { startRelayClient } from '../relay/relay-client';
import { getGlobalRegistry } from '../core/registry';
import { movingScrollBy, movingScrollIntoView } from '../control/scroll-test-fixture';
import { CommandRelay } from '../server/command-relay';
import { createRelayHandlers } from '../server/relay-handlers';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

// Every test starts and ends with the relay's network plumbing torn down
// (relay-created tracker uninstalled, idle detector destroyed, bases cleared).
beforeEach(() => __resetRelayForTest());
afterEach(() => __resetRelayForTest());

/** jsdom has no layout, so `offsetParent` is null for everything and the
 *  relay's visibility gate would refuse every action. Stub it truthy. */
function makeVisible(el: HTMLElement): void {
  Object.defineProperty(el, 'offsetParent', {
    configurable: true,
    get: () => document.body,
  });
}

/** Every relay `relayRunningTheDispatcher()` built, destroyed after each test. */
const relays: CommandRelay[] = [];

afterEach(() => {
  for (const relay of relays.splice(0)) relay.destroy();
});

/** A relay whose tab answers every command by running the real dispatcher. */
function relayRunningTheDispatcher(): CommandRelay {
  // No warm-up snapshot: it would land at a time no request chose.
  const prefix = `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`;
  const relay = new CommandRelay({ globalPrefix: prefix, proactiveSnapshot: false });
  relays.push(relay);
  relay.subscribeToCommands((cmd) => {
    void executeCommand(cmd.action, cmd.payload as Record<string, unknown>, emptyBridge).then(
      (result) => relay.resolveCommand(cmd.commandId, result, 'tab-a')
    );
  }, 'tab-a');
  return relay;
}

describe('relay executeWithDiff · the action verdict is on the payload and the envelope', () => {
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement('div');
    makeVisible(host);
    document.body.appendChild(host);
    getGlobalRegistry().registerElement('pane', host, {
      type: 'custom',
      customActions: {
        write: { id: 'write', handler: () => ({ bytesWritten: 3 }) },
        writeDead: {
          id: 'writeDead',
          handler: () => {
            throw Object.assign(new Error('terminal has exited'), { code: 'TERMINAL_EXITED' });
          },
        },
      },
    });
  });

  afterEach(() => {
    host.remove();
    getGlobalRegistry().clear();
  });

  it('a successful action reports actionSuccess: true and no failure', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      { elementAction: { elementId: 'pane', action: 'write' } },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(true);
    expect(result.success).toBeUndefined();
    expect((result.actionResult as { success?: unknown }).success).toBe(true);
    expect(result.diff).toBeDefined();
  });

  it('a failed action reports actionSuccess: false and a lift-able failure, keeping the diff', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      { elementAction: { elementId: 'pane', action: 'writeDead' } },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(false);
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('terminal has exited');
    // The handler's own code is hoisted verbatim for the relay lift.
    expect(result.code).toBe('TERMINAL_EXITED');
    expect((result.actionResult as { success?: unknown }).success).toBe(false);
    expect(result.diff).toBeDefined();
  });

  it('an action on an unknown element fails with the SDK error code hoisted', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      { elementId: 'no-such-element', action: 'click' },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(false);
    expect(result.success).toBe(false);
    expect(typeof result.errorCode).toBe('string');
    expect(String(result.errorCode).length).toBeGreaterThan(0);
  });

  it('through relayCommand, a failed action is an OUTER failure with the payload kept', async () => {
    const handlers = createRelayHandlers(relayRunningTheDispatcher());

    const result = await handlers.executeWithDiff!({
      elementAction: { elementId: 'pane', action: 'writeDead' },
    });

    expect(result.success).toBe(false);
    expect(result.code).toBe('TERMINAL_EXITED');
    expect(String(result.error)).toContain('terminal has exited');
    expect(result.data?.actionSuccess).toBe(false);
    expect(result.data?.diff).toBeDefined();
  });

  it('through relayCommand, a successful action is an outer success', async () => {
    const handlers = createRelayHandlers(relayRunningTheDispatcher());

    const result = await handlers.executeWithDiff!({
      elementAction: { elementId: 'pane', action: 'write' },
    });

    expect(result.success).toBe(true);
    expect(result.data?.actionSuccess).toBe(true);
  });
});

describe('relay executeWithDiff · the element action carries its params', () => {
  // THE DEFECT: the relay ChangeTracker forwarded the element action as
  // `{ action, ...params }` — the flat keys only, with `params` itself
  // dropped. The `executeElementAction` arm hands a registered custom action
  // `request.params`, so the handler received `undefined`; the built-ins that
  // read `request.params` (here `sendKeys`' `keys`) silently did the default.
  let host: HTMLElement;
  let received: unknown[];
  let inputs: HTMLElement[];

  beforeEach(() => {
    received = [];
    inputs = [];
    host = document.createElement('div');
    makeVisible(host);
    document.body.appendChild(host);
    getGlobalRegistry().registerElement('pane', host, {
      type: 'custom',
      customActions: {
        write: {
          id: 'write',
          handler: (params) => {
            received.push(params);
            return { ok: true };
          },
        },
      },
    });
  });

  afterEach(() => {
    host.remove();
    for (const el of inputs) el.remove();
    getGlobalRegistry().clear();
  });

  it('a custom action receives its params (elementAction shape)', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      { elementAction: { elementId: 'pane', action: 'write', params: { data: 'ls\r', n: 3 } } },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(true);
    expect(received).toEqual([{ data: 'ls\r', n: 3 }]);
  });

  it('a custom action receives its params (legacy flat elementId/action/params shape)', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      { elementId: 'pane', action: 'write', params: { data: 'pwd\r' } },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(true);
    expect(received).toEqual([{ data: 'pwd\r' }]);
  });

  it('through relayCommand, the handler receives its params', async () => {
    const handlers = createRelayHandlers(relayRunningTheDispatcher());

    const result = await handlers.executeWithDiff!({
      elementAction: { elementId: 'pane', action: 'write', params: { data: 'x' } },
    });

    expect(result.success).toBe(true);
    expect(received).toEqual([{ data: 'x' }]);
  });

  it('a param named `action` cannot retarget the verb', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: {
          elementId: 'pane',
          action: 'write',
          params: { action: 'click', data: 'y' },
        },
      },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(true);
    expect(received).toEqual([{ action: 'click', data: 'y' }]);
  });

  it('a param named `params` cannot replace the params bag', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: {
          elementId: 'pane',
          action: 'write',
          params: { params: 'inner', data: 'z' },
        },
      },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(true);
    expect(received).toEqual([{ params: 'inner', data: 'z' }]);
  });

  it('a built-in that reads request.params (`sendKeys` keys) gets them', async () => {
    const input = document.createElement('input');
    makeVisible(input);
    document.body.appendChild(input);
    inputs.push(input);
    getGlobalRegistry().registerElement('plain-input', input, { type: 'input' });
    const keys: string[] = [];
    input.addEventListener('keydown', (e) => keys.push((e as KeyboardEvent).key));

    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: {
          elementId: 'plain-input',
          action: 'sendKeys',
          params: { keys: [{ key: 'Enter' }] },
        },
      },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(true);
    expect(keys).toEqual(['Enter']);
  });

  it('a built-in that reads the flat keys (`type` text) still works', async () => {
    const input = document.createElement('input');
    makeVisible(input);
    document.body.appendChild(input);
    inputs.push(input);
    getGlobalRegistry().registerElement('plain-input', input, { type: 'input' });

    const result = (await executeCommand(
      'executeWithDiff',
      { elementAction: { elementId: 'plain-input', action: 'type', params: { text: 'hi' } } },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(true);
    expect(input.value).toBe('hi');
  });
});

describe('relay executeWithDiff · the same ChangeTracker result as the direct transport', () => {
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement('div');
    makeVisible(host);
    document.body.appendChild(host);
    const registry = getGlobalRegistry();
    registry.registerState({ id: 'saved-toast', name: 'Saved toast', elements: [] });
    registry.registerElement('pane', host, {
      type: 'custom',
      customActions: {
        save: {
          id: 'save',
          handler: () => {
            setTimeout(() => getGlobalRegistry().activateState('saved-toast'), 30);
            return { ok: true };
          },
        },
        noop: { id: 'noop', handler: () => ({ ok: true }) },
      },
    });
  });

  afterEach(() => {
    host.remove();
    getGlobalRegistry().clear();
  });

  const FAST = { settleMinStable: 20, timelineInterval: 10, settleTimeout: 2000 };

  it('returns the timeline by default, with a summary of Observations and a semantic diff', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      { elementAction: { elementId: 'pane', action: 'noop' }, ...FAST },
      emptyBridge
    )) as Record<string, unknown>;
    expect(result.actionSuccess).toBe(true);
    const timeline = result.timeline as {
      events: Array<{ type: string }>;
      summary: Record<string, { status?: string }>;
    };
    expect(timeline.events[0].type).toBe('action');
    expect(timeline.summary.settleMs.status).toBe('measured');
    // jsdom has no PerformanceObserver: unknown, never a measured 0.
    expect(timeline.summary.layoutShiftTotal).toMatchObject({
      status: 'unknown',
      unknown: { code: 'performance_observer_unsupported' },
    });
    expect((result.diff as { changes?: unknown }).changes).toBeDefined();
  });

  it('timeline: false opts out', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'pane', action: 'noop' },
        timeline: false,
        settleMinStable: 10,
      },
      emptyBridge
    )) as Record<string, unknown>;
    expect(result.actionSuccess).toBe(true);
    expect(result.timeline).toBeUndefined();
  });

  it('forwards expectStates + withinMs to the declared-state registry', async () => {
    const entered = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'pane', action: 'save' },
        ...FAST,
        expectStates: ['saved-toast'],
        withinMs: 10_000,
      },
      emptyBridge
    )) as { timeline: { summary: { expectedStates: Array<{ outcome: { value?: object } }> } } };
    expect(entered.timeline.summary.expectedStates[0].outcome).toMatchObject({
      status: 'measured',
      value: { enteredAtMs: expect.any(Number) },
    });

    getGlobalRegistry().deactivateState('saved-toast');
    const missed = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'pane', action: 'noop' },
        ...FAST,
        expectStates: ['saved-toast'],
        withinMs: 100,
      },
      emptyBridge
    )) as { timeline: { summary: { expectedStates: Array<{ outcome: unknown }> } } };
    expect(missed.timeline.summary.expectedStates[0].outcome).toMatchObject({
      status: 'measured',
      value: { notEnteredWithinMs: 100 },
    });
  }, 30_000);

  it('legacy flat elementId/action fields still drive the action', async () => {
    const result = (await executeCommand(
      'executeWithDiff',
      { elementId: 'pane', action: 'noop', ...FAST },
      emptyBridge
    )) as Record<string, unknown>;
    expect(result.actionSuccess).toBe(true);
    expect(result.timeline).toBeDefined();
  });
});

describe('relay aiExecute withDiff · the shared tracker path', () => {
  let button: HTMLButtonElement;

  beforeEach(() => {
    const registry = getGlobalRegistry();
    registry.registerState({ id: 'saved-toast', name: 'Saved toast', elements: [] });
    button = document.createElement('button');
    button.textContent = 'Publish';
    makeVisible(button);
    button.addEventListener('click', () => {
      setTimeout(() => getGlobalRegistry().activateState('saved-toast'), 30);
    });
    document.body.appendChild(button);
    registry.registerElement('publish-button', button, {
      type: 'button',
      label: 'Publish',
      actions: ['click'],
    });
  });

  afterEach(() => {
    button.remove();
    getGlobalRegistry().clear();
  });

  it('answers the NL response merged with the diff and the timeline', async () => {
    const result = (await executeCommand(
      'aiExecute',
      {
        instruction: 'click Publish',
        withDiff: true,
        settleMinStable: 20,
        timelineInterval: 10,
        expectStates: ['saved-toast'],
        withinMs: 10_000,
      },
      emptyBridge
    )) as Record<string, unknown>;
    expect(result.success).toBe(true);
    expect(result.actionSuccess).toBe(true);
    expect(result.executedAction).toBeDefined();
    expect((result.diff as { changes?: unknown }).changes).toBeDefined();
    const timeline = result.timeline as {
      summary: { expectedStates: Array<{ outcome: unknown }> };
    };
    expect(timeline.summary.expectedStates[0].outcome).toMatchObject({
      status: 'measured',
      value: { enteredAtMs: expect.any(Number) },
    });
  }, 30_000);

  it('a failed action is success:false with an error, and an OUTER failure through relayCommand', async () => {
    const payload = {
      instruction: 'click Nonexistent widget',
      withDiff: true,
      settleMinStable: 10,
      timelineInterval: 10,
    };
    const direct = (await executeCommand('aiExecute', payload, emptyBridge)) as Record<
      string,
      unknown
    >;
    expect(direct.success).toBe(false);
    expect(direct.actionSuccess).toBe(false);
    expect(String(direct.error).length).toBeGreaterThan(0);
    expect(direct.timeline).toBeDefined();

    const handlers = createRelayHandlers(relayRunningTheDispatcher());
    const viaRelay = await handlers.aiExecute!(payload);
    expect(viaRelay.success).toBe(false);
    expect(String(viaRelay.error).length).toBeGreaterThan(0);
  }, 30_000);

  it('plain aiExecute over the relay: a failed action is already an OUTER failure', async () => {
    const handlers = createRelayHandlers(relayRunningTheDispatcher());
    const failed = await handlers.aiExecute!({ instruction: 'click Nonexistent widget' });
    expect(failed.success).toBe(false);
    expect(String(failed.error).length).toBeGreaterThan(0);

    const ok = await handlers.aiExecute!({ instruction: 'click Publish' });
    expect(ok.success).toBe(true);
  }, 30_000);

  it('plain aiExecute: hover and unhover run the real element action, not a silent no-op', async () => {
    const card = document.createElement('div');
    card.textContent = 'Archive';
    makeVisible(card);
    document.body.appendChild(card);
    getGlobalRegistry().registerElement('archive-card', card, {
      type: 'button',
      label: 'Archive',
      actions: ['click', 'hover', 'unhover'],
    });
    try {
      const hovered = (await executeCommand(
        'aiExecute',
        { instruction: 'hover over Archive' },
        emptyBridge
      )) as Record<string, unknown>;
      expect(hovered.success).toBe(true);
      expect(hovered.executedAction).toBe('hover on archive-card');
      expect(hovered.forcedHover).toMatchObject({ applied: expect.any(Object) });

      const released = (await executeCommand(
        'aiExecute',
        { instruction: 'stop hovering Archive' },
        emptyBridge
      )) as Record<string, unknown>;
      expect(released.success).toBe(true);
      expect(released.forcedHover).toMatchObject({ released: { released: true } });
    } finally {
      card.remove();
    }
  }, 30_000);

  it('plain aiExecute: a parsed scroll direction reaches the scroll action', async () => {
    const list = document.createElement('div');
    list.textContent = 'Results';
    makeVisible(list);
    // A scroll container of its own, so the scroll moves the list itself.
    // jsdom has no layout: model the overflow and the movement (a scroll that
    // moves nothing fails).
    list.style.overflowY = 'auto';
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 });
    const scrollBy = vi.fn(movingScrollBy);
    Object.assign(list, { scrollBy });
    document.body.appendChild(list);
    getGlobalRegistry().registerElement('results-list', list, {
      type: 'generic',
      label: 'Results',
      actions: ['scroll'],
    });
    try {
      const result = (await executeCommand(
        'aiExecute',
        { instruction: 'scroll Results up' },
        emptyBridge
      )) as Record<string, unknown>;
      expect(result.success).toBe(true);
      expect(result.executedAction).toBe('scroll on results-list');
      expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ left: 0, top: -100 }));
    } finally {
      list.remove();
    }
  }, 30_000);

  it('plain aiExecute: a bare "scroll down" scrolls the page, not an element named "down"', async () => {
    // A "Download" element is the fuzzy match a search for "down" would pick.
    const dl = document.createElement('button');
    dl.textContent = 'Download';
    makeVisible(dl);
    const elementScroll = vi.fn();
    Object.assign(dl, { scrollBy: elementScroll });
    document.body.appendChild(dl);
    getGlobalRegistry().registerElement('download-btn', dl, {
      type: 'button',
      label: 'Download',
      actions: ['click', 'scroll'],
    });
    const windowScroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    try {
      const result = (await executeCommand(
        'aiExecute',
        { instruction: 'scroll down' },
        emptyBridge
      )) as Record<string, unknown>;
      expect(result.success).toBe(true);
      expect(result.executedAction).toBe('pageScroll down');
      expect(windowScroll).toHaveBeenCalledWith(expect.objectContaining({ top: 300, left: 0 }));
      expect(elementScroll).not.toHaveBeenCalled();
    } finally {
      windowScroll.mockRestore();
      dl.remove();
    }
  }, 30_000);

  it('plain aiExecute: "scroll to X" scrolls X into view', async () => {
    const footer = document.createElement('div');
    footer.textContent = 'Footer';
    makeVisible(footer);
    const scrollIntoView = vi.fn(movingScrollIntoView);
    Object.assign(footer, { scrollIntoView });
    document.body.appendChild(footer);
    getGlobalRegistry().registerElement('page-footer', footer, {
      type: 'generic',
      label: 'Footer',
      actions: ['scroll', 'scrollIntoView'],
    });
    try {
      const result = (await executeCommand(
        'aiExecute',
        { instruction: 'scroll to the Footer' },
        emptyBridge
      )) as Record<string, unknown>;
      expect(result.success).toBe(true);
      expect(result.executedAction).toBe('scrollIntoView on page-footer');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      footer.remove();
    }
  }, 30_000);

  it('plain aiExecute: a wait instruction is refused, not reported as done', async () => {
    const result = (await executeCommand(
      'aiExecute',
      { instruction: 'wait for Publish' },
      emptyBridge
    )) as Record<string, unknown>;
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('ACTION_REJECTED');
  }, 30_000);
});

describe('relay executeWithDiff · inputs: idle detector, network, one tracker, no inner settle', () => {
  let host: HTMLElement;

  beforeEach(() => {
    __resetRelayForTest();
    host = document.createElement('div');
    makeVisible(host);
    document.body.appendChild(host);
    getGlobalRegistry().registerElement('pane', host, {
      type: 'custom',
      customActions: { noop: { id: 'noop', handler: () => ({ ok: true }) } },
    });
  });

  afterEach(() => {
    host.remove();
    getGlobalRegistry().clear();
    delete (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__;
    __resetRelayForTest();
    vi.restoreAllMocks();
  });

  const run = () =>
    executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'pane', action: 'noop' },
        settleMinStable: 20,
        timelineInterval: 10,
      },
      emptyBridge
    ) as Promise<{ timeline: { observedSources: string[]; events: Array<{ type: string }> } }>;

  it('gates settle on the idle detector; a fetch after the action is recorded by the relay network tracker', async () => {
    getGlobalRegistry().registerElement('fetcher', host, {
      type: 'custom',
      customActions: {
        load: {
          id: 'load',
          handler: () => {
            // The page fetches after the action (no server here: it errors).
            void fetch('/api/items?page=2').catch(() => undefined);
            return { ok: true };
          },
        },
      },
    });
    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'fetcher', action: 'load' },
        settleMinStable: 20,
        timelineInterval: 10,
      },
      emptyBridge
    )) as { timeline: { observedSources: string[]; events: Array<Record<string, unknown>> } };
    expect(result.timeline.observedSources).toContain('idle-detector');
    expect(result.timeline.observedSources).toContain('network');
    const started = result.timeline.events.find((e) => e.type === 'network-request-started');
    expect(started).toMatchObject({
      method: 'GET',
      url: `${location.origin}/api/items`,
      hasQuery: true,
    });
  }, 30_000);

  it("the relay-created tracker drops exactly the relay's own endpoints, nothing that merely contains the base", async () => {
    registerRelayTrafficBase('/ui-bridge');
    getGlobalRegistry().registerElement('mixed', host, {
      type: 'custom',
      customActions: {
        load: {
          id: 'load',
          handler: () => {
            for (const url of [
              '/ui-bridge/heartbeat',
              '/ui-bridge/commands',
              '/ui-bridge-demo/x',
              '/api/next?next=/ui-bridge',
            ]) {
              void fetch(url).catch(() => undefined);
            }
            return { ok: true };
          },
        },
      },
    });
    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'mixed', action: 'load' },
        settleMinStable: 20,
        timelineInterval: 10,
      },
      emptyBridge
    )) as { timeline: { events: Array<Record<string, unknown>> } };
    const urls = result.timeline.events
      .filter((e) => e.type === 'network-request-started')
      .map((e) => e.url);
    expect(urls).toEqual([`${location.origin}/ui-bridge-demo/x`, `${location.origin}/api/next`]);
  }, 30_000);

  it('startRelayClient registers its base path as relay traffic', () => {
    const client = startRelayClient({
      basePath: '/relay-client-base',
      execute: () => undefined,
      heartbeatIntervalMs: 60_000,
    });
    try {
      expect(getRelayTrafficBases()).toContain('/relay-client-base');
    } finally {
      client.stop();
    }
  });

  it('names a request a stub answered, with the tracker in the page before the stub', async () => {
    const stop = startRelayNetworkTracking();
    try {
      await executeCommand(
        'registerNetworkStub',
        { urlPattern: '/api/thing', response: { status: 200, body: { ok: true } } },
        emptyBridge
      );
      getGlobalRegistry().registerElement('asks', host, {
        type: 'custom',
        customActions: { go: { id: 'go', handler: () => fetch('/api/thing').then((r) => r.ok) } },
      });
      const result = (await executeCommand(
        'executeWithDiff',
        {
          elementAction: { elementId: 'asks', action: 'go' },
          settleMinStable: 20,
          timelineInterval: 10,
        },
        emptyBridge
      )) as { timeline: { events: Array<Record<string, unknown>> } };
      expect(result.timeline.events.map((e) => e.type)).toEqual(
        expect.arrayContaining(['network-request-started', 'network-request-finished'])
      );
    } finally {
      await executeCommand('clearNetworkStubs', {}, emptyBridge);
      stop();
    }
  });

  it("an app-supplied tracker's running requests and open bodies leave out the relay's own", async () => {
    registerRelayTrafficBase('/ui-bridge');
    const urls = ['/ui-bridge/commands/stream?tabId=t', '/api/ask'];
    const startedAt = Date.now();
    (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = {
      networkTracker: {
        onEvent: () => () => undefined,
        getInFlight: () =>
          urls.map((url) => ({ request: { id: url, url, method: 'GET', startedAt } })),
        bodies: {
          list: () =>
            urls.map((url) => ({
              url: `${url}#body`,
              method: 'POST',
              calledAt: 0,
              headersAt: 0,
              openMs: 1,
              quietMs: 0,
            })),
          onChange: () => () => undefined,
          progressed: () => undefined,
          watchProgress: () => () => undefined,
        },
      },
    };
    const status = (await executeCommand(
      'getIdleSignalStatus',
      { signal: 'network' },
      emptyBridge
    )) as { pendingRequests: Array<{ url: string }> };
    expect(status.pendingRequests.map((r) => r.url).sort()).toEqual(['/api/ask', '/api/ask#body']);
  });

  it('an app-supplied tracker is filtered by the relay adapters, its config untouched', async () => {
    registerRelayTrafficBase('/ui-bridge');
    const listeners = new Set<(e: unknown) => void>();
    const appTracker = {
      config: { ignorePatterns: [] as string[] },
      onEvent: (cb: (e: unknown) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };
    (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = { networkTracker: appTracker };
    getGlobalRegistry().registerElement('app', host, {
      type: 'custom',
      customActions: {
        go: {
          id: 'go',
          handler: () => {
            for (const url of [
              '/ui-bridge/commands/stream?tabId=t',
              'https://cdn.example/ui-bridge/x.js',
            ]) {
              const event = {
                type: 'request-start',
                timestamp: Date.now(),
                entry: { request: { id: url, url, method: 'GET', startedAt: Date.now() } },
              };
              listeners.forEach((l) => l(event));
            }
            return { ok: true };
          },
        },
      },
    });
    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'app', action: 'go' },
        settleMinStable: 20,
        timelineInterval: 10,
      },
      emptyBridge
    )) as { timeline: { events: Array<Record<string, unknown>> } };
    const urls = result.timeline.events
      .filter((e) => e.type === 'network-request-started')
      .map((e) => e.url);
    expect(urls).toEqual(['https://cdn.example/ui-bridge/x.js']);
    expect(appTracker.config.ignorePatterns).toEqual([]);
  }, 30_000);

  it("the relay-created tracker passes the relay's own endpoints straight through: no entry, no clone", async () => {
    registerRelayTrafficBase('/ui-bridge');
    const original = vi.fn<typeof fetch>(async () => new Response('stream', { status: 200 }));
    const saved = globalThis.fetch;
    globalThis.fetch = original;
    try {
      getGlobalRegistry().registerElement('sse', host, {
        type: 'custom',
        customActions: {
          open: {
            id: 'open',
            handler: () => {
              void fetch('/ui-bridge/commands/stream?tabId=t', {
                headers: { Authorization: 'Bearer relay-secret' },
              });
              return { ok: true };
            },
          },
        },
      });
      await executeCommand(
        'executeWithDiff',
        {
          elementAction: { elementId: 'sse', action: 'open' },
          settleMinStable: 20,
          timelineInterval: 10,
        },
        emptyBridge
      );
      const tracker = __peekRelayNetworkTrackerForTest()!;
      expect(tracker).not.toBeNull();
      expect(original).toHaveBeenCalledWith('/ui-bridge/commands/stream?tabId=t', {
        headers: { Authorization: 'Bearer relay-secret' },
      });
      expect(tracker.getInFlight()).toEqual([]);
      expect(tracker.getCompleted()).toEqual([]);
      expect(JSON.stringify(tracker.getAll())).not.toContain('relay-secret');
    } finally {
      __resetRelayForTest();
      globalThis.fetch = saved;
    }
  }, 30_000);

  it('concurrent first calls build ONE relay ChangeTracker', async () => {
    const before = __relayTrackerBuildCountForTest();
    await Promise.all([run(), run(), run()]);
    expect(__relayTrackerBuildCountForTest() - before).toBe(1);
  }, 30_000);

  it('switching trackers rebuilds the idle detector and the relay ChangeTracker together', async () => {
    await run();
    const first = __peekRelayChangeTrackerForTest();
    const destroy = vi.spyOn(CompositeIdleDetector.prototype, 'destroy');
    (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = {
      networkTracker: { onEvent: () => () => undefined },
    };
    await run();
    expect(__peekRelayChangeTrackerForTest()).not.toBe(first);
    expect(destroy).toHaveBeenCalledOnce();
    // Same tracker on the next call: nothing is rebuilt.
    const second = __peekRelayChangeTrackerForTest();
    await run();
    expect(__peekRelayChangeTrackerForTest()).toBe(second);
    expect(destroy).toHaveBeenCalledOnce();
  }, 30_000);

  it('the reset helper uninstalls the relay-created tracker, restoring fetch', async () => {
    const original = globalThis.fetch;
    await run();
    expect(globalThis.fetch).not.toBe(original);
    __resetRelayForTest();
    expect(globalThis.fetch).toBe(original);
    expect(getRelayTrafficBases()).toEqual([]);
  }, 30_000);

  it("records the page's NetworkRequestTracker when the app exposes one", async () => {
    let listener: ((e: unknown) => void) | null = null;
    (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = {
      networkTracker: {
        onEvent: (cb: (e: unknown) => void) => {
          listener = cb;
          return () => (listener = null);
        },
      },
    };
    getGlobalRegistry().registerElement('net', host, {
      type: 'custom',
      customActions: {
        fetch: {
          id: 'fetch',
          handler: () => {
            listener?.({
              type: 'request-start',
              timestamp: Date.now(),
              entry: {
                request: { id: 'n1', url: '/api/x?y=1', method: 'GET', startedAt: Date.now() },
              },
            });
            return { ok: true };
          },
        },
      },
    });
    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'net', action: 'fetch' },
        settleMinStable: 20,
        timelineInterval: 10,
      },
      emptyBridge
    )) as { timeline: { observedSources: string[]; events: Array<Record<string, unknown>> } };
    expect(result.timeline.observedSources).toContain('network');
    expect(result.timeline.events.find((e) => e.type === 'network-request-started')).toMatchObject({
      requestId: 'n1',
      hasQuery: true,
    });
  }, 30_000);

  it('builds ONE relay ChangeTracker, reused across calls', async () => {
    await run();
    const first = __peekRelayChangeTrackerForTest();
    expect(first).not.toBeNull();
    await run();
    expect(__peekRelayChangeTrackerForTest()).toBe(first);
  }, 30_000);

  it('settles ONCE before the timeline; the inner action runs with skipSettle', async () => {
    const getSignal = vi.spyOn(CompositeIdleDetector.prototype, 'getSignal');
    await run();
    // Exactly one pre-read DOM settle (relayExecuteWithDiff's), none inside the action.
    expect(getSignal.mock.calls.filter(([name]) => name === 'dom')).toHaveLength(1);
    getSignal.mockClear();
    await executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'pane', action: 'noop' },
        skipSettle: true,
        settleMinStable: 20,
        timelineInterval: 10,
      },
      emptyBridge
    );
    expect(getSignal.mock.calls.filter(([name]) => name === 'dom')).toHaveLength(0);
  }, 30_000);
});

describe('isRelayOwnTraffic — an exact endpoint predicate', () => {
  it('matches only {base}/commands/stream, {base}/commands and {base}/heartbeat on the base origin', () => {
    registerRelayTrafficBase('/ui-bridge');
    expect(isRelayOwnTraffic('/ui-bridge/commands')).toBe(true);
    expect(isRelayOwnTraffic('/ui-bridge/commands/stream?tabId=a')).toBe(true);
    expect(isRelayOwnTraffic(`${location.origin}/ui-bridge/heartbeat`)).toBe(true);
    expect(isRelayOwnTraffic('/ui-bridge-demo/x')).toBe(false);
    expect(isRelayOwnTraffic('https://cdn/ui-bridge/x.js')).toBe(false);
    expect(isRelayOwnTraffic('https://cdn/ui-bridge/heartbeat')).toBe(false);
    expect(isRelayOwnTraffic('/api?next=/ui-bridge')).toBe(false);
    expect(isRelayOwnTraffic('/ui-bridge/commands/other')).toBe(false);
  });

  it("base '/' ignores only the three endpoints", () => {
    registerRelayTrafficBase('/');
    expect(isRelayOwnTraffic('/commands')).toBe(true);
    expect(isRelayOwnTraffic('/commands/stream')).toBe(true);
    expect(isRelayOwnTraffic('/heartbeat')).toBe(true);
    expect(isRelayOwnTraffic('/')).toBe(false);
    expect(isRelayOwnTraffic('/api/items')).toBe(false);
    expect(isRelayOwnTraffic('/commands/x')).toBe(false);
  });

  it('an absolute base matches its own origin only', () => {
    registerRelayTrafficBase('http://127.0.0.1:9876/ui-bridge/relay');
    expect(isRelayOwnTraffic('http://127.0.0.1:9876/ui-bridge/relay/heartbeat')).toBe(true);
    expect(isRelayOwnTraffic(`${location.origin}/ui-bridge/relay/heartbeat`)).toBe(false);
  });
});

describe('relay executeWithDiff · a cited snapshot reaches the stale-snapshot gate', () => {
  // The relay ChangeTracker carries an element action's `fromSnapshotId` as a
  // param, and the gate reads it at the request root only. The tracker lifts
  // it out of `params`; without the lift a superseded citation dispatched the
  // action as if nothing had been cited.
  afterEach(() => {
    document.body.innerHTML = '';
    getGlobalRegistry().clear();
  });

  function button(): HTMLButtonElement {
    const el = document.createElement('button');
    el.textContent = 'Save';
    makeVisible(el);
    document.body.appendChild(el);
    return el;
  }

  it('a superseded fromSnapshotId in params is refused UB-STALE-ELEMENT before the click', async () => {
    const registry = getGlobalRegistry();
    const first = button();
    registry.registerElement('btn', first, { type: 'button' });
    const snapshot = registry.createSnapshot();
    registry.unregisterElement('btn');
    first.remove();
    const replacement = button();
    let clicks = 0;
    replacement.addEventListener('click', () => clicks++);
    registry.registerElement('btn', replacement, { type: 'button' });
    registry.getElement('btn')!.registeredAt += 10_000;

    const result = (await executeCommand(
      'executeWithDiff',
      {
        elementAction: {
          elementId: 'btn',
          action: 'click',
          params: { fromSnapshotId: snapshot.snapshotId },
        },
      },
      emptyBridge
    )) as Record<string, unknown>;

    expect(result.actionSuccess).toBe(false);
    expect(result.errorCode).toBe('UB-STALE-ELEMENT');
    const actionResult = result.actionResult as {
      failureDetails?: { errorCode?: string; staleReason?: string };
    };
    expect(actionResult.failureDetails).toMatchObject({
      errorCode: 'UB-STALE-ELEMENT',
      staleReason: 'snapshot-superseded',
    });
    expect(clicks).toBe(0);
  });
});
