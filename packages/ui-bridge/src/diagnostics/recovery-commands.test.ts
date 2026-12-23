/**
 * A recovery runs a suggestion's `command` as an instruction, so a command
 * must name what it acts on. `click close button` names no particular control
 * and could press any close button on the page.
 */

import { describe, expect, it } from 'vitest';
import { ERROR_SUGGESTIONS } from './index';

describe('diagnostics catalog recovery commands', () => {
  it('never suggests clicking an unnamed close button', () => {
    const commands = Object.values(ERROR_SUGGESTIONS)
      .flat()
      .map((s) => s.command)
      .filter((command) => command !== undefined);

    expect(commands.length).toBeGreaterThan(0);
    expect(commands).not.toContain('click close button');
  });
});
