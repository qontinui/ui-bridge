/**
 * The native twin of the ONE param gate — plan
 * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 3 (D8).
 *
 * `CustomAction.paramSchema` is carried in lockstep with `@qontinui/ui-bridge`:
 * the element row emits it verbatim (absent stays absent), and the element
 * custom dispatch validates against it before the handler runs.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { serializeElementCustomActions } from './element-actions';
import { gateActionParams } from './param-gate';
import { resetDefaultParamValidationMode, setDefaultParamValidationMode } from './param-schema';
import { NativeUIBridgeRegistry } from './registry';
import type { CustomAction, NativeElementRef } from './types';
import { DefaultNativeActionExecutor } from '../control/action-executor';

const AMOUNT_SCHEMA = {
  type: 'object',
  properties: { amount: { type: 'integer' } },
  required: ['amount'],
  additionalProperties: false,
};

function payAction(calls: unknown[]): CustomAction {
  return {
    id: 'pay',
    effect: 'write',
    paramSchema: AMOUNT_SCHEMA,
    handler: (params?: unknown) => {
      calls.push(params);
      return 'paid';
    },
  };
}

function executorWith(calls: unknown[]): DefaultNativeActionExecutor {
  const registry = new NativeUIBridgeRegistry();
  registry.registerElement(
    'wallet',
    { current: {} as unknown as NativeElementRef },
    { type: 'button', actions: ['press'], customActions: { pay: payAction(calls) } }
  );
  return new DefaultNativeActionExecutor(registry);
}

afterEach(() => {
  resetDefaultParamValidationMode();
  vi.restoreAllMocks();
});

describe('native paramSchema on element custom actions', () => {
  it('the row carries a declared paramSchema verbatim, and leaves it absent otherwise', () => {
    // The element's own record type (`RegisteredNativeElement.customActions`), so
    // an action's `id` and `handler` are carried as a registered row carries them.
    const actions: Record<string, CustomAction> = {
      pay: payAction([]),
      ping: { id: 'ping', handler: () => undefined },
    };
    const out = serializeElementCustomActions(actions);
    expect(out).toEqual([
      { id: 'pay', effect: 'write', paramSchema: AMOUNT_SCHEMA },
      { id: 'ping' },
    ]);
    expect('paramSchema' in out![1]).toBe(false);
  });

  it('under enforce, the element custom dispatch refuses invalid params before the handler', async () => {
    setDefaultParamValidationMode('enforce');
    const calls: unknown[] = [];
    const executor = executorWith(calls);

    const res = await executor.executeAction('wallet', {
      action: 'pay',
      params: { amount: 'lots' },
    });

    expect(res.success).toBe(false);
    expect(res.code).toBe('UB-ACTION-REJECTED');
    expect(res.error).toMatch(/^Action "pay" on element "wallet" was rejected:/);
    expect(calls).toEqual([]);

    const ok = await executor.executeAction('wallet', { action: 'pay', params: { amount: 4 } });
    expect(ok.success).toBe(true);
    expect(calls).toEqual([{ amount: 4 }]);
  });

  it('under warn, the handler runs and the warning names the action', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls: unknown[] = [];
    const executor = executorWith(calls);

    const res = await executor.executeAction('wallet', { action: 'pay', params: {} });

    expect(res.success).toBe(true);
    expect(calls).toEqual([{}]);
    expect(
      warn.mock.calls.some((c) =>
        String(c[0]).startsWith('[ui-bridge-native] Action "pay" on element "wallet"')
      )
    ).toBe(true);
  });

  it('gateActionParams answers UB-VALIDATION-ERROR for a schema it cannot evaluate', () => {
    const exploding = new Proxy(
      {},
      {
        get(_t, key) {
          if (key === 'type') return 'object';
          throw new Error('schema exploded');
        },
        ownKeys() {
          throw new Error('schema exploded');
        },
      }
    ) as Record<string, unknown>;
    const verdict = gateActionParams(exploding, {}, 'enforce', {
      action: 'pay',
      ownerKind: 'element',
      ownerId: 'wallet',
    });
    expect(verdict).toMatchObject({ ok: false, errorCode: 'UB-VALIDATION-ERROR' });
  });
});
