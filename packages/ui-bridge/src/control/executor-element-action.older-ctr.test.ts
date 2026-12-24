/**
 * @vitest-environment jsdom
 */

/**
 * An executor newer than the page's SDK, at the Central Target Registry.
 *
 * The page's SDK creates that registry and shares it through `globalThis`, and a
 * newer copy of the executor on the same page reads the same instance. THE
 * DEFECT: the executor probed it with `probeInDOM`, which releases before 0.25.0
 * do not have, so beside one a probe threw, and an element action that asked for
 * the resolution alternates of a target the registry also holds failed.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import {
  CentralTargetRegistry,
  createCtrEntry,
  resetGlobalCtr,
  setGlobalCtr,
} from '../ctr/registry';
import { DefaultActionExecutor } from './action-executor';

/** `ctr` without the method added in 0.25.0. Its own methods still find it. */
function asIn024(ctr: CentralTargetRegistry): CentralTargetRegistry {
  return new Proxy(ctr, {
    get(target, name) {
      if (name === 'probeInDOM') return undefined;
      const member: unknown = Reflect.get(target, name, target);
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
}

let registry: UIBridgeRegistry;
let save: HTMLButtonElement;

beforeEach(() => {
  const ctr = new CentralTargetRegistry();
  ctr.register(createCtrEntry('save', [{ strategy: 'css', value: '#save' }]));
  // No DOM node answers to this name, so only the target registry resolves it.
  ctr.register(createCtrEntry('save-target', [{ strategy: 'css', value: '#save' }]));
  setGlobalCtr(asIn024(ctr));

  save = document.createElement('button');
  save.id = 'save';
  save.textContent = 'Save';
  document.body.append(save);
  registry = new UIBridgeRegistry();
});

afterEach(() => {
  resetGlobalCtr();
  document.body.innerHTML = '';
});

describe('an executor beside the target registry of an older SDK', () => {
  it('probes a target only that registry names, and finds nothing through it', () => {
    expect(new DefaultActionExecutor(registry).probeActionTarget('save-target')).toBeNull();
  });

  it('runs an action that asks for the alternates of a registered target', async () => {
    registry.registerElement('save', save, { type: 'button' });
    let clicks = 0;
    save.addEventListener('click', () => (clicks += 1));

    const answer = await new DefaultActionExecutor(registry).executeAction('save', {
      action: 'click',
      includeResolutionAlternates: true,
    });

    expect(answer.success, answer.error).toBe(true);
    expect(clicks).toBe(1);
  });

  it("reports the acted-on node's state in a refusal, not the unmounted one's", async () => {
    registry.registerElement('save-target', document.createElement('button'), { type: 'button' });
    save.disabled = true;
    const result = await new DefaultActionExecutor(registry).executeAction('save-target', {
      action: 'click',
    });
    expect(result.failureDetails?.errorCode).toBe('UB-ELEM-DISABLED');
    expect(result.elementState?.enabled).toBe(false);
  });

  it('runs the handler its owner registered while the action waited', async () => {
    const ran: string[] = [];
    const register = (name: string) =>
      registry.registerElement('owner', save, {
        type: 'button',
        customActions: { click: { id: 'click', label: 'Click', handler: () => ran.push(name) } },
      });
    save.getBoundingClientRect = () => new DOMRect(50, 50, 120, 32);
    save.disabled = true;
    register('replaced');
    const run = new DefaultActionExecutor(registry).executeAction('save-target', {
      action: 'click',
      waitOptions: { timeout: 2000 },
    });
    registry.unregisterElement('owner');
    register('current');
    save.disabled = false;
    const result = await run;
    expect(result.error).toBeUndefined();
    expect(ran).toEqual(['current']);
  });
});
