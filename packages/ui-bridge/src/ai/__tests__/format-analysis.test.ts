/**
 * `analyzeFormat` over a literal table.
 *
 * Plan 2026-11-23-ui-bridge-measures-information-density-as-reach-per-role-and-plans-the-change,
 * Phase 0. A dotted date used to be classified as a phone, so the
 * `DD.MM.YYYY` pattern was unreachable; a decimal-comma number was text, and
 * once it is a number its pattern must name its own separators.
 */

import { describe, it, expect } from 'vitest';
import { analyzeFormat, compareFormats } from '../format-analysis';

describe('analyzeFormat', () => {
  const PATTERNS: Array<[string, string, string]> = [
    ['16.10.2026', 'date', 'DD.MM.YYYY'],
    ['2026-10-16', 'date', 'YYYY-MM-DD'],
    ['16-10-2026', 'date', 'DD-MM-YYYY'],
    ['1.234,56', 'number', '#.###,##'],
    ['1,234.56', 'number', '#,###.##'],
    ['(555) 123-4567', 'phone', '(###) ###-####'],
    ['-$5.00', 'currency', '$#.##'],
    ['12/25/2026', 'date', 'MM/DD/YYYY'],
    ['25/12/2026', 'date', 'DD/MM/YYYY'],
    ['12-25-2026', 'date', 'MM-DD-YYYY'],
    ['05-06-2026', 'date', 'DD-MM-YYYY'],
    // the pattern carries every group: a lone `.` is a decimal point, two
    // `.` are thousands, and lakh grouping differs from western grouping
    ['1.234', 'number', '#.###'],
    ['1.234.567', 'number', '#.###.###'],
    ['12,34,567', 'number', '#,##,###'],
    ['1,234,567', 'number', '#,###,###'],
  ];

  it.each(PATTERNS)('reads %j as %s with pattern %j', (value, dataType, pattern) => {
    const descriptor = analyzeFormat('el', 'Label', value);
    expect(descriptor.dataType).toBe(dataType);
    expect(descriptor.pattern).toBe(pattern);
  });

  it('analyzeFormat tells thousands-grouped 1.234.567 from decimal 1.234', () => {
    expect(analyzeFormat('a', 'Total', '1.234').pattern).toBe('#.###');
    expect(analyzeFormat('b', 'Total', '1.234.567').pattern).toBe('#.###.###');
  });
});

