/**
 * Every dispatched action's response says how it was actuated and whether a
 * user's own input could have done the same; a refused one says neither.
 *
 * jsdom has neither layout nor a hit-test, so both are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry } from '../core/registry';
import { makeSceneHost, reading } from '../core/__fixtures__/geometry-scene';
import type { ActionActuation } from '../core/types';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { readField } from '../server/__fixtures__/read-field';
import { createHandlers } from '../server/handlers';
import { DefaultActionExecutor } from './action-executor';
import { ActuationRecorder } from './actuation';
import { __resetForcedPseudoStateForTest, getForcedPseudoState } from './forced-hover';

const emptyBridge: BridgeAccess = {
  elements: [],
  components: [],
  workflows: [],
  getElement: () => undefined,
};
const realElementFromPoint = document.elementFromPoint;
const realParent = Object.getOwnPropertyDescriptor(window, 'parent')!;

type Request = { action: string; params?: Record<string, unknown> };
type Door = (id: string, request: Request) => Promise<unknown>;

const executor = () => new DefaultActionExecutor(getGlobalRegistry());
const doors: Array<[string, Door]> = [
  ['executor', (id, request) => executor().executeAction(id, request)],
  ['relay', (id, request) => executeCommand('executeElementAction', { id, request }, emptyBridge)],
];

const FAST_DRAG = { steps: 1, holdDelay: 0, releaseDelay: 0 };

const byId = (id: string) => document.getElementById(id)!;
const actuationOf = (res: unknown) => readField(res, 'actuation') as ActionActuation | undefined;

function box(el: Element, x: number, y: number, w: number, h: number): void {
  el.getBoundingClientRect = () => new DOMRect(x, y, w, h);
}

/** Mount `html`; box and register every node with an id; every point hits `#target` unless `hit` says else. */
function mount(html: string, hit: (x: number, y: number) => Element | null = () => byId('target')) {
  document.body.innerHTML = html;
  for (const node of Array.from(document.querySelectorAll<HTMLElement>('[id]'))) {
    box(node, 100, 100, 200, 40);
    getGlobalRegistry().registerElement(node.id, node, { type: 'custom' });
  }
  document.elementFromPoint = hit;
}

afterEach(async () => {
  document.elementFromPoint = realElementFromPoint;
  Object.defineProperty(window, 'parent', realParent);
  await __resetForcedPseudoStateForTest();
  getGlobalRegistry().clear();
  document.body.innerHTML = '';
});

