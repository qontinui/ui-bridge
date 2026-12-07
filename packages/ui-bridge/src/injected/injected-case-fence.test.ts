/**
 * The case fence the cold-boot injected tests share (`injected-case-fence.ts`):
 * a case's in-flight `execute` calls finish before its teardown, and a call
 * made after its case ended never reaches the page. Finding ac099467.
 */

import { afterEach, describe, expect, it } from 'vitest';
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

    await expect(stale.execute('controlBatch', {})).rejects.toThrow(/after the case/);
    expect(acted).toEqual([]);
  });

  it('a runtime whose boot outlived its case is refused too', async () => {
    const acted: string[] = [];
    let finishBoot!: () => void;
    const booting = bootInjected(async () => {
      await new Promise<void>((r) => (finishBoot = r));
      await fakeRuntime(acted, Promise.resolve())();
    });
    await settleInjectedCase(); // the case times out while its import is pending
    finishBoot();
    await booting;

    await expect(window.__uiBridgeInjected!.execute('controlBatch', {})).rejects.toThrow(
      /after the case/
    );
    expect(acted).toEqual([]);
  });
});
