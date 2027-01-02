/**
 * `/design/evaluate`'s structure read (`ai/design-structure.ts`): the nearest
 * REGISTERED ancestor, the functional group (registered or not), redaction,
 * control types, unregistered text blocks, and that no other design route
 * returns the new fields.
 *
 * jsdom lays nothing out, so each element is given a box
 * (`getBoundingClientRect`) — the one input a browser would compute.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEXT_BLOCK_CAP, TEXT_BLOCK_SCREENS, collectStructure } from '../design-structure';
import { backdropResolver } from '../design-backdrop';
import { measureElementContrast } from '../../specs/quality/contrast';
import { collectGroups } from '../../specs/quality/functional-groups';
import { isRendered } from '../../specs/quality/geometry';
import { selectPrimaryContent } from '../../specs/quality/primary-content';
import { el } from '../../specs/__tests__/quality/fixtures';
import {
  collectDesignBatch,
  collectDesignData,
  evaluateRegisteredQuality,
} from '../../specs/quality-request';

function box(el: Element, x: number, y: number, width: number, height: number): void {
  (el as HTMLElement).getBoundingClientRect = () => new DOMRect(x, y, width, height);
}

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement('div');
  root.innerHTML = `
    <main id="main">
      <span class="page-context">Ihre Aufträge mit Lieferungen und Summen.</span>
      <section aria-label="Liste">
        <div class="wrapper">
          <p id="intro">Ihre Aufträge und die Lieferungen je Auftrag.</p>
        </div>
        <form id="create">
          <div class="row"><input id="name" type="text"></div>
          <button id="go" type="submit">Anlegen</button>
        </form>
        <table id="tbl"><tr><th id="col">Auftragsname</th></tr></table>
        <p id="secret" data-bridge-redact="true">Kontonummer und Lieferadresse</p>
      </section>
    </main>`;
  document.body.appendChild(root);
  let y = 0;
  for (const node of Array.from(root.querySelectorAll('*'))) {
    box(node, 0, y, 600, 30);
    y += 32;
  }
});

afterEach(() => {
  root.remove();
});

const byId = (id: string) => document.getElementById(id) as HTMLElement;

describe('collectStructure', () => {
  it('gives the nearest registered ancestor across an unregistered wrapper', () => {
    const live = [
      { id: 'reg.main', element: byId('main') },
      { id: 'reg.intro', element: byId('intro') },
    ];
    const { structure } = collectStructure(live);
    expect(structure.get('reg.intro')?.parentId).toBe('reg.main');
    expect(structure.get('reg.main')?.parentId).toBeUndefined();
  });

  it('finds an unregistered form and table as the functional group', () => {
    const live = [
      { id: 'reg.name', element: byId('name') },
      { id: 'reg.go', element: byId('go') },
      { id: 'reg.col', element: byId('col') },
    ];
    const { structure } = collectStructure(live);
    expect(structure.get('reg.name')?.group).toMatchObject({
      key: 'form#1',
      kind: 'form',
      label: 'Liste',
    });
    expect(structure.get('reg.go')?.group?.key).toBe('form#1');
    expect(structure.get('reg.col')?.group).toMatchObject({ key: 'table#1', kind: 'table' });
  });

  it('a <nav> whose explicit role overrides navigation is no group: the search goes on above it', () => {
    const page = document.createElement('div');
    page.innerHTML = `
      <form id="ng-form"><nav role="none"><input id="ng-in" type="text"></nav></form>
      <nav id="ng-nav" role="main"><a id="ng-link" href="#">Start</a></nav>
      <div role="navigation"><a id="ng-role-link" href="#">Start</a></div>
      <nav><a id="ng-plain-link" href="#">Start</a></nav>`;
    document.body.appendChild(page);
    try {
      const { structure } = collectStructure([
        { id: 'reg.in', element: byId('ng-in') },
        { id: 'reg.link', element: byId('ng-link') },
        { id: 'reg.role', element: byId('ng-role-link') },
        { id: 'reg.plain', element: byId('ng-plain-link') },
      ]);
      // The enclosing form is the group, not the role-less nav inside it.
      expect(structure.get('reg.in')?.group?.kind).toBe('form');
      // A nav with role="main" is the main region, not a nav group.
      expect(structure.get('reg.link')?.group?.kind).toBe('region');
      expect(structure.get('reg.role')?.group?.kind).toBe('nav');
      expect(structure.get('reg.plain')?.group?.kind).toBe('nav');
    } finally {
      page.remove();
    }
  });

  // Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
  it('a role="Toolbar" ancestor groups an element as toolbar', () => {
    const page = document.createElement('div');
    page.innerHTML = `
      <div role="Toolbar"><button id="tb-mixed">Bold</button></div>
      <div role="x-custom toolbar"><button id="tb-list">Italic</button></div>
      <div role="Navigation"><a id="tb-nav" href="#">Start</a></div>
      <div role="Region" aria-label="Werkzeuge"><span id="tb-region">Hinweis</span></div>
      <div role="button toolbar"><span id="tb-not">Kein Werkzeug</span></div>`;
    document.body.appendChild(page);
    try {
      const { structure } = collectStructure([
        { id: 'reg.mixed', element: byId('tb-mixed') },
        { id: 'reg.list', element: byId('tb-list') },
        { id: 'reg.nav', element: byId('tb-nav') },
        { id: 'reg.region', element: byId('tb-region') },
        { id: 'reg.not', element: byId('tb-not') },
      ]);
      expect(structure.get('reg.mixed')?.group?.kind).toBe('toolbar');
      expect(structure.get('reg.list')?.group?.kind).toBe('toolbar');
      expect(structure.get('reg.nav')?.group?.kind).toBe('nav');
      expect(structure.get('reg.region')?.group).toMatchObject({
        kind: 'region',
        label: 'Werkzeuge',
      });
      // The first recognised token decides: a button is no toolbar.
      expect(structure.get('reg.not')?.group).toBeUndefined();
    } finally {
      page.remove();
    }
  });

  it('keys a registered group by its registered id', () => {
    const live = [
      { id: 'reg.form', element: byId('create') },
      { id: 'reg.name', element: byId('name') },
    ];
    expect(collectStructure(live).structure.get('reg.name')?.group?.key).toBe('reg.form');
  });

  it('reads the control type of a submit button and text only for text-bearing elements', () => {
    const live = [
      { id: 'reg.go', element: byId('go') },
      { id: 'reg.intro', element: byId('intro') },
      { id: 'reg.name', element: byId('name') },
    ];
    const { structure } = collectStructure(live);
    expect(structure.get('reg.go')?.controlType).toBe('submit');
    expect(structure.get('reg.go')?.text).toBe('Anlegen');
    expect(structure.get('reg.intro')?.text).toBe('Ihre Aufträge und die Lieferungen je Auftrag.');
    expect(structure.get('reg.name')?.text).toBeUndefined();
  });

  it('reads a redaction boundary as the sentinel, never its text', () => {
    const { structure } = collectStructure([{ id: 'reg.secret', element: byId('secret') }]);
    expect(structure.get('reg.secret')?.text).toBe('[REDACTED]');
  });

  it('collects an unregistered text block under a synthetic id', () => {
    const { textBlocks } = collectStructure([{ id: 'reg.intro', element: byId('intro') }]);
    const block = textBlocks.find((b) => b.tagName === 'span');
    expect(block).toMatchObject({
      id: 'dom:span.page-context#1',
      text: 'Ihre Aufträge mit Lieferungen und Summen.',
    });
    // The registered paragraph is not a block of its own, and neither is the redacted one's text.
    expect(textBlocks.some((b) => b.text.includes('Ihre Aufträge und die Lieferungen'))).toBe(
      false
    );
    expect(textBlocks.some((b) => b.text.includes('Kontonummer'))).toBe(false);
  });

  it('reads a nested unregistered text block once, as part of its outer block', () => {
    const outer = document.createElement('div');
    outer.innerHTML = 'Lieferungen der letzten Woche <span>und die Summen je Auftrag</span>';
    byId('main').appendChild(outer);
    box(outer, 0, 400, 600, 30);
    box(outer.querySelector('span')!, 0, 400, 300, 30);
    const { textBlocks } = collectStructure([{ id: 'reg.main', element: byId('main') }]);
    const hits = textBlocks.filter((b) => b.text.includes('Summen je Auftrag'));
    expect(hits).toHaveLength(1);
    expect(hits[0].tagName).toBe('div');
  });

  it('does not collect phrasing inside a registered phrasing element as a text block', () => {
    const pill = document.createElement('span');
    pill.innerHTML = '<span>Lieferung ausstehend bis Freitag</span>';
    byId('main').appendChild(pill);
    box(pill, 0, 400, 300, 20);
    box(pill.querySelector('span')!, 0, 400, 280, 20);
    const { textBlocks } = collectStructure([
      { id: 'reg.main', element: byId('main') },
      { id: 'reg.pill', element: pill },
    ]);
    expect(textBlocks.filter((b) => b.text.includes('Lieferung ausstehend'))).toHaveLength(0);
  });

  it('does not collect the text of an ins/del inside a registered phrasing element', () => {
    // HTML makes ins and del transparent: inside phrasing content they are
    // phrasing, so they continue the registered span's run.
    const pill = document.createElement('span');
    pill.innerHTML =
      '<del>Lieferung storniert am Freitag</del> <ins><span>Neue Lieferung am Montag</span></ins>';
    byId('main').appendChild(pill);
    box(pill, 0, 400, 300, 20);
    for (const n of Array.from(pill.querySelectorAll('*'))) box(n, 0, 400, 280, 20);
    const { textBlocks } = collectStructure([
      { id: 'reg.main', element: byId('main') },
      { id: 'reg.pill', element: pill },
    ]);
    expect(textBlocks.filter((b) => b.text.includes('storniert am Freitag'))).toHaveLength(0);
    expect(textBlocks.filter((b) => b.text.includes('Neue Lieferung am Montag'))).toHaveLength(0);
  });

  it('a registered del in flow content anchors no phrasing run: the span inside it is collected', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = '<del><span>Lieferung storniert am Freitag</span></del>';
    byId('main').appendChild(wrap);
    const del = wrap.querySelector('del')!;
    box(wrap, 0, 400, 600, 40);
    box(del, 0, 400, 600, 30);
    box(del.querySelector('span')!, 0, 400, 300, 30);
    const { textBlocks } = collectStructure([
      { id: 'reg.main', element: byId('main') },
      { id: 'reg.del', element: del },
    ]);
    const hits = textBlocks.filter((b) => b.text.includes('storniert am Freitag'));
    expect(hits).toHaveLength(1);
    expect(hits[0].tagName).toBe('span');
  });

  it('still collects a paragraph inside an unregistered del inside a registered flow container', () => {
    const section = document.createElement('section');
    section.innerHTML = '<del><p>Alle Lieferungen der Vorwoche im Überblick</p></del>';
    byId('main').appendChild(section);
    box(section, 0, 400, 600, 40);
    box(section.querySelector('del')!, 0, 400, 600, 30);
    box(section.querySelector('p')!, 0, 400, 600, 30);
    const { textBlocks } = collectStructure([
      { id: 'reg.main', element: byId('main') },
      { id: 'reg.section', element: section },
    ]);
    const hits = textBlocks.filter((b) => b.text.includes('Lieferungen der Vorwoche'));
    expect(hits).toHaveLength(1);
    expect(hits[0].tagName).toBe('p');
  });

  it('still collects a paragraph inside a del inside a registered phrasing element: a del continues a run, a p ends it', () => {
    const pill = document.createElement('span');
    pill.innerHTML = '<del><p>Alle Lieferungen der Vorwoche im Ueberblick</p></del>';
    byId('main').appendChild(pill);
    box(pill, 0, 400, 600, 40);
    box(pill.querySelector('del')!, 0, 400, 600, 30);
    box(pill.querySelector('p')!, 0, 400, 600, 30);
    const { textBlocks } = collectStructure([
      { id: 'reg.main', element: byId('main') },
      { id: 'reg.pill', element: pill },
    ]);
    const hits = textBlocks.filter((b) => b.text.includes('Lieferungen der Vorwoche'));
    expect(hits).toHaveLength(1);
    expect(hits[0].tagName).toBe('p');
  });

  it('still collects a block the DOM placed inside a registered phrasing element', () => {
    const wrap = document.createElement('span');
    wrap.innerHTML = '<div>Alle Lieferungen der letzten Woche im Detail</div>';
    byId('main').appendChild(wrap);
    box(wrap, 0, 400, 600, 40);
    box(wrap.querySelector('div')!, 0, 400, 600, 30);
    const { textBlocks } = collectStructure([
      { id: 'reg.main', element: byId('main') },
      { id: 'reg.wrap', element: wrap },
    ]);
    const hits = textBlocks.filter((b) => b.text.includes('der letzten Woche im Detail'));
    expect(hits).toHaveLength(1);
    expect(hits[0].tagName).toBe('div');
  });

  it('still collects an unregistered paragraph inside a registered flow container', () => {
    const section = document.createElement('section');
    section.innerHTML = '<p>Alle Lieferungen dieser Woche im Überblick</p>';
    byId('main').appendChild(section);
    box(section, 0, 400, 600, 40);
    box(section.querySelector('p')!, 0, 400, 600, 30);
    const { textBlocks } = collectStructure([
      { id: 'reg.main', element: byId('main') },
      { id: 'reg.section', element: section },
    ]);
    const hits = textBlocks.filter((b) => b.text.includes('Lieferungen dieser Woche'));
    expect(hits).toHaveLength(1);
    expect(hits[0].tagName).toBe('p');
  });

  it('does not re-read the text of a registered element with a text role', () => {
    const heading = document.createElement('div');
    heading.setAttribute('role', 'heading');
    heading.innerHTML = '<span>Offene Auftraege dieser Woche</span>';
    byId('main').appendChild(heading);
    box(heading, 0, 440, 600, 30);
    box(heading.querySelector('span')!, 0, 440, 300, 30);
    const { structure, textBlocks } = collectStructure([{ id: 'reg.heading', element: heading }]);
    expect(structure.get('reg.heading')?.text).toBe('Offene Auftraege dieser Woche');
    expect(textBlocks.some((b) => b.text.includes('Offene Auftraege'))).toBe(false);
  });

  it('does not read a block that wraps a registered text element', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = 'Hinweis zu den Lieferungen: <p>Lieferungen und Summen je Auftrag</p>';
    byId('main').appendChild(wrap);
    const p = wrap.querySelector('p')!;
    box(wrap, 0, 480, 600, 60);
    box(p, 0, 510, 600, 30);
    const { textBlocks } = collectStructure([{ id: 'reg.note', element: p }]);
    expect(textBlocks.some((b) => b.text.includes('Summen je Auftrag'))).toBe(false);
  });

  it('marks an element inside an unregistered horizontal scroller, and not one inside a vertical pane', () => {
    const strip = document.createElement('div');
    strip.style.overflowX = 'auto';
    const card = document.createElement('div');
    strip.appendChild(card);
    const pane = document.createElement('div');
    pane.style.overflowY = 'auto';
    pane.style.overflowX = 'auto';
    const item = document.createElement('div');
    pane.appendChild(item);
    byId('main').append(strip, pane);
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 2400 });
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 600 });
    // The pane scrolls on both axes: a wide child forced its x scroll.
    Object.defineProperty(pane, 'scrollWidth', { configurable: true, value: 1600 });
    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 1280 });
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 2400 });
    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 800 });
    for (const [n, y] of [
      [card, 600],
      [item, 700],
    ] as const)
      box(n, 0, y, 300, 40);
    const { structure } = collectStructure([
      { id: 'reg.card', element: card },
      { id: 'reg.item', element: item },
    ]);
    expect(structure.get('reg.card')?.insideHorizontalScroller).toBe(true);
    expect(structure.get('reg.item')?.insideHorizontalScroller).toBe(false);
  });

  it('records whether an element holds a table directly, not through a wrapper', () => {
    const direct = document.createElement('div');
    direct.appendChild(document.createElement('table'));
    const wrapped = document.createElement('div');
    const card = document.createElement('section');
    card.appendChild(document.createElement('table'));
    wrapped.appendChild(card);
    byId('main').append(direct, wrapped);
    box(direct, 0, 600, 300, 40);
    box(wrapped, 0, 650, 300, 40);
    const { structure } = collectStructure([
      { id: 'reg.direct', element: direct },
      { id: 'reg.wrapped', element: wrapped },
    ]);
    expect(structure.get('reg.direct')?.holdsGridDirectly).toBe(true);
    expect(structure.get('reg.wrapped')?.holdsGridDirectly).toBe(false);
  });

  it('reads a direct grid child by its role whatever the role casing', () => {
    const holder = document.createElement('div');
    const grid = document.createElement('div');
    grid.setAttribute('role', 'Grid');
    holder.appendChild(grid);
    byId('main').append(holder);
    box(holder, 0, 600, 300, 40);
    const { structure } = collectStructure([{ id: 'reg.holder', element: holder }]);
    expect(structure.get('reg.holder')?.holdsGridDirectly).toBe(true);
  });

  it('marks an element inside a small grid wrapper that scrolls on both axes', () => {
    const grid = document.createElement('div');
    grid.style.overflowX = 'auto';
    grid.style.overflowY = 'auto';
    const cell = document.createElement('div');
    grid.appendChild(cell);
    byId('main').append(grid);
    for (const [k, v] of Object.entries({
      scrollWidth: 1200,
      clientWidth: 400,
      scrollHeight: 900,
      clientHeight: 300,
    }))
      Object.defineProperty(grid, k, { configurable: true, value: v });
    box(cell, 0, 760, 300, 40);
    const { structure } = collectStructure([{ id: 'reg.cell', element: cell }]);
    expect(structure.get('reg.cell')?.insideHorizontalScroller).toBe(true);
  });

  it('reads a one-pixel box as visually hidden, not as content', () => {
    box(byId('col'), 0, 0, 1, 1);
    const { structure } = collectStructure([{ id: 'reg.col', element: byId('col') }]);
    expect(structure.get('reg.col')).toMatchObject({ visible: false, hiddenReason: 'clipped' });
  });
});

describe('list groups', () => {
  /** A page of its own: the shared fixture's `main > section` would own every element. */
  let page: HTMLElement;

  function build(html: string): void {
    page = document.createElement('div');
    page.innerHTML = html;
    document.body.appendChild(page);
    let y = 0;
    for (const node of Array.from(page.querySelectorAll('*'))) {
      box(node, 0, y, 600, 30);
      y += 32;
    }
  }

  const live = (...ids: string[]) =>
    ids.map((id) => ({ id: `reg.${id}`, element: document.getElementById(id) as HTMLElement }));

  afterEach(() => {
    page?.remove();
  });

  it('keeps a list inside a nav as the nav, and a list inside a form as the form', () => {
    build(`
      <nav id="topnav"><ul><li><a id="home" href="/">Start</a></li><li><a id="docs" href="/d">Docs</a></li><li><a id="api" href="/a">API</a></li></ul></nav>
      <form id="filters"><ul><li><label id="lab">Status</label></li><li><input id="fld" type="text"></li><li><input id="fld2" type="text"></li></ul></form>`);
    const { structure } = collectStructure(live('home', 'lab'));
    expect(structure.get('reg.home')?.group).toMatchObject({ key: 'nav#1', kind: 'nav' });
    expect(structure.get('reg.lab')?.group).toMatchObject({ key: 'form#1', kind: 'form' });
  });

  it("makes the cards of a ul the list's members, not their article's or section's", () => {
    build(`
      <section aria-label="Ergebnisse"><ul id="results">
        ${[1, 2, 3, 4, 5, 6, 7, 8]
          .map((n) => `<li><article id="card${n}"><h3 id="t${n}">Karte ${n}</h3></article></li>`)
          .join('')}
      </ul></section>`);
    const { structure } = collectStructure(live('card1', 't1', 'card8'));
    for (const id of ['card1', 't1', 'card8']) {
      expect(structure.get(`reg.${id}`)?.group).toMatchObject({
        key: 'list#1',
        kind: 'list',
        itemCount: 8,
        label: 'Ergebnisse',
      });
    }
  });

  it("keys a registered list by its id and counts only its own items, not a nested list's", () => {
    build(`
      <ul id="results">
        <li id="a">A<ul id="tags"><li id="x">x</li><li>y</li></ul></li>
        <li id="b">B</li>
        <li id="c">C</li>
      </ul>`);
    const { structure } = collectStructure([
      ...live('a', 'b'),
      { id: 'results', element: document.getElementById('results')! },
    ]);
    expect(structure.get('reg.a')?.group).toMatchObject({
      key: 'results',
      kind: 'list',
      itemCount: 3,
    });
    expect(structure.get('results')?.group).toMatchObject({
      key: 'results',
      kind: 'list',
      itemCount: 3,
    });
  });

  it('reads ol, role=list and role=feed as lists, with their items counted', () => {
    build(`
      <ol><li id="o1">eins</li><li>zwei</li></ol>
      <div role="list"><div role="listitem" id="r1">a</div><div role="listitem">b</div><div role="listitem">c</div><div role="listitem">d</div></div>
      <div role="feed"><div role="article" id="f1">a</div><div role="article">b</div><div role="article">c</div></div>
      <div role="feed"><div id="g1">a</div><div>b</div><div>c</div><div>d</div><div>e</div></div>`);
    const { structure } = collectStructure(live('o1', 'r1', 'f1', 'g1'));
    expect(structure.get('reg.o1')?.group).toMatchObject({
      key: 'list#1',
      kind: 'list',
      itemCount: 2,
    });
    expect(structure.get('reg.r1')?.group).toMatchObject({
      key: 'list#2',
      kind: 'list',
      itemCount: 4,
    });
    expect(structure.get('reg.f1')?.group).toMatchObject({
      key: 'list#3',
      kind: 'list',
      itemCount: 3,
    });
    // A feed whose children are not articles: its top-level children are the items.
    expect(structure.get('reg.g1')?.group).toMatchObject({
      key: 'list#4',
      kind: 'list',
      itemCount: 5,
    });
  });

  it('a table inside a list item stays the table', () => {
    build(`<ul><li><table><tr><th id="cell">Name</th></tr></table></li></ul>`);
    const { structure } = collectStructure(live('cell'));
    expect(structure.get('reg.cell')?.group).toMatchObject({ kind: 'table' });
  });
});

