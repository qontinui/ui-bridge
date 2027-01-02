/**
 * The registry may hold two entries for one DOM node: an interactive one, and
 * one for its text, under two ids. `/design/evaluate` reads the node once, so
 * no metric compares it with itself.
 *
 * jsdom lays nothing out, so each element is given a box.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureQualityBaseline,
  collectDesignBatch,
  evaluateRegisteredQuality,
  type QualityElementSource,
} from '../quality-request';
import { category } from './quality/fixtures';

let root: HTMLElement;

const byId = (id: string) => document.getElementById(id) as HTMLElement;

beforeEach(() => {
  root = document.createElement('div');
  root.innerHTML = `
    <section id="list">
      <h2 id="title">Deliveries</h2>
      <p id="first">Every delivery of this order, with its invoice and the sum.</p>
      <p id="second">Nothing was returned in the month of March.</p>
      <p id="third">The warehouse opens at seven on weekdays.</p>
    </section>`;
  document.body.appendChild(root);
  Array.from(root.querySelectorAll<HTMLElement>('section, h2, p')).forEach((el, i) => {
    el.getBoundingClientRect = () =>
      i === 0 ? new DOMRect(0, 0, 700, 400) : new DOMRect(10, i * 60, 600, 24);
  });
});

afterEach(() => root.remove());

/** One entry, `dom-<id>`, as the scan of the page registers a node. */
const once = (...ids: string[]): QualityElementSource[] =>
  ids.map((id) => ({
    id: `dom-${id}`,
    type: 'generic',
    element: byId(id),
  }));

/** A second entry for its text, as the content scan adds it. */
const content = (...ids: string[]): QualityElementSource[] =>
  ids.map((id) => ({
    id: `content-${id}`,
    type: id === 'title' ? 'heading' : 'paragraph',
    label: `text of ${id}`,
    element: byId(id),
  }));

function evaluate(sources: QualityElementSource[], request: unknown = {}) {
  const { metrics, mergedEntries } = evaluateRegisteredQuality(sources, request, null);
  const rawOf = (id: string) => metrics.find((m) => m.metricId === id)?.rawData;
  return {
    mergedEntries,
    grids: rawOf('spacingConsistency')?.grids,
    repeated: category(rawOf('informationDensity'), 'redundantText').hits.map((h) => h.elementIds),
    leaves: rawOf('elementDensity')?.leafCount,
  };
}

describe('/design/evaluate reads a DOM node once', () => {
  const PARAGRAPHS = ['first', 'second', 'third'];

  it('texts with two entries each are no repetition, and no grid of two columns', () => {
    const doubled = evaluate([...once('list', ...PARAGRAPHS), ...content(...PARAGRAPHS)]);
    expect(doubled.repeated).toEqual([]);
    expect(doubled).toEqual({
      ...evaluate(once('list', ...PARAGRAPHS)),
      mergedEntries: {
        count: 3,
        elements: PARAGRAPHS.map((id) => ({
          elementId: `dom-${id}`,
          mergedIds: [`content-${id}`],
        })),
      },
    });
  });

  it('two elements with the same sentence are still a repetition', () => {
    byId('third').textContent = byId('first').textContent;
    const { repeated } = evaluate([...once('list', ...PARAGRAPHS), ...content(...PARAGRAPHS)]);
    expect(repeated).toEqual([['dom-first', 'dom-third']]);
  });

  it('the first entry stands for the node, with the first type and label that say something', () => {
    const { elements } = collectDesignBatch(
      [...once('list', 'title'), ...content('title')],
      undefined,
      { oncePerNode: true, structure: true }
    );
    expect(elements.map(({ elementId, type, label }) => ({ elementId, type, label }))).toEqual([
      { elementId: 'dom-list', type: 'generic', label: undefined },
      { elementId: 'dom-title', type: 'heading', label: 'text of title' },
    ]);
  });

  it('a child names the entry that stands for its parent', () => {
    const { elements } = collectDesignBatch(
      [...content('first'), ...once('list'), { ...once('list')[0], id: 'region-list' }],
      undefined,
      { oncePerNode: true, structure: true }
    );
    expect(elements.map((el) => [el.elementId, el.structure?.parentId])).toEqual([
      ['content-first', 'dom-list'],
      ['dom-list', undefined],
    ]);
  });

  it('a request that names only the second entry still reads the node', () => {
    const sources = [...once('first', 'second'), ...content('first', 'second')];
    const { leaves, mergedEntries } = evaluate(sources, { elementIds: ['content-first'] });
    expect({ leaves, mergedEntries }).toEqual({ leaves: 1, mergedEntries: undefined });
  });

  it('a baseline keeps every entry, so a diff finds each by its id', () => {
    const { elements } = captureQualityBaseline([...once('first'), ...content('first')], {});
    expect(elements.map((el) => el.elementId)).toEqual(['dom-first', 'content-first']);
  });
});
