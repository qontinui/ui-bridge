/**
 * The DOM-fallback snapshot path builds `state` field by field, so it must carry
 * `ElementState.paint` explicitly or the facts vanish on that path (found in
 * review of Phase 4a, plan
 * 2026-11-02-text-over-image-contrast-cannot-see-what-the-snapshot-left-out).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { scanDOMForInteractiveElements } from './dom-fallback';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('dom-fallback carries ElementState.paint', () => {
  it('a text button reports composited opacity (own x ancestors)', () => {
    const wrap = document.createElement('div');
    wrap.style.opacity = '0.5';
    const b = document.createElement('button');
    b.id = 'pf';
    b.style.opacity = '0.4';
    b.textContent = 'Go';
    wrap.appendChild(b);
    document.body.appendChild(wrap);
    const el = scanDOMForInteractiveElements(document.body).find((e) => e.tagName === 'button');
    expect(el).toBeDefined();
    expect(el!.state.paint?.compositedOpacity).toBe(0.2);
  });
});
