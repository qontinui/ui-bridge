/**
 * The row reader where nothing says how a length was set (no
 * `computedStyleMap`: an older Firefox, and jsdom). It must say so, not guess.
 * What a laid-out page reports is tested in `design-row-space.smoke.test.ts`.
 *
 * jsdom lays nothing out, so each element is given its place on the line.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectDesignBatch } from '../../specs/quality-request';

/** Read a row; every element says with `data-x` from where to where it stands. */
function readRow(row: string) {
  document.body.innerHTML = `<div style="display: flex; flex-direction: row" data-x="0 400">${row}</div>`;
  const elements = Array.from(document.body.querySelectorAll<HTMLElement>('[data-x]'));
  for (const el of elements) {
    const [x1, x2] = (el.dataset.x ?? '').split(' ').map(Number);
    el.getBoundingClientRect = () => new DOMRect(x1, 0, x2 - x1, 20);
  }
  const registered = elements
    .filter((el) => el.dataset.testid)
    .map((element) => ({ id: element.dataset.testid ?? '', element }));
  const { page } = collectDesignBatch(registered, undefined, {
    structure: true,
    customProperties: false,
  });
  return { ...page, spaces: page?.rowLines?.map((line) => line.spaces) };
}

const A = '<b data-testid="a" data-x="0 50">A</b>';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('a browser without `computedStyleMap`', () => {
  it('cannot say whether a used margin was set', () => {
    const { spaces, autoMargins, marginsNotReadable } = readRow(
      `${A}<b data-testid="b" data-x="63 100" style="margin-left: 13px">B</b>`
    );
    expect(spaces).toEqual([
      [{ kind: 'unknown', reason: 'margin not readable', width: 13, container: 0 }],
    ]);
    expect(autoMargins?.size).toBe(0);
    expect(marginsNotReadable).toBe(1);
  });

  it('cannot say whether the width of an empty box was set', () => {
    const { spaces } = readRow(
      `${A}<i data-x="50 70" style="width: 20px"></i><b data-testid="b" data-x="70 100">B</b>`
    );
    expect(spaces).toEqual([
      [{ kind: 'unknown', reason: 'width not readable', width: 20, container: 0 }],
    ]);
  });

  it('still reads what needs no answer: an empty element that grows, and margins of 0', () => {
    const { spaces, marginsNotReadable } = readRow(
      `${A}<i data-x="50 370" style="flex-grow: 1"></i><b data-testid="b" data-x="370 400" style="margin: 0">B</b>`
    );
    expect(spaces).toEqual([[{ kind: 'free', width: 320, container: 0 }]]);
    expect(marginsNotReadable).toBe(0);
  });
});

it('a nest of wrappers is read once, not again from every level', () => {
  const styleReads = (depth: number): number => {
    const spy = vi.spyOn(window, 'getComputedStyle');
    const nest = `${'<div>'.repeat(depth)}text${'</div>'.repeat(depth)}`;
    readRow(`${A}${nest}<b data-testid="b" data-x="370 400">B</b>`);
    const reads = spy.mock.calls.length;
    spy.mockRestore();
    return reads;
  };
  expect(styleReads(80) / styleReads(40)).toBeLessThan(2.5);
});
