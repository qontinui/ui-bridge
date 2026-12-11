/**
 * `core/page-canvas.ts` — the one canvas resolver `contrast_meets_wcag` and the
 * quality metrics' backdrop reader share. Styles are supplied through the
 * `readStyle` hook (jsdom computes no `color-scheme` cascade a test can rely
 * on), so every case states the root and body styles it reads.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { pageCanvas, type CanvasStyle } from '../page-canvas';

type Styles = Partial<CanvasStyle>;

function reader(root: Styles, body: Styles) {
  const fill = (s: Styles): CanvasStyle => ({
    backgroundColor: 'rgba(0, 0, 0, 0)',
    backgroundImage: 'none',
    colorScheme: 'normal',
    ...s,
  });
  return (el: Element): CanvasStyle =>
    el === document.documentElement ? fill(root) : el === document.body ? fill(body) : fill({});
}

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  document.head.querySelectorAll('meta[name="color-scheme"]').forEach((m) => m.remove());
});

describe('pageCanvas', () => {
  it('the root background wins over the body background', () => {
    const c = pageCanvas(
      document,
      reader({ backgroundColor: 'rgb(10, 20, 30)' }, { backgroundColor: 'rgb(200, 200, 200)' })
    );
    expect(c).toEqual({
      kind: 'color',
      rgba: { r: 10, g: 20, b: 30, a: 1 },
      from: 'root',
      scheme: 'light',
    });
  });

  it('a transparent root hands over to a dark body', () => {
    const c = pageCanvas(document, reader({}, { backgroundColor: 'rgb(17, 24, 39)' }));
    expect(c).toEqual({
      kind: 'color',
      rgba: { r: 17, g: 24, b: 39, a: 1 },
      from: 'body',
      scheme: 'light',
    });
  });

  it('a translucent body is composited once over the Canvas colour', () => {
    const c = pageCanvas(document, reader({}, { backgroundColor: 'rgba(0, 0, 0, 0.5)' }));
    expect(c).toEqual({
      kind: 'color',
      rgba: { r: 127.5, g: 127.5, b: 127.5, a: 1 },
      from: 'body',
      scheme: 'light',
    });
  });

  it('a root background image is unreadable, whatever its colour', () => {
    const c = pageCanvas(
      document,
      reader({ backgroundColor: 'rgb(0, 0, 0)', backgroundImage: 'linear-gradient(red, blue)' }, {})
    );
    expect(c).toEqual({ kind: 'unreadable', reason: 'image', from: 'root' });
  });

  it('an unparseable body colour is unreadable', () => {
    const c = pageCanvas(document, reader({}, { backgroundColor: 'color(display-p3 0 0 0)' }));
    expect(c).toEqual({ kind: 'unreadable', reason: 'unparseable', from: 'body' });
  });

  it('color-scheme: dark with nothing painted is the dark Canvas colour', () => {
    const c = pageCanvas(document, reader({ colorScheme: 'dark' }, {}));
    expect(c).toEqual({
      kind: 'color',
      rgba: { r: 18, g: 18, b: 18, a: 1 },
      from: 'canvasDefault',
      scheme: 'dark',
    });
  });

  it('color-scheme: light dark follows prefers-color-scheme', () => {
    const media =
      (matches: boolean): typeof window.matchMedia =>
      (query) => ({
        matches,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      });
    window.matchMedia = media(true);
    expect(pageCanvas(document, reader({ colorScheme: 'light dark' }, {}))).toMatchObject({
      rgba: { r: 18, g: 18, b: 18, a: 1 },
      scheme: 'dark',
    });
    window.matchMedia = media(false);
    expect(pageCanvas(document, reader({ colorScheme: 'light dark' }, {}))).toMatchObject({
      rgba: { r: 255, g: 255, b: 255, a: 1 },
      scheme: 'light',
    });
  });

  it('with no color-scheme on the root, the meta tag decides', () => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'color-scheme');
    meta.setAttribute('content', 'dark');
    document.head.appendChild(meta);
    expect(pageCanvas(document, reader({ colorScheme: 'normal' }, {}))).toEqual({
      kind: 'color',
      rgba: { r: 18, g: 18, b: 18, a: 1 },
      from: 'canvasDefault',
      scheme: 'dark',
    });
  });

  it('an empty computed background colour is transparent, as the backdrop walk reads it', () => {
    const c = pageCanvas(document, reader({ backgroundColor: '' }, { backgroundColor: '' }));
    expect(c).toEqual({
      kind: 'color',
      rgba: { r: 255, g: 255, b: 255, a: 1 },
      from: 'canvasDefault',
      scheme: 'light',
    });
  });
});
