/**
 * Page health over the relay asks the tab that gave the snapshot what its page
 * says about itself (`readPageWords`), and says so when it cannot know.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeControlSnapshot } from '../control/__fixtures__/control-snapshot';
import { makeElementState } from '../core/__fixtures__/element-builders';
import { trustDeveloperContent } from '../core/redaction';
import { CommandRelay } from './command-relay';
import { collectPageWords } from './page-words';
import { createRelayHandlers } from './relay-handlers';

const relays: CommandRelay[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const relay of relays.splice(0)) relay.destroy();
});

const snapshot = makeControlSnapshot({
  elements: [
    {
      id: 'row',
      type: 'paragraph',
      actions: [],
      registeredAt: 0,
      mounted: true,
      state: makeElementState({
        visible: true,
        normalizedRect: { x: 0, y: 0, width: 1, height: 1 },
        textContent: trustDeveloperContent('The supplier could not deliver'),
      }),
    },
  ],
});
const words = collectPageWords([{ text: 'We couldn’t load the orders.', sign: 'alert' }]);

const older = () => {
  throw new Error('Unknown command action: readPageWords');
};

/** Tabs in order, the last one heartbeated last: it is asked first. */
function relayWith(tabs: Record<string, () => unknown>) {
  const relay = new CommandRelay({
    globalPrefix: `__uiBridgePageWords_${crypto.randomUUID()}`,
    proactiveSnapshot: false,
  });
  relays.push(relay);
  const asked: string[] = [];
  for (const [tabId, readPageWords] of Object.entries(tabs)) {
    relay.subscribeToCommands(({ commandId, action }) => {
      asked.push(`${tabId} ${action}`);
      try {
        const answer = action === 'readPageWords' ? readPageWords() : snapshot;
        void relay.resolveCommand(commandId, answer, tabId);
      } catch (err) {
        void relay.rejectCommand(commandId, (err as Error).message);
      }
      return undefined;
    }, tabId);
    relay.receiveHeartbeat(tabId);
  }
  return { relay, asked };
}

async function signalsOf(relay: CommandRelay) {
  const { data: obs } = await createRelayHandlers(relay).pageHealth();
  if (obs?.status !== 'measured') throw new Error(`not measured: ${JSON.stringify(obs)}`);
  return obs.value.findings.find((f) => f.check === 'text_signals');
}

describe('relay pageHealth · who speaks', () => {
  it('takes what the tab read on its page', async () => {
    const { relay, asked } = relayWith({ 'tab-a': () => words });
    expect(await signalsOf(relay)).toMatchObject({
      severity: 'CRITICAL',
      data: { errors: ['We couldn’t load the orders.'], not_told: null },
    });
    expect(asked).toEqual(['tab-a getControlSnapshot', 'tab-a readPageWords']);
  });

  it.each<[string, () => unknown, string]>([
    ['an older SDK refuses the command', older, 'Unknown command action: readPageWords'],
    ['the answer is something else', () => ({ own: 'x' }), 'the tab answered something else'],
    ['the page could not be read', () => null, 'the tab answered something else'],
  ])('%s: a warning that says why, never CRITICAL', async (_name, answer, why) => {
    const { relay } = relayWith({ 'tab-a': answer });
    expect(await signalsOf(relay)).toMatchObject({
      severity: 'WARNING',
      data: {
        errors: [],
        seen: { errors: ['The supplier could not deliver'] },
        not_told: expect.stringContaining(why),
      },
    });
  });

  it('a tab with a newer SDK does not answer for the page of an older one', async () => {
    const { relay, asked } = relayWith({ newer: () => words, older });
    expect(await signalsOf(relay)).toMatchObject({ severity: 'WARNING', data: { errors: [] } });
    expect(asked).toEqual(['older getControlSnapshot', 'older readPageWords']);
  });

  it("asks with the caller's owner check", async () => {
    const { relay } = relayWith({ 'tab-a': () => words });
    relay.recordRegistration('tab-a', { userId: 'alice', sessionId: 'alice-session' });
    const queue = vi.spyOn(relay, 'queueCommand');
    await createRelayHandlers(relay).pageHealth({ callerUserId: 'alice' });
    expect(queue.mock.calls.find(([action]) => action === 'readPageWords')?.[2]).toEqual({
      targetTabId: 'tab-a',
      ownerCheck: { userId: 'alice' },
    });
  });

  it('asks nobody when it does not know whose snapshot it has', async () => {
    const { relay } = relayWith({ 'tab-a': () => words });
    const queue = vi.spyOn(relay, 'queueCommand').mockResolvedValue(snapshot);
    expect(await signalsOf(relay)).toMatchObject({
      severity: 'WARNING',
      data: { not_told: 'the relay does not know which tab to ask' },
    });
    expect(queue.mock.calls.map(([action]) => action)).toEqual(['getControlSnapshot']);
  });
});