describe('list groups: roles, item counts and where a list sits', () => {
  let page: HTMLElement;

  function build(html: string): void {
    page = document.createElement('div');
    page.innerHTML = html;
    document.body.appendChild(page);
    let y = 0;
    for (const node of Array.from(page.querySelectorAll('*'))) {
      box(node, 0, y, 600, 30);
      y += 32;
    }
  }

  const live = (...ids: string[]) =>
    ids.map((id) => ({ id: `reg.${id}`, element: document.getElementById(id) as HTMLElement }));

  afterEach(() => {
    page?.remove();
  });

  it('ul[role=menu] and ul[role=tablist] are not list groups: their items resolve as before', () => {
    build(`
      <main id="m"><section aria-label="Bereich">
        <ul role="menu"><li role="menuitem" id="mi">Öffnen</li><li role="menuitem">Schließen</li><li role="menuitem">Ende</li></ul>
        <ul role="tablist"><li role="tab" id="tb">Eins</li><li role="tab">Zwei</li><li role="tab">Drei</li></ul>
      </section></main>
      <ul role="menu"><li role="menuitem" id="loose">Lose</li></ul>`);
    const { structure } = collectStructure(live('mi', 'tb', 'loose'));
    expect(structure.get('reg.mi')?.group).toMatchObject({ kind: 'region' });
    expect(structure.get('reg.tb')?.group).toMatchObject({ kind: 'region' });
    expect(structure.get('reg.loose')?.group).toBeUndefined();
  });

  it('role="" is no role (a list); role=presentation and role=none remove the list semantics (not a list)', () => {
    build(`
      <ul role="" id="empty"><li id="e1">a</li><li>b</li><li>c</li></ul>
      <ul role="presentation"><li id="p1">a</li><li>b</li><li>c</li></ul>
      <ol role="none"><li id="n1">a</li><li>b</li><li>c</li></ol>`);
    const { structure } = collectStructure(live('e1', 'p1', 'n1'));
    expect(structure.get('reg.e1')?.group).toMatchObject({ kind: 'list', itemCount: 3 });
    expect(structure.get('reg.p1')?.group).toBeUndefined();
    expect(structure.get('reg.n1')?.group).toBeUndefined();
  });

  it('counts only rendered items: display:none and zero-size ones are not items', () => {
    build(`
      <ul id="results">
        <li id="a">A</li><li id="b">B</li>
        <li style="display:none">hidden</li>
        <li id="flat">flat</li>
        <li style="visibility:hidden">invisible</li>
      </ul>`);
    box(document.getElementById('flat')!, 0, 0, 0, 0);
    const { structure } = collectStructure(live('a', 'b'));
    expect(structure.get('reg.a')?.group).toMatchObject({ kind: 'list', itemCount: 2 });
  });

  it('does not credit the items of a nested ul[role=menu] to the outer list', () => {
    build(`
      <ul id="results">
        <li id="a">A<ul role="menu"><li role="menuitem">m1</li><li role="menuitem">m2</li><li role="menuitem">m3</li></ul></li>
        <li id="b">B</li>
      </ul>`);
    const { structure } = collectStructure(live('a'));
    expect(structure.get('reg.a')?.group).toMatchObject({ kind: 'list', itemCount: 2 });
  });

  it('counts a feed by its articles, found through wrapper divs; a nested article is not one', () => {
    build(`
      <div role="feed" id="feed1">
        <article id="f1">Beitrag<article>Antwort</article><article>Antwort</article></article>
        <article>Beitrag</article>
        <div>Werbung</div>
        <article style="display:none">versteckt</article>
      </div>
      <div role="feed"><div id="g1"><article>a</article></div><div><article>b</article></div><div>c</div></div>`);
    const { structure } = collectStructure(live('f1', 'g1'));
    // Two top-level articles; the nested replies, the div and the hidden article are not items.
    expect(structure.get('reg.f1')?.group).toMatchObject({ kind: 'list', itemCount: 2 });
    // No direct article child, but two articles inside wrappers: those are the items.
    expect(structure.get('reg.g1')?.group).toMatchObject({ kind: 'list', itemCount: 2 });
  });

  it('counts the articles of a feed that wraps them in a scroller div', () => {
    build(`
      <div role="feed"><div class="scroller">
        ${Array.from({ length: 20 }, (_, i) => `<article id="a${i}">Beitrag ${i}</article>`).join('')}
      </div></div>`);
    const { structure } = collectStructure(live('a0', 'a19'));
    expect(structure.get('reg.a0')?.group).toMatchObject({ kind: 'list', itemCount: 20 });
    expect(structure.get('reg.a19')?.group).toMatchObject({ kind: 'list', itemCount: 20 });
  });

  it('a feed whose articles are all hidden has no items: it does not fall back to its visible wrapper divs', () => {
    build(`
      <div role="feed">
        ${[1, 2, 3, 4, 5].map((n) => `<div id="w${n}">Hülle ${n}<article style="display:none">versteckt ${n}</article></div>`).join('')}
      </div>`);
    const { structure } = collectStructure(live('w1'));
    expect(structure.get('reg.w1')?.group).toMatchObject({ kind: 'list', itemCount: 0 });
  });

  it('a feed of plain cards with one hidden sentinel article counts the cards, not zero', () => {
    build(`
      <div role="feed">
        ${Array.from({ length: 20 }, (_, i) => `<div id="c${i}">Karte ${i}</div>`).join('')}
        <article style="display:none">Sentinel</article>
      </div>`);
    const { structure } = collectStructure(live('c0'));
    expect(structure.get('reg.c0')?.group).toMatchObject({ kind: 'list', itemCount: 20 });
  });

  it('a feed with no article at all counts its rendered top-level children', () => {
    build(`
      <div role="feed" id="plain"><div id="x1">eins</div><div>zwei</div><div style="display:none">drei</div></div>`);
    const { structure } = collectStructure(live('x1'));
    expect(structure.get('reg.x1')?.group).toMatchObject({ kind: 'list', itemCount: 2 });
  });

  it('an article inside a feed article is not credited to the feed even through wrappers', () => {
    build(`
      <div role="feed"><div class="scroller">
        <article id="t1">Beitrag<div><article>Antwort</article></div></article>
        <article>Beitrag</article>
      </div></div>`);
    const { structure } = collectStructure(live('t1'));
    expect(structure.get('reg.t1')?.group).toMatchObject({ itemCount: 2 });
  });

  it('a list inside an outer list that is too small to be primary content stays top-level', () => {
    build(`
      <ul class="sections" id="outer">
        ${[1, 2]
          .map(
            (n) =>
              `<li><h3 id="h${n}">Abschnitt ${n}</h3><ul id="in${n}">${Array.from(
                { length: 40 },
                (_, i) => `<li id="in${n}_${i}">Eintrag ${i}</li>`
              ).join('')}</ul></li>`
          )
          .join('')}
      </ul>`);
    const { structure } = collectStructure(live('h1', 'in1_0', 'in2_5'));
    expect(structure.get('reg.h1')?.group).toMatchObject({ kind: 'list', itemCount: 2 });
    expect(structure.get('reg.in1_0')?.group).toMatchObject({ kind: 'list', itemCount: 40 });
    expect(structure.get('reg.in1_0')?.group?.nestedInList).toBeUndefined();
    expect(structure.get('reg.in2_5')?.group?.nestedInList).toBeUndefined();
  });

  it('walks outward past a small enclosing list to the first one that counts: facets (2) in results (10), tags (12) in facets', () => {
    build(`
      <ul id="results">
        ${Array.from(
          { length: 10 },
          (_, i) =>
            `<li><span id="r${i}">Ergebnis ${i}</span>${
              i === 0
                ? `<ul id="facets"><li><span id="f0">Filter</span><ul id="tags">${Array.from({ length: 12 }, (_, t) => `<li id="t${t}">Tag ${t}</li>`).join('')}</ul></li><li>Filter 2</li></ul>`
                : ''
            }</li>`
        ).join('')}
      </ul>`);
    const sources = ['results', 'r0', 'r1', 'f0', 't0', 't4'].map((id) => ({
      id: id === 'results' ? 'results' : `reg.${id}`,
      element: document.getElementById(id) as HTMLElement,
    }));
    const { structure } = collectStructure(sources);
    expect(structure.get('reg.r1')?.group).toMatchObject({ key: 'results', itemCount: 10 });
    expect(structure.get('reg.r1')?.group?.nestedInList).toBeUndefined();
    expect(structure.get('reg.f0')?.group).toMatchObject({
      kind: 'list',
      itemCount: 2,
      nestedInList: true,
    });
    expect(structure.get('reg.t0')?.group).toMatchObject({
      kind: 'list',
      itemCount: 12,
      nestedInList: true,
    });
    // The collected groups pick the results list: the tag list is longer (12 > 10) and
    // wins unless the walk marks it nested.
    const data = sources.map(({ id }) =>
      el(id, 'generic', { x: 0, y: 0, width: 600, height: 30 }, structure.get(id)!)
    );
    expect(selectPrimaryContent(collectGroups(data.filter(isRendered)))?.key).toBe('results');
  });

  it('a bare ul > li > ul wrapper does not make the inner list nested', () => {
    build(`<ul><li><ul id="inner"><li id="w1">a</li><li>b</li><li>c</li><li>d</li></ul></li></ul>`);
    const { structure } = collectStructure(live('w1'));
    expect(structure.get('reg.w1')?.group).toMatchObject({ kind: 'list', itemCount: 4 });
    expect(structure.get('reg.w1')?.group?.nestedInList).toBeUndefined();
  });

  it('marks a list nested in another list group, and leaves a top-level one unmarked', () => {
    build(`
      <main><ul id="results">
        ${[1, 2, 3, 4, 5]
          .map(
            (n) =>
              `<li><article id="card${n}">Karte ${n}<ul id="tags${n}">${[1, 2, 3, 4, 5, 6]
                .map((t) => `<li id="tag${n}_${t}">t${t}</li>`)
                .join('')}</ul></article></li>`
          )
          .join('')}
      </ul></main>`);
    const { structure } = collectStructure(live('card1', 'tag1_1', 'tag2_3'));
    expect(structure.get('reg.card1')?.group).toMatchObject({ kind: 'list', itemCount: 5 });
    expect(structure.get('reg.card1')?.group?.nestedInList).toBeUndefined();
    expect(structure.get('reg.tag1_1')?.group).toMatchObject({
      kind: 'list',
      itemCount: 6,
      nestedInList: true,
    });
    expect(structure.get('reg.tag2_3')?.group).toMatchObject({
      kind: 'list',
      itemCount: 6,
      nestedInList: true,
    });
  });

  it('marks a list in a page footer, header or aside as page chrome, but not one scoped by main or an article', () => {
    build(`
      <header id="hd"><ul><li id="h1">a</li><li>b</li><li>c</li></ul></header>
      <main>
        <ul><li id="m1">a</li><li>b</li><li>c</li></ul>
        <article><footer><ul><li id="a1">a</li><li>b</li><li>c</li></ul></footer></article>
      </main>
      <aside><ul><li id="s1">a</li><li>b</li><li>c</li></ul></aside>
      <footer><ul><li id="f1">a</li><li>b</li><li>c</li></ul></footer>
      <div role="contentinfo"><ul><li id="c1">a</li><li>b</li><li>c</li></ul></div>`);
    const { structure } = collectStructure(live('h1', 'm1', 'a1', 's1', 'f1', 'c1'));
    const chrome = (id: string) => structure.get(`reg.${id}`)?.group?.pageChrome === true;
    expect(chrome('h1')).toBe(true);
    expect(chrome('s1')).toBe(true);
    expect(chrome('f1')).toBe(true);
    expect(chrome('c1')).toBe(true);
    expect(chrome('m1')).toBe(false);
    expect(chrome('a1')).toBe(false);
  });

  it('page chrome is the collected landmark: roles scope and strip header/footer chrome as they do the landmark', () => {
    build(`
      <header role="presentation"><ul><li id="hp1">a</li><li>b</li><li>c</li></ul></header>
      <article role="none"><footer><ul><li id="an1">a</li><li>b</li><li>c</li></ul></footer></article>
      <div role="main"><footer><ul><li id="rm1">a</li><li>b</li><li>c</li></ul></footer></div>
      <div role="x-custom complementary"><ul><li id="tc1">a</li><li>b</li><li>c</li></ul></div>`);
    const { structure } = collectStructure(live('hp1', 'an1', 'rm1', 'tc1'));
    const s = (id: string) => structure.get(`reg.${id}`);
    // A header whose role strips it is no banner, so its list is not chrome.
    expect(s('hp1')?.landmark).toBeNull();
    expect(s('hp1')?.group?.pageChrome).toBeUndefined();
    // role=none on the article removes its scoping: the footer is the contentinfo.
    expect(s('an1')?.landmark).toBe('contentinfo');
    expect(s('an1')?.group?.pageChrome).toBe(true);
    // An ancestor's explicit main role scopes the footer.
    expect(s('rm1')?.landmark).toBe('main');
    expect(s('rm1')?.group?.pageChrome).toBeUndefined();
    // A token-list role falls back to its first recognised role.
    expect(s('tc1')?.landmark).toBe('complementary');
    expect(s('tc1')?.group?.pageChrome).toBe(true);
  });

  it('list roles read through explicitRole: an unrecognised role keeps the list, generic removes it, a token-list role makes one', () => {
    build(`
      <ul role="x-custom"><li id="u1">a</li><li>b</li><li>c</li></ul>
      <ul role="generic"><li id="g1">a</li><li>b</li><li>c</li></ul>
      <div role="x-custom list"><div role="listitem" id="t1">a</div><div role="listitem">b</div><div role="listitem">c</div></div>
      <ul role="x-custom menu"><li role="menuitem" id="m1">a</li><li role="menuitem">b</li><li role="menuitem">c</li></ul>`);
    const { structure } = collectStructure(live('u1', 'g1', 't1', 'm1'));
    expect(structure.get('reg.u1')?.group).toMatchObject({ kind: 'list', itemCount: 3 });
    // role="generic" overrides the ul's implicit list, as any recognised role does.
    expect(structure.get('reg.g1')?.group).toBeUndefined();
    expect(structure.get('reg.t1')?.group).toMatchObject({ kind: 'list', itemCount: 3 });
    expect(structure.get('reg.m1')?.group).toBeUndefined();
  });

  it('a list inside a <nav role="none"> is a list group, not a nav group', () => {
    build(`<nav role="none"><ul><li id="nn1">a</li><li>b</li><li>c</li></ul></nav>`);
    const { structure } = collectStructure(live('nn1'));
    expect(structure.get('reg.nn1')?.group).toMatchObject({ kind: 'list', itemCount: 3 });
    expect(structure.get('reg.nn1')?.group?.pageChrome).toBeUndefined();
  });
});

