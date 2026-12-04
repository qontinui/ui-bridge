/**
 * ARMING — plan 2026-12-04-ui-bridge-removal-paths-lack-origin-guard-and-discovery-returns-requested-id, Item 1.
 *
 * A `useUIElement` row is its component's to remove. The scanner records such
 * a row in its own map (the existing-stamp branch: `useUIElement`'s bbox
 * tracker stamps `data-ui-bridge-id`, and the scan finds the row already
 * holding the node), so its three removal paths — the MutationObserver's
 * `removedNodes` handler, `scanAndRegister`'s `pruneDisconnected`, and the
 * effect cleanup's `unregisterIfDisconnected` — used to unregister it. The
 * component never registers it again (`useUIElement` ignores `ref(null)`), so
 * the next scan filed the node as an `auto` row with a scraped label. Each
 * test enters through the real provider, the way a host mounts the bridge.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { UIBridgeProvider } from '../UIBridgeProvider';
import type { ReactNode } from 'react';
import { AutoRegisterProvider } from '../AutoRegisterProvider';
import { useUIBridge } from '../useUIBridge';
import { useUIElement } from '../useUIElement';
import { resetGlobalRegistry, type UIBridgeRegistry } from '../../core/registry';

const HOOK_ID = 'dev.save';
const HOOK_LABEL = 'Developer label';

let registry: UIBridgeRegistry | null = null;
const onUnregister = vi.fn();

function Probe() {
  registry = useUIBridge().registry;
  return null;
}

function SaveButton() {
  const { ref } = useUIElement({ id: HOOK_ID, type: 'button', label: HOOK_LABEL });
  return (
    <button ref={ref} type="button" data-testid="save">
      Save scraped text
    </button>
  );
}

/**
 * The scanner as a host mounts it: `AutoRegisterProvider` runs
 * `useAutoRegister` with these options. A new `contentDiscovery` object every
 * render re-runs the hook's effect (its cleanup, then a scan) — the
 * inline-option shape `pruneDisconnected` exists for.
 */
function Scanner({ tick, children }: { tick: number; children: ReactNode }) {
  return (
    <AutoRegisterProvider
      enabled={true}
      debounceMs={0}
      includeHidden={true}
      onUnregister={onUnregister}
      contentDiscovery={{ enabled: false, contentDebounceMs: tick }}
      mediaDiscovery={{ enabled: false }}
    >
      {children}
    </AutoRegisterProvider>
  );
}

function App({ tick = 0 }: { tick?: number }) {
  return (
    <UIBridgeProvider features={{ control: true }}>
      <Probe />
      <Scanner tick={tick}>
        <div data-testid="a">
          <SaveButton />
        </div>
        <div data-testid="b" />
      </Scanner>
    </UIBridgeProvider>
  );
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)));

function expectHookRowKept(button: HTMLElement) {
  const row = registry!.getElement(HOOK_ID);
  expect(row?.element).toBe(button);
  expect(row?.origin).toBe('hook');
  expect(row?.label).toBe(HOOK_LABEL);
  expect(onUnregister).not.toHaveBeenCalledWith(HOOK_ID);
}

beforeEach(() => {
  resetGlobalRegistry();
  onUnregister.mockReset();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 100, 20)
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetGlobalRegistry();
  registry = null;
});

async function mountWithHookRow() {
  const view = render(<App />);
  await settle();
  const button = view.getByTestId('save');
  // The precondition every test rests on: a hook row the scanner has seen.
  expect(button.getAttribute('data-ui-bridge-id')).toBe(HOOK_ID);
  expect(registry!.getElement(HOOK_ID)?.origin).toBe('hook');
  return { view, button };
}

