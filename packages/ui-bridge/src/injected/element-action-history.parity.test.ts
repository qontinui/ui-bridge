/**
 * Element-action history — every element action records its `action:*` events
 * EXACTLY ONCE, on the page and in-process, whichever door ran it (plan
 * 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case, review round 2).
 *
 * Over one jsdom page and the injected runtime's registry (whose
 * `ElementEventLog` keeps the `info` level):
 *   - the page: `window.__uiBridgeInjected.execute(…)`;
 *   - in-process: `createHandlers(registry, new DefaultActionExecutor(registry))`.
 *
 * Doors covered: `executeElementAction`, `controlBatch` (N action steps → N
 * pairs), `executeWithDiff` (the change tracker's action dependency), and the
 * in-process NL executor (`aiExecute`). A request naming no action records
 * nothing, a custom action's return value never reaches the log, and neither
 * does any error TEXT (it can echo a param or be app-authored): a failure is
 * kept as its code under a fixed message.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { createHandlers } from '../server/handlers';
import type { ControlActionRequest } from '../control/types';
import { bootInjected, settleInjectedCase, type InjectedRuntime } from './injected-case-fence';

const SECRET = 'app-return-value-7f3a';
const KEYS_SECRET = 'MyPassw0rd';
const THROWN_SECRET = 'secret-xyz';

/** jsdom has no layout: give a node a box so it reads as visible (and clickable). */
function withBox<T extends HTMLElement>(el: T): T {
  const box = { x: 10, y: 20, width: 96, height: 32 };
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  el.getBoundingClientRect = () =>
    ({
      ...box,
      top: box.y,
      left: box.x,
      right: box.x + box.width,
      bottom: box.y + box.height,
    }) as DOMRect;
  return el;
}

beforeEach(async (ctx) => {
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  document.body.innerHTML = '';
  const go = document.createElement('button');
  go.setAttribute('data-testid', 'go');
  go.textContent = 'Go';
  document.body.append(withBox(go));

  vi.resetModules();
  const booted = await bootInjected(() => import('./bootstrap'));
  ctx.api = booted.api;
  expect(ctx.api.ready).toBe(true);
  const registry = getGlobalRegistry();
  ctx.handlers = booted.fenceHandlers(
    createHandlers(registry, new DefaultActionExecutor(registry) as never)
  );

  const pane = withBox(document.createElement('div'));
  document.body.append(pane);
  registry.registerElement('pane', pane, {
    type: 'custom',
    customActions: {
      write: { id: 'write', handler: () => ({ token: SECRET }) },
      explode: {
        id: 'explode',
        handler: () => {
          throw new Error(`handler failed: ${THROWN_SECRET}`);
        },
      },
    },
  });
}, 30_000);

afterEach(async () => {
  await settleInjectedCase();
  delete window.__uiBridgeInjected;
  setGlobalRegistry(new UIBridgeRegistry());
  document.body.innerHTML = '';
});

type Entry = { eventType: string; data: Record<string, unknown> };

async function history(api: InjectedRuntime, elementId: string): Promise<Entry[]> {
  return (await api.execute('getElementHistory', { elementId, options: {} })) as Entry[];
}

function eventTypes(entries: Entry[]): string[] {
  return entries.map((e) => e.eventType);
}

const PAIR = ['action:started', 'action:completed'];

describe('controlBatch of N action steps writes exactly N pairs', () => {
  const batch = {
    actions: [
      { type: 'action', id: 'dom-go', request: { action: 'click' } },
      { type: 'wait', ms: 1 },
      { type: 'action', id: 'dom-go', request: { action: 'focus' } },
      { type: 'action', id: 'dom-go', request: { action: 'click' } },
    ],
  };

  it('on the page', async ({ api }) => {
    const answer = (await api.execute('controlBatch', batch)) as { success: boolean };
    expect(answer.success).toBe(true);
    expect(eventTypes(await history(api, 'dom-go'))).toEqual([...PAIR, ...PAIR, ...PAIR]);
  });

  it('in-process', async ({ api, handlers }) => {
    const answer = await handlers.controlBatch(batch as never);
    expect(answer.success).toBe(true);
    expect(eventTypes(await history(api, 'dom-go'))).toEqual([...PAIR, ...PAIR, ...PAIR]);
  });
});

