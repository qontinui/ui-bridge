/**
 * An action a React app runs through the provider's executor is in the
 * provider's action history, once — plan 2026-12-24-a-render-log-that-is-not-running-still-reads-as-empty-in-the-runner-and-has-no-way-into-createhandlers,
 * Phase 1 step 3. The executor used to emit no `action:*` events, so the
 * history and the metrics stayed empty.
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
import { useUIElement } from './useUIElement';

afterEach(cleanup);

function mount() {
  let page:
    | {
        bridge: UseUIBridgeReturn;
        context: UIBridgeContextValue;
        trigger: ReturnType<typeof useUIElement>['trigger'];
      }
    | undefined;
  function App() {
    const bridge = useUIBridge();
    const context = useUIBridgeContext();
    const { ref, trigger } = useUIElement({ id: 'save', type: 'button' });
    page = { bridge, context, trigger };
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
});
