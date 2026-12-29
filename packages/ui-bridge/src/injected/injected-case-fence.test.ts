/**
 * The case fence the cold-boot injected tests share (`injected-case-fence.ts`):
 * a case's in-flight `execute` calls finish before its teardown, and a call
 * made after its case ended never reaches the page. Finding ac099467.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootInjected, settleInjectedCase } from './injected-case-fence';
import type { InjectedRuntimeApi } from './types';

/** A full stand-in `InjectedRuntimeApi`: an idle runtime, with `overrides` on top. */
function runtimeApi(overrides: Partial<InjectedRuntimeApi> = {}): InjectedRuntimeApi {
  return {
    ready: false,
    settled: false,
    settledByTimeout: false,
    expectSatisfied: false,
    expectSelector: null,
    elementCount: 0,
    registrySource: 'injected',
    version: 'test',
    whenSettled: async () => ({
      settled: false,
      elementCount: 0,
      settledByTimeout: false,
      expectSatisfied: false,
      registrySource: 'injected',
    }),
    execute: async () => undefined,
    dispose: () => undefined,
    ...overrides,
  };
}

/** Runtimes the stand-in installed, in order, and whether each was disposed. */
const installed: Array<{ api: InjectedRuntimeApi; disposed: number }> = [];

/** Install a stand-in runtime whose `execute` records each call it ACTS on. */
function fakeRuntime(acted: string[], release: Promise<void>): () => Promise<void> {
  return async () => {
    const entry = { api: runtimeApi(), disposed: 0 };
    entry.api = runtimeApi({
      execute: async (action: string) => {
        await release;
        acted.push(action);
        return { success: true };
      },
      dispose: () => {
        entry.disposed++;
      },
    });
    installed.push(entry);
    window.__uiBridgeInjected = entry.api;
  };
}

