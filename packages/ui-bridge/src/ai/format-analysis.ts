/**
 * Format Analysis
 *
 * Analyzes the display format of data values and detects
 * format mismatches between source and target pages.
 */

import type { AIDiscoveredElement, DataType, FormatDescriptor, FormatMismatch } from './types';
import { classifyDataType, parseNumberForm } from './data-extraction';

export interface FormatAnalysisConfig {
  /** Treat minor format differences (e.g., comma vs period for thousands) as warnings rather than errors */
  lenientFormatting: boolean;
}

export const DEFAULT_FORMAT_ANALYSIS_CONFIG: FormatAnalysisConfig = {
  lenientFormatting: true,
};

/**
 * Detect the format pattern of a value.
 */
export function detectFormatPattern(value: string, dataType: DataType): string {
  const trimmed = value.trim();

  switch (dataType) {
    case 'currency': {
      // Detect currency symbol position and thousand/decimal separators
      const hasLeadingSymbol = /^-?\s?[£$€¥₹]/.test(trimmed);
      const hasTrailingSymbol = /[£$€¥₹]$/.test(trimmed);
      const usesCommaThousands = /\d{1,3}(,\d{3})+/.test(trimmed);
      const usesPeriodThousands = /\d{1,3}(\.\d{3})+,/.test(trimmed);

      let pattern = hasLeadingSymbol ? '$' : '';
      if (usesCommaThousands) pattern += '#,###';
      else if (usesPeriodThousands) pattern += '#.###';
      else pattern += '#';

      if (/\.\d{2}$/.test(trimmed)) pattern += '.##';
      else if (/,\d{2}$/.test(trimmed)) pattern += ',##';

      if (hasTrailingSymbol) pattern += '$';
      return pattern;
    }

    case 'date': {
      if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return 'YYYY-MM-DD';
      // Month first, unless the first field cannot be a month (25/12/2026),
      // matching how normalizeValue reads the same value.
      if (/^(1[3-9]|[23]\d)\/(0[1-9]|1[0-2])\/\d{4}$/.test(trimmed)) return 'DD/MM/YYYY';
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return 'MM/DD/YYYY';
      if (/^\d{2}\.\d{2}\.\d{4}$/.test(trimmed)) return 'DD.MM.YYYY';
      // Day first, unless the second field cannot be a month (12-25-2026),
      // matching how normalizeValue reads the same value.
      if (/^(0[1-9]|1[0-2])-(1[3-9]|[23]\d)-\d{4}$/.test(trimmed)) return 'MM-DD-YYYY';
      if (/^\d{2}-\d{2}-\d{4}$/.test(trimmed)) return 'DD-MM-YYYY';
      if (/^\d{1,2}\/\d{1,2}\/\d{2}$/.test(trimmed)) return 'M/D/YY';
      if (/^\w{3,9}\s+\d{1,2},?\s+\d{4}$/.test(trimmed)) return 'Month DD, YYYY';
      return 'date';
    }

    case 'percentage':
      return /\s%$/.test(trimmed) ? '#.## %' : '#.##%';

    case 'number': {
      // Name the separators the value was written with, and every group
      // after the leading one: 1.234,56 is `#.###,##`, 1,234.56 is
      // `#,###.##`, 1.234.567 is `#.###.###` (not the decimal `#.###` of
      // 1.234), and lakh 12,34,567 is `#,##,###` (not western `#,###,###`).
      const form = parseNumberForm(trimmed);
      if (form) {
        const thousands = form.thousands ?? '';
        const integer = '#' + form.groups.map((n) => thousands + '#'.repeat(n)).join('');
        const fraction = form.decimal ? form.decimal + '#'.repeat(form.decimals) : '';
        return integer + fraction;
      }
      const hasCommas = /,/.test(trimmed);
      const decimalPlaces = trimmed.includes('.') ? trimmed.split('.')[1]?.length || 0 : 0;
      return (
        (hasCommas ? '#,###' : '#') + (decimalPlaces > 0 ? '.' + '#'.repeat(decimalPlaces) : '')
      );
    }

    case 'phone': {
      // Detect phone format
      if (/^\(\d{3}\)\s?\d{3}-\d{4}$/.test(trimmed)) return '(###) ###-####';
      if (/^\d{3}-\d{3}-\d{4}$/.test(trimmed)) return '###-###-####';
      if (/^\+\d/.test(trimmed)) return '+# ###...';
      return 'phone';
    }

    default:
      return dataType;
  }
}

/**
 * Analyze format of a single element's value.
 */
