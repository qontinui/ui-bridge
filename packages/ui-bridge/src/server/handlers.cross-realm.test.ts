/**
 * `aiSemanticSearch` on an element from another realm (an iframe's document):
 * its node is no instance of this realm's `Element`, so the row's role must be
 * computed from a realm-independent element test (`nodeType === 1`), or the
 * row loses its computed role (follow-up ece70a3d). The same holds for the
 * §4.6 label scrub in `materializeElements` and in the `visibility` report: a
 * foreign node inside a `data-bridge-redact` boundary must still be scrubbed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandlers, materializeElements, type RegistryLike } from './handlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { makeElementState } from '../core/__fixtures__/element-builders';

function makeHandlers() {
  const reg = getGlobalRegistry();
  const registry: RegistryLike = {
    getAllElements: () => reg.getAllElements(),
    getElement: (id) => reg.getElement(id),
    getAllComponents: () => reg.getAllComponents(),
    getComponent: (id) => reg.getComponent(id),
    createSnapshot: () => reg.createSnapshot() as ReturnType<RegistryLike['createSnapshot']>,
  };
  return createHandlers(registry, createActionExecutor(reg));
}

describe('aiSemanticSearch — an element from another realm', () => {
  let frame: HTMLIFrameElement;

  beforeEach(() => {
    resetGlobalRegistry();
    frame = document.createElement('iframe');
    document.body.appendChild(frame);
  });

  afterEach(() => {
    frame.remove();
    resetGlobalRegistry();
  });

  it("filters and reports a foreign <button>'s computed role", async () => {
    const foreignDoc = frame.contentDocument as Document;
    const button = foreignDoc.createElement('button');
    button.textContent = 'Foreign save';
    foreignDoc.body.appendChild(button);
    // The premise: this node is not an instance of this realm's Element.
    expect([button instanceof Element, button.nodeType]).toEqual([false, 1]);
    // Registered as `custom`, so the role cannot come from the type: only the
    // node itself can answer `button`.
    getGlobalRegistry().registerElement('foreign-save', button as HTMLElement, {
      type: 'custom',
      label: 'Foreign save',
    });

    const res = await makeHandlers().aiSemanticSearch({ query: 'Foreign save', role: 'button' });

    expect(res.data!.results.map((r) => [r.element.id, r.element.role])).toEqual([
      ['foreign-save', 'button'],
    ]);
  });
});

describe('the §4.6 label scrub — an element from another realm', () => {
  let frame: HTMLIFrameElement;
  let secret: HTMLElement;

  beforeEach(() => {
    resetGlobalRegistry();
    frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const foreignDoc = frame.contentDocument as Document;
    const boundary = foreignDoc.createElement('div');
    boundary.setAttribute('data-bridge-redact', 'true');
    secret = foreignDoc.createElement('button');
    secret.textContent = 'Pay with 4111';
    boundary.appendChild(secret);
    foreignDoc.body.appendChild(boundary);
    expect([secret instanceof Element, secret.nodeType]).toEqual([false, 1]);
    getGlobalRegistry().registerElement('pay', secret, { label: 'Pay with 4111' });
  });

  afterEach(() => {
    frame.remove();
    resetGlobalRegistry();
  });

  it('materializeElements scrubs the row label by the foreign node’s own boundary', () => {
    const row = getGlobalRegistry().getElement('pay')!;
    // The row's state stamp is set aside, so only the live node can answer.
    const unstamped = { ...row, getState: undefined, state: {} };
    const [materialized] = materializeElements([unstamped]);
    expect((materialized as { label?: string }).label).toBe('[REDACTED]');
  });

  it('the visibility report scrubs an occluded foreign row’s label', async () => {
    const row = getGlobalRegistry().getElement('pay')!;
    // jsdom has no layout: stand the occlusion verdict in directly.
    row.getState = () => makeElementState({ occludedBy: 'chat-widget', occludedPct: 50 });
    const res = (await makeHandlers().visibility!()) as {
      success: boolean;
      data: { occlusions: Array<{ element: string; label?: string }> };
    };
    expect(res.data.occlusions.map((o) => [o.element, o.label])).toEqual([['pay', '[REDACTED]']]);
  });
});
