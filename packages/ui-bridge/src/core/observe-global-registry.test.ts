import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getGlobalRegistry,
  observeGlobalRegistry,
  resetGlobalRegistry,
  setGlobalRegistry,
  UIBridgeRegistry,
} from './registry';

const KEY = Symbol.for('@qontinui/ui-bridge/globalRegistry');
const stops: Array<() => void> = [];
const observe = (onChange: Parameters<typeof observeGlobalRegistry>[0]) => {
  const stop = observeGlobalRegistry(onChange);
  stops.push(stop);
  return stop;
};

afterEach(() => {
  while (stops.length) stops.pop()?.();
  resetGlobalRegistry();
});

describe('observeGlobalRegistry', () => {
  it('hears a write made straight to the slot, as another SDK build makes it', () => {
    const seen = vi.fn();
    observe(seen);
    const next = new UIBridgeRegistry();
    Reflect.set(globalThis, KEY, next);
    expect(seen).toHaveBeenCalledExactlyOnceWith(next);
    expect(getGlobalRegistry()).toBe(next);
  });

  it('is silent for the same registry, and reports a cleared slot as null', () => {
    const registry = new UIBridgeRegistry();
    setGlobalRegistry(registry);
    const seen = vi.fn();
    observe(seen);
    setGlobalRegistry(registry);
    expect(seen).not.toHaveBeenCalled();
    resetGlobalRegistry();
    expect(seen).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('a throwing listener does not break the write', () => {
    observe(() => {
      throw new Error('observer');
    });
    const next = new UIBridgeRegistry();
    expect(() => setGlobalRegistry(next)).not.toThrow();
    expect(getGlobalRegistry()).toBe(next);
  });

  it('stopping restores a plain slot that keeps the current registry', () => {
    const seen = vi.fn();
    const stop = observe(seen);
    const kept = new UIBridgeRegistry();
    setGlobalRegistry(kept);
    stop();
    expect(Object.getOwnPropertyDescriptor(globalThis, KEY)).toMatchObject({
      value: kept,
      writable: true,
    });
    setGlobalRegistry(new UIBridgeRegistry());
    expect(seen).toHaveBeenCalledOnce();
  });

  it.each([
    ['inner first', 0],
    ['outer first', 1],
  ])('two observers both hear, and stop independently (%s)', (_name, first) => {
    const seen = [vi.fn(), vi.fn()];
    const stop = [observe(seen[0]), observe(seen[1])];
    setGlobalRegistry(new UIBridgeRegistry());
    expect(seen.map((s) => s.mock.calls.length)).toEqual([1, 1]);

    stop[first]();
    const next = new UIBridgeRegistry();
    setGlobalRegistry(next);
    expect(seen[first]).toHaveBeenCalledTimes(1);
    expect(seen[1 - first]).toHaveBeenCalledTimes(2);

    stop[1 - first]();
    const last = new UIBridgeRegistry();
    setGlobalRegistry(last);
    expect(seen.map((s) => s.mock.calls.length).sort()).toEqual([1, 2]);
    expect(getGlobalRegistry()).toBe(last);
  });
});
