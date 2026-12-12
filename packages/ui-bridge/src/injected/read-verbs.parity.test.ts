/**
 * TRANSPORT PARITY — the four read verbs answer the same thing whichever
 * transport serves them (plan 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case,
 * Phase 2, D5).
 *
 * Over the same jsdom page and the same registry:
 *   - the page: `window.__uiBridgeInjected.execute(<verb>, …)` (exec mode; the
 *     relay reaches the same dispatcher);
 *   - in-process: `createHandlers(…).<verb>`, whose envelope `data` must
 *     deep-equal the page's answer on success. A failure is the page's
 *     returned answer lifted by the shared inner-failure rule: the canonical
 *     `UB-*` code on the envelope, the raw code in `data.failureDetails`.
 *
 * A registry that keeps no history answers the existing typed
 * `UB-CAPABILITY-UNAVAILABLE` envelope on both, never `[]`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { getGlobalEffectStore, resetGlobalEffectStore } from '../control/effect-store';
import { makeEffectRecordEntry } from '../react/__fixtures__/effect-record';
import { createHandlers, type RegistryLike } from '../server/handlers';
import { makeRegistryLike } from '../server/__fixtures__/registry-like';
import { bridgeRealm, isBrowserEventCaptureLike } from './__fixtures__/bridge-realm';
import { bootInjected, settleInjectedCase } from './injected-case-fence';

function SaveButton() {
  return null;
}

/** jsdom has no layout: give a node a box so it reads as visible (and clickable). */
function withBox<T extends HTMLElement>(el: T): T {
  const box = { x: 10, y: 20, width: 96, height: 32 };
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  el.getBoundingClientRect = () => new DOMRect(box.x, box.y, box.width, box.height);
  return el;
}

const CAPABILITY_UNAVAILABLE = {
  success: false,
  code: 'UB-CAPABILITY-UNAVAILABLE',
  data: { code: 'capability_unavailable_in_build', reason: 'registry_has_no_history' },
};

/** Handlers over `registry`, with an action executor over `executorRegistry` (the global one). */
function handlersOver(
  registry: RegistryLike,
  executorRegistry: UIBridgeRegistry = getGlobalRegistry()
) {
  return createHandlers(registry, new DefaultActionExecutor(executorRegistry));
}

beforeEach(async (ctx) => {
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  resetGlobalEffectStore();
  document.body.innerHTML = '';
  const go = document.createElement('button');
  go.setAttribute('data-testid', 'go');
  go.textContent = 'Go';
  const react = document.createElement('button');
  react.setAttribute('data-testid', 'react');
  react.textContent = 'Save';
  Object.defineProperty(react, '__reactFiber$parity', {
    value: {
      type: 'button',
      memoizedState: null,
      return: { type: SaveButton, memoizedState: { memoizedState: 'on', next: null } },
    },
    enumerable: true,
  });
  Object.defineProperty(react, '__reactProps$parity', {
    value: { 'data-testid': 'react', onClick: () => {} },
    enumerable: true,
  });
  document.body.append(withBox(go), react);

  vi.resetModules();
  const booted = await bootInjected(() => import('./bootstrap'));
  ctx.api = booted.api;
  expect(ctx.api.ready).toBe(true);
  // The in-process server over the SAME registry the page just populated.
  ctx.fenceHandlers = booted.fenceHandlers;
  ctx.handlers = booted.fenceHandlers(handlersOver(getGlobalRegistry()));
}, 30_000);

afterEach(async () => {
  await settleInjectedCase();
  delete window.__uiBridgeInjected;
  setGlobalRegistry(new UIBridgeRegistry());
  resetGlobalEffectStore();
  document.body.innerHTML = '';
});

describe('getElementReactState · one projection on the page and in-process', () => {
  it.for([['dom-react'], ['dom-go']])(
    '%s: the answers deep-equal',
    async ([id], { api, handlers }) => {
      const page = await api.execute('getElementReactState', { id });
      const envelope = await handlers.getElementReactState(id);
      expect(envelope.success).toBe(true);
      expect(envelope.data).toEqual(page);
    }
  );

  it('the React element answers the same literal on both', async ({ api, handlers }) => {
    const expected = {
      props: { 'data-testid': 'react', onClick: '[Function]' },
      fiberState: ['on'],
      componentName: 'SaveButton',
    };
    expect(await api.execute('getElementReactState', { id: 'dom-react' })).toEqual(expected);
    expect((await handlers.getElementReactState('dom-react')).data).toEqual(expected);
  });

  it.for([
    ['an unknown id', 'dom-nope', 'Element dom-nope not found'],
    ['a registration whose DOM node is gone', 'detached', 'DOM element for detached not found'],
  ])(
    '%s: ELEMENT_NOT_FOUND on both, UB-ELEM-NOT-FOUND on the envelope',
    async ([, id, error], { api, handlers }) => {
      getGlobalRegistry().registerElement('detached', document.createElement('button'), {
        type: 'button',
      });
      const page = (await api.execute('getElementReactState', { id })) as {
        success: boolean;
        error: string;
        failureDetails: { errorCode: string };
      };
      expect(page.success).toBe(false);
      expect(page.error).toBe(error);
      expect(page.failureDetails.errorCode).toBe('ELEMENT_NOT_FOUND');

      const envelope = await handlers.getElementReactState(id);
      expect(envelope.success).toBe(false);
      expect(envelope.error).toBe(error);
      expect(envelope.code).toBe('UB-ELEM-NOT-FOUND');
      expect(
        (envelope.data as { failureDetails: { errorCode: string; elementId: string } })
          .failureDetails
      ).toMatchObject({ errorCode: 'ELEMENT_NOT_FOUND', elementId: id });
    }
  );
});

