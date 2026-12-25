/**
 * A custom action never gets a DOM verb's effect prediction.
 *
 * An element's own `customActions` handler wins over the built-in verb of the
 * same name, so what a `fill` or `click` handler does is the app's to say. The
 * signature lookup is told the action is custom; a prediction for the built-in
 * verb would be a fabricated one.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { UIBridgeRegistry } from '../../core/registry';
import type { CustomAction, Workflow, WorkflowStep } from '../../core/types';
import { makeSceneHost, reading } from '../../core/__fixtures__/geometry-scene';
import { DefaultActionExecutor } from '../action-executor';
import { DefaultWorkflowEngine } from '../workflow-engine';
import { resetGlobalActionWindowRegistry } from '../action-window-registry';
import { resetGlobalEffectStore } from '../effect-store';
import {
  createDefaultSignatureRegistry,
  createInferredSignatureRegistry,
} from '../effect-signatures';
import type { InferredSignatureEntry, InferredSignatureTable } from '../effect-inference';
import type { EffectSignature, PredictedDelta } from '../effect-types';

/** Each verb with params that make the DOM verb's signature resolve. */
const VERBS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ['fill', { fields: { name: 'Ada' } }],
  ['navigate', { url: 'http://localhost/next' }],
  ['wait', { state: 'loaded' }],
  ['type', { text: 'hi' }],
  ['select', { value: 'a' }],
  ['focus', {}],
  ['click', {}],
];

let registry: UIBridgeRegistry;

beforeEach(() => {
  registry = new UIBridgeRegistry();
  resetGlobalActionWindowRegistry();
  resetGlobalEffectStore();
});

afterEach(() => {
  document.body.innerHTML = '';
  resetGlobalActionWindowRegistry();
  resetGlobalEffectStore();
});

function custom(id: string, calls: unknown[], onRun?: () => void): CustomAction {
  return {
    id,
    handler: (params?: unknown) => {
      calls.push(params);
      onRun?.();
      return { ok: id };
    },
  };
}

/** A visible DOM element of `tag`, registered as `id`. */
function register(
  id: string,
  options: {
    tag?: string;
    reveals?: string[];
    customActions?: Record<string, CustomAction>;
  } = {}
): HTMLElement {
  const el = document.createElement(options.tag ?? 'div');
  el.tabIndex = 0;
  if (el instanceof HTMLSelectElement) el.add(new Option('A', 'a'));
  document.body.appendChild(el);
  registry.registerElement(id, el, {
    label: id,
    reveals: options.reveals,
    customActions: options.customActions,
  });
  return el;
}

