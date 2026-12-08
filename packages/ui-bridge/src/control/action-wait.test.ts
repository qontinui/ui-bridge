/**
 * The shared element-action wait's input check and poll schedule — plan
 * `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ACTION_WAIT_TIMEOUT_MS,
  MIN_WIRE_WAIT_INTERVAL_MS,
  readWaitOptions,
  waitForState,
} from './action-wait';
import type { ElementState } from '../core/types';
import { track } from '../core/__tests__/tracked-run';

describe('readWaitOptions', () => {
  it('reads an absent waitOptions as no wait', () => {
    expect(readWaitOptions(undefined)).toEqual({ ok: true, waitOptions: undefined });
  });

  it('accepts a well-formed waitOptions, including the bounds themselves', () => {
    const waitOptions = {
      visible: true,
      enabled: false,
      focused: false,
      state: { ariaBusy: false },
      timeout: MAX_ACTION_WAIT_TIMEOUT_MS,
      interval: MIN_WIRE_WAIT_INTERVAL_MS,
    };
    expect(readWaitOptions(waitOptions, { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS })).toEqual({
      ok: true,
      waitOptions,
    });
    expect(readWaitOptions({ timeout: 0 })).toEqual({ ok: true, waitOptions: { timeout: 0 } });
  });

  it('caps the timeout only when the caller passes a cap: an in-process caller keeps any finite timeout', () => {
    expect(readWaitOptions({ timeout: 40000 })).toEqual({
      ok: true,
      waitOptions: { timeout: 40000 },
    });
    expect(
      readWaitOptions({ timeout: 29001 }, { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS })
    ).toEqual({
      ok: false,
      message: 'waitOptions.timeout must be at most 29000 ms',
    });
    expect(
      readWaitOptions({ timeout: 30000 }, { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS })
    ).toEqual({
      ok: false,
      message: 'waitOptions.timeout must be at most 29000 ms',
    });
  });

  it('at the wire, refuses an interval below 10 ms and accepts 10 ms', () => {
    const wire = { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS };
    expect(readWaitOptions({ interval: 9 }, wire)).toEqual({
      ok: false,
      message: 'waitOptions.interval must be at least 10 ms',
    });
    expect(readWaitOptions({ interval: 10 }, wire)).toEqual({
      ok: true,
      waitOptions: { interval: 10 },
    });
    // In process there is no floor.
    expect(readWaitOptions({ interval: 1 })).toEqual({ ok: true, waitOptions: { interval: 1 } });
  });

  it('at the wire, refuses a key that is not a wait option, naming it', () => {
    const wire = { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS };
    expect(readWaitOptions({ timout: 500 }, wire)).toEqual({
      ok: false,
      message:
        'waitOptions.timout is not a wait option (expected timeout, interval, visible, enabled, focused, state)',
    });
    expect(readWaitOptions({ visible: true, extra: null }, wire)).toMatchObject({
      ok: false,
      message: expect.stringContaining('waitOptions.extra is not a wait option'),
    });
    expect(
      readWaitOptions(
        {
          timeout: 1000,
          interval: 50,
          visible: true,
          enabled: true,
          focused: false,
          state: { checked: true },
        },
        wire
      ).ok
    ).toBe(true);
  });

  it('treats a null waitOptions as absent: no wait', () => {
    expect(readWaitOptions(null)).toEqual({ ok: true, waitOptions: undefined });
    expect(readWaitOptions(null, { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS })).toEqual({
      ok: true,
      waitOptions: undefined,
    });
  });

  it('treats a field set to null as absent', () => {
    expect(
      readWaitOptions({
        timeout: null,
        interval: null,
        visible: null,
        enabled: null,
        focused: null,
        state: null,
      })
    ).toEqual({ ok: true, waitOptions: {} });
  });

  it('treats a field set to undefined as absent', () => {
    expect(readWaitOptions({ timeout: undefined, visible: undefined, state: undefined })).toEqual({
      ok: true,
      waitOptions: {},
    });
  });

  it.each([
    ['a string', 'soon', 'waitOptions must be an object'],
    ['an array', [], 'waitOptions must be an object'],
    ['a non-number timeout', { timeout: '100' }, 'waitOptions.timeout must be a finite number'],
    ['a NaN interval', { interval: Number.NaN }, 'waitOptions.interval must be a finite number'],
    ['a negative timeout', { timeout: -1 }, 'waitOptions.timeout must be at least 0 ms'],
    ['a zero interval', { interval: 0 }, 'waitOptions.interval must be greater than 0'],
    ['a negative interval', { interval: -5 }, 'waitOptions.interval must be greater than 0'],
    ['a non-boolean visible', { visible: 'yes' }, 'waitOptions.visible must be a boolean'],
    ['a non-boolean enabled', { enabled: 1 }, 'waitOptions.enabled must be a boolean'],
    ['a non-boolean focused', { focused: 0 }, 'waitOptions.focused must be a boolean'],
    ['a non-object state', { state: 'ready' }, 'waitOptions.state must be an object'],
    ['an array state', { state: [] }, 'waitOptions.state must be an object'],
  ])('refuses %s', (_name, value, message) => {
    expect(readWaitOptions(value)).toEqual({ ok: false, message });
  });
});

describe('waitForState', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('falls back to the default timeout for an explicit undefined, and ends there', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      waitForState(() => state(false), { enabled: true, timeout: undefined, interval: undefined })
    );
    await vi.advanceTimersByTimeAsync(9999);
    expect(run.state, run.why).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    expect(await run.result).toMatchObject({ met: false, waitedMs: 10000 });
  });

  it('falls back to the defaults for a NaN timeout and interval, and ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(
      waitForState(() => state(false), { enabled: true, timeout: Number.NaN, interval: Number.NaN })
    );
    await vi.advanceTimersByTimeAsync(10000);
    expect(run.state, run.why).toBe('fulfilled');
    expect(await run.result).toMatchObject({ met: false, waitedMs: 10000 });
  });

  const state = (enabled: boolean): ElementState => ({
    visible: true,
    enabled,
    disabled: !enabled,
    ariaDisabled: false,
    focused: false,
    ariaBusy: false,
    rect: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
  });

  it('checks once at timeout 0: met at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const run = track(waitForState(() => state(true), { enabled: true, timeout: 0 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    expect(await run.result).toMatchObject({ met: true, waitedMs: 0 });
  });

  it('checks once at timeout 0: unmet fails at once, with the state it read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const readState = vi.fn(() => state(false));
    const run = track(waitForState(readState, { enabled: true, timeout: 0 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result).toMatchObject({ met: false, waitedMs: 0, state: state(false) });
    expect(readState).toHaveBeenCalledTimes(1);
  });

  it('takes its last poll at the deadline, never sleeping past it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let enabled = false;
    setTimeout(() => {
      enabled = true;
    }, 150);
    const run = track(
      waitForState(() => state(enabled), { enabled: true, timeout: 150, interval: 100 })
    );
    await vi.advanceTimersByTimeAsync(149);
    expect(run.state, run.why).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    expect(await run.result).toMatchObject({ met: true, waitedMs: 150 });
  });
});