describe('text blocks beyond the collector window are not collected (UNKNOWN to redundantText)', () => {
  it('reads unregistered copy within TEXT_BLOCK_SCREENS viewport heights and none past them', () => {
    const area = document.createElement('div');
    area.innerHTML = `
      <p class="near">Ihre Aufträge mit Lieferungen und Summen.</p>
      <p class="edge">Ihre Aufträge und Lager: die Lieferungen und Summen.</p>
      <p class="far">Ihre Aufträge, Lieferungen und die Summen je Auftrag.</p>`;
    document.body.appendChild(area);
    try {
      const [near, edge, far] = Array.from(area.querySelectorAll('p'));
      const H = window.innerHeight;
      box(near, 0, 100, 600, 24);
      box(edge, 0, H * TEXT_BLOCK_SCREENS - 40, 600, 24);
      box(far, 0, H * TEXT_BLOCK_SCREENS + 40, 600, 24);
      const { textBlocks, textBlocksTruncated } = collectStructure([]);
      const ids = textBlocks.map((b) => b.id);
      expect(ids).toContain('dom:p.near#1');
      expect(ids).toContain('dom:p.edge#1');
      expect(ids).not.toContain('dom:p.far#1');
      // The collector says it cut something: the block past the window.
      expect(textBlocksTruncated).toBe(true);
    } finally {
      area.remove();
    }
  });

  it('reaches the /design/evaluate report: the unmeasured list names the window only when blocks were cut', () => {
    const sources = [{ id: 'reg.intro', element: byId('intro'), type: 'paragraph' }];
    const unmeasured = () =>
      (
        evaluateRegisteredQuality(sources, {}, null).metrics.find(
          (m) => m.metricId === 'informationDensity'
        )?.rawData?.unmeasured as Array<{ input: string }>
      ).map((u) => u.input);
    expect(unmeasured()).not.toContain('textBeyondCollectorWindow');
    const far = document.createElement('p');
    far.textContent = 'Ihre Aufträge, Lieferungen und die Summen je Auftrag.';
    document.body.appendChild(far);
    try {
      box(far, 0, window.innerHeight * TEXT_BLOCK_SCREENS + 40, 600, 24);
      expect(unmeasured()).toContain('textBeyondCollectorWindow');
    } finally {
      far.remove();
    }
  });

  it('reports no truncation when every block lies within the window and under the cap', () => {
    expect(collectStructure([]).textBlocksTruncated).toBe(false);
  });

  it('ignores what is past the window but would not have been a block anyway (hidden, tiny, short)', () => {
    const area = document.createElement('div');
    area.innerHTML = `
      <p class="short">kurz</p>
      <p class="tiny">Ihre Aufträge mit Lieferungen und Summen.</p>
      <p class="hidden" style="display:none">Ihre Aufträge mit Lieferungen und Summen.</p>`;
    document.body.appendChild(area);
    try {
      const [short, tiny, hidden] = Array.from(area.querySelectorAll('p'));
      const far = window.innerHeight * TEXT_BLOCK_SCREENS + 40;
      box(short, 0, far, 600, 24);
      box(tiny, 0, far, 1, 1);
      box(hidden, 0, far, 600, 24);
      expect(collectStructure([]).textBlocksTruncated).toBe(false);
    } finally {
      area.remove();
    }
  });

  it('reports truncation when blocks beyond TEXT_BLOCK_CAP are cut, and none at exactly the cap', () => {
    const baseline = collectStructure([]).textBlocks.length;
    const area = document.createElement('div');
    document.body.appendChild(area);
    try {
      const add = (n: number) => {
        for (let i = 0; i < n; i++) {
          const p = document.createElement('p');
          p.className = 'cap';
          p.textContent = `Absatz mit genug Text, Nummer ${i}.`;
          area.appendChild(p);
          box(p, 0, 50 + (i % 20) * 10, 600, 24);
        }
      };
      add(TEXT_BLOCK_CAP - baseline);
      const exact = collectStructure([]);
      expect(exact.textBlocks).toHaveLength(TEXT_BLOCK_CAP);
      expect(exact.textBlocksTruncated).toBe(false);
      add(1);
      const over = collectStructure([]);
      expect(over.textBlocks).toHaveLength(TEXT_BLOCK_CAP);
      expect(over.textBlocksTruncated).toBe(true);
    } finally {
      area.remove();
    }
  });
});

