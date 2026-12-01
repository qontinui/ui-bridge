/**
 * The sibling index must not change what it indexes: stable refs persist
 * `fingerprint.hash`, `repeatPattern.index` / `totalCount` ship beside it, and
 * identifiers carry XPath positions and `:nth-child` selectors. Every element
 * of a mixed sibling fixture is fingerprinted and identified outside a
 * {@link withSiblingIndexPass} and inside one, and both are checked against a
 * transcription of the per-element sibling scans the index replaced, so the
 * comparison cannot pass by both sides being wrong the same way.
 */

import { it, expect, beforeEach, afterEach } from 'vitest';
import { classString } from './class-name';
import { computeElementFingerprint, type ElementFingerprintData } from './element-fingerprint';
import { generateCSSSelector, generateXPath } from './element-identifier';
import { withSiblingIndexPass } from './sibling-index';

/** The repeat-pattern index and total as computed before the index existed. */
function scannedRepeatSlot(el: Element): { index: number; totalCount: number } {
  const matching = Array.from(el.parentElement!.children).filter(
    (s) => s.tagName === el.tagName && classString(s) === classString(el)
  );
  return { index: Math.max(0, matching.indexOf(el)), totalCount: matching.length };
}

/** `generateXPath` / `generateCSSSelector`'s position steps, as scans. */
function scannedPositions(el: Element): { xpathIndex?: number; nthChild?: number } {
  const siblings = Array.from(el.parentElement!.children);
  const sameTag = siblings.filter((s) => s.nodeName === el.nodeName);
  if (sameTag.length <= 1) return {};
  return { xpathIndex: sameTag.indexOf(el) + 1, nthChild: siblings.indexOf(el) + 1 };
}

beforeEach(() => {
  document.body.innerHTML = `
    <div id="mixed">
      <span class="a">1</span>
      <span class="a b">2</span>
      <span class="a">3</span>
      <em class="a">4</em>
      <span class="a">5</span>
      <span>6</span>
      <span class="b a">7</span>
      <span class="a">8</span>
      <span class="a b">9</span>
      <span class="a b">10</span>
      <span></span>
      <span class=" a">12</span>
      <svg class="a"><circle class="a"></circle><circle class="a"></circle><circle class="a"></circle></svg>
      <svg class="a"></svg>
      <svg class="a"></svg>
    </div>
    <div id="pair"><p class="x">a</p><p class="x">b</p></div>
    <ul id="list"><li class="row">a</li><li class="row odd">b</li><li class="row">c</li></ul>
    <table><tbody id="body">
      <tr><td>1</td><td class="n">2</td><td>3</td><td>4</td></tr>
      <tr><td>5</td></tr>
    </tbody></table>
    <div role="row" id="grid"><div>a</div><div class="cell">b</div></div>
  `;
});

afterEach(() => {
  document.body.innerHTML = '';
});

function everyElement(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('*'));
}

it('a pass leaves every fingerprint and identifier byte-identical', () => {
  const elements = everyElement();
  const read = (el: HTMLElement) => ({
    fingerprint: computeElementFingerprint(el),
    xpath: generateXPath(el),
    selector: generateCSSSelector(el),
  });
  const outside = elements.map(read);
  // Read in reverse order inside the pass, so a parent is indexed from a later
  // sibling first and read back for earlier ones.
  const inside = withSiblingIndexPass(() => [...elements].reverse().map(read)).reverse();

  expect(JSON.stringify(inside)).toBe(JSON.stringify(outside));

  elements.forEach((el, i) => {
    const { fingerprint, xpath, selector } = inside[i];
    if (fingerprint.repeatPattern) {
      expect(fingerprint.repeatPattern).toMatchObject(scannedRepeatSlot(el));
    }
    expect(document.querySelector(selector)).toBe(el);
    // An element with an id is identified by it, with no position step.
    if (el.id) return;
    const { xpathIndex, nthChild } = scannedPositions(el);
    const tag = el.nodeName.toLowerCase();
    expect(xpath.endsWith(xpathIndex ? `/${tag}[${xpathIndex}]` : `/${tag}`)).toBe(true);
    expect(selector.endsWith(nthChild ? `${tag}:nth-child(${nthChild})` : tag)).toBe(true);
  });
});

it('pins the repeat patterns the comparison covers', () => {
  const fp = (selector: string): ElementFingerprintData =>
    withSiblingIndexPass(() =>
      computeElementFingerprint(document.querySelector<HTMLElement>(selector)!)
    );

  // Fallback list: four `span.a` among mixed siblings; `class=" a"` and
  // `class="b a"` are different class strings and do not join the group.
  expect(fp('#mixed > span:nth-child(5)').repeatPattern).toMatchObject({
    type: 'list',
    index: 2,
    totalCount: 4,
  });
  expect(fp('#mixed > span:nth-child(10)').repeatPattern).toMatchObject({
    index: 2,
    totalCount: 3,
  });
  // Same tag+class but fewer than three of them, under a non-list parent.
  expect(fp('#mixed > em').repeatPattern).toBeUndefined();
  expect(fp('#pair > p').repeatPattern).toBeUndefined();
  // SVG class strings (SVGAnimatedString) group like HTML ones.
  expect(fp('#mixed > svg:last-child').repeatPattern).toMatchObject({
    index: 2,
    totalCount: 3,
  });
  // Semantic containers report a pattern even for a group of one.
  expect(fp('#list > li.odd').repeatPattern).toMatchObject({
    type: 'list',
    index: 0,
    totalCount: 1,
  });
  expect(fp('#body > tr:last-child').repeatPattern).toMatchObject({
    type: 'table',
    index: 1,
    totalCount: 2,
  });
  expect(fp('#grid > div.cell').repeatPattern).toMatchObject({
    type: 'grid',
    index: 0,
    totalCount: 1,
  });
  expect(fp('#body td:nth-child(4)').repeatPattern).toMatchObject({
    type: 'list',
    index: 2,
    totalCount: 3,
  });
});

it('a nested pass shares the outer memo and does not reset it on exit', () => {
  const el = document.querySelector<HTMLElement>('#mixed > span:nth-child(5)')!;
  withSiblingIndexPass(() => {
    const inner = withSiblingIndexPass(() => computeElementFingerprint(el));
    expect(inner.repeatPattern).toMatchObject({ index: 2, totalCount: 4 });
    // After the inner pass returns, the outer pass still reads the memo: a
    // DOM change that would drop the element out of its group is not seen.
    el.className = 'z';
    expect(computeElementFingerprint(el).repeatPattern).toMatchObject({
      index: 2,
      totalCount: 4,
    });
  });
  // Once the outer pass closes, the change is seen.
  expect(computeElementFingerprint(el).repeatPattern).toBeUndefined();
});

it('a pass that throws leaves later reads fresh', () => {
  const el = document.querySelector<HTMLElement>('#mixed > span:nth-child(5)')!;
  expect(() =>
    withSiblingIndexPass(() => {
      expect(computeElementFingerprint(el).repeatPattern).toMatchObject({ totalCount: 4 });
      throw new Error('boom');
    })
  ).toThrow('boom');
  el.className = 'z';
  expect(computeElementFingerprint(el).repeatPattern).toBeUndefined();
});
