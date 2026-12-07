// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  DetachedClickTargetError,
  DOWN_PRESSURE,
  dispatchHoverEnterChain,
  focusablePressTarget,
  primaryClick,
  primaryClickSync,
} from './pointer-input';

afterEach(() => {
  document.body.innerHTML = '';
});

function log(el: Element, types: string[]): string[] {
  const seen: string[] = [];
  for (const t of types) el.addEventListener(t, () => seen.push(t));
  return seen;
}

describe('the primary press focuses as a browser does', () => {
  it('focuses the nearest focusable ancestor after an un-prevented mousedown', () => {
    document.body.innerHTML = '<button id="b"><span id="s">x</span></button><input id="i">';
    const span = document.getElementById('s')!;
    primaryClickSync(span);
    expect(document.activeElement).toBe(document.getElementById('b'));
  });

  it('moves no focus when a mousedown handler prevents the default', () => {
    document.body.innerHTML = '<input id="i"><button id="b">x</button>';
    const input = document.getElementById('i') as HTMLInputElement;
    input.focus();
    const b = document.getElementById('b')!;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    primaryClickSync(b);
    expect(document.activeElement).toBe(input);
  });

  it('a cancelled pointerdown suppresses mousedown and mouseup, keeps click, moves no focus', () => {
    document.body.innerHTML = '<button id="b">x</button>';
    const b = document.getElementById('b')!;
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    const seen = log(b, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
    primaryClickSync(b);
    expect(seen).toEqual(['pointerdown', 'pointerup', 'click']);
    expect(document.activeElement).not.toBe(b);
  });

  it('skips a disabled control and a target with no focusable ancestor', () => {
    document.body.innerHTML =
      '<div id="d"><span id="s"></span></div><button id="x" disabled></button>';
    expect(focusablePressTarget(document.getElementById('s')!)).toBeNull();
    expect(focusablePressTarget(document.getElementById('x')!)).toBeNull();
  });

  it('sends pressure on down events and 0 on up', () => {
    document.body.innerHTML = '<button id="b">x</button>';
    const b = document.getElementById('b')!;
    const pressures: Record<string, number> = {};
    for (const t of ['pointerdown', 'pointerup'])
      b.addEventListener(t, (e) => (pressures[t] = (e as PointerEvent).pressure ?? DOWN_PRESSURE));
    primaryClickSync(b);
    if (typeof PointerEvent === 'function') {
      expect(pressures.pointerdown).toBe(DOWN_PRESSURE);
      expect(pressures.pointerup).toBe(0);
    }
  });
});

describe('a detached target stops the action', () => {
  it('stops a multi-click when a handler removes the target', async () => {
    document.body.innerHTML = '<button id="b">x</button>';
    const b = document.getElementById('b')!;
    let clicks = 0;
    b.addEventListener('click', () => {
      clicks++;
      b.remove();
    });
    await expect(primaryClick(b, { clickCount: 3 })).rejects.toBeInstanceOf(
      DetachedClickTargetError
    );
    expect(clicks).toBe(1);
  });
});

describe('the hover chain', () => {
  it('sends an ancestor one over, from the target', () => {
    document.body.innerHTML = '<div class="group" id="g"><button id="b">x</button></div>';
    const g = document.getElementById('g')!;
    const overs: string[] = [];
    g.addEventListener('mouseover', (e) => overs.push((e.target as Element).id));
    dispatchHoverEnterChain(document.getElementById('b')!);
    expect(overs).toEqual(['b']);
  });
});