describe('collectStructure: the nearest DOM landmark, registered or not', () => {
  let page: HTMLElement;

  /** Mount `html` at page level (outside the fixture's <main>) and box every node. */
  function mount(html: string): void {
    page?.remove();
    page = document.createElement('div');
    page.innerHTML = html;
    document.body.appendChild(page);
    let y = 0;
    for (const node of Array.from(page.querySelectorAll('*'))) {
      box(node, 0, y, 600, 30);
      y += 32;
    }
  }

  afterEach(() => {
    page?.remove();
  });

  const landmarkAt = (id: string) =>
    collectStructure([{ id: 'reg.x', element: byId(id) }]).structure.get('reg.x')?.landmark;

  it('an element inside an unregistered page-level <header> is in the banner', () => {
    mount('<header><div><span id="brand">Shop</span></div></header>');
    expect(landmarkAt('brand')).toBe('banner');
  });

  it('a <header> inside an <article> or a <section> is not the banner', () => {
    mount(`
      <article><header><span id="in-article">Titel</span></header></article>
      <section><header><span id="in-section">Titel</span></header></section>`);
    expect(landmarkAt('in-article')).toBeNull();
    expect(landmarkAt('in-section')).toBeNull();
  });

  it('a <header> inside <main> is not the banner: the element is in main', () => {
    mount('<main><header><span id="in-main">Titel</span></header></main>');
    expect(landmarkAt('in-main')).toBe('main');
  });

  it('role="navigation" on a div is a navigation landmark', () => {
    mount('<div role="navigation"><div><a id="nav-link" href="#">Start</a></div></div>');
    expect(landmarkAt('nav-link')).toBe('navigation');
  });

  it('a page-level <footer> is the contentinfo', () => {
    mount('<footer><p id="legal">Impressum</p></footer>');
    expect(landmarkAt('legal')).toBe('contentinfo');
  });

  it('an explicit role="banner" inside a section is the banner', () => {
    mount('<section><div role="banner"><span id="explicit">Shop</span></div></section>');
    expect(landmarkAt('explicit')).toBe('banner');
  });

  it('an explicit non-landmark role on a <header> overrides its implicit banner', () => {
    mount('<header role="group"><span id="grouped">Shop</span></header>');
    expect(landmarkAt('grouped')).toBeNull();
  });

  it('a <header> under an ancestor with role="main" is not the banner', () => {
    mount('<div role="main"><header><span id="role-main-leaf">Titel</span></header></div>');
    expect(landmarkAt('role-main-leaf')).not.toBe('banner');
    expect(landmarkAt('role-main-leaf')).toBe('main');
  });

  it('a <footer> under an ancestor with role="article" is not the contentinfo', () => {
    mount('<div role="article"><footer><span id="role-article-leaf">Fuss</span></footer></div>');
    expect(landmarkAt('role-article-leaf')).toBeNull();
  });

  it('role="none" or "presentation" on an ancestor removes its scoping: the <header> is the banner', () => {
    mount(
      '<article role="none"><header><span id="none-article-leaf">Shop</span></header></article>'
    );
    expect(landmarkAt('none-article-leaf')).toBe('banner');
    mount(
      '<section role="presentation"><header><span id="pres-section-leaf">Shop</span></header></section>'
    );
    expect(landmarkAt('pres-section-leaf')).toBe('banner');
    // A plain <article> still scopes it.
    mount('<article><header><span id="plain-article-leaf">Shop</span></header></article>');
    expect(landmarkAt('plain-article-leaf')).toBeNull();
  });

  it('any other explicit role on an ancestor removes its scoping, as Chromium computes it', () => {
    mount(
      '<article role="button"><header><span id="btn-article-leaf">Shop</span></header></article>'
    );
    expect(landmarkAt('btn-article-leaf')).toBe('banner');
    mount(
      '<section role="group"><header><span id="grp-section-leaf">Shop</span></header></section>'
    );
    expect(landmarkAt('grp-section-leaf')).toBe('banner');
    mount(
      '<article role="generic"><header><span id="gen-article-leaf">Shop</span></header></article>'
    );
    expect(landmarkAt('gen-article-leaf')).toBe('banner');
    mount('<main role="list"><header><span id="list-main-leaf">Shop</span></header></main>');
    expect(landmarkAt('list-main-leaf')).toBe('banner');
    // A scoping role on a plain element still scopes.
    mount('<div role="navigation"><header><span id="nav-div-leaf">Shop</span></header></div>');
    expect(landmarkAt('nav-div-leaf')).toBe('navigation');
  });

  it('role="generic" overrides the implicit landmark of the tag (ARIA; Chromium computes generic)', () => {
    mount('<nav role="generic"><a id="gen-nav-leaf" href="#">Start</a></nav>');
    expect(landmarkAt('gen-nav-leaf')).toBeNull();
    mount('<header role="generic"><span id="gen-header-leaf">Shop</span></header>');
    expect(landmarkAt('gen-header-leaf')).toBeNull();
  });

  it('an element outside every landmark has none (null, not absent)', () => {
    mount('<div><div><span id="plain">Text</span></div></div>');
    const s = collectStructure([{ id: 'reg.x', element: byId('plain') }]).structure.get('reg.x');
    expect(s).toHaveProperty('landmark', null);
  });

  it('the element itself counts: a registered <nav> is in the navigation landmark', () => {
    mount('<nav id="own-nav"><a href="#">Start</a></nav>');
    expect(landmarkAt('own-nav')).toBe('navigation');
  });

  it('every element of a batch carries its own landmark, across unregistered wrappers', () => {
    mount(`
      <header><div class="bar"><span id="b-brand">Shop</span></div></header>
      <div><p id="b-plain">Text</p></div>
      <footer><p id="b-legal">Impressum</p></footer>`);
    const { structure } = collectStructure([
      { id: 'reg.brand', element: byId('b-brand') },
      { id: 'reg.plain', element: byId('b-plain') },
      { id: 'reg.legal', element: byId('b-legal') },
      { id: 'reg.intro', element: byId('intro') },
    ]);
    expect(structure.get('reg.brand')?.landmark).toBe('banner');
    expect(structure.get('reg.plain')?.landmark).toBeNull();
    expect(structure.get('reg.legal')?.landmark).toBe('contentinfo');
    // The fixture's intro sits in <main> > <section>.
    expect(structure.get('reg.intro')?.landmark).toBe('main');
  });

  it('a text block inside an unregistered <header> carries landmark banner', () => {
    mount('<header><div class="tagline">Ihr Shop für Werkzeug und Zubehör</div></header>');
    const { textBlocks } = collectStructure([{ id: 'reg.intro', element: byId('intro') }]);
    const block = textBlocks.find((b) => b.id === 'dom:div.tagline#1');
    expect(block).toMatchObject({ tagName: 'div', landmark: 'banner' });
    // The fixture's unregistered span sits in <main>.
    expect(textBlocks.find((b) => b.id === 'dom:span.page-context#1')?.landmark).toBe('main');
  });
});