export function analyzeFormat(
  elementId: string,
  label: string,
  rawValue: string
): FormatDescriptor {
  const { type: dataType } = classifyDataType(rawValue);
  const pattern = detectFormatPattern(rawValue, dataType);

  return {
    elementId,
    label,
    dataType,
    pattern,
    example: rawValue.trim(),
  };
}

/**
 * Analyze formats for all data-bearing elements on a page.
 */
export function analyzePageFormats(elements: AIDiscoveredElement[]): FormatDescriptor[] {
  const descriptors: FormatDescriptor[] = [];

  for (const el of elements) {
    const rawValue = el.state?.value ?? el.state?.textContent ?? '';
    if (!rawValue) continue;

    const label = el.accessibleName || el.labelText || el.label || el.description || el.id;
    descriptors.push(analyzeFormat(el.id, label, rawValue));
  }

  return descriptors;
}

/**
 * How a number's integer part is grouped, as far as the value shows it:
 * `none` (no thousands separator, so any style), `three` (one group of three,
 * which western and lakh grouping both write), `western` (two or more groups
 * of three) or `lakh` (a group of two before the final three).
 */
type GroupingStyle = 'none' | 'three' | 'western' | 'lakh';

function groupingStyle(groups: number[]): GroupingStyle {
  if (groups.length === 0) return 'none';
  if (groups.some((n) => n === 2)) return 'lakh';
  return groups.length === 1 ? 'three' : 'western';
}

/** Two styles agree unless both are definite and differ. */
function stylesAgree(a: GroupingStyle, b: GroupingStyle): boolean {
  const definite = (s: GroupingStyle) => s === 'western' || s === 'lakh';
  return !definite(a) || !definite(b) || a === b;
}

/**
 * Whether two descriptors of one field are written in the same format.
 *
 * A number's `pattern` names how many groups it has, which is magnitude, not
 * format, so numbers compare only what BOTH values show: the grouping style
 * when both are definite about it, the thousands separator when both have
 * one, and always the decimal separator and the number of decimals. So
 * 999,500 and 1,000,500 match, as do 999 and 1,000, 1.234,56 and
 * 1.234.567,89, and on a lakh page 12,345 and 1,23,456; decimal 1.234 (a `.`
 * decimal) and 1.234.567 (`.` thousands) do not, nor do lakh 12,34,567 and
 * western 1,234,567, nor 1,234.5 and 1,234.56. `pattern` stays the
 * descriptive form a caller reads. Every other type, and a number whose
 * example does not parse, compares by `pattern`.
 */
function sameFormat(source: FormatDescriptor, target: FormatDescriptor): boolean {
  const a = source.dataType === 'number' ? parseNumberForm(source.example.trim()) : null;
  const b = target.dataType === 'number' ? parseNumberForm(target.example.trim()) : null;
  if (!a || !b) return source.pattern === target.pattern;
  if (a.decimal !== b.decimal || a.decimals !== b.decimals) return false;
  if (a.thousands && b.thousands && a.thousands !== b.thousands) return false;
  return stylesAgree(groupingStyle(a.groups), groupingStyle(b.groups));
}

/**
 * Compare formats between source and target descriptors with matching labels.
 */
export function compareFormats(
  sourceFormats: FormatDescriptor[],
  targetFormats: FormatDescriptor[],
  config: FormatAnalysisConfig = DEFAULT_FORMAT_ANALYSIS_CONFIG
): FormatMismatch[] {
  const mismatches: FormatMismatch[] = [];

  // Index target by label
  const targetByLabel = new Map<string, FormatDescriptor>();
  for (const t of targetFormats) {
    targetByLabel.set(t.label.toLowerCase(), t);
  }

  for (const source of sourceFormats) {
    const target = targetByLabel.get(source.label.toLowerCase());
    if (!target) continue; // No matching field in target

    // Same data type?
    if (source.dataType !== target.dataType) {
      mismatches.push({
        label: source.label,
        sourceFormat: source,
        targetFormat: target,
        severity: 'error',
        description: `Data type mismatch: source is ${source.dataType}, target is ${target.dataType}`,
      });
      continue;
    }

    // Same format? Numbers compare by what both values show (sameFormat).
    if (!sameFormat(source, target)) {
      const severity = config.lenientFormatting ? 'warning' : 'error';
      mismatches.push({
        label: source.label,
        sourceFormat: source,
        targetFormat: target,
        severity,
        description: `Format differs: source uses "${source.pattern}", target uses "${target.pattern}"`,
      });
    }
  }

  return mismatches;
}
