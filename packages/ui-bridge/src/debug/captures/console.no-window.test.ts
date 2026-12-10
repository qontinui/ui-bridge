// @vitest-environment node
/**
 * installConsoleCapture where there is no `window`, as in a server render.
 * UIBridgeProvider installs the capture during render and uninstalls it in an
 * effect's cleanup, which a server render never runs, so a wrapper installed
 * there would stay, and every render would add one.
 */

import { describe, expect, it, vi } from 'vitest';

import type { ConsoleCapturedEvent } from '../browser-capture-types';
import { attempt, describeThrown } from './__tests__/thrown';
import { installConsoleCapture } from './console';

const METHODS = ['error', 'warn', 'debug', 'log', 'info'] as const;

const EVERY_LEVEL: ReadonlySet<ConsoleCapturedEvent['level']> = new Set([
  ...METHODS,
  'unhandledrejection',
]);

describe('installConsoleCapture without a window', () => {
  it('wraps no console method, records no call, and its cleanup changes nothing', () => {
    expect(typeof window).toBe('undefined');
    const saved = METHODS.map((method) => console[method]);
    // Stand-ins, so the calls below print nothing.
    const standIns = METHODS.map(() => vi.fn());
    METHODS.forEach((method, i) => {
      console[method] = standIns[i];
    });
    try {
      const emit = vi.fn();
      // A throw from the install is asserted after the wrap checks, so an
      // install that wraps a method and then throws fails on the wrap.
      let dispose: () => void = () => {};
      const installed = attempt(() => {
        dispose = installConsoleCapture(emit, { levels: EVERY_LEVEL });
      });

      METHODS.forEach((method, i) => {
        expect(console[method], `console.${method}`).toBe(standIns[i]);
        console[method]('a call');
        expect(standIns[i]).toHaveBeenCalledWith('a call');
      });
      expect(emit).not.toHaveBeenCalled();
      expect(installed.threw, `the install threw ${describeThrown(installed.thrown)}`).toBe(false);

      const disposed = attempt(dispose);
      expect(disposed.threw, `dispose threw ${describeThrown(disposed.thrown)}`).toBe(false);
      METHODS.forEach((method, i) => {
        expect(console[method], `console.${method}`).toBe(standIns[i]);
      });
    } finally {
      METHODS.forEach((method, i) => {
        console[method] = saved[i];
      });
    }
  });
});