describe('executeWithDiff records its action once', () => {
  it('on the page', async ({ api }) => {
    const answer = (await api.execute('executeWithDiff', {
      elementAction: { elementId: 'dom-go', action: 'click' },
      settleTimeout: 50,
    })) as { actionSuccess: boolean };
    expect(answer.actionSuccess).toBe(true);
    expect(eventTypes(await history(api, 'dom-go'))).toEqual(PAIR);
  }, 30_000);

  it('in-process (the change tracker action dependency)', async ({ api, handlers }) => {
    const answer = await handlers.executeWithDiff({
      elementAction: { elementId: 'dom-go', action: 'click' },
      settleTimeout: 50,
    } as never);
    expect((answer.data as { actionSuccess: boolean }).actionSuccess).toBe(true);
    expect(eventTypes(await history(api, 'dom-go'))).toEqual(PAIR);
  }, 30_000);
});

describe('the in-process NL executor records the action it ran', () => {
  it('aiExecute "click Go"', async ({ api, handlers }) => {
    const answer = await handlers.aiExecute({ instruction: 'click Go' } as never);
    expect(answer.success).toBe(true);
    const entries = await history(api, 'dom-go');
    expect(eventTypes(entries)).toEqual(PAIR);
    expect(entries[1].data).toMatchObject({ elementId: 'dom-go', action: 'click' });
  }, 30_000);
});

describe('a request naming no action records nothing', () => {
  it.for([
    ['an empty action', { action: '' }],
    ['no action', {}],
    ['a non-string action', { action: 7 }],
  ])('in-process: %s', async ([, request], { api, handlers }) => {
    // type-boundary: the subject is a request the type forbids (no action, an empty one, a
    // number) — the handler must refuse it at runtime and record nothing.
    await handlers.executeElementAction('dom-go', request as unknown as ControlActionRequest);
    expect(await history(api, 'dom-go')).toEqual([]);
  });

  it.for([
    ['an empty action', { id: 'dom-go', request: { action: '' } }],
    ['no request', { id: 'dom-go' }],
  ])('on the page: %s', async ([, payload], { api }) => {
    await api.execute('executeElementAction', payload);
    expect(await history(api, 'dom-go')).toEqual([]);
  });
});

describe("a custom action's return value never reaches the history", () => {
  it('on the page', async ({ api }) => {
    const answer = (await api.execute('executeElementAction', {
      id: 'pane',
      request: { action: 'write' },
    })) as { success: boolean; result?: unknown };
    expect(answer.success).toBe(true);
    // The caller gets it — the log does not keep it.
    expect(JSON.stringify(answer)).toContain(SECRET);
    const entries = await history(api, 'pane');
    expect(eventTypes(entries)).toEqual(PAIR);
    expect(JSON.stringify(entries)).not.toContain(SECRET);
  });

  it('in-process', async ({ api, handlers }) => {
    const answer = await handlers.executeElementAction('pane', { action: 'write' });
    expect(answer.success).toBe(true);
    expect(JSON.stringify(answer)).toContain(SECRET);
    const entries = await history(api, 'pane');
    expect(eventTypes(entries)).toEqual(PAIR);
    expect(JSON.stringify(entries)).not.toContain(SECRET);
  });
});