describe('getDiagnostics · one builder on the page and in-process', () => {
  it('the answers deep-equal', async ({ api, fenceHandlers }) => {
    const page = await api.execute('getDiagnostics', {});
    // The injected runtime installs a console capture into the realm (plan
    // 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
    // Phase 8), so the page reports `debug`; the in-process server is given
    // the same capture, as a server wired with one would be.
    const capture = bridgeRealm()?.browserCapture;
    expect(capture).toBeTruthy();
    if (!isBrowserEventCaptureLike(capture)) throw new Error('the realm holds no browser capture');
    const withCapture = fenceHandlers(
      createHandlers(getGlobalRegistry(), new DefaultActionExecutor(getGlobalRegistry()), {
        consoleCapture: capture,
      })
    );
    const envelope = await withCapture.getDiagnostics();
    expect(envelope.success).toBe(true);
    expect(envelope.data).toEqual(page);
    expect((page as { registered_elements: number }).registered_elements).toBe(2);
    expect((page as { capabilities: string[] }).capabilities).toEqual([
      'control',
      'find',
      'ai',
      'debug',
    ]);
  });
});

describe('getElementHistory · one command on the page and in-process', () => {
  it('the logged entries deep-equal, after a real click on each transport', async ({
    api,
    handlers,
  }) => {
    await api.execute('executeElementAction', { id: 'dom-go', request: { action: 'click' } });
    const inProcessClick = await handlers.executeElementAction('dom-go', { action: 'click' });
    expect(inProcessClick.success).toBe(true);
    const page = (await api.execute('getElementHistory', {
      elementId: 'dom-go',
      options: {},
    })) as Array<{ eventType: string }>;
    const envelope = await handlers.getElementHistory('dom-go', {});
    expect(envelope.success).toBe(true);
    expect(envelope.data).toEqual(page);
    expect(page.map((e) => e.eventType)).toEqual([
      'action:started',
      'action:completed',
      'action:started',
      'action:completed',
    ]);
  });

  it('a registry built without an event log: UB-CAPABILITY-UNAVAILABLE on both, never []', async ({
    api,
    fenceHandlers,
  }) => {
    const noLog = new UIBridgeRegistry();
    setGlobalRegistry(noLog);
    const page = await api.execute('getElementHistory', { elementId: 'dom-go' });
    expect(page).toMatchObject(CAPABILITY_UNAVAILABLE);

    const envelope = await fenceHandlers(handlersOver(noLog)).getElementHistory('dom-go');
    expect(envelope).toMatchObject(CAPABILITY_UNAVAILABLE);
    expect(envelope.error).toBe((page as { error: string }).error);
    expect(typeof envelope.timestamp).toBe('number');
  });

  it('a registry with no getElementHistory at all answers the same envelope in-process', async ({
    fenceHandlers,
  }) => {
    const registry = getGlobalRegistry();
    // The six required members only: no `getElementHistory`.
    const bare = makeRegistryLike({}, registry);
    expect(bare.getElementHistory).toBeUndefined();
    const envelope = await fenceHandlers(handlersOver(bare)).getElementHistory('dom-go');
    expect(envelope).toEqual({
      ...CAPABILITY_UNAVAILABLE,
      error: expect.stringContaining('keeps no element history'),
      timestamp: expect.any(Number),
    });
  });
});

describe('getRecentEffects · one command on the page and in-process', () => {
  it.for([[{ limit: '1' }], [{ limit: 1 }], [{}], [{ limit: '' }], [{ limit: 'many' }]])(
    '%j: the answers deep-equal',
    async ([payload], { api, handlers }) => {
      getGlobalEffectStore().record(makeEffectRecordEntry({ action: 'click', timestamp: 1 }));
      getGlobalEffectStore().record(makeEffectRecordEntry({ action: 'type', timestamp: 2 }));
      const page = await api.execute('getRecentEffects', payload);
      // type-boundary: the subject is a wire limit (a string, or none) the declared option type forbids.
      const envelope = await handlers.getRecentEffects(payload as never);
      expect(envelope.success).toBe(true);
      expect(envelope.data).toEqual(page);
      expect((page as unknown[]).length).toBe(
        'limit' in payload && Number(payload.limit) === 1 ? 1 : 2
      );
    }
  );
});
