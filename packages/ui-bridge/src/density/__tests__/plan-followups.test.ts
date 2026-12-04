// @vitest-environment node
/**
 * The follow-ups recorded against density Phase 7 (edge 71913a47): proposals
 * merged across cells on their full id, the printed report derived from one
 * uncapped measurement, a control removed from inside a paragraph, a
 * `one-line` that cannot fit, the `orderedBy` refusals, and the `finder`
 * generator's name. Every expected value is a literal; every id and text is
 * synthetic.
 *
 * Plan: 2026-12-03-ui-bridge-density-release-1-followups-to-zero (Phase 2).
 */
import { describe, expect, it } from 'vitest';
import { applyDensityEdits } from '../edits';
import { capDensityMeasureReport, measureDensity } from '../measure';
import {
  DENSITY_GENERATORS,
  DensityPlanError,
  planDensity,
  type DensityPlanOptions,
  type DensityPlanReport,
} from '../plan';
import type { DensityCapture } from '../schema';
import { DENSITY_TEST_PRODUCER, type DensityTestElementSpec } from './fixtures/snapshot-builder';
import {
  PLAN_FLOORS,
  listPageElements,
  planCapture,
  planPageCapture,
  planTargets,
} from './fixtures/plan-page';

const AT = '2026-11-24T10:00:00.000Z';

function plan(captures: DensityCapture[], o: Partial<DensityPlanOptions> = {}): DensityPlanReport {
  return planDensity(captures, {
    producer: DENSITY_TEST_PRODUCER,
    targets: null,
    floors: PLAN_FLOORS,
    evaluatedAt: AT,
    ...o,
  });
}

/** A list page of five rows at `pitch`, captured at a viewport `width` px wide. */
function list(pitch: number, width: number): DensityCapture {
  return planCapture(listPageElements({ rows: 5, pitch, helpY: 600 }), {
    viewport: { viewportWidth: width },
  });
}

describe('plan follow-ups: proposals merged across cells', () => {
  it('a proposal found with the same edits in a later cell joins the matching suffixed proposal', () => {
    // Cell 1 pitches its rows from 48, cells 2 and 3 from 40: the pitch
    // proposal's edits differ from cell 1's and agree with each other.
    const report = plan([list(48, 1280), list(40, 1000), list(40, 1100)]);
    const pitches = report.proposals.list.filter((p) => p.generator === 'pitch');
    expect(pitches.map((p) => [p.id, p.evidence.length])).toEqual([
      ['pitch:repeat:app.list.row1', 1],
      ['pitch:repeat:app.list.row1@buyer @ 1000x800', 2],
    ]);
    expect(report.byGenerator.pitch).toBe(2);
  });

  it('two cells with one label and different edits get two distinct proposal ids', () => {
    const report = plan([list(48, 1280), list(40, 1280), list(44, 1280)]);
    const ids = report.proposals.list.filter((p) => p.generator === 'pitch').map((p) => p.id);
    expect(ids).toEqual([
      'pitch:repeat:app.list.row1',
      'pitch:repeat:app.list.row1@buyer @ 1280x800',
      'pitch:repeat:app.list.row1@buyer @ 1280x800#2',
    ]);
  });
});

describe('plan follow-ups: one measurement serves the full and the printed report', () => {
  it('a report capped after measuring equals the report measured at that cap', () => {
    const capture = planPageCapture({ promoY: 100, ordersY: 710, helpY: 1510 });
    const opts = { producer: DENSITY_TEST_PRODUCER, targets: planTargets(), evaluatedAt: AT };
    const full = measureDensity(capture, { ...opts, cap: Number.MAX_SAFE_INTEGER });
    const at1 = measureDensity(capture, { ...opts, cap: 1 });
    if (full.status !== 'measured' || at1.status !== 'measured')
      throw new Error('expected measured');
    expect(full.value.blocks.total).toBeGreaterThan(1);
    expect(capDensityMeasureReport(full.value, 1)).toEqual(at1.value);
    expect(at1.value.blocks).toMatchObject({ shown: 1, truncated: true });
  });

  it("a plan's cells are each capture's own report as measure prints it", () => {
    const capture = planPageCapture({ promoY: 100, ordersY: 710, helpY: 1510 });
    const report = plan([capture], { targets: planTargets() });
    const printed = measureDensity(capture, {
      producer: DENSITY_TEST_PRODUCER,
      targets: planTargets(),
      floors: PLAN_FLOORS,
      evaluatedAt: AT,
      captures: [capture],
    });
    expect(report.cells[0].observation).toEqual(printed);
  });
});