describe('collectStructure: landmarks across a shadow root, and role fallback', () => {
  let page: HTMLElement;

  afterEach(() => {
    page?.remove();
  });

  /** Mount `outer` at page level, attach a shadow root holding `inner` to `#host`. */
  function mountShadow(outer: string, inner: string): ShadowRoot {
    page = document.createElement('div');
    page.innerHTML = outer;
    document.body.appendChild(page);
    const shadow = page.querySelector('#host')!.attachShadow({ mode: 'open' });
    shadow.innerHTML = inner;
    let y = 0;
    for (const node of [
      ...Array.from(page.querySelectorAll('*')),
      ...Array.from(shadow.querySelectorAll('*')),
    ]) {
      box(node, 0, y, 600, 30);
      y += 32;
    }
    return shadow;
  }

  const landmarkOfEl = (element: Element) =>
    collectStructure([{ id: 'reg.x', element: element as HTMLElement }]).structure.get('reg.x')
      ?.landmark;

  it('a <header> in a shadow tree hosted in an <article> is not the banner', () => {
    const shadow = mountShadow(
      '<article><div id="host"></div></article>',
      '<header><span id="leaf">Titel</span></header>'
    );
    expect(landmarkOfEl(shadow.querySelector('#leaf')!)).toBeNull();
  });

  it('a leaf in a shadow tree hosted inside a page-level <header> is in the banner', () => {
    const shadow = mountShadow(
      '<header><div id="host"></div></header>',
      '<span id="leaf">Shop</span>'
    );
    expect(landmarkOfEl(shadow.querySelector('#leaf')!)).toBe('banner');
  });

  it('a light-DOM child slotted into a shadow <header><slot> at page level is in the banner', () => {
    // The light-DOM parent is the host (a plain div); only the flat tree reaches the <header>.
    const shadow = mountShadow(
      '<div id="host"><span id="slotted">Shop</span></div>',
      '<header><slot></slot></header>'
    );
    const slotted = byId('slotted');
    expect(slotted.assignedSlot).toBe(shadow.querySelector('slot'));
    expect(landmarkOfEl(slotted)).toBe('banner');
  });

  it('the registered parent of an element in a shadow tree is the one around its host', () => {
    const shadow = mountShadow(
      '<section id="shop"><div id="host"></div></section>',
      '<div><span id="leaf">Shop</span></div>'
    );
    const { structure } = collectStructure([
      { id: 'reg.shop', element: byId('shop') },
      { id: 'reg.leaf', element: shadow.querySelector<HTMLElement>('#leaf')! },
    ]);
    expect(structure.get('reg.leaf')?.parentId).toBe('reg.shop');
  });

  it('what the browser skips is hidden, such as the content of a closed <details>', () => {
    const intro = byId('intro');
    intro.checkVisibility = () => false;
    const { structure } = collectStructure([{ id: 'reg.intro', element: intro }]);
    expect(structure.get('reg.intro')).toMatchObject({ visible: false, hiddenReason: 'hidden' });
  });

  it('a role token list falls back to the first recognised role', () => {
    page = document.createElement('div');
    page.innerHTML =
      '<div role="x-custom navigation"><a id="fallback-link" href="#">Start</a></div>';
    document.body.appendChild(page);
    expect(landmarkOfEl(byId('fallback-link'))).toBe('navigation');
  });
});

