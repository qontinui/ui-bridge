/**
 * #373's `/design/style-guide/infer` and `/design/tokens/drift` keep their
 * output byte-for-byte after the shared collector (`collectSamples`) was
 * extended for `/design/compare`'s live capture (rects, registry labels and
 * structure — plan
 * 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style,
 * D2 "The collector refactor is shared, not forked").
 *
 * The golden files were written by the collector BEFORE that refactor; a
 * change to what infer or drift answer fails here.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diffRegisteredDesignTokens, inferRegisteredStyleGuide } from '../style-inference-request';
import type { QualityElementSource } from '../quality-request';

function stable(r: { timestamp: number; durationMs: number }): string {
  const { timestamp: _t, durationMs: _d, ...rest } = r;
  return JSON.stringify(rest, null, 2) + '\n';
}

describe('style inference collector parity (#373 output pinned)', () => {
  let container: HTMLDivElement;
  let sources: QualityElementSource[];

  function add(
    id: string,
    tag: string,
    style: string,
    text: string,
    label?: string
  ): QualityElementSource {
    const el = document.createElement(tag);
    el.setAttribute('style', style);
    el.textContent = text;
    container.appendChild(el);
    return { id, label, type: tag === 'button' ? 'button' : 'generic', element: el };
  }

  beforeEach(() => {
    document.documentElement.style.setProperty('--brand', '#4a90d9');
    container = document.createElement('div');
    container.setAttribute('style', 'background-color: rgb(250, 250, 250); padding-top: 24px');
    document.body.appendChild(container);
    sources = [
      add(
        'title',
        'h1',
        'color: rgb(17, 17, 17); font-size: 32px; font-weight: 700; line-height: 40px; margin-bottom: 16px',
        'Pricing',
        'Pricing'
      ),
      add(
        'lead',
        'p',
        'color: rgb(68, 68, 68); font-size: 16px; line-height: 24px; margin-bottom: 8px',
        'Plans for every team'
      ),
      add(
        'cta',
        'button',
        'color: rgb(255, 255, 255); background-color: rgb(74, 144, 217); border-radius: 8px; padding-top: 8px; padding-bottom: 8px; box-shadow: rgba(0, 0, 0, 0.2) 0px 2px 4px 0px',
        'Start',
        'Start'
      ),
      add(
        'card',
        'div',
        'background-color: rgb(255, 255, 255); border: 1px solid rgb(221, 221, 221); border-radius: 12px; padding-top: 16px; margin-top: 15px',
        'Card'
      ),
    ];
  });

  afterEach(() => {
    container.remove();
    document.documentElement.style.removeProperty('--brand');
  });

  it('infer (registered) is unchanged', async () => {
    await expect(stable(inferRegisteredStyleGuide(sources, { name: 'pin' }))).toMatchFileSnapshot(
      './__snapshots__/collector-parity.infer-registered.golden.txt'
    );
  });

  it('infer (document scope) is unchanged', async () => {
    await expect(
      stable(inferRegisteredStyleGuide([], { scope: 'document', maxElements: 3 }))
    ).toMatchFileSnapshot('./__snapshots__/collector-parity.infer-document.golden.txt');
  });

  it('drift (declared tokens) is unchanged', async () => {
    await expect(
      stable(
        diffRegisteredDesignTokens(
          sources,
          {
            tokens: {
              colors: { ink: 'rgb(17, 17, 17)', brand: '#4a90d9' },
              spacing: { sm: '8px', md: '16px' },
            },
          },
          null
        )
      )
    ).toMatchFileSnapshot('./__snapshots__/collector-parity.drift-tokens.golden.txt');
  });

  it('drift (page custom properties) is unchanged', async () => {
    await expect(
      stable(diffRegisteredDesignTokens(sources, { pageCustomPropertyPrefix: '--' }, null))
    ).toMatchFileSnapshot('./__snapshots__/collector-parity.drift-page.golden.txt');
  });
});
