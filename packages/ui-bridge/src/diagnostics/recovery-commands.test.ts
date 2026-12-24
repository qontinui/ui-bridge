/**
 * A recovery runs a suggestion's `command` as an instruction, without knowing
 * which element it should act on. So every catalog command is a timed wait or a
 * page scroll, which name none. `check page status` ticked a matching checkbox
 * and `click close button` pressed any close; `refresh page` failed to parse and
 * `wait for loading` searched for an element called "loading", so each only
 * spent a retry.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_EXECUTOR_CONFIG } from '../ai/nl-action-executor';
import { isPageScroll, parseNLInstruction, timedWaitMs } from '../ai/nl-action-parser';
import { ERROR_SUGGESTIONS } from './index';

describe('diagnostics catalog recovery commands', () => {
  it('carries only timed waits and page scrolls', () => {
    const commands = Object.values(ERROR_SUGGESTIONS)
      .flat()
      .map((s) => s.command)
      .filter((command) => command !== undefined);

    expect(commands.length).toBeGreaterThan(0);
    const unwanted = commands.filter((command) => {
      const action = parseNLInstruction(command);
      return (
        !action ||
        !(
          isPageScroll(action) ||
          (timedWaitMs(action) ?? Infinity) <= DEFAULT_EXECUTOR_CONFIG.defaultTimeout
        )
      );
    });
    expect(unwanted).toEqual([]);
  });
});
