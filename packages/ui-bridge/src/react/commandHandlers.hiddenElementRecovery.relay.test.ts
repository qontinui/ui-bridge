/**
 * The relay's own recovery suggestions for a hidden element advise closing a
 * blocking popup without naming a command for it: a recovery would run that
 * command as an instruction and could press an unrelated close control.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { getGlobalRegistry } from '../core/registry';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

type ActionResult = {
  success?: boolean;
  failureDetails?: {
    errorCode?: string;
    suggestedActions?: Array<{ suggestion: string; command?: string }>;
  };
};

describe('relay recovery suggestions for a hidden element', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    getGlobalRegistry().clear();
  });

  it('keeps the popup advice and gives it no command', async () => {
    const button = document.createElement('button');
    button.textContent = 'Save';
    button.style.display = 'none';
    document.body.appendChild(button);
    getGlobalRegistry().registerElement('el-hidden', button, { type: 'button' });

    const result = (await executeCommand(
      'executeElementAction',
      { id: 'el-hidden', request: { action: 'click' } },
      emptyBridge
    )) as ActionResult;

    expect(result.success).toBe(false);
    expect(result.failureDetails?.errorCode).toBe('ELEMENT_NOT_VISIBLE');
    const popupAdvice = result.failureDetails?.suggestedActions?.find((s) =>
      s.suggestion.startsWith('Close any blocking modals')
    );
    expect(popupAdvice).toBeDefined();
    expect(popupAdvice?.command).toBeUndefined();
  });
});