afterEach(async () => {
  await settleInjectedCase();
  delete window.__uiBridgeInjected;
  installed.length = 0;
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

  it('settleInjectedCase waits for a boot still loading, and that late boot stops its body', async () => {
    let finishBoot!: () => void;
    const booting = bootInjected(async () => {
      await new Promise<void>((r) => (finishBoot = r));
      await fakeRuntime([], Promise.resolve())();
    });
    let settled = false;
    const settling = settleInjectedCase().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);

    finishBoot();
    await expect(booting).rejects.toThrow(/after the case that started it ended/);
    await settling;
    expect(settled).toBe(true);
  });

  it('a runtime a late boot installed is disposed, taken off window and fenced dead', async () => {
    const acted: string[] = [];
    let finishBoot!: () => void;
    const booting = bootInjected(async () => {
      await new Promise<void>((r) => (finishBoot = r));
      await fakeRuntime(acted, Promise.resolve())();
    });
    const settling = settleInjectedCase(); // the case timed out mid-import
    finishBoot();
    await expect(booting).rejects.toThrow(/after the case/);
    await settling;

    expect(installed).toHaveLength(1);
    expect(installed[0].disposed).toBe(1);
    expect(window.__uiBridgeInjected).toBeUndefined();
    // A stale caller that kept the runtime is still refused.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(installed[0].api.execute('controlBatch', {})).rejects.toThrow(/after the case/);
    warn.mockRestore();
    expect(acted).toEqual([]);
  });

  // Mirrors bootstrap.ts: an import that finds a runtime on window installs nothing.
  const guardedBoot = (acted: string[], gate: Promise<void>) => async () => {
    await gate;
    if (window.__uiBridgeInjected) return;
    await fakeRuntime(acted, Promise.resolve())();
  };

  /** Case 1 starts a boot that is starved past the settle bound; its case ends. */
  async function starvedCase(lateActed: string[]) {
    let finishLate!: () => void;
    const late = bootInjected(guardedBoot(lateActed, new Promise<void>((r) => (finishLate = r))));
    const stopped = expect(late).rejects.toThrow(/after the case/);
    vi.useFakeTimers();
    try {
      const settling = settleInjectedCase();
      await vi.advanceTimersByTimeAsync(20_000);
      await settling;
    } finally {
      vi.useRealTimers();
    }
    delete window.__uiBridgeInjected; // case 1's teardown / case 2's beforeEach
    return { finishLate, stopped };
  }

  it('a boot landing after the next case booted stops its own body and leaves that case working', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lateActed: string[] = [];
    const { finishLate, stopped } = await starvedCase(lateActed);

    // Case 2 boots its own runtime; then case 1's import finally lands.
    const acted: string[] = [];
    await bootInjected(guardedBoot(acted, Promise.resolve()));
    const live = window.__uiBridgeInjected!;
    finishLate();
    await stopped; // the timed-out body never reaches its window read

    await expect(live.execute('controlBatch', {})).resolves.toEqual({ success: true });
    expect(acted).toEqual(['controlBatch']);
    expect(lateActed).toEqual([]);
    // The late import installed nothing (window was taken), so the live
    // runtime — the only one — is not disposed.
    expect(installed).toHaveLength(1);
    expect(installed[0].disposed).toBe(0);
    expect(window.__uiBridgeInjected).toBe(live);
    warn.mockRestore();
  });

  it("a late import landing before the next case's bootstrap is torn down, and that case boots its own runtime", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lateActed: string[] = [];
    const { finishLate, stopped } = await starvedCase(lateActed);

    // Case 1's import lands in the gap, before case 2's bootstrap evaluates.
    finishLate();
    await stopped;
    expect(installed).toHaveLength(1);
    const late = installed[0];
    expect(late.disposed).toBe(1);
    expect(window.__uiBridgeInjected).toBeUndefined();

    const acted: string[] = [];
    await bootInjected(guardedBoot(acted, Promise.resolve()));
    const live = window.__uiBridgeInjected!;
    expect(live).not.toBe(late.api);
    await expect(live.execute('controlBatch', {})).resolves.toEqual({ success: true });
    expect(acted).toEqual(['controlBatch']);
    expect(lateActed).toEqual([]);
    warn.mockRestore();
  });

  it('a boot whose import installs nothing fails naming the module cache', async () => {
    await expect(bootInjected(async () => undefined)).rejects.toThrow(/module cached/);
  });

  it('a fire-and-forget call that rejects in its own case is still an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      await bootInjected(async () => {
        window.__uiBridgeInjected = runtimeApi({
          execute: () => Promise.reject(new Error('boom')),
        });
      });
      void window.__uiBridgeInjected!.execute('controlBatch', {});
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).toHaveLength(1);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a call still running past the bound refuses the next boot, naming it, until it settles', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let open!: () => void;
    const hung = new Promise<void>((r) => (open = r));
    vi.useFakeTimers();
    try {
      const acted: string[] = [];
      await bootInjected(fakeRuntime(acted, hung));
      const running = window.__uiBridgeInjected!.execute('controlBatch', {});

      const settling = settleInjectedCase();
      await vi.advanceTimersByTimeAsync(20_000);
      await settling; // teardown still runs: the wait is bounded
      delete window.__uiBridgeInjected;

      // The next case cannot boot while the leaked call may still act on its page.
      const next: string[] = [];
      await expect(bootInjected(fakeRuntime(next, Promise.resolve()))).rejects.toThrow(
        /case \d+'s execute\('controlBatch'\) was still running 20000 ms after its case ended/
      );
      expect(window.__uiBridgeInjected).toBeUndefined();

      open();
      await running;
      expect(acted).toEqual(['controlBatch']);
      const { api } = await bootInjected(fakeRuntime(next, Promise.resolve()));
      await expect(api.execute('controlBatch', {})).resolves.toEqual({ success: true });
      expect(next).toEqual(['controlBatch']);
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it("a stale body holding its case's handles is refused through them after the next case booted", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const acted: string[] = [];
    const handlerCalls: string[] = [];
    const inProcess = {
      controlBatch: async (payload: unknown) => {
        handlerCalls.push(JSON.stringify(payload));
        return { success: true };
      },
      label: 'not a function, passed through',
    };

    // Case 1 boots, takes its handles and times out with its body parked.
    const case1 = await bootInjected(fakeRuntime(acted, Promise.resolve()));
    const handlers1 = case1.fenceHandlers(inProcess);
    expect(handlers1.label).toBe('not a function, passed through');
    await expect(handlers1.controlBatch({ inCase: 1 })).resolves.toEqual({ success: true });
    await settleInjectedCase();
    delete window.__uiBridgeInjected;

    // Case 2 boots its own runtime.
    const case2 = await bootInjected(fakeRuntime(acted, Promise.resolve()));
    const handlers2 = case2.fenceHandlers(inProcess);

    // Case 1's body resumes: both of its doors refuse, neither acts.
    await expect(case1.api.execute('controlBatch', {})).rejects.toThrow(
      /execute\('controlBatch'\) called after the case/
    );
    await expect(handlers1.controlBatch({ stale: true })).rejects.toThrow(
      /handlers\.controlBatch\(\) called after the case/
    );
    expect(acted).toEqual([]);
    expect(handlerCalls).toEqual(['{"inCase":1}']);

    // Case 2's own handles still work.
    await expect(case2.api.execute('controlBatch', {})).resolves.toEqual({ success: true });
    await expect(handlers2.controlBatch({ inCase: 2 })).resolves.toEqual({ success: true });
    expect(acted).toEqual(['controlBatch']);
    expect(handlerCalls).toEqual(['{"inCase":1}', '{"inCase":2}']);
    warn.mockRestore();
  });

  it('a fenced handler call still in flight is waited on by settleInjectedCase', async () => {
    let open!: () => void;
    const release = new Promise<void>((r) => (open = r));
    const { fenceHandlers } = await bootInjected(fakeRuntime([], Promise.resolve()));
    const handlers = fenceHandlers({ slow: async () => release });
    void handlers.slow();
    let settled = false;
    const settling = settleInjectedCase().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    open();
    await settling;
    expect(settled).toBe(true);
  });
});
