/**
 * The DIRECT (non-relay) transport must not bless an inner failure either.
 *
 * `createHandlers`' `executeElementAction` detects an executor failure and
 * enriches it with `failureDetails` — and then used to return it as
 * `success({...actionResult, failureDetails})`, i.e.
 * `{ success: true, data: { success: false, … } }` at HTTP 200. That is the
 * same lie as the relay seam wore, on the other transport: a refused action
 * reported as a completed one to every consumer that branches on the envelope
 * (all of them — it is the documented contract).
 *
 * A verification instrument that reports success while doing nothing is worth
 * less than one that fails loudly, and the transport a caller happens to reach
 * must not change the verdict.
 */

import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest';
import { createHandlers, type ActionExecutorLike } from './handlers';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import type { ControlActionResponse } from '../control';

beforeAll(() => {
  if (typeof document !== 'undefined' && !document.elementFromPoint) {
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => null,
    });
  }
});

describe('direct executeElementAction · an executor failure is an OUTER failure', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let handlers: ReturnType<typeof createHandlers>;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    handlers = createHandlers(registry, executor);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    registry.clear();
  });

  it('an unresolvable element is reported as a failure, not a success with a buried one', async () => {
    const result = await handlers.executeElementAction!('no-such-element', { action: 'click' });

    expect(result.success).toBe(false);
    expect(String(result.error).length).toBeGreaterThan(0);
    // The enriched payload is preserved verbatim — only the verdict changed.
    const data = result.data as { success?: boolean; failureDetails?: { errorCode?: string } };
    expect(data.success).toBe(false);
    expect(data.failureDetails?.errorCode).toBeTruthy();
  });

  it.each([
    ['Element is disabled', 'UB-ELEM-NOT-ENABLED'],
    ['element is blocked by "div#modal"', 'UB-ELEM-BLOCKED'],
  ])('derives details from the message %j when the executor sent none', async (message, code) => {
    const host = document.createElement('button');
    container.appendChild(host);
    registry.registerElement('save', host, { type: 'button', actions: ['click'] });
    vi.spyOn(executor, 'executeAction').mockResolvedValue({
      success: false,
      error: message,
      durationMs: 0,
      timestamp: 0,
    });

    const result = await handlers.executeElementAction!('save', { action: 'click' });

    expect(result).toMatchObject({
      success: false,
      code,
      data: { failureDetails: { errorCode: code } },
    });
  });

  it('a body with no action is refused as an unknown action, not crashed on', async () => {
    const host = document.createElement('button');
    container.appendChild(host);
    registry.registerElement('save', host, { type: 'button', actions: ['click'] });

    const result = await handlers.executeElementAction!('save', {} as { action: string });

    expect(result.success).toBe(false);
    expect(String(result.error)).not.toMatch(/Cannot read properties|toLowerCase|trim/);
    expect((result as { code?: string }).code).toBe('UB-UNSUPPORTED-ACTION');
  });

  it('a batch step with no action is refused on its own, not the whole batch — and the batch is an outer failure', async () => {
    const host = document.createElement('button');
    container.appendChild(host);
    registry.registerElement('save', host, { type: 'button', actions: ['click', 'focus'] });

    const result = await handlers.controlBatch!({
      actions: [
        { type: 'action', id: 'save' },
        { type: 'action', id: 'save', request: { action: 'focus' } },
      ],
      stop_on_error: false,
    });

    const data = result.data as {
      completed: number;
      failedCount: number;
      succeededCount: number;
      results: Array<{
        success: boolean;
        code?: string;
        data?: { failureDetails?: { errorCode?: string } };
      }>;
    };
    expect(String(result.error ?? '')).not.toMatch(/Cannot read properties/);
    expect(result.success).toBe(false);
    expect(result.code).toBe('UB-VALIDATION-ERROR');
    expect(data.completed).toBe(2);
    expect(data.failedCount).toBe(1);
    expect(data.succeededCount).toBe(1);
    expect(data.results[0].success).toBe(false);
    expect(data.results[0].code).toBe('UB-VALIDATION-ERROR');
    expect(data.results[0].data?.failureDetails?.errorCode).toBe('INVALID_REQUEST');
    expect(data.results[1].success).toBe(true);
  });

  it.each<[string, ControlActionResponse | undefined]>([
    ['no data', undefined],
    ['data saying success', { success: true, durationMs: 0, timestamp: 1 }],
  ])(
    'a step whose envelope failed is a failed step, whatever its data says (%s)',
    async (_name, data) => {
      handlers.executeElementAction = async () => ({
        success: false,
        error: 'the action timed out',
        code: 'UB-ACTION-TIMEOUT',
        ...(data !== undefined ? { data } : {}),
        timestamp: 1,
      });
      const result = await handlers.controlBatch!({
        actions: [{ type: 'action', id: 'save', request: { action: 'click' } }],
      });
      const batch = result.data as {
        failedCount: number;
        results: Array<{ success: boolean; error?: string; code?: string }>;
      };
      expect(result.success).toBe(false);
      expect(batch.failedCount).toBe(1);
      expect(batch.results[0]).toMatchObject({
        success: false,
        error: 'the action timed out',
        code: 'UB-ACTION-TIMEOUT',
      });
    }
  );

  it('a step whose envelope failed is a failed step, whatever its data says (data with no verdict)', async () => {
    // Where such data comes from: `ActionExecutorLike.executeAction` is
    // declared `Promise<unknown>`, so a host executor may answer with a
    // `success` that is present but neither true nor false. The handler then
    // fails the envelope and keeps that result verbatim under `data` — data
    // that does not say the step failed, which is what the batch guard reads.
    const hostExecutor: ActionExecutorLike = {
      executeAction: async () => ({
        success: undefined,
        error: 'the action timed out',
        code: 'UB-ACTION-TIMEOUT',
        clicked: false,
      }),
      executeComponentAction: async () => ({ success: false }),
    };
    const host = document.createElement('button');
    container.appendChild(host);
    registry.registerElement('save', host, { type: 'button', actions: ['click'] });
    const withHost = createHandlers(registry, hostExecutor);

    const answer = await withHost.executeElementAction('save', { action: 'click' });
    expect(answer.success).toBe(false);
    expect(answer.data).toBeDefined();
    expect(answer.data?.success).toBeUndefined();

    const result = await withHost.controlBatch!({
      actions: [{ type: 'action', id: 'save', request: { action: 'click' } }],
    });
    expect(result.success).toBe(false);
    expect(result.data?.failedCount).toBe(1);
    expect(result.data?.results[0]).toMatchObject({
      success: false,
      error: 'the action timed out',
      code: 'UB-ACTION-TIMEOUT',
    });
  });

  it("a custom-action handler's typed throw keeps its own code on the envelope", async () => {
    const host = document.createElement('div');
    container.appendChild(host);
    registry.registerElement('terminal-pane', host, {
      type: 'custom',
      customActions: {
        sendKeys: {
          id: 'sendKeys',
          handler: () => {
            throw Object.assign(new Error('terminal has exited'), {
              code: 'TERMINAL_EXITED',
              exitCode: 137,
            });
          },
        },
      },
    });

    const result = await handlers.executeElementAction!('terminal-pane', {
      action: 'sendKeys',
      params: { keys: [{ key: 'Enter' }] },
    });

    expect(result.success).toBe(false);
    // The handler's vocabulary, not the SDK taxonomy — propagated verbatim so a
    // driver can branch on it without prose matching.
    expect(result.code).toBe('TERMINAL_EXITED');
    expect(String(result.error)).toContain('terminal has exited');
  });

  it("an unknown verb keeps the executor's errorCode and didYouMean over HTTP", async () => {
    // Follow-up to #279: the executor's own `failureDetails` (typed errorCode +
    // context) used to be replaced by a message-sniffed `UB-UNKNOWN-ERROR`.
    const input = document.createElement('input');
    container.appendChild(input);
    registry.registerElement('command-bar', input, {
      type: 'input',
      label: 'command-bar',
      actions: ['focus', 'type', 'sendKeys'],
    });

    const result = await handlers.executeElementAction!('command-bar', { action: 'press' });

    expect(result.success).toBe(false);
    expect(result.code).toBe('UB-UNSUPPORTED-ACTION');
    const details = result.data?.failureDetails;
    expect(details?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
    expect(details?.context).toEqual({
      action: 'press',
      supportedActions: ['focus', 'type', 'sendKeys'],
      didYouMean: 'sendKeys',
    });
  });

  it("a disabled element reports the executor's own errorCode, not a message sniff", async () => {
    const button = document.createElement('button');
    button.disabled = true;
    container.appendChild(button);
    registry.registerElement('locked', button, { type: 'button' });

    const result = await handlers.executeElementAction!('locked', { action: 'click' });

    expect(result.success).toBe(false);
    const details = result.data?.failureDetails;
    expect(result.code).toBe(details?.errorCode);
    expect(details?.errorCode).toBe('UB-ELEM-DISABLED');
  });

  it('a genuinely successful action is untouched', async () => {
    const button = document.createElement('button');
    container.appendChild(button);
    registry.registerElement('btn', button, { type: 'button' });

    let clicks = 0;
    button.addEventListener('click', () => {
      clicks += 1;
    });

    const result = await handlers.executeElementAction!('btn', { action: 'click' });

    expect(result.success).toBe(true);
    expect(clicks).toBe(1);
  });
});
