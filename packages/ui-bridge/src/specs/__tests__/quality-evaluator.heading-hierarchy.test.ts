/**
 * Real SDK-registered headings carry `type: 'heading'` and a tag name, never a
 * `type: 'h2'`. Through the evaluator's own entry point, a page with an h1 and
 * an h2 must report a measured headingHierarchy score, not
 * `unmeasured: "fewer than 2 headings"` (plan
 * 2026-12-01-bauhaus-b2b-overview-b1-quality-regression, Phase 1).
 */

import { describe, expect, it } from 'vitest';
import { evaluateQuality } from '../quality-evaluator';
import { DESKTOP, el } from './quality/fixtures';

describe('evaluateQuality: headingHierarchy on real-shaped headings', () => {
  it('measures an h1 + h2 page registered as type "heading"', () => {
    const page = [
      el(
        'heading-1-bersicht',
        'heading',
        { x: 0, y: 0, width: 400, height: 40 },
        { tagName: 'h1', text: 'Übersicht' },
        { fontSize: '32px' }
      ),
      el(
        'heading-2-material-je-projekt',
        'heading',
        { x: 0, y: 60, width: 400, height: 30 },
        { tagName: 'h2', text: 'Material je Projekt' },
        { fontSize: '24px' }
      ),
    ];
    const report = evaluateQuality(page, DESKTOP, 'general');
    const m = report.metrics.find((x) => x.metricId === 'headingHierarchy')!;
    expect(m.rawData?.unmeasured).toBeUndefined();
    expect(m.score).toBe(100);
  });
});