describe.each(doors)('actuation — %s', (_name, act) => {
  const run = async (action: string, params?: Record<string, unknown>) => {
    const res = await act('target', { action, params });
    expect(readField(res, 'success'), JSON.stringify(res)).toBe(true);
    return actuationOf(res);
  };

  it.each(['click', 'doubleClick', 'rightClick', 'middleClick'])(
    '%s on a reachable target is a user-equivalent pointer sequence',
    async (action) => {
      mount('<button id="target">Save</button>');
      expect(await run(action)).toMatchObject({
        path: 'pointer-sequence',
        userEquivalent: true,
        reachability: { status: 'measured', value: 'reachable' },
      });
    }
  );

  it("a click under dispatchMode 'programmatic' is not user-equivalent, and names its cover", async () => {
    mount('<button id="target">Save</button><div id="modal"></div>', () => byId('modal'));
    expect(await run('click', { dispatchMode: 'programmatic' })).toMatchObject({
      path: 'pointer-sequence',
      userEquivalent: false,
      reachability: { status: 'measured', value: 'blocked' },
      occludedBy: 'div#modal',
    });
    document.elementFromPoint = () => byId('target');
    expect(await run('click', { dispatchMode: 'programmatic' })).toMatchObject({
      userEquivalent: false,
      reachability: { value: 'reachable' },
    });
  });

  it('an unknown reachability is never user-equivalent', async () => {
    mount('<button id="target">Save</button>', () => null);
    expect(await run('click')).toMatchObject({
      path: 'pointer-sequence',
      userEquivalent: false,
      reachability: { status: 'unknown' },
    });
  });

  it.each(['hover', 'hoverClick'])('%s is an emulated hover', async (action) => {
    mount('<button id="target">Save</button>');
    expect(await run(action)).toMatchObject({
      path: 'emulated-hover',
      userEquivalent: false,
      reachability: { value: 'reachable' },
    });
  });

  it('hoverClick reports the reading its hover revealed', async () => {
    mount('<button id="target">Save</button><div id="modal"></div>', () =>
      byId(getForcedPseudoState() ? 'target' : 'modal')
    );
    expect(await run('hoverClick')).toMatchObject({ reachability: { value: 'reachable' } });
  });

  it.each([
    ['focus', undefined],
    ['type', { text: 'x' }],
    ['sendKeys', { keys: ['x'] }],
    ['clear', undefined],
  ])('%s into a field is programmatic state', async (action, params) => {
    mount('<input id="target">');
    expect(await run(action, params)).toMatchObject({
      path: 'programmatic-state',
      userEquivalent: false,
    });
  });

  it('sendKeys to a target that holds focus is a user-equivalent key sequence', async () => {
    mount('<div id="target" tabindex="0"></div>');
    expect(await run('sendKeys', { keys: ['x'] })).toMatchObject({
      path: 'key-sequence',
      userEquivalent: true,
    });
  });

  it('sendKeys to a target that cannot take focus is not user-equivalent', async () => {
    mount('<div id="target"></div>');
    expect(await run('sendKeys', { keys: ['x'] })).toMatchObject({
      path: 'key-sequence',
      userEquivalent: false,
    });
  });

  it('check on a checkbox is programmatic, on an ARIA checkbox a pointer sequence', async () => {
    mount('<input id="target" type="checkbox">');
    expect(await run('check')).toMatchObject({ path: 'programmatic-state', userEquivalent: false });
    mount('<div id="target" role="checkbox" aria-checked="false" tabindex="0"></div>');
    byId('target').addEventListener('click', () =>
      byId('target').setAttribute('aria-checked', 'true')
    );
    expect(await run('check')).toMatchObject({ path: 'pointer-sequence', userEquivalent: true });
  });

  it('a custom action is a handler invocation, even one named click', async () => {
    mount('<button id="target">Save</button>');
    getGlobalRegistry().registerElement('target', byId('target'), {
      type: 'button',
      customActions: { click: { id: 'click', handler: () => 'ran' } },
    });
    expect(await run('click')).toMatchObject({ path: 'handler-invoke', userEquivalent: false });
  });

  it('a refused action carries none', async () => {
    mount('<button id="target">Save</button><div id="modal"></div>', () => byId('modal'));
    const res = await act('target', { action: 'click' });
    expect(readField(res, 'success')).toBe(false);
    expect(actuationOf(res)).toBeUndefined();
  });

  it('a hoverClick refused after its hover reports the hover it ran', async () => {
    mount('<button id="target">Save</button><div id="modal"></div>', () => byId('modal'));
    const res = await act('target', { action: 'hoverClick' });
    expect(readField(res, 'success')).toBe(false);
    expect(actuationOf(res)).toMatchObject({
      path: 'emulated-hover',
      reachability: { value: 'blocked' },
    });
  });

  it('an action whose handler throws still says how it ran', async () => {
    mount('<button id="target">Save</button>');
    getGlobalRegistry().registerElement('target', byId('target'), {
      type: 'button',
      customActions: {
        go: {
          id: 'go',
          handler: () => {
            throw new Error('boom');
          },
        },
      },
    });
    const res = await act('target', { action: 'go' });
    expect(readField(res, 'success')).toBe(false);
    expect(actuationOf(res)).toMatchObject({ path: 'handler-invoke' });
  });

  it('a drag is a user-equivalent pointer sequence', async () => {
    mount('<div id="target" draggable="true"></div>');
    expect(await run('drag', { ...FAST_DRAG, targetPosition: { x: 400, y: 300 } })).toMatchObject({
      path: 'pointer-sequence',
      userEquivalent: true,
      reachability: { value: 'reachable' },
    });
  });

  it('a drag whose drop target scrolled its source out of view is not user-equivalent', async () => {
    mount('<div id="target" draggable="true"></div><div id="drop"></div>');
    byId('drop').scrollIntoView = () => box(byId('target'), 100, -900, 200, 40);
    expect(await run('drag', { ...FAST_DRAG, target: { elementId: 'drop' } })).toMatchObject({
      path: 'pointer-sequence',
      userEquivalent: false,
      reachability: { value: 'off-screen' },
    });
  });

  it.each([
    [{ selector: '[[' }, 'Drag target selector is not valid CSS'],
    [{ selector: '#nope' }, 'Drag target element not found'],
    [{ elementId: 'a"b' }, 'Drag target element not found'],
  ])('a refused drag to %j says why', async (target, why) => {
    mount('<div id="target" draggable="true"></div>');
    const res = await act('target', { action: 'drag', params: { target } });
    expect(readField(res, 'error')).toContain(why);
  });

  it('drops on a target whose data-testid holds a quote', async () => {
    mount('<div id="target" draggable="true"></div><div data-testid=\'a"b\'></div>');
    const res = await act('target', { action: 'drag', params: { target: { elementId: 'a"b' } } });
    expect(readField(res, 'success')).toBe(true);
  });

  it.each([{}, { target: { elementId: 'nope' } }, { target: { selector: '[[' } }])(
    'a drag with nowhere to drop (%j) sends nothing and carries none',
    async (params) => {
      mount('<div id="target" draggable="true"></div>');
      const pressed = vi.fn();
      byId('target').addEventListener('mousedown', pressed);
      const res = await act('target', { action: 'drag', params });
      expect(readField(res, 'success')).toBe(false);
      expect(pressed).not.toHaveBeenCalled();
      expect(actuationOf(res)).toBeUndefined();
    }
  );

  it.each(['scroll', 'scrollIntoView'])('a %s that moved nothing still ran', async (action) => {
    mount('<div id="target"></div>');
    box(byId('target'), 100, 5000, 200, 40);
    window.scrollBy = byId('target').scrollBy = document.documentElement.scrollBy = () => {};
    byId('target').scrollIntoView = () => {};
    const res = await act('target', { action });
    expect(readField(res, 'code'), JSON.stringify(res)).toBe('NO_SCROLL_EFFECT');
    expect(actuationOf(res)).toMatchObject({
      path: 'programmatic-state',
      userEquivalent: false,
      reachability: { value: 'off-screen' },
    });
  });

  it('a combobox select reports its trigger as it was once its cover had left', async () => {
    let leaving: ReturnType<typeof setTimeout> | undefined;
    mount(
      '<button id="target" role="combobox" aria-expanded="true" aria-controls="list">Pick</button>' +
        '<div id="list" role="listbox"><div role="option" data-value="a">a</div></div>' +
        '<div id="cover"></div>',
      () => {
        const cover = document.getElementById('cover');
        // It leaves 60 ms after the first hit-test that sees it, however long the door took.
        if (cover) leaving ??= setTimeout(() => cover.remove(), 60);
        return cover ?? byId('target');
      }
    );
    const res = await act('target', { action: 'select', params: { value: 'a' } });
    expect(actuationOf(res)).toMatchObject({
      path: 'programmatic-state',
      userEquivalent: false,
      reachability: { value: 'reachable' },
    });
  });

  it('a geometry click whose hook throws before the press carries none', async () => {
    getGlobalRegistry().registerElement('target', makeSceneHost(), {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: true,
        x: 120,
        y: 65,
        detail: { dom: 'clear' },
        beforeDispatch: () => {
          throw new Error('lost');
        },
      }),
    });
    const res = await act('target', { action: 'click' });
    expect(readField(res, 'success')).toBe(false);
    expect(actuationOf(res)).toBeUndefined();
  });

  it.each([
    ['clear', { status: 'measured', value: 'reachable' }, true],
    ['not-measured', { unknown: { detail: 'geometry-dom-not-measured' } }, false],
    [undefined, { unknown: { detail: 'geometry-reader-reports-no-dom-probe' } }, false],
  ])('a geometry click whose reader answers dom %s', async (dom, reachability, userEquivalent) => {
    getGlobalRegistry().registerElement('target', makeSceneHost(), {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: true,
        x: 120,
        y: 65,
        detail: { dom },
      }),
    });
    expect(await run('click')).toMatchObject({
      path: 'pointer-sequence',
      userEquivalent,
      reachability,
    });
  });
});

