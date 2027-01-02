/**
 * `GET /control/changes/since` answers the change buffer: the diffs each action
 * made, over the relay and in process. With no buffer running it says so, for
 * an empty list would mean that nothing changed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  listener,
  overTheWire,
  relayIntoListener,
  relayQueueingInto,
} from '../react/__tests__/relay-into-listener';
import { __resetRelayForTest, executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { getGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import type { BufferedChange } from '../ai/types';
import { createHandlers } from './handlers';
import { createRelayHandlers } from './relay-handlers';
import type { UIBridgeServerHandlers } from './types';

const DOORS: Record<string, () => UIBridgeServerHandlers> = {
  relay: relayIntoListener,
  'in-process': () =>
    createHandlers(getGlobalRegistry(), new DefaultActionExecutor(getGlobalRegistry()), {
      idleDetection: false,
    }),
};

const EMPTY_PAGE: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** How many elements the next action adds. */
let adds: number;
let added: number;
/** What else happens while the action runs. */
let duringAction: () => Promise<void>;

beforeEach(() => {
  __resetRelayForTest();
  adds = 1;
  added = 0;
  duringAction = async () => undefined;
  const pane = document.body.appendChild(document.createElement('div'));
  Object.defineProperty(pane, 'offsetParent', { get: () => document.body });
  getGlobalRegistry().registerElement('pane', pane, {
    type: 'custom',
    customActions: {
      add: {
        id: 'add',
        handler: async () => {
          await duringAction();
          for (let i = 0; i < adds; i++) {
            const button = document.body.appendChild(document.createElement('button'));
            button.textContent = `Row ${added}`;
            getGlobalRegistry().registerElement(`row-${added++}`, button, { type: 'button' });
          }
        },
      },
    },
  });
});

afterEach(() => {
  __resetRelayForTest();
  getGlobalRegistry().clear();
  document.body.innerHTML = '';
  Reflect.deleteProperty(globalThis, '__UI_BRIDGE__');
  vi.restoreAllMocks();
});

async function act(handlers: UIBridgeServerHandlers): Promise<void> {
  const answer = await handlers.executeWithDiff({
    elementAction: { elementId: 'pane', action: 'add' },
    settleMinStable: 20,
  });
  expect(answer.success, answer.error).toBe(true);
}

async function changes(
  handlers: UIBridgeServerHandlers,
  query?: { since?: number; limit?: number }
): Promise<BufferedChange[]> {
  const answer = await handlers.getChangesSince(query);
  expect(answer.success, answer.error).toBe(true);
  expect(answer.data!.count).toBe(answer.data!.events.length);
  const diffs = answer.data!.events.filter((entry): entry is BufferedChange => 'diff' in entry);
  expect(diffs).toHaveLength(answer.data!.events.length);
  return diffs;
}

const appeared = (entry: BufferedChange) =>
  entry.diff.changes.appeared.map((element) => element.elementId);

