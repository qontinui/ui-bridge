/**
 * `POST /control/element/:id/action` keeps the executor's OWN failure details.
 *
 * Follow-up to qontinui/ui-bridge#279 (plan
 * `2026-10-22-runner-ui-bridge-makes-an-agent-guess-its-own-vocabulary`,
 * Phase 8). The executor answers an unknown verb with `failureDetails`
 * carrying `errorCode: 'UB-UNSUPPORTED-ACTION'` and a `context` bag holding
 * `supportedActions` / `didYouMean`. This handler used to regenerate
 * `failureDetails` by sniffing the message, so an HTTP caller got
 * `UB-UNKNOWN-ERROR` and the suggestion only in prose.
 *
 * Every expectation is a hand-written literal.
 */

import { describe, it, expect } from 'vitest';
import { createHandlers, type ActionExecutorLike, type RegistryLike } from './handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import { makeElementRow } from './__fixtures__/element-rows';

function registryWith(id: string): RegistryLike {
  const element = makeElementRow(id);
  return fakeRegistryLike({
    getElement: (elementId: string) => (elementId === id ? element : undefined),
  });
}

function executorReturning(result: Record<string, unknown>): ActionExecutorLike {
  return makeActionExecutorLike({ executeAction: async () => result });
}

describe('executeElementAction failure arm (ui-bridge-server)', () => {
  it("carries the executor's errorCode and didYouMean context", async () => {
    const executorDetails = {
      errorCode: 'UB-UNSUPPORTED-ACTION',
      message:
        "Unknown action 'press' for element 'submit'. This element accepts: click. Did you mean 'click'?",
      elementId: 'submit',
      context: { action: 'press', supportedActions: ['click'], didYouMean: 'click' },
    };
    const handlers = createHandlers(
      registryWith('submit'),
      executorReturning({
        success: false,
        error: executorDetails.message,
        failureDetails: executorDetails,
      })
    );

    const res = await handlers.executeElementAction!('submit', { action: 'press' });

    expect(res.success).toBe(false);
    expect(res.code).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.data?.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(res.data?.failureDetails?.context).toEqual({
      action: 'press',
      supportedActions: ['click'],
      didYouMean: 'click',
    });
  });

  it("keeps a handler's hoisted code verbatim", async () => {
    const handlers = createHandlers(
      registryWith('pane'),
      executorReturning({
        success: false,
        error: 'terminal has exited',
        code: 'TERMINAL_EXITED',
        failureDetails: { errorCode: 'UB-ACTION-FAILED', message: 'terminal has exited' },
      })
    );

    const res = await handlers.executeElementAction!('pane', { action: 'sendKeys' });

    expect(res.code).toBe('TERMINAL_EXITED');
    expect(res.data?.failureDetails?.errorCode).toBe('UB-ACTION-FAILED');
  });

  it('still derives details from the message when the executor sent none', async () => {
    const handlers = createHandlers(
      registryWith('btn'),
      executorReturning({ success: false, error: 'Element is disabled' })
    );

    const res = await handlers.executeElementAction!('btn', { action: 'click' });

    expect(res.code).toBe('UB-ELEM-NOT-ENABLED');
    expect(res.data?.failureDetails?.errorCode).toBe('UB-ELEM-NOT-ENABLED');
  });

  it("names a covered target's refusal when the executor sent no details", async () => {
    const handlers = createHandlers(
      registryWith('submit'),
      executorReturning({ success: false, error: 'element is blocked by "div#modal"' })
    );
    const res = await handlers.executeElementAction!('submit', { action: 'click' });
    expect(res.data?.failureDetails?.errorCode).toBe('UB-ELEM-BLOCKED');
  });
});
