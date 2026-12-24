/**
 * Every JSON sample in the render log half of
 * `docs-site/docs/api/render-log-endpoints.md` is what the relay answers when
 * the call is made, up to ids and times — plan
 * 2026-12-24-ui-bridge-docs-use-members-that-do-not-exist-and-no-check-sees-it,
 * Phase 2. The page used to describe answers no build ever gave.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { UIBridgeProvider, useUIBridgeOptional } from '../react/UIBridgeProvider';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';

const PAGE = resolve(__dirname, '../../../../docs-site/docs/api/render-log-endpoints.md');

function documentedSamples(): unknown[] {
  const renderLogHalf = readFileSync(PAGE, 'utf8').split('## Debug Endpoints')[0];
  return [...renderLogHalf.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
}

/** `value` as JSON has it, with every id and time blanked. */
function shape(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) => (key === 'id' || key === 'timestamp' ? '…' : v))
  );
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

afterEach(() => {
  cleanup();
  history.replaceState({}, '', '/');
});

it('the documented answers are the answers', async () => {
  let context: ReturnType<typeof useUIBridgeOptional> = null;
  function Page() {
    context = useUIBridgeOptional();
    return (
      <button data-testid="menu" aria-expanded="false">
        Menu
      </button>
    );
  }
  render(
    <UIBridgeProvider features={{ renderLog: true }}>
      <Page />
    </UIBridgeProvider>
  );
  const bridge: BridgeAccess = {
    elements: [],
    getElement: () => undefined,
    components: [],
    workflows: [],
    renderLog: (context as { renderLog?: BridgeAccess['renderLog'] } | null)?.renderLog,
  };

  const relay = new CommandRelay({ globalPrefix: '__renderLogDocs', sseTimeoutMs: 3000 });
  relay.subscribeToCommands((cmd) => {
    void executeCommand(cmd.action, (cmd.payload ?? {}) as Record<string, unknown>, bridge).then(
      (answer) => {
        const failure = answer as { success?: boolean; error?: string };
        if (failure.success === false) {
          relay.rejectCommand(cmd.commandId, failure.error ?? '', 'tab-a');
        } else relay.resolveCommand(cmd.commandId, answer, 'tab-a');
      }
    );
  }, 'tab-a');

  try {
    const handlers = createRelayHandlers(relay);
    await settle();
    document.querySelector('button')!.setAttribute('aria-expanded', 'true');
    await settle();
    history.pushState({}, '', '/settings');
    await settle();

    const answers = [
      await handlers.getRenderLog({ type: 'navigation', limit: 1 }),
      await handlers.getRenderLog({ type: 'change', limit: 1 }),
      await handlers.captureSnapshot(),
      await handlers.clearRenderLog(),
    ];
    bridge.renderLog = undefined;
    answers.push(await handlers.getRenderLog({}));

    expect(documentedSamples().map(shape)).toEqual(answers.map(shape));
  } finally {
    relay.destroy();
  }
});
