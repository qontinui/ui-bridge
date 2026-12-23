/**
 * @vitest-environment jsdom
 */

/**
 * A runtime newer than the page it serves.
 *
 * An injected runtime (`ui-bridge-inject`) has the version its caller installed,
 * but it works on the registry that the page's own SDK created and shares
 * through `globalThis`. That one has only the methods of the SDK the page ships.
 *
 * THE DEFECT: the runtime called newer methods on it. On a page that shipped
 * 0.74.0, commands that let the page settle first failed from the second one on
 * (`onIdleSignalsChanged is not a function`), explicit waits and the semantic
 * snapshot and diff from the first.
 *
 * Here the page shares the registry of 0.24.0: a real one that hides every
 * method added since. So a command this file runs fails here if it calls a newer
 * method without asking for it, and the list below never changes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ActionWindowRegistry,
  resetGlobalActionWindowRegistry,
} from '../control/action-window-registry';
import { UIBridgeRegistry, resetGlobalRegistry, setGlobalRegistry } from '../core/registry';
import { __resetRelayForTest, executeCommand, type BridgeAccess } from './commandHandlers';

/** The public methods of `UIBridgeRegistry` in 0.24.0, as released. */
const METHODS_IN_0_24 = new Set(
  `getInstanceTag setEnrichers registerSnapshotEnricher unregisterSnapshotEnricher subscribe
  getSnapshot on dispatchEvent off updateElement updateElementBbox refreshElement registerElement
  registerContentElement getAllContentElements registerMediaElement getAllInteractiveElements
  getAllMediaElements unregisterElement getElement getAllElements findByDOMElement
  getElementHistory setElementLogLevel getElementLogLevel searchElements findByText
  findByAccessibleName updateComponent registerComponent unregisterComponent getComponent
  getAllComponents getComponentState registerWorkflow unregisterWorkflow getWorkflow
  getAllWorkflows registerState updateState unregisterState getState getAllStates
  registerStateGroup updateStateGroup unregisterStateGroup getStateGroup getAllStateGroups
  registerTransition updateTransition unregisterTransition getTransition getAllTransitions
  getActiveStates isStateActive activateState deactivateState activateStates deactivateStates
  activateStateGroup deactivateStateGroup canExecuteTransition executeTransition findPath
  navigateTo createStateSnapshot hasEverHadRegistrations getCountsByRoute
  getCountsByRoutePerWindow runSnapshotEnrichers createSnapshot createSnapshotAsync clear
  getStats`.split(/\s+/)
);