describe('error text never reaches the history; the caller still gets it', () => {
  const sendKeys: ControlActionRequest = { action: 'sendKeys', params: { keys: [KEYS_SECRET] } };

  /** Exactly one started/failed pair, the secret nowhere, the literal code kept. */
  async function expectOnlyCode(
    api: InjectedRuntime,
    elementId: string,
    secret: string,
    code: string
  ) {
    const entries = await history(api, elementId);
    expect(eventTypes(entries)).toEqual(['action:started', 'action:failed']);
    expect(JSON.stringify(entries)).not.toContain(secret);
    expect(entries[1].data).toMatchObject({
      error: `action failed (${code})`,
      response: { success: false, failureDetails: { errorCode: code } },
    });
  }

  it('on the page: a sendKeys whose keys echo into its error', async ({ api }) => {
    const answer = await api.execute('executeElementAction', { id: 'dom-go', request: sendKeys });
    expect((answer as { success: boolean }).success).toBe(false);
    expect(JSON.stringify(answer)).toContain(KEYS_SECRET);
    await expectOnlyCode(api, 'dom-go', KEYS_SECRET, 'INVALID_PARAMS');
  });

  it('in-process: a sendKeys whose keys echo into its error', async ({ api, handlers }) => {
    const answer = await handlers.executeElementAction('dom-go', sendKeys);
    expect(answer.success).toBe(false);
    expect(JSON.stringify(answer)).toContain(KEYS_SECRET);
    await expectOnlyCode(api, 'dom-go', KEYS_SECRET, 'UB-ACTION-FAILED');
  });

  it("on the page: a custom handler's thrown text", async ({ api }) => {
    const answer = await api.execute('executeElementAction', {
      id: 'pane',
      request: { action: 'explode' },
    });
    expect((answer as { success: boolean }).success).toBe(false);
    expect(JSON.stringify(answer)).toContain(THROWN_SECRET);
    await expectOnlyCode(api, 'pane', THROWN_SECRET, 'ACTION_REJECTED');
  });

  it("in-process: a custom handler's thrown text", async ({ api, handlers }) => {
    const answer = await handlers.executeElementAction('pane', { action: 'explode' });
    expect(answer.success).toBe(false);
    expect(JSON.stringify(answer)).toContain(THROWN_SECRET);
    await expectOnlyCode(api, 'pane', THROWN_SECRET, 'UB-ACTION-FAILED');
  });
});

describe('the text a type step wrote never reaches the history', () => {
  const TYPED = 'tok-secret-123';

  function plainInput(): void {
    const input = withBox(document.createElement('input'));
    input.type = 'text';
    input.id = 'note';
    document.body.append(input);
    getGlobalRegistry().registerElement('note', input, { type: 'input' });
  }

  it('on the page', async ({ api }) => {
    plainInput();
    const answer = await api.execute('executeElementAction', {
      id: 'note',
      request: { action: 'type', params: { text: TYPED } },
    });
    expect((answer as { success: boolean }).success).toBe(true);
    expect((document.getElementById('note') as HTMLInputElement).value).toBe(TYPED);
    const entries = await history(api, 'note');
    expect(eventTypes(entries)).toEqual(PAIR);
    expect(JSON.stringify(entries)).not.toContain(TYPED);
  });

  it('in-process', async ({ api, handlers }) => {
    plainInput();
    const answer = await handlers.executeElementAction('note', {
      action: 'type',
      params: { text: TYPED },
    });
    expect(answer.success).toBe(true);
    expect((document.getElementById('note') as HTMLInputElement).value).toBe(TYPED);
    const entries = await history(api, 'note');
    expect(eventTypes(entries)).toEqual(PAIR);
    expect(JSON.stringify(entries)).not.toContain(TYPED);
  });
});

describe('a verb that is neither built in nor registered is recorded as "unknown"', () => {
  const VERB = 'MyPassw0rd is the admin password';

  it('on the page', async ({ api }) => {
    await api.execute('executeElementAction', { id: 'dom-go', request: { action: VERB } });
    const entries = await history(api, 'dom-go');
    expect(eventTypes(entries)).toEqual(['action:started', 'action:failed']);
    expect(entries.map((e) => e.data.action)).toEqual(['unknown', 'unknown']);
    expect(JSON.stringify(entries)).not.toContain('MyPassw0rd');
  });

  it('in-process', async ({ api, handlers }) => {
    await handlers.executeElementAction('dom-go', { action: VERB } as ControlActionRequest);
    const entries = await history(api, 'dom-go');
    expect(eventTypes(entries)).toEqual(['action:started', 'action:failed']);
    expect(entries.map((e) => e.data.action)).toEqual(['unknown', 'unknown']);
    expect(JSON.stringify(entries)).not.toContain('MyPassw0rd');
  });

  it('a custom action the element registered keeps its name', async ({ api, handlers }) => {
    await api.execute('executeElementAction', { id: 'pane', request: { action: 'write' } });
    await handlers.executeElementAction('pane', { action: 'write' });
    const entries = await history(api, 'pane');
    expect(entries.map((e) => e.data.action)).toEqual(['write', 'write', 'write', 'write']);
  });
});
