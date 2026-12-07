/**
 * The case fence the cold-boot injected tests share (`injected-case-fence.ts`):
 * a case's in-flight `execute` calls finish before its teardown, and a call
 * made after its case ended never reaches the page. Finding ac099467.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootInjected, settleInjectedCase } from './injected-case-fence';
import type { InjectedRuntimeApi } from './types';

/** Install a stand-in runtime whose `execute` records each call it ACTS on. */
function fakeRuntime(acted: string[], release: Promise<void>): () => Promise<void> {
  return async () => {
    window.__uiBridgeInjected = {
      execute: async (action: string) => {
        await release;
        acted.push(action);
        return { success: true };
      },
    } as unknown as InjectedRuntimeApi;
  };
}

afterEach(async () => {
  await settleInjectedCase();
  delete window.__uiBridgeInjected;
});

describe('injected case fence', () => {
  it('settleInjectedCase waits for an execute still in flight', async () => {
    const acted: string[] = [];
    let open!: () => void;
    const release = new Promise<void>((r) => (open = r));
    await bootInjected(fakeRuntime(acted, release));

    void window.__uiBridgeInjected!.execute('controlBatch', {});
    let settled = false;
    const settling = settleInjectedCase().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);

    open();
    await settling;
    expect(acted).toEqual(['controlBatch']);
  });

  it('an execute made after its case ended is refused and never acts', async () => {
    const acted: string[] = [];
    await bootInjected(fakeRuntime(acted, Promise.resolve()));
    const stale = window.__uiBridgeInjected!;
    await settleInjectedCase();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(stale.execute('controlBatch', {})).rejects.toThrow(/after the case/);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/refused/));
    warn.mockRestore();
    expect(acted).toEqual([]);
  });

  it('settleInjectedCase waits for a boot still loading, so the next case starts after it', async () => {
    const acted: string[] = [];
    let finishBoot!: () => void;
    const booting = bootInjected(async () => {
      await new Promise<void>((r) => (finishBoot = r));
      await fakeRuntime(acted, Promise.resolve())();
    });
    let settled = false;
    const settling = settleInjectedCase().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);

    finishBoot();
    await booting;
    await settling;
    expect(settled).toBe(true);
  });

  it('a call that never settles is waited on only up to the bound, so teardown still runs', async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await bootInjected(fakeRuntime([], new Promise<void>(() => undefined)));
      void window.__uiBridgeInjected!.execute('controlBatch', {});

      const settling = settleInjectedCase();
      await vi.advanceTimersByTimeAsync(20_000);
      await settling;
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/still pending/));

      // The hung call was dropped: the next case settles at once.
      await expect(settleInjectedCase()).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