describe('plan follow-ups: removing a control inline in a paragraph', () => {
  const S = '/html/body/main/section';
  function page(holder: 'p' | 'div'): DensityTestElementSpec[] {
    return [
      {
        id: 'app.text',
        tag: holder,
        xpath: `${S}/${holder}[1]`,
        rect: [0, 100, 600, 20],
        text: holder === 'p' ? 'Read the guide before you start' : 'Guide',
      },
      {
        id: 'app.text.link',
        tag: holder === 'p' ? 'a' : 'button',
        category: 'interactive',
        href: '/guide',
        xpath: `${S}/${holder}[1]/${holder === 'p' ? 'a' : 'button'}`,
        rect: holder === 'p' ? [72, 100, 40, 20] : [0, 100, 80, 20],
        text: 'guide',
      },
      {
        id: 'app.next',
        tag: 'p',
        xpath: `${S}/${holder === 'p' ? 'p' : 'div'}[2]`,
        rect: [0, 130, 600, 20],
        text: 'The next paragraph',
      },
    ];
  }

  it('removing a link inline in a paragraph with text of its own frees no height', () => {
    const before = planCapture(page('p'));
    const after = applyDensityEdits(before, [{ op: 'remove', subject: ['app.text.link'] }]);
    if (!after.ok) throw new Error(JSON.stringify(after));
    const y = (id: string) => after.capture.items.find((i) => i.id === id)!.rect!.y;
    expect([y('app.text'), y('app.next')]).toEqual([100, 130]);
  });

  it('removing an input set on its own line below a label text frees its height', () => {
    // A label is phrasing content, but CSS can put its input on a line of its
    // own: the label's own text fills one line (100-120), the input starts at 124.
    const before = planCapture([
      {
        id: 'app.email',
        tag: 'label',
        xpath: `${S}/label`,
        rect: [0, 100, 600, 48],
        text: 'Email address',
      },
      {
        id: 'app.email.input',
        tag: 'input',
        role: 'textbox',
        category: 'interactive',
        xpath: `${S}/label/input`,
        rect: [0, 124, 300, 24],
        text: '',
      },
      {
        id: 'app.next',
        tag: 'p',
        xpath: `${S}/p`,
        rect: [0, 160, 600, 20],
        text: 'The next paragraph',
      },
    ]);
    const after = applyDensityEdits(before, [{ op: 'remove', subject: ['app.email.input'] }]);
    if (!after.ok) throw new Error(JSON.stringify(after));
    expect(after.capture.items.find((i) => i.id === 'app.next')!.rect!.y).toBeLessThan(160);
  });

  it('removing the only control of a div still frees its height', () => {
    // A div is flow content: what it holds may sit on lines of its own. Its
    // own text here is all inside the button, so nothing holds the line.
    const before = planCapture(page('div'));
    const after = applyDensityEdits(before, [{ op: 'remove', subject: ['app.text.link'] }]);
    if (!after.ok) throw new Error(JSON.stringify(after));
    expect(after.capture.items.find((i) => i.id === 'app.next')!.rect!.y).toBeLessThan(130);
  });
});

describe('plan follow-ups: the orderedBy refusals', () => {
  const capture = () => planPageCapture({ promoY: 100, ordersY: 710, helpY: 1510 });
  const refusal = (quantity: string, cell = 0): string => {
    try {
      plan([capture()], {
        targets: planTargets(),
        orderedBy: { quantity, direction: 'ascending', cell },
      });
    } catch (e) {
      if (e instanceof DensityPlanError) return e.message;
      throw e;
    }
    throw new Error('expected a refusal');
  };

  it('an orderedBy naming no density quantity says it is not a quantity id', () => {
    expect(refusal('answeredAt[9]')).toBe(
      'orderedBy names answeredAt[9], and answeredAt is not a density quantity id'
    );
  });

  it('an orderedBy on a quantity the cell holds no value of says it was not measured there', () => {
    expect(refusal('ask.first.scrollPx[ask=B9,kind=lookup]')).toBe(
      "orderedBy names ask.first.scrollPx[ask=B9,kind=lookup]: ask.first.scrollPx is a density quantity, but cell 0's report holds no value of it at that place, so it was not measured there and cannot order the proposals"
    );
  });

  it('an orderedBy on a cell that was not measured names the cell', () => {
    expect(refusal('cell.items', 3)).toBe(
      'orderedBy names cell 3, which was not measured (its observation is unknown or the cell does not exist), so no quantity of it can order the proposals'
    );
  });
});

describe('plan follow-ups: the finder generator', () => {
  it('the finder generator is named finder in DENSITY_GENERATORS and in proposal ids', () => {
    expect(DENSITY_GENERATORS).toEqual([
      'demote',
      'order',
      'pitch',
      'one-line',
      'chrome',
      'disclose',
      'finder',
      'dedupe',
    ]);
    const targets = planTargets([
      { id: 'B5', rank: 5, weight: 1, kind: 'lookup', answer: { ids: ['app.list.row20'] } },
    ]);
    const long = planCapture(listPageElements({ rows: 30, pitch: 48, helpY: 1700 }), { targets });
    const report = plan([long], { targets });
    expect(report.byGenerator.finder).toBe(1);
    expect(report.proposals.list.filter((p) => p.generator === 'finder').map((p) => p.id)).toEqual([
      'finder:repeat:app.list.row1',
    ]);
  });
});
