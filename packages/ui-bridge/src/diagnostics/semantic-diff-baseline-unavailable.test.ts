/**
 * `GET /ai/diff?since=` naming no snapshot the door retains is a request whose
 * parameter names nothing the caller can diff from: its canonical code is
 * `UB-VALIDATION-ERROR` (change `since`), on every door — by the code, never by
 * the message heuristic, which would answer `UB-UNKNOWN-ERROR` for it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { INTERNAL_CODE_TO_CANONICAL, codeOfThrown, mapInternalErrorCode } from './index';
import { UIBridgeRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createAIHandlers, createHandlers } from '../server/handlers';
import { executeCommand, __resetRelayForTest } from '../react/commandHandlers';
import {
  SEMANTIC_DIFF_BASELINE_UNAVAILABLE,
  SemanticDiffBaselineUnavailableError,
} from '../ai/semantic-diff-door';

afterEach(() => {
  __resetRelayForTest();
  resetGlobalRegistry();
});

describe('SEMANTIC_DIFF_BASELINE_UNAVAILABLE', () => {
  it('maps by code, with or without its message, to UB-VALIDATION-ERROR', () => {
    expect(INTERNAL_CODE_TO_CANONICAL[SEMANTIC_DIFF_BASELINE_UNAVAILABLE]).toBe(
      'UB-VALIDATION-ERROR'
    );
    expect(
      mapInternalErrorCode(
        SEMANTIC_DIFF_BASELINE_UNAVAILABLE,
        'No retained snapshot for since="snapshot-9-1": no retained snapshot has that id'
      )
    ).toBe('UB-VALIDATION-ERROR');
    // The relay client's thrown-error arm reads the code alone.
    expect(
      codeOfThrown(
        new SemanticDiffBaselineUnavailableError('any wording', {
          since: '"x"',
          oldestRetained: null,
          retained: 0,
        })
      )
    ).toBe('UB-VALIDATION-ERROR');
  });

  it.each([
    ['createHandlers', createHandlers],
    ['createAIHandlers', createAIHandlers],
  ])('%s: GET /ai/diff?since=<unheld> answers UB-VALIDATION-ERROR', async (_name, create) => {
    const registry = new UIBridgeRegistry();
    const handlers = create(registry, createActionExecutor(registry));

    const response = await handlers.getSemanticDiff({ since: 'snapshot-9-1' });

    expect(response.success).toBe(false);
    expect(response.error).toMatch(/^No retained snapshot for since="snapshot-9-1"/);
    expect(response.code).toBe('UB-VALIDATION-ERROR');
  });

  it('the relay transport refuses by throwing the coded error, not by answering an empty diff', async () => {
    let thrown: unknown;
    try {
      const result = await executeCommand(
        'getSemanticDiff',
        { since: 'snapshot-9-1' },
        { elements: [], getElement: () => undefined, components: [], workflows: [] }
      );
      thrown = { returned: result };
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(/^No retained snapshot for since="snapshot-9-1"/);
    expect((thrown as { code?: string }).code).toBe(SEMANTIC_DIFF_BASELINE_UNAVAILABLE);
    expect(codeOfThrown(thrown)).toBe('UB-VALIDATION-ERROR');
  });
});