describe('useAutoRegister removal paths keep a useUIElement row', () => {
  it('(a) the removal handler: a node moved within one task keeps its hook row', async () => {
    const { view, button } = await mountWithHookRow();
    // A portal move / reparent: one task, a removedNodes record for a node
    // that is connected again when the observer runs.
    view.getByTestId('b').appendChild(button);
    await settle();
    expectHookRowKept(button);
  });

  it('(a) the removal handler: a node detached and re-attached keeps its hook row', async () => {
    const { view, button } = await mountWithHookRow();
    button.remove();
    await settle();
    view.getByTestId('a').appendChild(button);
    await settle();
    expectHookRowKept(button);
  });

  it('(b) pruneDisconnected: a scan before the observer flushes keeps the hook row', async () => {
    const { view, button } = await mountWithHookRow();
    // Detach and scan in one task: the scan's prune sees the node disconnected
    // before the observer's callback runs.
    button.remove();
    await registry!.requestDiscoveryRescan();
    await settle();
    view.getByTestId('a').appendChild(button);
    await settle();
    expectHookRowKept(button);
  });

  it('(c) the effect cleanup: a re-run effect keeps the hook row of a detached node', async () => {
    const { view, button } = await mountWithHookRow();
    act(() => {
      button.remove();
      view.rerender(<App tick={1} />);
    });
    await settle();
    view.getByTestId('a').appendChild(button);
    await settle();
    expectHookRowKept(button);
  });

  it('an auto row another path already removed is still reported to onUnregister once', async () => {
    const view = render(<App />);
    await settle();
    const go = document.createElement('button');
    go.type = 'button';
    go.setAttribute('data-ui-bridge-test-id', 'plain.gone');
    go.textContent = 'Gone';
    view.getByTestId('b').appendChild(go);
    await settle();
    expect(registry!.getElement('plain.gone')?.origin).toBe('auto');

    // Another path removes the row first (another hook's release, a direct
    // registry call); the node's removal still closes the pair.
    registry!.unregisterElement('plain.gone', undefined, go);
    go.remove();
    await settle();
    expect(onUnregister.mock.calls.filter(([id]) => id === 'plain.gone')).toHaveLength(1);
  });

  it('an id another registration now holds is not reported to onUnregister', async () => {
    const view = render(<App />);
    await settle();
    const first = document.createElement('button');
    first.type = 'button';
    first.setAttribute('data-ui-bridge-test-id', 'plain.taken');
    first.textContent = 'Taken';
    view.getByTestId('b').appendChild(first);
    await settle();
    expect(registry!.getElement('plain.taken')?.origin).toBe('auto');

    // Another registration takes the id, on another node.
    const other = document.createElement('div');
    registry!.unregisterElement('plain.taken', undefined, first);
    registry!.registerElement('plain.taken', other, { type: 'custom', origin: 'hook' });
    first.remove();
    await settle();
    expect(registry!.getElement('plain.taken')?.element).toBe(other);
    expect(onUnregister).not.toHaveBeenCalledWith('plain.taken');
  });

  it('an id a useUIElement took on the same node is not reported to onUnregister', async () => {
    const view = render(<App />);
    await settle();
    const node = document.createElement('button');
    node.type = 'button';
    node.setAttribute('data-ui-bridge-test-id', 'plain.same');
    node.textContent = 'Same';
    view.getByTestId('b').appendChild(node);
    await settle();
    expect(registry!.getElement('plain.same')?.origin).toBe('auto');

    // A developer registration takes the row on this same node, then the node
    // moves within one task: the row is live and stays the component's.
    registry!.registerElement('plain.same', node, { type: 'button', origin: 'hook' });
    expect(registry!.getElement('plain.same')?.origin).toBe('hook');
    view.getByTestId('a').appendChild(node);
    await settle();
    expect(registry!.getElement('plain.same')?.element).toBe(node);
    expect(onUnregister).not.toHaveBeenCalledWith('plain.same');
  });

  it('control: an auto row on a removed node is still unregistered, keeping the remount cache', async () => {
    resetGlobalRegistry();
    function Plain() {
      return (
        <UIBridgeProvider features={{ control: true }}>
          <Probe />
          <Scanner tick={0}>
            <div data-testid="a">
              <button type="button" data-ui-bridge-test-id="plain.go">
                Go
              </button>
            </div>
          </Scanner>
        </UIBridgeProvider>
      );
    }
    const view = render(<Plain />);
    await settle();
    const go = view.getByText('Go');
    expect(registry!.getElement('plain.go')?.origin).toBe('auto');
    const unregistered = vi.spyOn(registry!, 'unregisterElement');

    go.remove();
    await settle();
    expect(registry!.getElement('plain.go')).toBeUndefined();
    expect(onUnregister).toHaveBeenCalledWith('plain.go');
    // The remount cache is kept: the removal does not pass skipRemountCache.
    const call = unregistered.mock.calls.find(([id]) => id === 'plain.go');
    expect(call?.[3]?.skipRemountCache).toBeUndefined();
  });
});
