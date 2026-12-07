/**
 * `GET /control/idle-status/:signal` naming no registered signal is a request
 * whose parameter names nothing, not a missing ELEMENT: its canonical code is
 * `UB-VALIDATION-ERROR` (a parameter value the caller must change; nothing to
 * wait for or scroll to), never `UB-ELEM-NOT-FOUND`, whose recovery tells the
 * caller to wait for an element to load.
 */
import { describe, expect, it } from 'vitest';
import { INTERNAL_CODE_TO_CANONICAL, mapInternalErrorCode } from './index';
import { UIBridgeRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createHandlers } from '../server/handlers';
import { codeOfThrown } from './index';
import { executeCommand, __resetRelayForTest } from '../react/commandHandlers';

describe('SIGNAL_NOT_FOUND', () => {
  it('maps by code, not by the "not found" message heuristic', () => {
    expect(INTERNAL_CODE_TO_CANONICAL.SIGNAL_NOT_FOUND).toBe('UB-VALIDATION-ERROR');
    expect(
      mapInternalErrorCode('SIGNAL_NOT_FOUND', 'Signal not found: scene:x. Available: dom')
    ).toBe('UB-VALIDATION-ERROR');
  });

  it('GET /control/idle-status/:signal for an unknown signal answers UB-VALIDATION-ERROR', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    const response = (await handlers.getIdleSignalStatus('scene:nowhere')) as {
      success: boolean;
      error?: string;
      code?: string;
    };
    expect(response.success).toBe(false);
    expect(response.error).toMatch(/^Signal not found: scene:nowhere\./);
    expect(response.code).toBe('UB-VALIDATION-ERROR');
  });

  it('the relay transport refuses an unknown signal the same way, not with a null result', async () => {
    __resetRelayForTest();
    let thrown: unknown;
    try {
      const result = await executeCommand(
        'getIdleSignalStatus',
        { signal: 'scene:nowhere' },
        { elements: [], getElement: () => undefined, components: [], workflows: [] }
      );
      thrown = { returned: result };
    } catch (e) {
      thrown = e;
    } finally {
      __resetRelayForTest();
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(/^Signal not found: scene:nowhere\./);
    expect((thrown as { code?: string }).code).toBe('SIGNAL_NOT_FOUND');
    // The relay client's thrown-error arm turns this into the canonical code.
    expect(codeOfThrown(thrown)).toBe('UB-VALIDATION-ERROR');
  });
});
