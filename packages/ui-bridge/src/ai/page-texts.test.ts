/** The page's texts and what their place says (`page-texts.ts`), in a DOM with stubbed boxes. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageText } from '../server/page-words';
import { readPageTexts, readPageWords } from './page-texts';

/** jsdom lays nothing out. A box is what `data-box="left,top,width,height"` says. */
beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const box = this.getAttribute('data-box') ?? '100,0,800,40';
    const [x, y, width, height] = box.split(',').map(Number);
    return new DOMRect(x, y, width, height);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

/** jsdom calls an unstyled inline tag a block. */
const INLINE = '<style>a, b, span { display: inline }</style>';

function read(html: string): PageText[] {
  document.body.innerHTML = INLINE + html;
  return readPageTexts(document.body);
}
const textsOf = (html: string) => read(html).map((t) => t.text);
const signOf = (html: string, text = 'X') => read(html).find((t) => t.text === text)?.sign;

describe('what is one text', () => {
  it('inline tags and links belong to their sentence, boxes do not', () => {
    expect(
      textsOf('<p>We <b>couldn&#39;t</b> load <a href="#">the list</a>.</p><p>Second</p>')
    ).toEqual(["We couldn't load the list.", 'Second']);
  });
  it('the display decides, not the tag', () => {
    expect(textsOf('<div><span style="display:block">A</span><span>B</span></div>')).toEqual([
      'A',
      'B',
    ]);
  });
  it('links without a sentence speak for themselves', () => {
    const found = read('<div><a href="#1">One</a> | <a href="#2">Two</a></div>');
    expect(found.map((t) => [t.text, t.control])).toEqual([
      ['One', true],
      ['Two', true],
    ]);
  });
  it('a line break separates words, and a sign without letters is no text', () => {
    expect(textsOf('<p>One<br>two</p><p>—</p>')).toEqual(['One two']);
  });
});

describe('what is not shown', () => {
  it.each([
    '<p style="display:none">X</p>',
    '<p style="visibility:hidden">X</p>',
    '<div style="opacity:0"><p>X</p></div>',
    '<p style="overflow:hidden" data-box="0,0,1,1">X</p>',
    '<p style="position:absolute;clip:rect(0px, 0px, 0px, 0px)">X</p>',
    '<p data-box="-9999,0,200,20">X</p>',
    '<details><summary></summary><p>X</p></details>',
    '<script>X</script><template><p>X</p></template>',
    '<div data-ui-bridge-inspector><p>X</p></div>',
  ])('%s', (html) => {
    expect(textsOf(html)).toEqual([]);
  });
  it('a visible child of a hidden element is shown', () => {
    expect(
      textsOf('<div style="visibility:hidden">A<p style="visibility:visible">X</p></div>')
    ).toEqual(['X']);
  });
});