describe('collection to metric: an unregistered page header above the primary table', () => {
  let page: HTMLElement;

  afterEach(() => {
    page?.remove();
  });

  it('its registered leaves are chrome in the primary-below-fold hit, not prose', () => {
    // Only this page in the document: the fixture's root would add its own text above the table.
    root.remove();
    page = document.createElement('div');
    page.innerHTML = `
      <header id="c1-header"><div class="bar">
        <p id="c1-brand">Werkzeug Shop</p>
        <p id="c1-claim">Alles für die Werkstatt</p>
      </div></header>
      <table id="c1-table"><tr><th id="c1-col">Auftragsname</th></tr></table>`;
    document.body.appendChild(page);
    box(byId('c1-header'), 0, 0, 600, 100);
    box(page.querySelector('.bar')!, 0, 0, 600, 100);
    box(byId('c1-brand'), 0, 10, 300, 30);
    box(byId('c1-claim'), 0, 50, 300, 30);
    box(byId('c1-table'), 0, 900, 600, 400);
    box(byId('c1-col'), 0, 900, 600, 40);
    const sources = [
      { id: 'reg.brand', element: byId('c1-brand'), type: 'paragraph' },
      { id: 'reg.claim', element: byId('c1-claim'), type: 'paragraph' },
      { id: 'reg.table', element: byId('c1-table'), type: 'generic' },
      { id: 'reg.col', element: byId('c1-col'), type: 'generic' },
    ];
    const report = evaluateRegisteredQuality(
      sources,
      { viewport: { width: 800, height: 600 } },
      null
    );
    const density = report.metrics.find((m) => m.metricId === 'informationDensity');
    const raw = density?.rawData as {
      categories: { disproportionateSpace: { hits: Array<Record<string, unknown>> } };
    };
    const hit = raw.categories.disproportionateSpace.hits.find(
      (h) => h.kind === 'primary-below-fold'
    ) as { above: { chromePx: number; prosePx: number; elementIds: string[] } } | undefined;
    expect(hit).toBeDefined();
    // 10-40 and 50-80: the two leaves, chrome through the unregistered header's banner landmark.
    expect(hit!.above.chromePx).toBe(60);
    expect(hit!.above.prosePx).toBe(0);
    expect(hit!.above.elementIds).toEqual(['reg.brand', 'reg.claim']);
  });
});

describe('collection to metric: a main landmark spelled role="Main"', () => {
  let page: HTMLElement;

  afterEach(() => {
    page?.remove();
  });

  it('is the main pane, not a scroller, so a child past the viewport edge is page overflow', () => {
    page = document.createElement('div');
    page.innerHTML = `<div id="mm-pane" role="Main"><div id="mm-wide">Lieferungen</div></div>`;
    document.body.appendChild(page);
    const pane = byId('mm-pane');
    pane.style.overflowX = 'auto';
    pane.style.overflowY = 'auto';
    // Scrolls on both axes and is smaller than the main-pane size shares, so
    // only the main landmark makes it the page's pane rather than a scroller.
    for (const [k, v] of Object.entries({
      scrollWidth: 1600,
      clientWidth: 400,
      scrollHeight: 900,
      clientHeight: 300,
    }))
      Object.defineProperty(pane, k, { configurable: true, value: v });
    box(pane, 0, 0, 400, 300);
    box(byId('mm-wide'), 0, 10, window.innerWidth + 400, 40);
    const report = evaluateRegisteredQuality(
      [
        { id: 'reg.pane', element: pane, type: 'generic' },
        { id: 'reg.wide', element: byId('mm-wide'), type: 'generic' },
      ],
      {},
      null
    );
    const overflow = report.metrics.find((m) => m.metricId === 'contentOverflow');
    const kinds = overflow?.rawData?.kinds as { pastViewportX: { elementIds: string[] } };
    // The collector reads the role through explicitAriaRole (not inside a
    // horizontal scroller) and the metric reads the collected structure.role
    // (computeRoleSafe), `main`.
    expect(kinds.pastViewportX.elementIds).toEqual(['reg.wide']);
  });

  it('a pane-sized wrapper holding a role="Grid" child is a grid scroller, so its wide row is not page overflow', () => {
    page = document.createElement('div');
    page.innerHTML = `<div id="mg-wrap"><div id="mg-grid" role="Grid"><div id="mg-row">Lieferungen</div></div></div>`;
    document.body.appendChild(page);
    const wrap = byId('mg-wrap');
    wrap.style.overflowX = 'auto';
    wrap.style.overflowY = 'auto';
    // Scrolls on both axes and fills the viewport, so by size alone it would
    // be the page's main pane; only the direct grid child makes it a scroller.
    for (const [k, v] of Object.entries({
      scrollWidth: window.innerWidth * 2,
      clientWidth: window.innerWidth,
      scrollHeight: window.innerHeight * 2,
      clientHeight: window.innerHeight,
    }))
      Object.defineProperty(wrap, k, { configurable: true, value: v });
    box(wrap, 0, 0, window.innerWidth, window.innerHeight);
    box(byId('mg-grid'), 0, 0, window.innerWidth + 400, 200);
    box(byId('mg-row'), 0, 10, window.innerWidth + 400, 40);
    const report = evaluateRegisteredQuality(
      [
        { id: 'reg.wrap', element: wrap, type: 'generic' },
        { id: 'reg.row', element: byId('mg-row'), type: 'generic' },
      ],
      {},
      null
    );
    const overflow = report.metrics.find((m) => m.metricId === 'contentOverflow');
    const kinds = overflow?.rawData?.kinds as { pastViewportX: { elementIds: string[] } };
    // The collector reads the child's role through explicitAriaRole, so the
    // wrapper is a horizontal scroller and the row inside it is contained.
    expect(kinds.pastViewportX.elementIds).not.toContain('reg.row');
  });
});

describe('structure reaches only /design/evaluate', () => {
  const sources = () => [
    { id: 'reg.intro', element: byId('intro'), type: 'paragraph' },
    { id: 'reg.name', element: byId('name'), type: 'input' },
  ];

  it('is absent from design data collected for the other routes', () => {
    for (const data of collectDesignData(sources(), undefined, { customProperties: false })) {
      expect(data).not.toHaveProperty('structure');
    }
    expect(
      collectDesignBatch(sources(), undefined, { customProperties: false })
    ).not.toHaveProperty('textBlocks');
  });

  it('is collected for /design/evaluate, whose report carries no element payload', () => {
    const report = evaluateRegisteredQuality(sources(), {}, null);
    expect(report).not.toHaveProperty('elements');
    const density = report.metrics.find((m) => m.metricId === 'informationDensity');
    expect(density?.rawData).toHaveProperty('categories');
  });
});

describe('collectStructure: aria-level on a heading-role element', () => {
  it('reads aria-level 1-6, clamps a level above 6 to 6, rejects non-integers and 0', () => {
    const page = document.createElement('div');
    page.innerHTML = `
      <div id="al-3" role="heading" aria-level="3">Lieferungen</div>
      <div id="al-9" role="heading" aria-level="9">Zu tief</div>
      <div id="al-0" role="heading" aria-level="0">Null</div>
      <div id="al-x" role="heading" aria-level="x">Kaputt</div>
      <div id="al-none" role="button" aria-level="2">Kein Heading</div>
      <div id="al-case" role="Heading" aria-level="4">Gross</div>`;
    document.body.appendChild(page);
    try {
      const live = ['al-3', 'al-9', 'al-0', 'al-x', 'al-none', 'al-case'].map((id) => ({
        id,
        element: byId(id),
      }));
      const { structure } = collectStructure(live);
      expect(structure.get('al-3')?.ariaLevel).toBe(3);
      expect(structure.get('al-9')?.ariaLevel).toBe(6);
      expect(structure.get('al-0')?.ariaLevel).toBeUndefined();
      expect(structure.get('al-x')?.ariaLevel).toBeUndefined();
      expect(structure.get('al-none')?.ariaLevel).toBeUndefined();
      expect(structure.get('al-case')?.ariaLevel).toBe(4);
    } finally {
      page.remove();
    }
  });

  it('resolves a role token list to its first recognised role (ARIA role fallback)', () => {
    const page = document.createElement('div');
    page.innerHTML = `
      <div id="rt-heading" role="x-custom heading" aria-level="3">Lieferungen</div>
      <h2 id="rt-tab" role="x-custom tab">Reiter</h2>`;
    document.body.appendChild(page);
    try {
      const live = ['rt-heading', 'rt-tab'].map((id) => ({ id, element: byId(id) }));
      const { structure } = collectStructure(live);
      expect(structure.get('rt-heading')?.role).toBe('heading');
      expect(structure.get('rt-heading')?.ariaLevel).toBe(3);
      expect(structure.get('rt-tab')?.role).toBe('tab');
    } finally {
      page.remove();
    }
  });
});

describe('collectStructure fullValueRecovery', () => {
  it('counts a non-empty own title or an enclosing abbr, never aria-label or an empty title', () => {
    const page = document.createElement('div');
    page.innerHTML = `
      <span id="fvr-title" title="Produkt: Bauhaus Profi">Produkt: Bau…</span>
      <span id="fvr-empty" title="">Produkt: Bau…</span>
      <span id="fvr-aria" aria-label="Produkt: Bauhaus Profi">Produkt: Bau…</span>
      <abbr title="Bauhaus"><span id="fvr-abbr">Bau…</span></abbr>
      <span title="Rollen: Einkauf"><span id="fvr-child-of-title">Rollen…</span></span>
      <span id="fvr-blank" title="   ">Produkt: Bau…</span>
      <abbr><span id="fvr-abbr-untitled">Bau…</span></abbr>
      <abbr title=""><span id="fvr-abbr-empty">Bau…</span></abbr>`;
    document.body.appendChild(page);
    try {
      const ids = [
        'fvr-title',
        'fvr-empty',
        'fvr-aria',
        'fvr-abbr',
        'fvr-child-of-title',
        'fvr-blank',
        'fvr-abbr-untitled',
        'fvr-abbr-empty',
      ];
      for (const id of ids) box(byId(id), 0, 0, 100, 20);
      const { structure } = collectStructure(ids.map((id) => ({ id, element: byId(id) })));
      expect(structure.get('fvr-title')?.fullValueRecovery).toEqual({ title: true, abbr: false });
      expect(structure.get('fvr-empty')?.fullValueRecovery).toEqual({ title: false, abbr: false });
      expect(structure.get('fvr-aria')?.fullValueRecovery).toEqual({ title: false, abbr: false });
      expect(structure.get('fvr-abbr')?.fullValueRecovery).toEqual({ title: false, abbr: true });
      // A blank title, and an abbr without a visible title, show nothing on hover.
      for (const id of ['fvr-blank', 'fvr-abbr-untitled', 'fvr-abbr-empty'])
        expect(structure.get(id)?.fullValueRecovery).toEqual({ title: false, abbr: false });
      // A title on an ancestor is not the clipping element's own: still unrecoverable.
      expect(structure.get('fvr-child-of-title')?.fullValueRecovery).toEqual({
        title: false,
        abbr: false,
      });
    } finally {
      page.remove();
    }
  });
});

