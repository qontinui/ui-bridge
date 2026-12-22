/**
 * `mintSnapshotIdentity` must name exactly what `createSnapshot` would, while
 * serializing nothing: `/vision/assert` attributes a reading with it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from './registry';
import { evaluateVisionAssertions } from '../vision/dom-assertions';

function mount(html: string): UIBridgeRegistry {
  document.body.innerHTML = html;
  const registry = new UIBridgeRegistry();
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-id]'))) {
    registry.registerElement(el.dataset.id!, el, { type: 'generic' });
  }
  return registry;
}

const PAGE = `
  <button data-id="plain">Save</button>
  <button data-id="icon" aria-label="Close"><svg></svg></button>
  <button data-id="pressed" aria-pressed="true">Bold</button>
  <button data-id="mixed" aria-pressed="mixed">Mixed</button>
  <div data-bridge-redact="true"><button data-id="secret" title="token abc">token abc</button></div>
  <canvas data-id="canvas"></canvas>
`;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('mintSnapshotIdentity', () => {
  it('matches createSnapshot over redacted, icon-only, aria-pressed and geometry rows', () => {
    const registry = mount(PAGE);
    registry.registerElement('entity', document.querySelector('canvas')!, {
      type: 'generic',
      geometry: () => ({
        rect: { x: 0, y: 0, width: 10, height: 10 },
        visible: true,
        inViewport: true,
      }),
    });
    const minted = registry.mintSnapshotIdentity();
    expect(registry.getLastSnapshotIdentity()).toEqual(minted);
    const snapshot = registry.createSnapshot();
    expect(snapshot.elements.length).toBe(7);
    expect(minted.snapshotId).toBe(snapshot.snapshotId);
    expect(minted.signature).toEqual(snapshot.signature);
  });

  it('takes a real snapshot when a custom enricher may rewrite the elements', () => {
    const registry = mount(PAGE);
    registry.registerSnapshotEnricher('drop', ({ snapshotSoFar }) => ({
      elements: snapshotSoFar.elements.slice(1),
    }));
    expect(registry.mintSnapshotIdentity().snapshotId).toBe(registry.createSnapshot().snapshotId);
  });

  it('attributes an assertion without serializing the registry', () => {
    const registry = mount(PAGE);
    const full = vi.spyOn(registry, 'createSnapshot');
    const states = registry.getAllElements().map((el) => vi.spyOn(el, 'getState'));
    const res = evaluateVisionAssertions(registry, {
      assertions: [{ type: 'no_overlap', elements: ['plain', 'icon'] }],
    });
    expect(full).not.toHaveBeenCalled();
    for (const spy of states) expect(spy).not.toHaveBeenCalled();
    expect(res.provenance.source).toEqual({
      snapshotId: registry.createSnapshot().snapshotId,
    });
  });
});