describe('the reachability observation', () => {
  const observe = () =>
    ActuationRecorder.forElement(byId('target'), 'click', undefined, false).report().reachability;

  beforeEach(() => mount('<button id="target">Save</button><div id="cover"></div>'));

  it('a zero-size target is input_missing', () => {
    box(byId('target'), 0, 0, 0, 0);
    expect(observe()).toMatchObject({
      status: 'unknown',
      unknown: { code: 'input_missing', detail: 'zero-rect' },
    });
  });

  it.each<[string, () => void]>([
    ['no-hit-test', () => Object.assign(document, { elementFromPoint: undefined })],
    ['null-hit', () => (document.elementFromPoint = () => null)],
    [
      'shadow-host',
      () => {
        byId('cover').attachShadow({ mode: 'open' }).append(byId('target'));
        document.elementFromPoint = () => byId('cover');
      },
    ],
    [
      'canvas-layer',
      () => {
        document.body.innerHTML =
          '<div><canvas id="target"></canvas><canvas id="cover"></canvas></div>';
        box(byId('target'), 100, 100, 200, 40);
        document.elementFromPoint = () => byId('cover');
      },
    ],
    [
      'pointer-events-none',
      () => {
        byId('target').style.pointerEvents = 'none';
        document.elementFromPoint = () => byId('cover');
      },
    ],
    [
      'visually-hidden',
      () => {
        box(byId('target'), 100, 100, 1, 1);
        document.elementFromPoint = () => byId('cover');
      },
    ],
    [
      'embedding-frame',
      () => Object.defineProperty(window, 'parent', { configurable: true, value: {} }),
    ],
    ['no-sample-point', () => box(byId('target'), 100, -100, 200, 40000)],
  ])('%s is hit_test_unmeasurable, naming the arm', (arm, arrange) => {
    const target = byId('target');
    arrange();
    const seen = target.isConnected ? target : byId('target');
    const { reachability } = ActuationRecorder.forElement(seen, 'click', undefined, false).report();
    expect(reachability).toMatchObject({
      status: 'unknown',
      unknown: { code: 'hit_test_unmeasurable', detail: arm },
    });
  });

  it('counts the points it could not judge beside a measured verdict', () => {
    document.elementFromPoint = (x) => (x < 150 ? null : byId('target'));
    const seen = observe();
    expect(seen).toMatchObject({ status: 'measured', value: 'reachable' });
    expect(seen.provenance.coverage).toMatchObject({
      considered: 9,
      measured: 6,
      unmeasured: [{ dimension: 'hit-point:null-hit', count: 3, code: 'hit_test_unmeasurable' }],
    });
  });
});

