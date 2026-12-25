/**
 * Element Identifier Tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  createElementIdentifier,
  getBestIdentifier,
  generateXPath,
  generateCSSSelector,
  findElementByIdentifier,
  elementMatchesIdentifier,
} from './element-identifier';
import { withSiblingIndexPass } from './sibling-index';

describe('element-identifier', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    container.id = 'test-container';
    document.body.appendChild(container);
  });

  afterEach(() => {
    document.body.removeChild(container);
  });

  describe('createElementIdentifier', () => {
    it('should create identifier without uiId (data-ui-id no longer used)', () => {
      const element = document.createElement('button');
      container.appendChild(element);

      const identifier = createElementIdentifier(element);

      expect(identifier.uiId).toBeUndefined();
    });

    it('should create identifier with data-testid', () => {
      const element = document.createElement('input');
      element.setAttribute('data-testid', 'email-input');
      container.appendChild(element);

      const identifier = createElementIdentifier(element);

      expect(identifier.testId).toBe('email-input');
    });

    it('should create identifier with id attribute', () => {
      const element = document.createElement('div');
      element.id = 'main-content';
      container.appendChild(element);

      const identifier = createElementIdentifier(element);

      expect(identifier.htmlId).toBe('main-content');
    });

    it('should generate xpath and css selector', () => {
      const element = document.createElement('button');
      element.className = 'btn primary';
      container.appendChild(element);

      const identifier = createElementIdentifier(element);

      expect(identifier.xpath).toBeDefined();
      expect(identifier.selector).toBeDefined();
    });

    it('should handle element without any identifying attributes', () => {
      const element = document.createElement('span');
      container.appendChild(element);

      const identifier = createElementIdentifier(element);

      expect(identifier.uiId).toBeUndefined();
      expect(identifier.testId).toBeUndefined();
      expect(identifier.htmlId).toBeUndefined();
      expect(identifier.xpath).toBeDefined();
      expect(identifier.selector).toBeDefined();
    });
  });

  describe('getBestIdentifier', () => {
    it('should return data-testid as highest priority', () => {
      const element = document.createElement('button');
      element.setAttribute('data-testid', 'test-button');
      element.id = 'button-id';
      container.appendChild(element);

      const best = getBestIdentifier(element);

      expect(best).toBe('test-button');
    });

    it('should return id when no data attributes', () => {
      const element = document.createElement('button');
      element.id = 'button-id';
      container.appendChild(element);

      const best = getBestIdentifier(element);

      expect(best).toBe('button-id');
    });

    it('should return CSS selector as fallback', () => {
      const element = document.createElement('button');
      element.className = 'btn-primary';
      container.appendChild(element);

      const best = getBestIdentifier(element);

      expect(best).toBeDefined();
      expect(best.length).toBeGreaterThan(0);
    });
  });

  describe('generateXPath', () => {
    it('should generate xpath for element with id', () => {
      const element = document.createElement('div');
      element.id = 'unique-id';
      container.appendChild(element);

      const xpath = generateXPath(element);

      expect(xpath).toContain('unique-id');
    });

    it('should generate positional xpath for nested elements', () => {
      const parent = document.createElement('div');
      const child1 = document.createElement('span');
      const child2 = document.createElement('span');
      parent.appendChild(child1);
      parent.appendChild(child2);
      container.appendChild(parent);

      const xpath = generateXPath(child2);

      expect(xpath).toBeDefined();
      expect(xpath.length).toBeGreaterThan(0);
    });

    it('should generate xpath for document.body', () => {
      const xpath = generateXPath(document.body);
      expect(xpath).toBe('/html/body');
    });
  });

  describe('generateCSSSelector', () => {
    it('should generate selector with id', () => {
      const element = document.createElement('button');
      element.id = 'my-btn';
      container.appendChild(element);

      const selector = generateCSSSelector(element);

      expect(selector).toBe('#my-btn');
    });

    it('should generate selector based on ancestor id when no direct identifier', () => {
      const element = document.createElement('button');
      element.className = 'btn primary large';
      container.appendChild(element);

      const selector = generateCSSSelector(element);

      // Implementation uses id-based selectors rather than classes
      // Container has id="test-container", so selector uses that as anchor
      expect(selector).toContain('#test-container');
      expect(selector).toContain('button');
    });

    it('should generate selector with data-testid', () => {
      const element = document.createElement('input');
      element.setAttribute('data-testid', 'email');
      container.appendChild(element);

      const selector = generateCSSSelector(element);

      expect(selector).toContain('[data-testid="email"]');
    });
  });

  describe('findElementByIdentifier', () => {
    it('should find element by data-testid string', () => {
      const element = document.createElement('input');
      element.setAttribute('data-testid', 'email-field');
      container.appendChild(element);

      const found = findElementByIdentifier('email-field', container);

      expect(found).toBe(element);
    });

    it('should find element by id string', () => {
      const element = document.createElement('div');
      element.id = 'my-element';
      container.appendChild(element);

      const found = findElementByIdentifier('my-element', container);

      expect(found).toBe(element);
    });

    it('should find element by CSS selector', () => {
      const element = document.createElement('button');
      element.className = 'submit-btn';
      container.appendChild(element);

      const found = findElementByIdentifier('.submit-btn', container);

      expect(found).toBe(element);
    });

    it('should return null for non-existent element', () => {
      const found = findElementByIdentifier('nonexistent', container);

      expect(found).toBeNull();
    });

    it('should find element by ElementIdentifier object', () => {
      const element = document.createElement('button');
      element.setAttribute('data-testid', 'target-btn');
      container.appendChild(element);

      const identifier = createElementIdentifier(element);
      const found = findElementByIdentifier(identifier, container);

      expect(found).toBe(element);
    });
  });

  describe('elementMatchesIdentifier', () => {
    it('should match element with same data-testid', () => {
      const element = document.createElement('input');
      element.setAttribute('data-testid', 'email');
      container.appendChild(element);

      expect(elementMatchesIdentifier(element, 'email')).toBe(true);
    });

    it('should not match element with different identifier', () => {
      const element = document.createElement('button');
      element.setAttribute('data-testid', 'btn-1');
      container.appendChild(element);

      expect(elementMatchesIdentifier(element, 'btn-2')).toBe(false);
    });

    it('should match element by ElementIdentifier object', () => {
      const element = document.createElement('button');
      element.setAttribute('data-testid', 'target');
      container.appendChild(element);

      const identifier = createElementIdentifier(element);
      expect(elementMatchesIdentifier(element, identifier)).toBe(true);
    });
  });
});

describe('generateXPath anchored at an attribute', () => {
  const resolve = (xpath: string) =>
    document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE).singleNodeValue;

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('finds a unique anchor at any depth', () => {
    document.body.innerHTML =
      '<main><ul data-testid="orders"><li></li><li><b></b></li></ul></main>';
    const b = document.querySelector('b')!;
    expect(generateXPath(b)).toBe('//ul[@data-testid="orders"]/li[2]/b');
    expect(resolve(generateXPath(b))).toBe(b);
  });

  it.each(['data-testid', 'id'])('walks past a repeated %s to name one element', (attribute) => {
    document.body.innerHTML = `<div ${attribute}="row"><b></b></div><div ${attribute}="row"><b></b></div>`;
    for (const node of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
      const xpath = generateXPath(node);
      expect(xpath).not.toContain('@');
      expect(resolve(xpath)).toBe(node);
    }
    withSiblingIndexPass(() => {
      const second = document.body.querySelectorAll('b')[1];
      expect(generateXPath(second)).toBe('/html/body/div[2]/b');
    });
  });
});

describe('generateXPath outside the light HTML tree', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('never gives a shadow-root element a path that finds a light-DOM one', () => {
    const markup = '<div id="panel" data-testid="panel"><button id="go"></button><b></b></div>';
    document.body.innerHTML = markup + '<section></section>';
    const shadow = document.querySelector('section')!.attachShadow({ mode: 'open' });
    shadow.innerHTML = markup;
    for (const node of Array.from(shadow.querySelectorAll<HTMLElement>('*'))) {
      const found = document.evaluate(
        generateXPath(node),
        document,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE
      );
      expect(found.singleNodeValue).toBeNull();
    }
  });

  it('names an SVG element by local name, which a browser can match', () => {
    document.body.innerHTML = '<div><svg data-testid="icon"><g></g></svg></div>';
    const g = document.querySelector('g') as SVGElement;
    const xpath = generateXPath(g);
    expect(xpath).toBe('//*[local-name(.)="svg"][@data-testid="icon"]/*[local-name(.)="g"]');
    const found = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE);
    expect(found.singleNodeValue).toBe(g);
  });

  it('keeps the xpath fallback inside the root it was given', () => {
    document.body.innerHTML = '<ul data-testid="o"><li></li></ul><section></section>';
    const li = document.querySelector('li')!;
    const xpath = generateXPath(li);
    const elsewhere = document.querySelector('section')!;
    expect(findElementByIdentifier(xpath, elsewhere)).toBeNull();
    expect(findElementByIdentifier({ xpath, selector: '' }, elsewhere)).toBeNull();
    expect(findElementByIdentifier(xpath, li.parentElement!)).toBe(li);
    elsewhere.innerHTML = '<li></li>';
    expect(findElementByIdentifier('//li', elsewhere)).toBe(elsewhere.firstElementChild);
  });

  it('resolves an SVG element through the xpath fallback', () => {
    document.body.innerHTML = '<div><svg><g></g></svg></div>';
    const g = document.querySelector('g') as SVGElement;
    expect(findElementByIdentifier({ xpath: generateXPath(g), selector: '' })).toBe(g);
    expect(findElementByIdentifier(generateXPath(g))).toBe(g);
  });
});

describe('identifiers that would break a quoted attribute selector', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const odd = ['a"b', 'a\\b', 'a\nb'];

  it.each(['data-testid', 'data-awas-element'])('finds an element by an odd %s', (attribute) => {
    for (const value of odd) {
      const element = document.createElement('button');
      element.setAttribute(attribute, value);
      document.body.appendChild(element);

      expect(findElementByIdentifier(value)).toBe(element);
      const identifier = createElementIdentifier(element);
      expect(findElementByIdentifier(identifier)).toBe(element);
      expect(document.querySelector(generateCSSSelector(element))).toBe(element);
      element.remove();
    }
  });

  it('answers null, not a throw, for an odd identifier nothing carries', () => {
    for (const value of odd) expect(findElementByIdentifier(value)).toBeNull();
  });

  it('builds a resolvable path through an ancestor with an odd data-testid', () => {
    const parent = document.createElement('div');
    parent.setAttribute('data-testid', 'a"b');
    const child = document.createElement('span');
    parent.appendChild(child);
    document.body.appendChild(parent);

    expect(document.querySelector(generateCSSSelector(child))).toBe(child);
  });

  it.each(['a"b', 'a\'b"c', 'x" or "1"="1'])('quotes %j so the xpath stays valid', (value) => {
    for (const attribute of ['id', 'data-testid']) {
      const element = document.createElement('div');
      element.setAttribute(attribute, value);
      const child = element.appendChild(document.createElement('span'));
      document.body.appendChild(element);

      for (const node of [element, child]) {
        const xpath = generateXPath(node);
        const found = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE);
        expect(found.singleNodeValue).toBe(node);
      }
      element.remove();
    }
  });

  it('says an identifier that is no selector does not match, without throwing', () => {
    const element = document.createElement('div');
    element.id = 'z';
    expect(elementMatchesIdentifier(element, 'a"b')).toBe(false);
  });
});
