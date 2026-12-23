/**
 * A click-like action on a target MEASURED covered is refused, as
 * `UB-ELEM-BLOCKED` naming the cover, on both element-action doors and on the
 * click-by doors. Every other reading dispatches.
 *
 * jsdom has neither layout nor a hit-test, so both are stubbed;
 * `blocked-click.smoke.test.ts` drives the same gate in a real Chromium.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getGlobalRegistry } from '../core/registry';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { readField } from '../server/__fixtures__/read-field';
import { createHandlers } from '../server/handlers';
import { DefaultActionExecutor } from './action-executor';
import { __resetForcedPseudoStateForTest, getForcedPseudoState } from './forced-hover';

const emptyBridge: BridgeAccess = {
  elements: [],
  components: [],
  workflows: [],
  getElement: () => undefined,
};
const realElementFromPoint = document.elementFromPoint;
const CLICK_LIKE = ['click', 'doubleClick', 'rightClick', 'middleClick', 'hoverClick'];

type Request = {
  action: string;
  params?: Record<string, unknown>;
  waitOptions?: { timeout: number };
};
type Door = (id: string, request: Request) => Promise<unknown>;

const doors: Array<[string, Door]> = [
  [
    'executor',
    (id, request) => new DefaultActionExecutor(getGlobalRegistry()).executeAction(id, request),
  ],
  ['relay', (id, request) => executeCommand('executeElementAction', { id, request }, emptyBridge)],
];

function box(el: Element, x: number, y: number, w: number, h: number): void {
  el.getBoundingClientRect = () => new DOMRect(x, y, w, h);
}

function byId(id: string): HTMLElement {
  return document.getElementById(id)!;
}

let presses: string[];

/** Mount `html`, box every node with an id, register each `register`ed one, and record every press. */
function mount(html: string, register: string[]): void {
  document.body.innerHTML = html;
  for (const node of Array.from(document.querySelectorAll('[id]'))) box(node, 100, 100, 200, 40);
  for (const id of register) {
    getGlobalRegistry().registerElement(id, byId(id), { type: 'button' });
  }
  presses = [];
  for (const type of ['click', 'dblclick', 'contextmenu', 'auxclick', 'change', 'pointerdown']) {
    document.body.addEventListener(type, record);
  }
}

function record(event: Event): void {
  presses.push(event.type);
}

function coverWith(cover: Element): void {
  document.elementFromPoint = () => cover;
}

afterEach(async () => {
  document.elementFromPoint = realElementFromPoint;
  await __resetForcedPseudoStateForTest();
  for (const type of ['click', 'dblclick', 'contextmenu', 'auxclick', 'change', 'pointerdown']) {
    document.body.removeEventListener(type, record);
  }
  getGlobalRegistry().clear();
  document.body.innerHTML = '';
});

/** Each door's own spelling of the same two refusals. */
const CODES: Record<string, { hidden: string; disabled: string }> = {
  executor: { hidden: 'UB-ELEM-NOT-VISIBLE', disabled: 'UB-ELEM-DISABLED' },
  relay: { hidden: 'ELEMENT_NOT_VISIBLE', disabled: 'ELEMENT_NOT_ENABLED' },
};