describe('actuation — the other doors', () => {
  const server = () => createHandlers(getGlobalRegistry(), executor());

  it.each([false, true])(
    'an instruction that failed after it ran says how (withDiff %s)',
    async (withDiff) => {
      mount('<button id="target">Save</button>');
      getGlobalRegistry().registerElement('target', byId('target'), {
        type: 'button',
        customActions: {
          click: {
            id: 'click',
            handler: () => {
              throw new Error('boom');
            },
          },
        },
      });
      const request = { instruction: 'click Save', withDiff };
      const res = await server().aiExecute(request);
      expect(JSON.stringify(res)).toContain('"actuation":{"path":"handler-invoke"');
    }
  );

  it('a relayed aiExecute forwards what its element action reported, on success and on a throw', async () => {
    mount('<button id="target">Save</button>');
    const bridge = (): BridgeAccess => ({
      ...emptyBridge,
      elements: getGlobalRegistry().getAllElements(),
      getElement: (id) => getGlobalRegistry().getElement(id),
    });
    const say = () => executeCommand('aiExecute', { instruction: 'click Save' }, bridge());
    expect(actuationOf(await say())).toMatchObject({ path: 'pointer-sequence' });
    getGlobalRegistry().registerElement('target', byId('target'), {
      type: 'button',
      customActions: {
        click: {
          id: 'click',
          handler: () => {
            throw new Error('boom');
          },
        },
      },
    });
    const failed = await say();
    expect(readField(failed, 'success')).toBe(false);
    expect(actuationOf(failed)).toMatchObject({ path: 'handler-invoke' });
  });

  it('a relayed instruction to scroll the page says a script moved it', async () => {
    document.documentElement.scrollBy = window.scrollBy = () => {};
    const res = await executeCommand('aiExecute', { instruction: 'scroll down' }, emptyBridge);
    expect(readField(res, 'success'), JSON.stringify(res)).toBe(true);
    expect(actuationOf(res)).toMatchObject({ path: 'programmatic-state', userEquivalent: false });
  });

  it('a component action is a handler invocation, on success and on a throw', async () => {
    getGlobalRegistry().registerComponent('panel', {
      name: 'Panel',
      actions: [
        { id: 'open', handler: () => 'ok' },
        {
          id: 'fail',
          handler: () => {
            throw new Error('boom');
          },
        },
      ],
    });
    for (const action of ['open', 'fail']) {
      const res = await executor().executeComponentAction('panel', { action });
      expect(res.success).toBe(action === 'open');
      expect(res.actuation).toMatchObject({
        path: 'handler-invoke',
        userEquivalent: false,
        reachability: { status: 'unknown', unknown: { code: 'input_missing' } },
      });
    }
    const missing = await executor().executeComponentAction('panel', { action: 'nope' });
    expect(missing.success).toBe(false);
    expect(missing.actuation).toBeUndefined();
  });

  it.each<[string, () => Promise<unknown>]>([
    ['server clickByText', () => server().clickByText({ text: 'Save' })],
    ['server clickBySelector', () => server().clickBySelector({ selector: '#target' })],
    ['relay clickByText', () => executeCommand('clickByText', { text: 'Save' }, emptyBridge)],
    [
      'relay clickBySelector',
      () => executeCommand('clickBySelector', { selector: '#target' }, emptyBridge),
    ],
  ])('%s reports a pointer sequence, and nothing when refused', async (_name, click) => {
    mount('<button id="target">Save</button><div id="modal"></div>');
    const json = JSON.stringify(await click());
    expect(json).toContain('"path":"pointer-sequence","userEquivalent":true');
    document.elementFromPoint = () => byId('modal');
    expect(JSON.stringify(await click())).not.toContain('"actuation"');
  });
});