describe('executeAction with verifyEffect', () => {
  it.each(VERBS)('a DOM element’s custom `%s` gets no prediction', async (verb, params) => {
    const calls: unknown[] = [];
    register('el', { reveals: ['panel'], customActions: { [verb]: custom(verb, calls) } });
    const res = await new DefaultActionExecutor(registry).executeAction('el', {
      action: verb,
      params,
      verifyEffect: true,
    });
    expect(res.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(res.effectVerification).toBeUndefined();
  });

  it.each(VERBS)('a geometry element’s custom `%s` gets no prediction', async (verb, params) => {
    const calls: unknown[] = [];
    registry.registerElement('plot', makeSceneHost(), {
      geometry: () => reading(),
      reveals: ['panel'],
      customActions: { [verb]: custom(verb, calls) },
    });
    const res = await new DefaultActionExecutor(registry).executeAction('plot', {
      action: verb,
      params,
      verifyEffect: true,
    });
    expect(res.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(res.effectVerification).toBeUndefined();
  });

  it('a custom action of an element registered under another id gets no prediction', async () => {
    const calls: unknown[] = [];
    const el = register('owner', { customActions: { focus: custom('focus', calls) } });
    el.setAttribute('data-testid', 'by-testid');
    const res = await new DefaultActionExecutor(registry).executeAction('by-testid', {
      action: 'focus',
      verifyEffect: true,
    });
    expect(res.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(res.effectVerification).toBeUndefined();
  });

  it.each([
    ['type', 'input', { text: 'hi' }],
    ['select', 'select', { value: 'a' }],
    ['focus', 'button', {}],
    ['click', 'button', {}],
  ] as const)('the built-in `%s` keeps its prediction', async (verb, tag, params) => {
    register('el', { tag, reveals: ['panel'] });
    const res = await new DefaultActionExecutor(registry).executeAction('el', {
      action: verb,
      params,
      verifyEffect: true,
    });
    expect(res.success).toBe(true);
    expect(res.effectVerification).toBeDefined();
  });

  it.each(['fill', 'navigate', 'wait'])(
    '`%s` is no built-in verb: refused when the element declares none',
    async (verb) => {
      register('el');
      const res = await new DefaultActionExecutor(registry).executeAction('el', {
        action: verb,
        params: Object.fromEntries(VERBS)[verb],
        verifyEffect: true,
      });
      expect(res.success).toBe(false);
      expect(res.failureDetails?.errorCode).toBe('UB-UNSUPPORTED-ACTION');
      expect(res.effectVerification).toBeUndefined();
    }
  );
});

describe('the registries, told the action is custom', () => {
  function tableOf(entries: InferredSignatureEntry[]): InferredSignatureTable {
    const keyFor = (action: string, target: string | null): string =>
      `${action} ${target ?? 'null'}`;
    return {
      bySignatureKey: new Map(entries.map((e) => [keyFor(e.action, e.targetFingerprint), e])),
      keyFor,
    };
  }
  const entry = (action: string, targetFingerprint: string | null): InferredSignatureEntry => ({
    action,
    targetFingerprint,
    support: 5,
    facts: [{ criteria: { textContains: 'Menu' }, confidence: 0.8, kind: 'appear' }],
  });
  const el = { id: 'el', customAction: true };

  it.each(VERBS)('the default registry resolves nothing for `%s`', (verb, params) => {
    const lookup = createDefaultSignatureRegistry();
    expect(lookup.resolve(verb, { ...el, reveals: ['panel'] }, params)).toBeUndefined();
  });

  it.each(['click', 'type'])('keeps the entry recorded for this very element (`%s`)', (verb) => {
    const lookup = createInferredSignatureRegistry(tableOf([entry(verb, 'fp')]), undefined, {
      fingerprintOf: () => 'fp',
    });
    expect(lookup.resolve(verb, el)?.provenance).toBe('inferred');
  });

  it('does not use the action-level aggregate', () => {
    const lookup = createInferredSignatureRegistry(tableOf([entry('click', 'fp-other')]));
    expect(lookup.resolve('click', { id: 'el' })?.provenance).toBe('inferred');
    expect(lookup.resolve('click', el)).toBeUndefined();
  });

  it('does not use the aggregate for a name that is no built-in verb', () => {
    const lookup = createInferredSignatureRegistry(tableOf([entry('publish', 'fp-other')]));
    expect(lookup.resolve('publish', el)).toBeUndefined();
  });

  it('does not use an entry recorded with no target', () => {
    const lookup = createInferredSignatureRegistry(tableOf([entry('click', null)]));
    expect(lookup.resolve('click', { id: 'el' })?.provenance).toBe('inferred');
    expect(lookup.resolve('click', el)).toBeUndefined();
  });
});

describe('workflow composition', () => {
  const NAVIGATE = { url: 'http://localhost/next' };

  async function run(
    steps: WorkflowStep[],
    signatureRegistry?: ReturnType<typeof createDefaultSignatureRegistry>
  ) {
    const workflow: Workflow = { id: 'wf', name: 'wf', steps };
    registry.registerWorkflow(workflow);
    const engine = new DefaultWorkflowEngine(registry, new DefaultActionExecutor(registry), {
      enableEffectComposition: true,
      signatureRegistry,
    });
    return engine.run('wf');
  }

  function registerPanel(calls: unknown[]): void {
    registry.registerComponent('panel', {
      name: 'Panel',
      actions: [{ id: 'navigate', handler: (params?: unknown) => void calls.push(params) }],
    });
  }
  const componentStep: WorkflowStep = {
    id: 's',
    type: 'component-action',
    target: 'panel',
    action: 'navigate',
    params: NAVIGATE,
  };

  it('a custom `navigate` step contributes no signature', async () => {
    const calls: unknown[] = [];
    register('el', { customActions: { navigate: custom('navigate', calls) } });
    const res = await run([
      { id: 's', type: 'element-action', target: 'el', action: 'navigate', params: NAVIGATE },
    ]);
    expect(calls).toHaveLength(1);
    expect(res.compositionVerification).toBeUndefined();
  });

  it('a custom `type` step whose handler unregisters its element contributes none', async () => {
    const calls: unknown[] = [];
    const unmount = () => void registry.unregisterElement('el');
    register('el', { customActions: { type: custom('type', calls, unmount) } });
    const res = await run([
      { id: 's', type: 'element-action', target: 'el', action: 'type', params: { text: 'hi' } },
    ]);
    expect(calls).toHaveLength(1);
    expect(res.compositionVerification).toBeUndefined();
  });

  it('a `navigate` step on an unregistered target contributes none', async () => {
    const calls: unknown[] = [];
    const el = register('owner', { customActions: { navigate: custom('navigate', calls) } });
    el.setAttribute('data-testid', 'by-testid');
    const res = await run([
      {
        id: 's',
        type: 'element-action',
        target: 'by-testid',
        action: 'navigate',
        params: NAVIGATE,
      },
    ]);
    expect(res.compositionVerification).toBeUndefined();
  });

  it('a component action named `navigate` contributes none', async () => {
    const calls: unknown[] = [];
    registerPanel(calls);
    const res = await run([componentStep]);
    expect(calls).toHaveLength(1);
    expect(res.compositionVerification).toBeUndefined();
  });

  it('a component action contributes the signature its registry declares', async () => {
    registerPanel([]);
    const declared: EffectSignature = {
      predicts: (): PredictedDelta => ({ elementsAppear: [{ id: 'confirm-dialog' }] }),
      scope: { elementIds: ['confirm-dialog'] },
      reversibility: 'reversible',
    };
    const res = await run(
      [componentStep],
      createDefaultSignatureRegistry({
        declaredComponentSignature: (component, action) =>
          component === 'panel' && action === 'navigate' ? declared : undefined,
      })
    );
    expect(res.compositionVerification?.predicted.elementsAppear).toEqual([
      { id: 'confirm-dialog' },
    ]);
  });

  it.each([
    ['type', 'input', { text: 'hi' }],
    ['click', 'button', {}],
  ] as const)('a built-in `%s` step still contributes', async (action, tag, params) => {
    register('el', { tag, reveals: ['panel'] });
    const res = await run([{ id: 's', type: 'element-action', target: 'el', action, params }]);
    expect(res.compositionVerification).toBeDefined();
  });
});
