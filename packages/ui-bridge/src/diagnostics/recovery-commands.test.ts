/**
 * A recovery runs a suggestion's `command` as an instruction, without knowing
 * which element it should act on. So no catalog command may change the page:
 * each one parses to a wait or a scroll, or to nothing at all. (`check page
 * status` ticked a matching checkbox; `click close button` pressed any close.)
 */

import { describe, expect, it } from 'vitest';
import { parseNLInstruction } from '../ai/nl-action-parser';
import { ERROR_SUGGESTIONS } from './index';

describe('diagnostics catalog recovery commands', () => {
  it('never carries a command that changes the page', () => {
    const commands = Object.values(ERROR_SUGGESTIONS)
      .flat()
      .map((s) => s.command)
      .filter((command) => command !== undefined);

    expect(commands.length).toBeGreaterThan(0);
    const changing = commands.filter((command) => {
      const action = parseNLInstruction(command)?.action;
      return action !== undefined && action !== 'wait' && action !== 'scroll';
    });
    expect(changing).toEqual([]);
  });
});