describe('compareFormats', () => {
  const strict = { lenientFormatting: false };
  /** The mismatches for one label shown as `source` on one page and `target` on the other. */
  const compare = (source: string, target: string) =>
    compareFormats(
      [analyzeFormat('s', 'Amount', source)],
      [analyzeFormat('t', 'Amount', target)],
      strict
    );

  it('compareFormats does not mismatch values that differ only in magnitude', () => {
    expect(compare('999,500', '1,000,500')).toEqual([]);
    expect(compare('1.234,56', '1.234.567,89')).toEqual([]);
    expect(compare('1.234.567', '12.345.678')).toEqual([]);
  });

  it('compareFormats reports decimal 1.234 against thousands-grouped 1.234.567 as an error', () => {
    const mismatches = compare('1.234', '1.234.567');
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0].severity).toBe('error');
    expect(mismatches[0].description).toBe(
      'Format differs: source uses "#.###", target uses "#.###.###"'
    );
  });

  it('compareFormats reports lakh 12,34,567 against western 1,234,567 as an error', () => {
    const mismatches = compare('12,34,567', '1,234,567');
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0].severity).toBe('error');
    expect(mismatches[0].description).toBe(
      'Format differs: source uses "#,##,###", target uses "#,###,###"'
    );
  });

  it('compareFormats does not mismatch 999 against 1,000', () => {
    expect(compare('999', '1,000')).toEqual([]);
  });

  it('compareFormats does not mismatch 12,345 against lakh 1,23,456', () => {
    expect(compare('12,345', '1,23,456')).toEqual([]);
  });

  it('compareFormats reports an ungrouped integer of four or more digits against a grouped one', () => {
    expect(compare('1234', '1,234')).toHaveLength(1);
    expect(compare('1234,56', '1.234,56')).toHaveLength(1);
    expect(compare('123456', '1,23,456')).toHaveLength(1);
  });

  it('compareFormats reports thousands 1,234 against decimal 1.234', () => {
    expect(compare('1,234', '1.234')).toHaveLength(1);
  });

  it('compareFormats reports 1,234.56 against 1.234,56', () => {
    expect(compare('1,234.56', '1.234,56')).toHaveLength(1);
  });

  it('compareFormats names the separators when decimal-comma 0,123 and thousands 1,234 share a pattern', () => {
    const mismatches = compare('0,123', '1,234');
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0].description).toBe(
      'Format differs: source uses "#,###" (decimal ","), target uses "#,###" (thousands ",")'
    );
  });

  it('compareFormats does not mismatch an ambiguous hyphen date against a month-first one', () => {
    expect(compare('05-06-2026', '12-25-2026')).toEqual([]);
  });

  it('compareFormats does not mismatch an ambiguous slash date against a day-first one', () => {
    expect(compare('05/06/2026', '25/12/2026')).toEqual([]);
  });

  it('compareFormats reports day-first 13-05-2026 against month-first 12-25-2026', () => {
    const mismatches = compare('13-05-2026', '12-25-2026');
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0].description).toBe(
      'Format differs: source uses "DD-MM-YYYY", target uses "MM-DD-YYYY"'
    );
  });

  it('compareFormats reports unpadded hyphen dates 13-5-2026 and 5-13-2026 in opposite orders', () => {
    expect(compare('13-5-2026', '5-13-2026')).toHaveLength(1);
  });

  it('compareFormats reports two-digit-year dates 13/5/26 and 5/13/26 in opposite orders', () => {
    expect(compare('13/5/26', '5/13/26')).toHaveLength(1);
  });

  it('compareFormats does not mismatch ambiguous 5/6/26 against month-first 5/13/26', () => {
    expect(compare('5/6/26', '5/13/26')).toEqual([]);
  });

  it('compareFormats reports ambiguous dates written with different separators', () => {
    expect(compare('05.06.2026', '05-06-2026')).toHaveLength(1);
  });

  it('compareFormats reports a day/month pattern pair whose example shows no order', () => {
    const date = (pattern: string, example: string) => ({
      elementId: pattern,
      label: 'Due',
      dataType: 'date' as const,
      pattern,
      example,
    });
    const mismatches = compareFormats(
      [date('DD-MM-YYYY', 'soon')],
      [date('MM-DD-YYYY', '12-25-2026')],
      strict
    );
    expect(mismatches).toHaveLength(1);
  });

  it('compareFormats reports lakh currency ₹12,34,567 against western ₹1,234,567', () => {
    const mismatches = compare('₹12,34,567', '₹1,234,567');
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0].description).toBe(
      'Format differs: source uses "$#,##,###", target uses "$#,###,###"'
    );
  });

  it('compareFormats reports a leading currency symbol against a trailing one', () => {
    expect(compare('$1,234.56', '1,234.56 $')).toHaveLength(1);
  });

  it('compareFormats reports 123,456 against lakh 1,23,456, as number and as currency', () => {
    expect(compare('123,456', '1,23,456')).toHaveLength(1);
    expect(compare('\u20b9123,456', '\u20b91,23,456')).toHaveLength(1);
  });

  it('compareFormats reports western 999,999 against lakh 1,00,000', () => {
    expect(compare('999,999', '1,00,000')).toHaveLength(1);
  });

  it('compareFormats names each order when day-first 13-5-2026 and month-first 5-13-2026 share a pattern', () => {
    const mismatches = compare('13-5-2026', '5-13-2026');
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0].description).toBe(
      'Format differs: source uses "date" (day first), target uses "date" (month first)'
    );
  });

  it('compareFormats does not mismatch currency $999.00 against $1,000.00', () => {
    expect(compare('$999.00', '$1,000.00')).toEqual([]);
  });

  it('compareFormats still reports a different decimal count', () => {
    expect(compare('1,234.5', '1,234.56')).toHaveLength(1);
  });
});