describe('the sign', () => {
  it.each<[PageText['sign'], string]>([
    ['alert', '<div role="alert"><p>X</p></div>'],
    ['alert', '<div role="alert"><ul><li>X</li></ul></div>'],
    ['alert', '<table><tr><td><span role="alert">X</span></td><td>B</td></tr></table>'],
    ['status', '<div role="status">X</div>'],
    ['status', '<output>X</output>'],
    ['status', '<section aria-live="polite"><ol><li>X</li></ol></section>'],
    ['status', '<ul><li role="status">X</li></ul>'],
    ['data', '<ul><li><span role="status">X</span></li></ul>'],
    ['data', '<table><tr><td>A</td><td aria-live="polite">X</td></tr></table>'],
    ['data', '<div role="log" aria-live="polite">X</div>'],
    ['data', '<pre>X</pre>'],
    ['data', '<div>A <li style="display:inline">X</li></div>'],
    ['data', '<article><p>X</p></article>'],
    ['data', '<button><div>X</div><div>B</div></button>'],
    [null, '<div aria-live="off">X</div>'],
    [null, '<div role="alertdialog">X</div>'],
    [null, '<ul><li role="none">X</li></ul>'],
    [null, '<p>X</p>'],
  ])('%s: %s', (sign, html) => {
    expect(signOf(html)).toBe(sign);
  });

  it('a live region with more than three texts holds content', () => {
    const region = (n: number) =>
      `<div aria-live="polite">${'<p>X</p>'.repeat(n)}<button>Close</button></div>`;
    expect(signOf(region(3))).toBe('status');
    expect(signOf(region(4))).toBe(null);
    expect(signOf(`<div aria-live="polite">${'<li>X</li>'.repeat(4)}</div>`)).toBe('data');
  });

  it('a status inside a larger live region is still a message', () => {
    const inner = '<div role="status">X</div>';
    const html = `<div aria-live="polite">${'<p>A</p>'.repeat(4)}${inner}</div>`;
    expect(signOf(html)).toBe('status');
    expect(signOf(html, 'A')).toBe(null);
    const [a, x] = read(`<div aria-live="polite"><p>A</p>${inner}</div>`);
    expect(a.region).toBe(x.region);
  });

  it('an item of a live region is a message in a small one and data in a large one', () => {
    const list = (n: number) =>
      `<div aria-live="polite" role="list">${'<div role="listitem">X</div>'.repeat(n)}</div>`;
    expect(signOf(list(1))).toBe('status');
    expect(signOf(list(4))).toBe('data');
  });

  it('two alerts are two regions, the texts of one share theirs', () => {
    const found = read('<div role="alert"><p>A</p><p>B</p></div><div role="alert">C</div>');
    const [a, b, c] = found.map((t) => t.region);
    expect(a).toBeDefined();
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it('the only body row of a table with a single cell speaks for the page', () => {
    const table = (body: string) =>
      `<table><thead><tr><th>Name</th></tr></thead><tbody>${body}</tbody></table>`;
    const row = '<tr><td colspan="5">X</td></tr>';
    expect(signOf(table(row))).toBe(null);
    expect(signOf(table(row + row))).toBe('data');
    const footed = read(
      table(row).replace('</table>', '<tfoot><tr><td>Sum</td></tr></tfoot></table>')
    );
    expect(footed.slice(1)).toMatchObject([
      { text: 'X', sign: null, aside: false },
      { text: 'Sum', aside: true },
    ]);
    expect(signOf(table('<tr><td>X</td><td>B</td></tr>'))).toBe('data');
    expect(read(table(row))[0]).toMatchObject({ text: 'Name', heading: true });
  });
});

describe('beside the main part', () => {
  const aside = (html: string) =>
    read(html)
      .filter((t) => t.aside)
      .map((t) => t.text);

  it('is everything outside <main>, when the page has one with text', () => {
    expect(aside('<div>Brand</div><main><p>X</p><nav>Tabs</nav></main>')).toEqual([
      'Brand',
      'Tabs',
    ]);
    expect(aside('<div>Brand</div><main></main>')).toEqual([]);
  });
  it('is a landmark, or a high column at the left edge', () => {
    const page = (box: string) =>
      `<div data-box="${box}">Side</div><footer>Foot</footer><p data-box="240,0,800,40">X</p>`;
    expect(aside(page('0,0,240,700'))).toEqual(['Side', 'Foot']);
    expect(aside(page('0,0,240,100'))).toEqual(['Foot']);
    expect(aside(page('0,0,900,700'))).toEqual(['Foot']);
    expect(aside(page('300,0,240,700'))).toEqual(['Foot']);
  });
  it('a column with nothing on its right is the page', () => {
    expect(aside('<div data-box="0,0,240,700">X</div>')).toEqual([]);
    expect(
      aside('<h1 data-box="0,0,1000,40">Orders</h1><div data-box="0,40,240,700">X</div>')
    ).toEqual([]);
  });
});

describe('something without a readable text', () => {
  it('fields, pictures and closed components are listed, and what a field holds is not read', () => {
    const found = read(
      '<input value="secret"><input type="hidden"><textarea>secret</textarea>' +
        '<select><option>secret</option></select><canvas></canvas><x-closed></x-closed>'
    );
    expect(found.map((t) => t.text)).toEqual([null, null, null, null, null]);
  });
  it('without a size they show nothing', () => {
    const size = 'data-box="0,0,0,0"';
    expect(read(`<router-outlet ${size}></router-outlet><iframe ${size}></iframe>`)).toEqual([]);
  });
  it('what a player or a bar holds for old browsers is not read', () => {
    expect(textsOf('<audio>Cannot play</audio><progress>Loading</progress>')).toEqual([null]);
  });
});

describe('shadow roots and redaction', () => {
  function shadow(before: string, inside: string, after: string): PageText[] {
    document.body.innerHTML = `${before}<x-box><p>Light</p></x-box>${after}`;
    const host = document.body.querySelector('x-box') as HTMLElement;
    host.attachShadow({ mode: 'open' }).innerHTML = inside;
    return readPageTexts(document.body);
  }
  it('reads an open shadow root, with the sign of what is around it', () => {
    const found = shadow('<div role="alert">', '<p>In</p><slot></slot>', '</div>');
    expect(found.map((t) => [t.text, t.sign])).toEqual([
      ['In', 'alert'],
      ['Light', 'alert'],
    ]);
  });
  it('reads nothing below a boundary, also in a shadow root or a slot', () => {
    document.body.innerHTML = '<div data-bridge-redact="true"><x-box><p>s1</p></x-box></div>';
    const host = document.body.querySelector('x-box') as HTMLElement;
    host.attachShadow({ mode: 'open' }).innerHTML = '<p>s2</p><slot></slot>';
    expect(readPageTexts(document.body).map((t) => t.text)).toEqual([null, null]);

    const slotted = shadow('', '<div data-bridge-redact="true"><slot></slot></div>', '');
    expect(slotted.map((t) => t.text)).toEqual([null]);
  });
  it('leaves a redacted word out of its sentence', () => {
    expect(textsOf('<p>Failed for <b data-bridge-redact="true">secret</b> today</p>')).toEqual([
      null,
      'Failed for today',
    ]);
  });
});

describe('readPageWords', () => {
  it('answers for the page, and adds what is drawn on a canvas as content', () => {
    document.body.innerHTML = '<p>Order 1</p>';
    const entity = (visible: boolean) => ({
      geometry: () => null,
      getState: () => ({ visible, textContent: 'Valve could not open' }),
    });
    const words = readPageWords([entity(true), entity(false), { getState: () => ({}) }]);
    expect(words?.own).toEqual([]);
    expect(words?.seen.error).toEqual({ count: 1, texts: ['Valve could not open'] });
  });
});
