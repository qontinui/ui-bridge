/**
 * An SVG node has no `click()`: the arms that click (`toggle`, `check`) give it
 * a bubbling, cancelable, composed `MouseEvent` click built with the node's own
 * window's constructor, while an HTML node keeps its native `click()`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { checkArm, toggleArm } from './element-arms';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgSwitch(checked: boolean): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('role', 'switch');
  svg.setAttribute('aria-checked', String(checked));
  document.body.appendChild(svg);
  return svg;
}

function recordClicks(el: EventTarget): MouseEvent[] {
  const seen: MouseEvent[] = [];
  document.addEventListener('click', (event) => {
    if (event.target === el && event instanceof MouseEvent) seen.push(event);
  });
  return seen;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe("the control arms click an SVG node with its own realm's MouseEvent", () => {
  it("toggle dispatches a bubbling, cancelable, composed click from the node's realm", () => {
    const svg = svgSwitch(false);
    const seen = recordClicks(svg);
    const arm = toggleArm(svg);
    expect(arm.ok).toBe(true);
    if (!arm.ok) return;
    arm.apply();
    expect(seen).toHaveLength(1);
    expect(seen[0].bubbles).toBe(true);
    expect(seen[0].cancelable).toBe(true);
    expect(seen[0].composed).toBe(true);
    expect(seen[0]).toBeInstanceOf(svg.ownerDocument.defaultView!.MouseEvent);
  });

  it('check clicks an SVG switch whose aria-checked disagrees', () => {
    const svg = svgSwitch(false);
    const seen = recordClicks(svg);
    const arm = checkArm(svg, true);
    expect(arm.ok).toBe(true);
    if (!arm.ok) return;
    arm.apply();
    expect(seen).toHaveLength(1);
    expect(svg.getAttribute('aria-checked')).toBe('false');
  });

  it('an HTML toggle button keeps its native click()', () => {
    const button = document.createElement('button');
    button.setAttribute('aria-pressed', 'false');
    document.body.appendChild(button);
    const seen = recordClicks(button);
    let nativeClicks = 0;
    const native = button.click.bind(button);
    button.click = () => {
      nativeClicks++;
      native();
    };
    const arm = toggleArm(button);
    expect(arm.ok).toBe(true);
    if (!arm.ok) return;
    arm.apply();
    expect(nativeClicks).toBe(1);
    expect(seen).toHaveLength(1);
  });
});
