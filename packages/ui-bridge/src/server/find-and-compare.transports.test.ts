/**
 * `aiFind` with `strict`, and `crossAppCompare`, answer over the relay what
 * they answer in process.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  listener,
  overTheWire,
  relayDispatchingTo,
  relayIntoListener,
} from '../react/__tests__/relay-into-listener';
import type { ComponentInfo } from '../ai/types';
import { getGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { createHandlers } from './handlers';
import type { UIBridgeServerHandlers } from './types';

const inProcess = () =>
  createHandlers(getGlobalRegistry(), new DefaultActionExecutor(getGlobalRegistry()), {
    idleDetection: false,
  });

/** The relay door, whose page lists what the global registry holds. */
const relay = () =>
  relayDispatchingTo((action, payload) =>
    listener(action, overTheWire(payload), {
      elements: getGlobalRegistry().getAllElements(),
      getElement: (id) => getGlobalRegistry().getElement(id),
      components: [],
      workflows: [],
    })
  );

beforeEach(() => {
  const button = document.body.appendChild(document.createElement('button'));
  button.textContent = 'Save changes';
  getGlobalRegistry().registerElement('save', button, { type: 'button', label: 'Save changes' });
});

afterEach(() => {
  getGlobalRegistry().clear();
  document.body.innerHTML = '';
});

const DOORS: Array<[string, () => UIBridgeServerHandlers]> = [
  ['relay', relay],
  ['in-process', inProcess],
];

describe.each(DOORS)('%s · aiFind', (_door, open) => {
  const ask = async (query: string, strict?: boolean) => {
    const request = { query, ...(strict === undefined ? {} : { strict }) };
    const answer = await open().aiFind(request);
    return (answer.data as { found?: boolean } | undefined)?.found;
  };

  it('a loose match is found without strict, and not with it', async () => {
    expect(await ask('Sav chnges')).toBe(true);
    expect(await ask('Sav chnges', false)).toBe(true);
    expect(await ask('Sav chnges', true)).toBe(false);
    expect(await ask('Save changes', true)).toBe(true);
  });
});

describe('crossAppCompare', () => {
  const component = (name: string): ComponentInfo => ({
    id: name,
    name,
    type: 'panel',
    stateKeys: ['open'],
    actions: ['toggle'],
  });

  async function request() {
    const sourceSnapshot = (await inProcess().getSemanticSnapshot()).data!;
    document.querySelector('button')!.textContent = 'Publish';
    const link = document.body.appendChild(document.createElement('a'));
    link.textContent = 'Help';
    getGlobalRegistry().registerElement('help', link, { type: 'link', label: 'Help' });
    const targetSnapshot = (await inProcess().getSemanticSnapshot()).data!;
    return {
      sourceSnapshot,
      targetSnapshot,
      sourceComponents: [component('Cart')],
      targetComponents: [component('Cart'), component('Menu')],
    };
  }

  it('compares the two snapshots and the two component lists the caller sent', async () => {
    const body = await request();
    const answer = await relayIntoListener().crossAppCompare(body);
    const expected = (await inProcess().crossAppCompare(body)).data!;
    expect(answer.success).toBe(true);
    expect(answer.data!.scores).toEqual(expected.scores);
    expect(answer.data!.issues).toEqual(overTheWire(expected).issues);
    expect(answer.data!.components).toEqual(overTheWire(expected).components);
    expect(answer.data!.components!.matches).toHaveLength(1);
  });

  it.each(DOORS)('%s: a request without both snapshots fails with a code', async (_d, open) => {
    const { targetSnapshot: _dropped, ...half } = await request();
    for (const body of [half, {}]) {
      const answer = await open().crossAppCompare(
        // type-boundary: a request without both snapshots is the input this refusal is about
        body as unknown as Parameters<UIBridgeServerHandlers['crossAppCompare']>[0]
      );
      expect(answer).toMatchObject({ success: false, code: 'UB-VALIDATION-ERROR' });
      expect(answer.error).toContain('targetSnapshot');
    }
  });
});
