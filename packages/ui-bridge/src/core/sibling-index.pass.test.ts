/**
 * The sibling index must not change what it indexes: stable refs persist
 * `fingerprint.hash`, `repeatPattern.index` / `totalCount` ship beside it, and
 * identifiers carry XPath positions and `:nth-child` selectors. Every element
 * of a mixed sibling fixture is fingerprinted and identified outside a
 * {@link withSiblingIndexPass} and inside one, and both are checked against a
 * transcription of the per-element sibling scans the index replaced, so the
 * comparison cannot pass by both sides being wrong the same way.
 *
 * One deliberate divergence from the base: the base decided whether a repeat
 * pattern exists by a `${tagName}|${class}` string, so a parser-created tag
 * containing `|` (`<div|a class="b">`) collided with a sibling whose class held
 * the rest (`<div class="A|b">`) and the two counted as one group. The index
 * groups by tag and class as two fields, so they no longer merge. The oracle
 * below transcribes the two-field rule, and `#collide` pins the new answer.
 * The fingerprint hash never included the repeat pattern, so stable refs are
 * unaffected.
 */

import { it, expect, beforeEach, afterEach } from 'vitest';
import { classString } from './class-name';
import { computeElementFingerprint, type ElementFingerprintData } from './element-fingerprint';
import { generateCSSSelector, generateXPath } from './element-identifier';
import { UIBridgeRegistry } from './registry';
import { withSiblingIndexPass } from './sibling-index';

/** The repeat-pattern index and total as computed before the index existed. */
function scannedRepeatSlot(el: Element): { index: number; totalCount: number } {
  const matching = Array.from(el.parentElement!.children).filter(
    (s) => s.tagName === el.tagName && classString(s) === classString(el)
  );
  return { index: Math.max(0, matching.indexOf(el)), totalCount: matching.length };
}

/**
 * Whether `computeRepeatPattern` reports a pattern for `el` at all: the base's
 * rule with tag and class compared as two fields (see the header for the one
 * input where that differs from the base's joined-string signature).
 */
function scannedHasPattern(el: Element): boolean {
  const parent = el.parentElement!;
  const role = parent.getAttribute('role');
  const semantic =
    role === 'list' ||
    role === 'grid' ||
    role === 'row' ||
    ['UL', 'OL', 'TABLE', 'TBODY', 'THEAD'].includes(parent.tagName);
  return semantic || scannedRepeatSlot(el).totalCount >= 3;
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
    <div id="collide"><div|a class="b">x</div|a><div class="A|b">y</div><div class="A|b">z</div></div>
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
    expect(fingerprint.repeatPattern !== undefined).toBe(scannedHasPattern(el));
    if (fingerprint.repeatPattern) {
      expect(fingerprint.repeatPattern).toMatchObject(scannedRepeatSlot(el));
    }
    // A parser-created tag such as `div|a` is not a CSS type selector.
    if (/^[a-z][a-z0-9-]*$/i.test(el.nodeName)) {
      expect(document.querySelector(selector)).toBe(el);
    }
    // An element with an id is identified by it, with no position step.
    if (el.id) return;
    const { xpathIndex, nthChild } = scannedPositions(el);
    const tag = el.nodeName.toLowerCase();
    const step = el instanceof SVGElement ? `*[local-name(.)="${el.localName}"]` : tag;
    expect(xpath.endsWith(xpathIndex ? `/${step}[${xpathIndex}]` : `/${step}`)).toBe(true);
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
  // A tag containing `|` must not join a group whose class string starts
  // with the rest of its name: `DIV|A` + `b` is not `DIV` + `A|b`.
  expect(fp('#collide > :nth-child(1)').tagName).toBe('div|a');
  expect(fp('#collide > :nth-child(1)').repeatPattern).toBeUndefined();
  expect(fp('#collide > :nth-child(3)').repeatPattern).toBeUndefined();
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

it('createSnapshotAsync indexes siblings afresh for every batch', async () => {
  document.body.innerHTML = '<div id="root"><span>a</span><span>b</span><span>c</span></div>';
  const root = document.getElementById('root')!;
  const [a, b, c] = Array.from(root.children) as HTMLElement[];
  const registry = new UIBridgeRegistry();
  registry.registerElement('a', a, { label: 'a' });
  registry.registerElement('b', b, { label: 'b' });
  registry.registerElement('c', c, { label: 'c' });

  // The first batch (`a`) runs synchronously, up to the first yield; reorder
  // the siblings before the later batches run.
  const pending = registry.createSnapshotAsync(1);
  root.appendChild(a); // now b, c, a
  const snapshot = await pending;

  const identifier = (id: string) => snapshot.elements.find((e) => e.id === id)!.identifier;
  expect(identifier('a')).toMatchObject({
    xpath: '//div[@id="root"]/span[1]',
    selector: '#root > span:nth-child(1)',
  });
  expect(identifier('b')).toMatchObject({
    xpath: '//div[@id="root"]/span[1]',
    selector: '#root > span:nth-child(1)',
  });
  expect(identifier('c')).toMatchObject({
    xpath: '//div[@id="root"]/span[2]',
    selector: '#root > span:nth-child(2)',
  });
});