/** `registry` as 0.24.0 would share it. Its own methods still find all they call. */
function asIn024(registry: UIBridgeRegistry): UIBridgeRegistry {
  const newer = new Set<PropertyKey>(
    Object.getOwnPropertyNames(UIBridgeRegistry.prototype).filter(
      (name) => name !== 'constructor' && !METHODS_IN_0_24.has(name)
    )
  );
  return new Proxy(registry, {
    get(target, name) {
      if (newer.has(name)) return undefined;
      const member: unknown = Reflect.get(target, name, target);
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
}

let registry: UIBridgeRegistry;
let clicks: number;

const page: BridgeAccess = {
  elements: [],
  getElement: (id) => registry.getElement(id),
  components: [],
  workflows: [],
};

beforeEach(() => {
  registry = asIn024(new UIBridgeRegistry());
  setGlobalRegistry(registry);

  clicks = 0;
  const save = document.createElement('button');
  save.textContent = 'Save';
  save.addEventListener('click', () => (clicks += 1));
  // jsdom has no layout; the relay's visibility check reads this.
  Object.defineProperty(save, 'offsetParent', { value: document.body });
  document.body.append(save);
  registry.registerElement('save', save, { type: 'button' });
});

afterEach(() => {
  __resetRelayForTest();
  resetGlobalRegistry();
  resetGlobalActionWindowRegistry();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('a runtime that serves the registry of an older SDK', () => {
  it('loads its idle detector, and serves the same one again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // The second read is served the detector the first one built.
    for (let read = 0; read < 2; read += 1) {
      const status = await executeCommand('getIdleStatus', {}, page);
      expect(status).toMatchObject({ signals: { dom: expect.anything() } });
    }

    expect(warn).not.toHaveBeenCalled();
  });

  it('answers visionAssert and then still runs an element action', async () => {
    const assertions = [{ type: 'no_clipping' }];
    expect(await executeCommand('visionAssert', { assertions }, page)).toMatchObject({
      results: [{ assertion: { type: 'no_clipping' } }],
    });
    expect(await executeCommand('visionAssert', { assertions }, page)).toMatchObject({
      results: [{ assertion: { type: 'no_clipping' } }],
    });

    const request = { action: 'click', waitAfter: 'idle', waitAfterMinStable: 0 };
    const answer = (await executeCommand(
      'executeElementAction',
      { id: 'save', request },
      page
    )) as { success?: boolean; error?: string };
    expect(answer.success, answer.error).toBe(true);
    expect(clicks).toBe(1);
  });

  it('acts on a cited snapshot, and says that it could not check it', async () => {
    const request = {
      action: 'click',
      fromSnapshotId: 'ubs2_1_1_0123456789abcdef_0123456789abcdef',
    };
    expect(
      await executeCommand('executeElementAction', { id: 'save', request }, page)
    ).toMatchObject({
      success: true,
      snapshotFreshness: {
        verdict: 'indeterminate',
        blindTo: ['no-live-mount-fold', 'no-stamped-snapshot'],
      },
    });
    expect(clicks).toBe(1);
  });

  it('answers the semantic snapshot and diff, with no contributions', async () => {
    const snapshot = await executeCommand('getSemanticSnapshot', {}, page);
    expect(snapshot).toMatchObject({ elements: [{ id: 'save' }] });
    expect(snapshot).not.toHaveProperty('contributions');

    registry.unregisterElement('save');
    const diff = await executeCommand('getSemanticDiff', {}, page);
    expect(diff).toMatchObject({ changes: { disappeared: [{ elementId: 'save' }] } });
    expect(diff).not.toHaveProperty('contributionChanges');
  });
});

describe('a runtime beside the action windows of an older SDK', () => {
  /** Where every release up to 0.90.0 shares its action windows. */
  const OLDER_SLOT = '__uiBridgeActionWindowRegistry';

  afterEach(() => {
    Reflect.deleteProperty(globalThis, OLDER_SLOT);
  });

  /** One verified component action, with `handler` as what the page does. */
  function openDrawer(handler: () => void): Promise<unknown> {
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [
        {
          id: 'open',
          handler,
          signature: {
            predicts: () => ({}),
            scope: {},
            reversibility: 'reversible',
            settleMs: 0,
          },
        },
      ],
    });
    const request = { action: 'open' };
    return executeCommand('executeComponentAction', { id: 'drawer', request }, page);
  }

  // Up to 0.52.0 the class behind the slot had other methods. The side that
  // came second failed on the other's, sometimes after the action had run, so
  // a retry ran it again.
  async function expectVerifiedBeside(windows: object | undefined): Promise<void> {
    if (windows) Reflect.set(globalThis, OLDER_SLOT, windows);

    const handler = vi.fn();
    expect(await openDrawer(handler)).toMatchObject({
      success: true,
      effectVerification: { cause: 'causal' },
    });
    expect(handler).toHaveBeenCalledTimes(1);
    // What the page finds there is its own, or nothing: never the runtime's.
    expect(Reflect.get(globalThis, OLDER_SLOT)).toBe(windows);
  }

  it('verifies a component action beside the windows of 0.47.0', () =>
    expectVerifiedBeside(Object.freeze({ begin: () => undefined, end: () => undefined })));

  it('verifies a component action beside the windows of 0.52.0', () =>
    expectVerifiedBeside(
      Object.freeze({
        beginAction: () => 1,
        anchorSettle: () => true,
        end: () => undefined,
        recordConcurrentObservation: () => undefined,
        hadConcurrentObservation: () => false,
      })
    ));

  it('verifies a component action before the page has created its own', () =>
    expectVerifiedBeside(undefined));

  // From 0.53.0 on it is the runtime's own class, and the page's observer
  // records there what else changes while an action runs.
  it('counts a change that only the page has seen', async () => {
    // The page creates its windows after the runtime's first action.
    await openDrawer(vi.fn());
    const own = new ActionWindowRegistry();
    // The methods of 0.53.0. One added since is missing here, as it is on the page.
    const windows = {
      beginAction: own.beginAction.bind(own),
      anchorSettle: own.anchorSettle.bind(own),
      end: own.end.bind(own),
      isWithinAnyWindow: own.isWithinAnyWindow.bind(own),
      recordConcurrentObservation: own.recordConcurrentObservation.bind(own),
      concurrentObservations: own.concurrentObservations.bind(own),
    };
    Reflect.set(globalThis, OLDER_SLOT, windows);

    const answer = await openDrawer(() =>
      windows.recordConcurrentObservation(Date.now(), [{ kind: 'appeared', elementId: 'news' }])
    );
    expect(answer).toMatchObject({ success: true, effectVerification: { cause: 'mixed' } });
  });
});
