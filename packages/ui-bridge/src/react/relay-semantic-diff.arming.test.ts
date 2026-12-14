/**
 * ARMING — plan 2026-12-13-game-bridge-followups-residue, Phase 1.
 *
 * Enters where the relay's population enters: `executeCommand`, the in-page
 * dispatcher a relay transport runs every forwarded command through (the
 * injected bootstrap's `execute` and the React relay both call it). Nothing
 * here builds a diff door or calls a server handler.
 *
 * Before this phase the relay command `getSemanticDiff` answered
 * `{ changes: [] }` whatever the page did. It now diffs two real snapshots and
 * reads `since`.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import type { SemanticContribution, SemanticDiff } from '../ai/types';
import { executeCommand, type BridgeAccess } from './commandHandlers';

const page: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

function sceneAt(digest: string): SemanticContribution {
  return { summary: `scene at ${digest}`, digest, facts: { digest } };
}

/** A `<button>` in the page, registered on the global registry as `id`. */
function addButton(id: string): void {
  const el = document.createElement('button');
  el.textContent = id;
  document.body.appendChild(el);
  getGlobalRegistry().registerElement(id, el, { type: 'button' });
}

/** The relay command a relay client sends for `GET /ai/diff`. */
async function relayRead(payload: Record<string, unknown>): Promise<SemanticDiff | null> {
  return (await executeCommand('getSemanticDiff', payload, page)) as SemanticDiff | null;
}

afterEach(() => {
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('the relay getSemanticDiff command', () => {
  it('reports a changed contributor digest and an appeared element, and reads since', async () => {
    let digest = 'd1';
    getGlobalRegistry().registerSemanticContributor('scene:city', () => sceneAt(digest));
    addButton('first');

    const baseline = await relayRead({});
    digest = 'd2';
    addButton('second');
    const changed = await relayRead({});
    addButton('third');
    const sinceChanged = await relayRead({ since: changed?.fromSnapshotId });

    expect(baseline).toBeNull();
    expect(changed?.contributionChanges).toEqual([
      { name: 'scene:city', before: sceneAt('d1'), after: sceneAt('d2'), changedFacts: ['digest'] },
    ]);
    expect(changed?.changes.appeared.map((e) => e.elementId)).toEqual(['second']);
    expect(sinceChanged?.fromSnapshotId).toBe(changed?.fromSnapshotId);
    expect(sinceChanged?.changes.appeared.map((e) => e.elementId)).toEqual(['second', 'third']);
  });
});
