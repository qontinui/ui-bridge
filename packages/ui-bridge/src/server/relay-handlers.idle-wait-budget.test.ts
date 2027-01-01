/**
 * The idle waits over the relay end before the relay's own command timeout, so a
 * page that stays busy answers with what it waited for.
 */
import { describe, expect, it, vi } from 'vitest';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';

function relayed(options: { wsTimeoutMs?: number; sseTimeoutMs?: number } = {}) {
  const globalPrefix = `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`;
  const relay = new CommandRelay({ globalPrefix, ...options });
  const queue = vi.spyOn(relay, 'queueCommand').mockResolvedValue({ success: true });
  return { handlers: createRelayHandlers(relay), sent: () => queue.mock.calls[0]!.slice(0, 2) };
}

describe('idle waits over the relay', () => {
  it.each<[string, { timeout?: number } | undefined, number]>([
    ['an absent timeout is filled', undefined, 7_000],
    ['a longer one is lowered', { timeout: 30_000 }, 7_000],
    ['a shorter one is kept', { timeout: 2_000 }, 2_000],
  ])('%s', async (_case, request, timeout) => {
    const all = relayed();
    await all.handlers.waitForIdle(request);
    expect(all.sent()).toEqual(['waitForIdle', { timeout }]);

    const one = relayed();
    await one.handlers.waitForSignalIdle('network', request);
    expect(one.sent()).toEqual(['waitForSignalIdle', { signal: 'network', timeout }]);

    const some = relayed();
    await some.handlers.waitForTargets({ targets: ['dom'], ...request });
    expect(some.sent()).toEqual(['waitForTargets', { targets: ['dom'], timeout }]);
  });

  it('follows the relay’s configured timeout', async () => {
    const { handlers, sent } = relayed({ wsTimeoutMs: 60_000, sseTimeoutMs: 40_000 });
    await handlers.waitForIdle({ exclude: ['dom'] });
    expect(sent()).toEqual(['waitForIdle', { exclude: ['dom'], timeout: 39_000 }]);
    // A short one still leaves room for the half second a page has to stay quiet.
    const short = relayed({ sseTimeoutMs: 1_000 });
    await short.handlers.waitForIdle();
    expect(short.sent()).toEqual(['waitForIdle', { timeout: 750 }]);
  });
});
