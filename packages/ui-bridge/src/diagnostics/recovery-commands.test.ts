/**
 * A recovery runs a suggestion's `command` as an instruction, without knowing
 * which element it should act on. So every catalog command parses to a wait or
 * a scroll. `check page status` ticked a matching checkbox and `click close
 * button` pressed any close; one that parses to nothing (`refresh page`) only
 * fails and spends a retry.
 */

import { describe, expect, it } from 'vitest';
import { parseNLInstruction } from '../ai/nl-action-parser';
import { ERROR_SUGGESTIONS } from './index';

describe('diagnostics catalog recovery commands', () => {
  it('carries only commands that parse to a wait or a scroll', () => {
    const commands = Object.values(ERROR_SUGGESTIONS)
      .flat()
      .map((s) => s.command)
      .filter((command) => command !== undefined);

    expect(commands.length).toBeGreaterThan(0);
    const unwanted = commands.filter((command) => {
      const action = parseNLInstruction(command)?.action;
      return action !== 'wait' && action !== 'scroll';
    });
    expect(unwanted).toEqual([]);
  });
});
