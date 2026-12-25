/**
 * An action a React app runs through the provider's executor is in the
 * provider's action history, once — plan 2026-12-24-a-render-log-that-is-not-running-still-reads-as-empty-in-the-runner-and-has-no-way-into-createhandlers,
 * Phase 1 step 3. The executor used to emit no `action:*` events, so the
 * history and the metrics stayed empty. A component action is an entry too, of
 * type `component`, and adds nothing to any element's own history.
 *
 * @vitest-environment jsdom
 */

import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createHandlers } from '../server/handlers';
import {
  UIBridgeProvider,
  useUIBridgeContext,
  type UIBridgeContextValue,
} from './UIBridgeProvider';
import { useUIBridge, type UseUIBridgeReturn } from './useUIBridge';
import { useUIComponent } from './useUIComponent';
import { useUIElement } from './useUIElement';

afterEach(cleanup);

function mount() {
  let page:
    | {
        bridge: UseUIBridgeReturn;
        context: UIBridgeContextValue;
        trigger: ReturnType<typeof useUIElement>['trigger'];
        submit: () => Promise<unknown>;
      }
    | undefined;
  function App() {
    const bridge = useUIBridge();
    const context = useUIBridgeContext();
    const { ref, trigger } = useUIElement({ id: 'save', type: 'button' });
    // The component shares the element's id, so an event filed under the wrong
    // kind would show in that element's history.
    const component = useUIComponent({
      id: 'save',
      name: 'Save form',
      actions: [{ id: 'submit', handler: () => 'sent' }],
    });
    const submit = () => component.executeAction('submit');
    page = { bridge, context, trigger, submit };
    return <button ref={ref}>Save</button>;
  }
  render(
    <UIBridgeProvider features={{ control: true, debug: true }}>
      <App />
    </UIBridgeProvider>
  );
  if (!page) throw new Error('the app did not render');
  return page;
}

const click = { target: 'save', action: 'click', type: 'element', success: true };

describe('the action history of UIBridgeProvider', () => {
  it('holds one entry for useUIBridge().executeAction', async () => {
    const page = mount();
    await act(() => page.bridge.executeAction('save', { action: 'click' }));
    expect(page.bridge.getActionHistory()).toMatchObject([click]);
  });

  it('holds one entry for useUIElement().trigger', async () => {
    const page = mount();
    await act(() => page.trigger('click'));
    expect(page.bridge.getActionHistory()).toMatchObject([click]);
  });

  it('holds one entry when the executor also serves createHandlers', async () => {
    const page = mount();
    const { registry, executor } = page.context;
    const handlers = createHandlers(registry, executor, {
      networkMonitoring: false,
      idleDetection: false,
    });
    const answer = await act(() => handlers.executeElementAction('save', { action: 'click' }));
    expect(answer.success).toBe(true);
    expect(page.bridge.getActionHistory()).toMatchObject([click]);
  });

  type Page = ReturnType<typeof mount>;
  it.each<[string, (page: Page) => Promise<unknown>]>([
    [
      'useUIBridge().executeComponentAction',
      (page) => page.bridge.executeComponentAction('save', { action: 'submit' }),
    ],
    ['useUIComponent().executeAction', (page) => page.submit()],
    [
      'a workflow component step',
      (page) => {
        page.bridge.registerWorkflow({
          id: 'wf',
          name: 'wf',
          steps: [{ id: 's1', type: 'component-action', target: 'save', action: 'submit' }],
        });
        return page.bridge.runWorkflow('wf');
      },
    ],
    [
      'createHandlers over the same executor',
      (page) =>
        createHandlers(page.context.registry, page.context.executor, {
          networkMonitoring: false,
          idleDetection: false,
        }).executeComponentAction('save', { action: 'submit' }),
    ],
  ])('holds one component entry for %s', async (_n, run) => {
    const page = mount();
    await act(() => run(page));
    expect(page.bridge.getActionHistory()).toHaveLength(1);
    expect(page.bridge.getActionHistory()).toMatchObject([
      { target: 'save', action: 'submit', type: 'component', success: true },
    ]);
    const elementHistory = page.context.elementEventLog?.getHistory('save') ?? [];
    expect(elementHistory.filter((e) => e.eventType.startsWith('action:'))).toEqual([]);
  });
});
