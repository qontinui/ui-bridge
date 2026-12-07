/**
 * The idle readers refuse `visibility: collapse` as they refuse `hidden`
 * (follow-up to #628, which moved discovery onto `isHiddenVisibility`): a
 * collapsed loading indicator paints nothing, so it must not hold idle busy.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { LoadingIndicatorDetector } from '../loading-indicators';
import { CompositeIdleDetector } from '../composite-idle';

function box(visibility: string): HTMLElement {
  const el = document.createElement('div');
  el.style.visibility = visibility;
  el.getBoundingClientRect = () => ({ width: 10, height: 10 }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('idle readers · visibility', () => {
  for (const [name, make] of [
    ['LoadingIndicatorDetector', () => new LoadingIndicatorDetector()],
    ['CompositeIdleDetector', () => new CompositeIdleDetector()],
  ] as const) {
    it(`${name}.isElementVisible refuses hidden and collapse, admits visible`, () => {
      const d = make() as unknown as { isElementVisible(e: HTMLElement): boolean };
      expect(d.isElementVisible(box('visible'))).toBe(true);
      expect(d.isElementVisible(box('hidden'))).toBe(false);
      expect(d.isElementVisible(box('collapse'))).toBe(false);
    });
  }
});