describe.each(Object.entries(DOORS))('%s · getChangesSince', (_door, open) => {
  it('is UNKNOWN, not an empty list, while no change buffer runs', async () => {
    const handlers = open();
    const unknown = { success: false, code: 'UB-OBS-PRODUCER-NOT-RUN' };
    expect(await handlers.getChangesSince()).toMatchObject(unknown);
    await handlers.enableChangeBuffer();
    expect(await changes(handlers)).toEqual([]);
    await handlers.disableChangeBuffer();
    const answer = await handlers.getChangesSince();
    expect(answer).toMatchObject(unknown);
    expect(answer.error).toContain('CHANGE_BUFFER_UNAVAILABLE');
  });

  it('answers what each action changed, filtered by since and limit, without draining', async () => {
    const handlers = open();
    await handlers.enableChangeBuffer();
    await act(handlers);
    await act(handlers);
    const all = await changes(handlers);
    expect(all.map(appeared)).toEqual([['row-0'], ['row-1']]);
    // `since` takes the entry of its own millisecond again: another may share it.
    const { recordedAt } = all[1];
    expect((await changes(handlers, { since: recordedAt })).map(appeared)).toEqual([['row-1']]);
    expect(await changes(handlers, { since: recordedAt + 1 })).toEqual([]);
    expect(all[1].sequence).toBeGreaterThan(all[0].sequence);
    const limited = (await handlers.getChangesSince({ limit: 1 })).data!;
    expect(limited).toMatchObject({ count: 1, omitted: 1 });
    expect((await handlers.getChangesSince()).data).toMatchObject({ count: 2, omitted: 0 });
    expect(await changes(handlers)).toHaveLength(2);
  }, 30_000);

  it('caps each diff and counts the rest', async () => {
    const handlers = open();
    await handlers.enableChangeBuffer();
    adds = 30;
    await act(handlers);
    const [entry] = await changes(handlers);
    expect(appeared(entry)).toHaveLength(20);
    expect(entry.diff.appearedTotal).toBe(30);
  }, 30_000);
});

it('the page command answers what each recorded action changed', async () => {
  await executeCommand('enableChangeBuffer', {}, EMPTY_PAGE);
  await executeCommand(
    'executeWithDiff',
    { elementAction: { elementId: 'pane', action: 'add' }, settleMinStable: 20 },
    EMPTY_PAGE
  );
  const answer = await executeCommand('getChangesSince', { query: {} }, EMPTY_PAGE);
  expect(answer).toMatchObject({
    count: 1,
    omitted: 0,
    events: [{ diff: { changes: { appeared: [{ elementId: 'row-0' }] } } }],
  });
}, 30_000);

describe('relay · the change buffer', () => {
  it('outlives a replaced change tracker', async () => {
    const handlers = createRelayHandlers(
      relayQueueingInto((action, payload) => listener(action, overTheWire(payload)))
    );
    await handlers.enableChangeBuffer();
    await act(handlers);
    // The app brings its own network tracker: the page's ChangeTracker is rebuilt on it.
    Reflect.set(globalThis, '__UI_BRIDGE__', {
      networkTracker: { onEvent: () => () => undefined },
    });
    await act(handlers);
    expect((await changes(handlers)).map(appeared)).toEqual([['row-0'], ['row-1']]);
  }, 30_000);

  it('keeps what an action found while the change tracker was replaced', async () => {
    const handlers = relayIntoListener();
    await handlers.enableChangeBuffer();
    duringAction = async () => {
      Reflect.set(globalThis, '__UI_BRIDGE__', {
        networkTracker: { onEvent: () => () => undefined },
      });
      await listener('saveBookmark', { name: 'mid-action' });
    };
    await act(handlers);
    expect((await changes(handlers)).map(appeared)).toEqual([['row-0']]);
  }, 30_000);

  it('drains the page mutations, and leaves what since answers', async () => {
    const handlers = relayIntoListener();
    await handlers.enableChangeBuffer();
    await act(handlers);
    const drained = (await handlers.drainChangeBuffer()).data!.changes;
    expect(drained[0]).toHaveProperty('detail');
    expect(await changes(handlers)).toHaveLength(1);
  }, 30_000);

  it('keeps the newest 1,000 page mutations', async () => {
    await listener('drainChangeBuffer', {});
    await listener('enableChangeBuffer', {});
    const page = document.body;
    for (let i = 0; i < 200; i++) page.setAttribute('data-older', String(i));
    for (let i = 0; i < 1000; i++) page.setAttribute('data-newer', String(i));
    await new Promise((resolve) => setTimeout(resolve));
    const { changes: kept } = (await listener('drainChangeBuffer', {})) as {
      changes: Array<{ detail: { attributeName: string } }>;
    };
    expect(kept).toHaveLength(1000);
    expect(new Set(kept.map((entry) => entry.detail.attributeName))).toEqual(
      new Set(['data-newer'])
    );
  });
});