describe.each(doors)('blocked click — %s', (name, act) => {
  const PAGE =
    '<button id="save">Save</button><input id="agree" type="checkbox"><div id="modal"></div>';

  beforeEach(() => mount(PAGE, ['save', 'agree']));

  it.each(CLICK_LIKE)('%s on a covered target is refused and presses nothing', async (action) => {
    coverWith(byId('modal'));
    const res = await act('save', { action });
    expect(readField(res, 'success')).toBe(false);
    expect(readField(res, 'failureDetails')).toMatchObject({
      errorCode: 'UB-ELEM-BLOCKED',
      occludedBy: 'div#modal',
      occludedPct: 100,
    });
    expect(presses).toEqual([]);
  });

  it.each(['check', 'toggle'])('%s on a covered checkbox is refused', async (action) => {
    coverWith(byId('modal'));
    const res = await act('agree', { action });
    expect(readField(res, 'failureDetails')).toMatchObject({ errorCode: 'UB-ELEM-BLOCKED' });
    expect((byId('agree') as HTMLInputElement).checked).toBe(false);
  });

  it('a partly covered target is clicked', async () => {
    document.elementFromPoint = (x) => (x < 150 ? byId('save') : byId('modal'));
    expect(readField(await act('save', { action: 'click' }), 'success')).toBe(true);
    expect(presses).toContain('click');
  });

  it('a target the hit-test cannot judge is clicked', async () => {
    document.elementFromPoint = () => null;
    expect(readField(await act('save', { action: 'click' }), 'success')).toBe(true);
    expect(presses).toContain('click');
  });

  it('a cover gone after the settle does not refuse', async () => {
    let reads = 0;
    // The first reading samples nine points; the settled one finds it clear.
    document.elementFromPoint = () => (++reads <= 9 ? byId('modal') : byId('save'));
    expect(readField(await act('save', { action: 'click' }), 'success')).toBe(true);
    expect(reads).toBeGreaterThanOrEqual(18);
  });

  it.each([
    ['removed', (el: HTMLElement) => el.remove(), 'hidden'],
    ['disabled', (el: HTMLElement) => el.setAttribute('disabled', ''), 'disabled'],
    ['aria-disabled', (el: HTMLElement) => el.setAttribute('aria-disabled', 'true'), 'disabled'],
  ] as const)(
    'a target %s while its cover is waited out is refused',
    async (_how, change, kind) => {
      let pressed = 0;
      byId('save').addEventListener('click', () => pressed++);
      let reads = 0;
      document.elementFromPoint = () => {
        // The ninth point ends the first reading; the page changes before the second.
        if (++reads === 9) queueMicrotask(() => change(byId('save')));
        return reads <= 9 ? byId('modal') : byId('save');
      };
      const res = await act('save', { action: 'click' });
      expect(readField(res, 'success')).toBe(false);
      expect(readField(res, 'failureDetails')).toMatchObject({ errorCode: CODES[name][kind] });
      expect(pressed).toBe(0);
    }
  );

  it('a hoverClick target disabled by its own hover is refused, and the hover is released', async () => {
    document.elementFromPoint = () => byId('save');
    byId('save').addEventListener('mouseover', () => byId('save').setAttribute('disabled', ''));
    const res = await act('save', { action: 'hoverClick' });
    expect(readField(res, 'failureDetails')).toMatchObject({ errorCode: CODES[name].disabled });
    expect(presses).not.toContain('click');
    expect(getForcedPseudoState()).toBeNull();
  });

  it('a small target covered only at its centre is clicked', async () => {
    box(byId('save'), 100, 100, 40, 40);
    document.elementFromPoint = (x, y) => (x >= 120 && y >= 120 ? byId('modal') : byId('save'));
    expect(readField(await act('save', { action: 'click' }), 'success')).toBe(true);
    coverWith(byId('modal'));
    expect(readField(await act('save', { action: 'click' }), 'success')).toBe(false);
  });

  it("with waitOptions, 'programmatic' does not wait for the cover, and the default does", async () => {
    coverWith(byId('modal'));
    const waitOptions = { timeout: 0 };
    const plain = await act('save', { action: 'click', waitOptions });
    expect(readField(plain, 'failureDetails')).toMatchObject({ errorCode: 'UB-ACTION-TIMEOUT' });
    const params = { dispatchMode: 'programmatic' };
    const forced = await act('save', { action: 'click', params, waitOptions });
    expect(readField(forced, 'success')).toBe(true);
  });

  it('the wait accepts what the refusal accepts: a checkbox under its own label', async () => {
    mount('<label id="lab"><input id="tick" type="checkbox"><span id="face"></span></label>', [
      'tick',
    ]);
    coverWith(byId('face'));
    const res = await act('tick', { action: 'check', waitOptions: { timeout: 0 } });
    expect(readField(res, 'success')).toBe(true);
  });

  it("dispatchMode 'programmatic' bypasses the refusal", async () => {
    coverWith(byId('modal'));
    for (const action of ['click', 'hoverClick']) {
      const res = await act('save', { action, params: { dispatchMode: 'programmatic' } });
      expect(readField(res, 'success'), action).toBe(true);
    }
    expect(presses.filter((p) => p === 'click')).toHaveLength(2);
  });

  it('params.position decides by that point alone', async () => {
    // The left edge is covered; the centre and the right are clear.
    document.elementFromPoint = (x) => (x < 150 ? byId('modal') : byId('save'));
    const left = await act('save', { action: 'click', params: { position: { x: 5, y: 5 } } });
    expect(readField(left, 'failureDetails')).toMatchObject({ errorCode: 'UB-ELEM-BLOCKED' });
    // The centre covered, the aimed point clear.
    document.elementFromPoint = (x) => (x > 180 && x < 220 ? byId('modal') : byId('save'));
    const clear = await act('save', { action: 'click', params: { position: { x: 5, y: 5 } } });
    expect(readField(clear, 'success')).toBe(true);
  });

  it('a custom click on a covered target is refused before its handler', async () => {
    let ran = 0;
    getGlobalRegistry().registerElement('save', byId('save'), {
      type: 'button',
      customActions: { click: { id: 'click', handler: () => void ran++ } },
    });
    coverWith(byId('modal'));
    const res = await act('save', { action: 'click' });
    expect(readField(res, 'failureDetails')).toMatchObject({ errorCode: 'UB-ELEM-BLOCKED' });
    expect(ran).toBe(0);
  });

  it('a non-click action on a covered target still runs', async () => {
    coverWith(byId('modal'));
    expect(readField(await act('save', { action: 'focus' }), 'success')).toBe(true);
  });

  it('an element-kind refusal keeps precedence over the cover', async () => {
    coverWith(byId('modal'));
    const res = await act('save', { action: 'check' });
    expect(readField(res, 'failureDetails')).toMatchObject({
      context: { refusal: 'element-kind' },
    });
  });

  it('a refused hoverClick reports its hover applied and releases it', async () => {
    coverWith(byId('modal'));
    const res = await act('save', { action: 'hoverClick' });
    expect(readField(res, 'forcedHover')).toMatchObject({
      applied: expect.anything(),
      released: { released: true },
    });
    expect(getForcedPseudoState()).toBeNull();
  });

  it('a refused click keeps a held hover', async () => {
    document.elementFromPoint = () => byId('save');
    await act('save', { action: 'hover' });
    coverWith(byId('modal'));
    await act('save', { action: 'click' });
    expect(getForcedPseudoState()).not.toBeNull();
  });

  it('a hoverClick target is measured after its hover, not at rest', async () => {
    // At rest the hit is the sibling beneath; the hover makes the button hit-testable.
    document.elementFromPoint = () => (getForcedPseudoState() ? byId('save') : byId('modal'));
    expect(readField(await act('save', { action: 'hoverClick' }), 'success')).toBe(true);
  });

  it('a <details> is measured at the <summary> it is clicked through', async () => {
    mount('<details id="more"><summary id="sum">More</summary></details><div id="modal"></div>', [
      'more',
    ]);
    // The body of the <details> is clear, its summary covered.
    box(byId('more'), 100, 300, 200, 40);
    document.elementFromPoint = (_x, y) => (y < 200 ? byId('modal') : byId('more'));
    const res = await act('more', { action: 'click' });
    expect(readField(res, 'failureDetails')).toMatchObject({ errorCode: 'UB-ELEM-BLOCKED' });
  });

  it.each(['rightClick', 'middleClick'])(
    '%s on a <details> is measured where it is pressed, not at its <summary>',
    async (action) => {
      mount('<details id="more"><summary id="sum">More</summary></details><div id="modal"></div>', [
        'more',
      ]);
      box(byId('more'), 100, 300, 200, 40);
      document.elementFromPoint = (_x, y) => (y < 200 ? byId('modal') : byId('more'));
      expect(readField(await act('more', { action }), 'success')).toBe(true);
    }
  );

  it.each(['doubleClick', 'rightClick', 'middleClick', 'hoverClick'])(
    '%s on a covered field with a clear label is refused, and a click is not',
    async (action) => {
      mount('<label id="lab" for="field">Name</label><input id="field"><div id="modal"></div>', [
        'field',
      ]);
      box(byId('lab'), 100, 300, 60, 20);
      document.elementFromPoint = (_x, y) => (y < 200 ? byId('modal') : byId('lab'));
      const refused = await act('field', { action });
      expect(readField(refused, 'failureDetails')).toMatchObject({ errorCode: 'UB-ELEM-BLOCKED' });
      expect(readField(await act('field', { action: 'click' }), 'success')).toBe(true);
    }
  );

  it('select on a combobox whose trigger is covered is refused', async () => {
    mount(
      '<label id="lab" for="combo">Fruit</label><button id="combo" role="combobox" aria-haspopup="listbox" aria-expanded="false">Pick</button><div id="modal"></div>',
      ['combo']
    );
    // Its label is clear, but a label's click does not open a trigger.
    box(byId('lab'), 100, 300, 60, 20);
    document.elementFromPoint = (_x, y) => (y < 200 ? byId('modal') : byId('lab'));
    const res = await act('combo', { action: 'select', params: { value: 'a' } });
    expect(readField(res, 'failureDetails')).toMatchObject({ errorCode: 'UB-ELEM-BLOCKED' });
    expect(presses).toEqual([]);
  });
});

