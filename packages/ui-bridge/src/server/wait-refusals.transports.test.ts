/**
 * A wait that could only end at once, or never, is refused over the relay and
 * in process: an unknown `matchMode`, and a `selector` that names nothing.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { relayIntoListener } from '../react/__tests__/relay-into-listener';
import { getGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { createHandlers } from './handlers';
import type { WaitForElementByConditionRequest, WaitForRouteChangeRequest } from './types';

afterEach(() => {
  getGlobalRegistry().clear();
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

const DOORS = {
  relay: relayIntoListener,
  'in-process': () =>
    createHandlers(getGlobalRegistry(), new DefaultActionExecutor(getGlobalRegistry()), {
      idleDetection: false,
    }),
};

describe.each(Object.entries(DOORS))('%s', (_door, open) => {
  it('waitForRouteChange refuses an unknown matchMode, which would match any route', async () => {
    // type-boundary: a matchMode outside the declared three is the input this refusal is about
    const pending = open().waitForRouteChange({
      toRoute: '/settings',
      matchMode: 'glob',
      timeoutMs: 400,
    } as unknown as WaitForRouteChangeRequest);
    setTimeout(() => window.history.pushState(null, '', '/elsewhere'), 50);
    const answer = await pending;
    expect(answer).toMatchObject({ success: false, code: 'UB-VALIDATION-ERROR' });
    expect(answer.error).toContain('glob');
  });

  it.each([
    ['no selector', {}],
    ['an empty selector', { selector: {} }],
    ['blank fields', { selector: { id: '', text: '  ' } }],
    ['an unknown field only', { selector: { css: '#save' } }],
  ])('waitForElementByCondition refuses %s', async (_case, request) => {
    const el = document.body.appendChild(document.createElement('button'));
    getGlobalRegistry().registerElement('first', el, { type: 'button', label: 'First' });
    // type-boundary: a selector of no declared field is the input this refusal is about
    const answer = await open().waitForElementByCondition({
      ...request,
      timeout_ms: 100,
    } as WaitForElementByConditionRequest);
    expect(answer).toMatchObject({ success: false, code: 'UB-VALIDATION-ERROR' });
  });

  it.each(['id', 'title', 'aria_label', 'text', 'type'])(
    'waitForElementByCondition takes a selector of %s alone',
    async (field) => {
      const el = document.body.appendChild(document.createElement('button'));
      el.title = 'button';
      el.setAttribute('aria-label', 'button');
      getGlobalRegistry().registerElement('button', el, { type: 'button', label: 'button' });
      const answer = await open().waitForElementByCondition({
        selector: { [field]: 'button' },
        timeout_ms: 100,
      });
      expect(answer).toMatchObject({ success: true, data: { matched: true } });
    }
  );
});