// Plan: 2026-12-02-wcag-contrast-compliance-resolves-the-painted-backdrop-not-white (Phase 3)
describe('collectStructure: the backdrop painted behind each element', () => {
  let page: HTMLElement;

  beforeEach(() => {
    page = document.createElement('div');
    document.body.appendChild(page);
  });

  afterEach(() => {
    page.remove();
    document.body.removeAttribute('style');
    document.documentElement.removeAttribute('style');
  });

  it("a transparent paragraph inside a dark unregistered wrapper resolves the wrapper's colour", () => {
    page.innerHTML = `
      <div style="background-color: rgb(17, 24, 39)">
        <div><p id="bd-p">Lieferungen</p></div>
      </div>`;
    const { structure } = collectStructure([{ id: 'reg.p', element: byId('bd-p') }]);
    expect(structure.get('reg.p')?.backdrop).toEqual({
      kind: 'color',
      color: 'rgb(17, 24, 39)',
      from: 'ancestor',
      groupOpacity: 1,
    });
  });

  it('a translucent ancestor over a dark body is composited over the body', () => {
    document.body.style.backgroundColor = 'rgb(17, 24, 39)';
    page.innerHTML = `<div style="background-color: rgba(255, 255, 255, 0.1)"><p id="bd-p">x</p></div>`;
    expect(backdropResolver(document)(byId('bd-p'))).toEqual({
      kind: 'color',
      color: 'rgb(41, 47, 61)',
      from: 'canvas',
      groupOpacity: 1,
    });
  });

  it('an ancestor gradient is image, and so is an opaque ancestor colour under a gradient', () => {
    page.innerHTML = `
      <div style="background-image: linear-gradient(red, blue)"><p id="bd-g">x</p></div>
      <div style="background-color: rgb(17, 24, 39); background-image: linear-gradient(red, blue)">
        <p id="bd-gc">x</p>
      </div>`;
    const resolve = backdropResolver(document);
    expect(resolve(byId('bd-g'))).toEqual({ kind: 'unmeasured', reason: 'image' });
    expect(resolve(byId('bd-gc'))).toEqual({ kind: 'unmeasured', reason: 'image' });
  });

  it("an absolute child outside its painted parent's box escapes", () => {
    page.innerHTML = `
      <div id="bd-card" style="background-color: rgb(17, 24, 39)">
        <span id="bd-in" style="position: absolute">inside</span>
        <span id="bd-out" style="position: absolute">outside</span>
      </div>`;
    box(byId('bd-card'), 0, 0, 100, 100);
    box(byId('bd-in'), 10, 10, 50, 20);
    box(byId('bd-out'), 200, 200, 50, 20);
    const resolve = backdropResolver(document);
    expect(resolve(byId('bd-out'))).toEqual({ kind: 'unmeasured', reason: 'escapes' });
    expect(resolve(byId('bd-in'))).toMatchObject({ kind: 'color', color: 'rgb(17, 24, 39)' });
  });

  it('white text in an opacity: 0.5 wrapper over a dark card keeps the card colour and serves groupOpacity 0.5', () => {
    page.innerHTML = `
      <div style="background-color: rgb(17, 24, 39)">
        <div style="opacity: 0.5"><p id="bd-p" style="color: #ffffff">x</p></div>
      </div>`;
    expect(backdropResolver(document)(byId('bd-p'))).toMatchObject({
      kind: 'color',
      color: 'rgb(17, 24, 39)',
      from: 'ancestor',
      groupOpacity: 0.5,
    });
  });

  it('a display: contents; opacity: 0 wrapper fades nothing: groupOpacity stays 1, as effectiveOpacity reads it', () => {
    page.innerHTML = `
      <div style="background-color: rgb(17, 24, 39)">
        <div style="display: contents; opacity: 0"><p id="bd-p">x</p></div>
      </div>`;
    expect(backdropResolver(document)(byId('bd-p'))).toMatchObject({
      kind: 'color',
      color: 'rgb(17, 24, 39)',
      from: 'ancestor',
      groupOpacity: 1,
    });
  });

  it("a display: contents element's own background is not the backdrop: it paints no box", () => {
    page.innerHTML = `
      <div style="background-color: rgb(17, 24, 39)">
        <div style="display: contents; background-color: rgb(255, 0, 0)"><p id="bd-p">x</p></div>
        <div style="display: contents; background-image: linear-gradient(red, blue)">
          <p id="bd-g">x</p>
        </div>
      </div>`;
    const resolve = backdropResolver(document);
    const card = { kind: 'color', color: 'rgb(17, 24, 39)', from: 'ancestor', groupOpacity: 1 };
    expect(resolve(byId('bd-p'))).toMatchObject(card);
    expect(resolve(byId('bd-g'))).toMatchObject(card);
  });

  it('an opaque opacity: 0.5 card over a dark body keeps walking and composites over the body', () => {
    document.body.style.backgroundColor = 'rgb(17, 24, 39)';
    page.innerHTML = `
      <div style="background-color: rgb(255, 255, 255); opacity: 0.5"><p id="bd-p">x</p></div>`;
    expect(backdropResolver(document)(byId('bd-p'))).toMatchObject({
      kind: 'color',
      color: 'rgb(136, 140, 147)',
      from: 'canvas',
      groupOpacity: 0.5,
    });
  });

  it('a translucent body is composited once over the Canvas colour, not twice', () => {
    document.body.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
    page.innerHTML = `<p id="bd-p">x</p>`;
    expect(backdropResolver(document)(byId('bd-p'))).toEqual({
      kind: 'color',
      color: 'rgb(128, 128, 128)',
      from: 'canvas',
      groupOpacity: 1,
    });
  });

  it("a slotted child resolves its slot's flat-tree colour, not its light-DOM host's", () => {
    page.innerHTML = `<div style="background-color: rgb(255, 255, 255)"><div id="bd-host"></div></div>`;
    const host = byId('bd-host');
    host.attachShadow({ mode: 'open' }).innerHTML =
      `<div style="background-color: rgb(17, 24, 39)"><slot></slot></div>`;
    const child = document.createElement('p');
    host.appendChild(child);
    expect(backdropResolver(document)(child)).toMatchObject({
      kind: 'color',
      color: 'rgb(17, 24, 39)',
      from: 'ancestor',
    });
  });

  it('a transparent open popover has no paint parent: its content escapes', () => {
    page.innerHTML = `
      <div style="background-color: rgb(17, 24, 39)">
        <div id="bd-pop" popover><p id="bd-p">x</p></div>
      </div>`;
    const pop = byId('bd-pop');
    const matches = pop.matches.bind(pop);
    // defineProperty: `matches` has type-predicate overloads a plain stub cannot satisfy.
    Object.defineProperty(pop, 'matches', {
      value: (selector: string) => selector === ':popover-open' || matches(selector),
    });
    const resolve = backdropResolver(document);
    expect(resolve(byId('bd-p'))).toEqual({ kind: 'unmeasured', reason: 'escapes' });
    expect(resolve(pop)).toEqual({ kind: 'unmeasured', reason: 'escapes' });
  });

  it('nothing painted under color-scheme: dark is the dark Canvas colour', () => {
    document.documentElement.style.colorScheme = 'dark';
    page.innerHTML = `<div><p id="bd-p">x</p></div>`;
    expect(backdropResolver(document)(byId('bd-p'))).toEqual({
      kind: 'color',
      color: 'rgb(18, 18, 18)',
      from: 'canvasDefault',
      groupOpacity: 1,
    });
  });

  it("500 siblings under one painted parent read that parent's style once", () => {
    page.innerHTML = `<div id="bd-parent" style="background-color: rgb(17, 24, 39)"></div>`;
    const parent = byId('bd-parent');
    const kids = Array.from({ length: 500 }, () => parent.appendChild(document.createElement('p')));
    const spy = vi.spyOn(window, 'getComputedStyle');
    try {
      const resolve = backdropResolver(document);
      for (const kid of kids) {
        expect(resolve(kid)).toMatchObject({ kind: 'color', color: 'rgb(17, 24, 39)' });
      }
      expect(spy.mock.calls.filter(([e]) => e === parent)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  // Review finding A1: the body is an ordinary layer when the root paints the canvas.
  it('a painted root does not hide a painted body: the body colour is the backdrop', () => {
    document.documentElement.style.backgroundColor = '#ffffff';
    document.body.style.backgroundColor = 'rgb(17, 24, 39)';
    page.innerHTML = `<p id="bd-p">x</p>`;
    expect(backdropResolver(document)(byId('bd-p'))).toEqual({
      kind: 'color',
      color: 'rgb(17, 24, 39)',
      from: 'ancestor',
      groupOpacity: 1,
    });
  });

  it('a painted root and a body gradient is image', () => {
    document.documentElement.style.backgroundColor = '#ffffff';
    document.body.style.backgroundImage = 'linear-gradient(red, blue)';
    page.innerHTML = `<p id="bd-p">x</p>`;
    expect(backdropResolver(document)(byId('bd-p'))).toEqual({
      kind: 'unmeasured',
      reason: 'image',
    });
  });

  it('a faded body over a painted root composites over the root and serves its opacity', () => {
    document.documentElement.style.backgroundColor = '#ffffff';
    document.body.style.backgroundColor = 'rgb(17, 24, 39)';
    document.body.style.opacity = '0.5';
    page.innerHTML = `<p id="bd-p">x</p>`;
    expect(backdropResolver(document)(byId('bd-p'))).toMatchObject({
      kind: 'color',
      color: 'rgb(136, 140, 147)',
      from: 'canvas',
      groupOpacity: 0.5,
    });
  });

  it('body and html opacity reach groupOpacity when the body colour is the canvas', () => {
    document.body.style.backgroundColor = 'rgb(17, 24, 39)';
    document.body.style.opacity = '0.5';
    document.documentElement.style.opacity = '0.8';
    page.innerHTML = `<p id="bd-p">x</p>`;
    expect(backdropResolver(document)(byId('bd-p'))).toMatchObject({
      kind: 'color',
      color: 'rgb(17, 24, 39)',
      from: 'canvas',
      groupOpacity: 0.4,
    });
  });

  // Review finding A4: an out-of-flow element over the canvas.
  it('a fixed overlay over the canvas escapes: scrolled content passes under it', () => {
    document.body.style.backgroundColor = 'rgb(17, 24, 39)';
    page.innerHTML = `<div id="bd-fixed" style="position: fixed"><p id="bd-p">x</p></div>`;
    const resolve = backdropResolver(document);
    expect(resolve(byId('bd-fixed'))).toEqual({ kind: 'unmeasured', reason: 'escapes' });
    expect(resolve(byId('bd-p'))).toEqual({ kind: 'unmeasured', reason: 'escapes' });
  });

  it('an absolute child of a relative wrapper over the canvas is measured over the canvas', () => {
    document.body.style.backgroundColor = 'rgb(17, 24, 39)';
    page.innerHTML = `
      <div id="bd-wrap" style="position: relative">
        <span id="bd-abs" style="position: absolute">x</span>
      </div>`;
    box(byId('bd-wrap'), 0, 0, 1280, 2000);
    box(byId('bd-abs'), 1500, 10, 50, 20);
    expect(backdropResolver(document)(byId('bd-abs'))).toEqual({
      kind: 'color',
      color: 'rgb(17, 24, 39)',
      from: 'canvas',
      groupOpacity: 1,
    });
  });

  // Review finding A5: every intermediate node's chain is memoised.
  it('50 nested wrappers with a paragraph at every depth resolve each ancestor once', () => {
    page.innerHTML = `<div id="bd-top" style="background-color: rgb(17, 24, 39)"></div>`;
    let at = byId('bd-top');
    const paragraphs: HTMLElement[] = [];
    for (let i = 0; i < 49; i++) {
      paragraphs.push(at.appendChild(document.createElement('p')));
      at = at.appendChild(document.createElement('div'));
    }
    paragraphs.push(at.appendChild(document.createElement('p')));
    const resolve = backdropResolver(document);
    for (const p of [...paragraphs].reverse()) {
      expect(resolve(p)).toMatchObject({ kind: 'color', color: 'rgb(17, 24, 39)' });
    }
    // bd-top plus its 49 nested wrappers: 50 chains, each computed once.
    expect(resolve.resolvedNodes).toBe(50);
  });

  // Review finding R2: a faded PAINTED ancestor is composited exactly, through the chain map.
  /** Premultiplied [r, g, b, a], channels 0-255, alpha 0-1. */
  type P = [number, number, number, number];
  const pm = (r: number, g: number, b: number, a = 1): P => [r * a, g * a, b * a, a];
  const overP = (top: P, under: P): P => top.map((v, i) => v + under[i] * (1 - top[3])) as P;
  const fadeP = (v: P, o: number): P => v.map((x) => x * o) as P;
  const measure = (element: HTMLElement, styles: Record<string, string>) =>
    measureElementContrast(
      el(
        'x',
        'paragraph',
        { x: 0, y: 0, width: 100, height: 20 },
        { tagName: 'p', backdrop: backdropResolver(document)(element) },
        { backgroundColor: 'rgba(0, 0, 0, 0)', ...styles }
      )
    );

  it('black text in a white opacity: 0.5 card on a black page measures as it renders (5.28:1)', () => {
    document.body.style.backgroundColor = 'rgb(0, 0, 0)';
    page.innerHTML = `
      <div style="background-color: rgb(255, 255, 255); opacity: 0.5"><p id="bd-p">x</p></div>`;
    // The card group: black text over white = black; at 0.5 over black = black.
    // The card's fill: white at 0.5 over black = 127.5.
    const reading = measure(byId('bd-p'), { color: 'rgb(0, 0, 0)' });
    expect(reading.kind).toBe('measured');
    if (reading.kind !== 'measured') return;
    expect(reading.text.r).toBeCloseTo(0, 3);
    expect(reading.under.r).toBeCloseTo(127.5, 3);
    expect(reading.ratio).toBeCloseTo(5.2808, 3);
  });

  it('nested opacity 0.5 inside 0.5 with fills at both levels composites exactly', () => {
    page.innerHTML = `
      <div style="background-color: rgb(200, 0, 0); opacity: 0.5">
        <div style="background-color: rgb(0, 0, 200); opacity: 0.5"><p id="bd-p">x</p></div>
      </div>`;
    const canvas = pm(255, 255, 255);
    const outer = pm(200, 0, 0);
    const inner = pm(0, 0, 200);
    const group = (content: P): P =>
      overP(fadeP(overP(fadeP(overP(content, inner), 0.5), outer), 0.5), canvas);
    const expectedText = group(pm(255, 255, 255)); // 241.25, 191.25, 191.25
    const expectedUnder = group([0, 0, 0, 0]); // 177.5, 127.5, 177.5
    const reading = measure(byId('bd-p'), { color: 'rgb(255, 255, 255)' });
    expect(reading.kind).toBe('measured');
    if (reading.kind !== 'measured') return;
    expect([reading.text.r, reading.text.g, reading.text.b]).toEqual(
      expectedText.slice(0, 3).map((v) => expect.closeTo(v, 2))
    );
    expect([reading.under.r, reading.under.g, reading.under.b]).toEqual(
      expectedUnder.slice(0, 3).map((v) => expect.closeTo(v, 2))
    );
  });

  it('the chain map is served only when the group is faded', () => {
    document.body.style.backgroundColor = 'rgb(0, 0, 0)';
    page.innerHTML = `
      <div style="background-color: rgb(255, 255, 255); opacity: 0.5"><p id="bd-faded">x</p></div>
      <div style="background-color: rgb(17, 24, 39)"><p id="bd-plain">x</p></div>`;
    const resolve = backdropResolver(document);
    const faded = resolve(byId('bd-faded'));
    const plain = resolve(byId('bd-plain'));
    expect(faded).toHaveProperty('map');
    expect(plain).not.toHaveProperty('map');
    // Payload per element, as /design/evaluate serialises it.
    expect(JSON.stringify(plain).length).toBeLessThan(100);
    expect(JSON.stringify(faded).length).toBeLessThanOrEqual(228);
  });

  // Review finding N1: the map is served at fixed precision, so a tiny
  // opacity cannot lengthen it with leading zeros.
  it('a near-invisible faded element serves its map at 6 decimals', () => {
    document.body.style.backgroundColor = 'rgb(0, 0, 0)';
    page.innerHTML = `
      <div style="background-color: rgba(1, 2, 3, 0.0123); opacity: 0.0117">
        <p id="bd-tiny" style="opacity: 0.0213">x</p>
      </div>`;
    const backdrop = backdropResolver(document)(byId('bd-tiny'));
    if (backdrop.kind !== 'color' || backdrop.map === undefined) throw new Error('no map');
    const entries = [...backdrop.map.m, ...backdrop.map.c];
    expect(entries.every((v) => Math.abs(v * 1e6 - Math.round(v * 1e6)) < 1e-6)).toBe(true);
    expect(entries.some((v) => Object.is(v, -0))).toBe(false);
    expect(JSON.stringify(backdrop).length).toBeLessThanOrEqual(228);
  });

  // Payload worst case: non-round nested opacities over translucent coloured fills.
  it('a faded element payload stays within the measured realistic worst case', () => {
    page.innerHTML = `
      <div style="background-color: rgba(201, 113, 7, 0.71); opacity: 0.83">
        <div style="background-color: rgba(123, 145, 167, 0.53); opacity: 0.37">
          <p id="bd-worst" style="opacity: 0.91">x</p>
        </div>
      </div>`;
    const backdrop = backdropResolver(document)(byId('bd-worst'));
    if (backdrop.kind !== 'color' || backdrop.map === undefined) throw new Error('no map');
    // Only the 3 rgb diagonal, the 3 alpha-column and the c entries can be
    // non-zero (a layer map scales each channel and adds the backdrop through
    // alpha). At 6 decimals the diagonal is in [0, 1], the alpha column in
    // [-255, 0] and c in [0, 255] (c[3] is 1), which bounds a faded payload
    // at 228 bytes.
    const { m } = backdrop.map;
    const free = new Set([0, 3, 5, 7, 10, 11]);
    expect(m.every((v, i) => free.has(i) || v === 0)).toBe(true);
    // Measured 225 bytes for this fixture (221 under a dark canvas); the
    // structural maximum is 228.
    expect(JSON.stringify(backdrop).length).toBeLessThanOrEqual(228);
  });

  // Review finding R3: an out-of-flow element outside ANY painted ancestor's box escapes.
  it('a tooltip positioned outside its translucent wrapper escapes; one inside is measured', () => {
    page.innerHTML = `
      <div id="bd-veil" style="background-color: rgba(0, 0, 0, 0.6)">
        <span id="bd-out" style="position: absolute">tip</span>
        <div id="bd-box" style="position: absolute"><p id="bd-deep">tip</p></div>
        <span id="bd-in" style="position: absolute">tip</span>
      </div>`;
    box(byId('bd-veil'), 0, 0, 100, 100);
    box(byId('bd-out'), 200, 200, 50, 20);
    box(byId('bd-box'), 200, 300, 50, 20);
    box(byId('bd-in'), 10, 10, 50, 20);
    const resolve = backdropResolver(document);
    expect(resolve(byId('bd-out'))).toEqual({ kind: 'unmeasured', reason: 'escapes' });
    expect(resolve(byId('bd-deep'))).toEqual({ kind: 'unmeasured', reason: 'escapes' });
    // Inside the veil: 0.6 black over the white Canvas = rgb(102, 102, 102).
    expect(resolve(byId('bd-in'))).toEqual({
      kind: 'color',
      color: 'rgb(102, 102, 102)',
      from: 'canvasDefault',
      groupOpacity: 1,
    });
  });

  // Review finding F2: one rect read per element per pass.
  it('20 absolute spans in a painted veil read the veil box once and each span box once', () => {
    page.innerHTML = `<div id="bd-veil" style="background-color: rgba(0, 0, 0, 0.6)"></div>`;
    const veil = byId('bd-veil');
    const reads = new Map<Element, number>();
    const counted = (node: Element, x: number, y: number, w: number, h: number) => {
      (node as HTMLElement).getBoundingClientRect = () => {
        reads.set(node, (reads.get(node) ?? 0) + 1);
        return new DOMRect(x, y, w, h);
      };
    };
    counted(veil, 0, 0, 1000, 1000);
    const spans = Array.from({ length: 20 }, (_, i) => {
      const span = veil.appendChild(document.createElement('span'));
      span.style.position = 'absolute';
      const inner = span.appendChild(document.createElement('b'));
      counted(span, 10, i * 20, 50, 20);
      return inner;
    });
    const resolve = backdropResolver(document);
    for (const inner of spans) {
      expect(resolve(inner)).toMatchObject({ kind: 'color', color: 'rgb(102, 102, 102)' });
      expect(resolve(inner.parentElement as Element)).toMatchObject({ kind: 'color' });
    }
    expect(reads.get(veil)).toBe(1);
    expect([...reads.values()].every((n) => n === 1)).toBe(true);
  });
});