describe('blocked click — the click-by doors', () => {
  const server = () =>
    createHandlers(getGlobalRegistry(), new DefaultActionExecutor(getGlobalRegistry()));
  const relay = (command: 'clickByText' | 'clickBySelector', payload: Record<string, unknown>) =>
    executeCommand(command, payload, emptyBridge);

  beforeEach(() => mount('<button id="save">Save</button><div id="modal"></div>', []));

  it.each([
    ['server clickByText', () => server().clickByText({ text: 'Save' })],
    ['server clickBySelector', () => server().clickBySelector({ selector: '#save' })],
    ['relay clickByText', () => relay('clickByText', { text: 'Save' })],
    ['relay clickBySelector', () => relay('clickBySelector', { selector: '#save' })],
  ])('%s refuses a covered target, and clicks a clear one', async (_name, click) => {
    coverWith(byId('modal'));
    const refused = await click();
    expect(refused).toMatchObject({ success: false, code: 'UB-ELEM-BLOCKED' });
    expect(JSON.stringify(refused)).toContain('"occludedBy":"div#modal"');
    expect(presses).toEqual([]);

    coverWith(byId('save'));
    await click();
    expect(presses).toContain('click');
  });

  it('clickByText clicks the first match that is rendered', async () => {
    mount(
      '<button id="mobile" style="display:none">Go</button><button id="desktop">Go</button>',
      []
    );
    let clicked = '';
    document.body.addEventListener('click', (e) => (clicked = (e.target as Element).id));
    await relay('clickByText', { text: 'Go', tag: 'button' });
    expect(clicked).toBe('desktop');
  });

  it('a target disabled while its cover is waited out is refused', async () => {
    let reads = 0;
    document.elementFromPoint = () => {
      if (++reads === 9) queueMicrotask(() => byId('save').setAttribute('disabled', ''));
      return reads <= 9 ? byId('modal') : byId('save');
    };
    expect(await relay('clickBySelector', { selector: '#save' })).toMatchObject({
      success: false,
      code: 'UB-ELEM-DISABLED',
    });
  });

  it('a disabled target is refused, not reported clicked', async () => {
    (byId('save') as HTMLButtonElement).disabled = true;
    expect(await relay('clickBySelector', { selector: '#save' })).toMatchObject({
      success: false,
      code: 'UB-ELEM-DISABLED',
    });
    expect(presses).toEqual([]);
  });
});

describe('blocked click — aiExecute', () => {
  beforeEach(() => mount('<button id="save">Save</button><div id="modal"></div>', ['save']));

  it('an instruction to click a covered target is refused', async () => {
    coverWith(byId('modal'));
    const res = await executeCommand('aiExecute', { instruction: 'click Save' }, emptyBridge);
    expect(res).toMatchObject({
      success: false,
      failureDetails: { errorCode: 'UB-ELEM-BLOCKED', occludedBy: 'div#modal' },
    });
    expect(presses).toEqual([]);
  });

  it('an instruction to click an uncovered target says a user could have made it', async () => {
    document.elementFromPoint = () => byId('save');
    const res = await executeCommand('aiExecute', { instruction: 'click Save' }, emptyBridge);
    expect(res).toMatchObject({
      success: true,
      actuation: { path: 'pointer-sequence', userEquivalent: true },
    });
  });

  it('an instruction to type replaces what the field holds', async () => {
    mount('<input id="name" aria-label="Name" value="old">', ['name']);
    const res = await executeCommand(
      'aiExecute',
      { instruction: 'type "new" into Name' },
      emptyBridge
    );
    expect(res).toMatchObject({ success: true });
    expect((byId('name') as HTMLInputElement).value).toBe('new');
  });
});
