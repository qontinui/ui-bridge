/**
 * Format Analysis
 *
 * Analyzes the display format of data values and detects
 * format mismatches between source and target pages.
 */

import type { AIDiscoveredElement, DataType, FormatDescriptor, FormatMismatch } from './types';
import {
  classifyDataType,
  currencyBody,
  parseNumberForm,
  type NumberForm,
} from './data-extraction';

export interface FormatAnalysisConfig {
  /** Treat minor format differences (e.g., comma vs period for thousands) as warnings rather than errors */
  lenientFormatting: boolean;
}

export const DEFAULT_FORMAT_ANALYSIS_CONFIG: FormatAnalysisConfig = {
  lenientFormatting: true,
};

/**
 * The pattern of a parsed numeric amount: its separators and every group
 * after the leading one, so 1.234.567 (`#.###.###`) differs from decimal
 * 1.234 (`#.###`) and lakh 12,34,567 (`#,##,###`) from western 1,234,567
 * (`#,###,###`).
 */
function numberPattern(form: NumberForm): string {
  const thousands = form.thousands ?? '';
  const integer = '#' + form.groups.map((n) => thousands + '#'.repeat(n)).join('');
  const fraction = form.decimal ? form.decimal + '#'.repeat(form.decimals) : '';
  return integer + fraction;
}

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
      // The amount reads exactly as a number does (group-aware: ₹12,34,567
      // is `$#,##,###`, $1,234,567 is `$#,###,###`).
      const body = currencyBody(trimmed);
      const form = body === null ? null : parseNumberForm(body);
      let pattern = hasLeadingSymbol ? '$' : '';
      if (form) {
        pattern += numberPattern(form);
      } else {
        const usesCommaThousands = /\d{1,3}(,\d{3})+/.test(trimmed);
        const usesPeriodThousands = /\d{1,3}(\.\d{3})+,/.test(trimmed);
        if (usesCommaThousands) pattern += '#,###';
        else if (usesPeriodThousands) pattern += '#.###';
        else pattern += '#';
        if (/\.\d{2}$/.test(trimmed)) pattern += '.##';
        else if (/,\d{2}$/.test(trimmed)) pattern += ',##';
      }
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
      if (form) return numberPattern(form);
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
 * `short` (three digits or fewer, too small to need a separator, so any
 * style), `ungrouped` (four or more digits written with no separator),
 * `three` (one group of three after a leading group of one or two digits,
 * which western and lakh grouping both write), `western` (two or more groups
 * of three, or one after a leading group of three) or `lakh` (a group of two
 * before the final three).
 */
type GroupingStyle = 'short' | 'ungrouped' | 'three' | 'western' | 'lakh';

function groupingStyle(form: NumberForm): GroupingStyle {
  const { groups } = form;
  if (groups.length === 0) {
    const integerDigits = String(Math.trunc(Math.abs(form.value))).length;
    return integerDigits <= 3 ? 'short' : 'ungrouped';
  }
  if (groups.some((n) => n === 2)) return 'lakh';
  // One group of three after a leading group of one or two digits (1,234,
  // 12,345) is how both styles write it; after a leading group of three
  // (123,456) it is western, since lakh writes that 1,23,456.
  if (groups.length === 1) return form.leading === 3 ? 'western' : 'three';
  return 'western';
}

/**
 * Two styles agree when one of them does not show a style (`short`), when a
 * lone group of three meets either grouped style, or when they are equal.
 */
function stylesAgree(a: GroupingStyle, b: GroupingStyle): boolean {
  if (a === 'short' || b === 'short' || a === b) return true;
  const grouped = (s: GroupingStyle) => s === 'three' || s === 'western' || s === 'lakh';
  return (a === 'three' && grouped(b)) || (b === 'three' && grouped(a));
}

/**
 * The order a d-d-y date example shows: `day` when its first field cannot be
 * a month, `month` when its second cannot, `either` when both fields are 12
 * or less, `null` when the example is not that form.
 */
function dateFieldOrder(example: string): 'day' | 'month' | 'either' | null {
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}$/.exec(example.trim());
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a > 12) return 'day';
  if (b > 12) return 'month';
  return 'either';
}

/**
 * Whether two date descriptors are written in the same format. Two patterns
 * that differ only in the order of day and month (`DD-MM-YYYY` and
 * `MM-DD-YYYY`, `DD/MM/YYYY` and `MM/DD/YYYY`) match unless both examples
 * show their order and the orders differ: an app showing 05-06-2026 and
 * 12-25-2026 is one month-first app, while 13-05-2026 against 12-25-2026 is
 * two orders.
 */
function sameDateFormat(source: FormatDescriptor, target: FormatDescriptor): boolean {
  const a = dateFieldOrder(source.example);
  const b = dateFieldOrder(target.example);
  // Two definite, different orders differ even under one pattern: unpadded
  // and two-digit-year forms (13-5-2026 and 5-13-2026 are both `date`,
  // 13/5/26 and 5/13/26 both `M/D/YY`) do not name their order.
  const definite = (o: typeof a) => o === 'day' || o === 'month';
  if (definite(a) && definite(b) && a !== b) return false;
  if (source.pattern === target.pattern) return true;
  // Patterns that differ only in day/month order: the orders already agree
  // (the check above), so they match when both examples show a d-d-y form.
  const orderless = (p: string) => p.replace(/DD|MM/g, 'NN');
  if (orderless(source.pattern) !== orderless(target.pattern)) return false;
  return a !== null && b !== null;
}

/**
 * The parsed amount of a number or currency descriptor (a currency's amount
 * without its symbol), or `null` for any other type or an unparsable example.
 */
function amountForm(descriptor: FormatDescriptor): NumberForm | null {
  const text = descriptor.example.trim();
  if (descriptor.dataType === 'number') return parseNumberForm(text);
  if (descriptor.dataType !== 'currency') return null;
  const body = currencyBody(text);
  return body === null ? null : parseNumberForm(body);
}

/** Where a currency pattern puts its symbol (`$` marks it): `lead`, `trail`, both or neither. */
function symbolSides(pattern: string): string {
  return `${pattern.startsWith('$') ? 'lead' : ''}|${pattern.endsWith('$') ? 'trail' : ''}`;
}

/**
 * Whether two descriptors of one field are written in the same format.
 *
 * A number's `pattern` names how many groups it has, which is magnitude, not
 * format, so numbers compare only what BOTH values show: the grouping style
 * when both show one (see `stylesAgree`), the thousands separator when both
 * have one, and always the decimal separator and the number of decimals. So
 * 999,500 and 1,000,500 match, as do 999 and 1,000, 1.234,56 and
 * 1.234.567,89, and on a lakh page 12,345 and 1,23,456; ungrouped 1234 and
 * 1,234 do not, nor do decimal 1.234 (a `.` decimal) and 1.234.567 (`.`
 * thousands), lakh 12,34,567 and western 1,234,567, or 1,234.5 and 1,234.56.
 * A currency amount follows the same rules, plus the side its symbol is on
 * ($999.00 and $1,000.00 match; ₹12,34,567 and ₹1,234,567 do not). Dates
 * compare by `sameDateFormat`. `pattern` stays the descriptive form a caller
 * reads. Every other type, and an amount whose example does not parse,
 * compares by `pattern`.
 */
function sameFormat(source: FormatDescriptor, target: FormatDescriptor): boolean {
  if (source.dataType === 'date') return sameDateFormat(source, target);
  const a = amountForm(source);
  const b = amountForm(target);
  if (!a || !b) return source.pattern === target.pattern;
  // A currency symbol before or after the amount is format, not magnitude.
  if (symbolSides(source.pattern) !== symbolSides(target.pattern)) return false;
  if (a.decimal !== b.decimal || a.decimals !== b.decimals) return false;
  if (a.thousands && b.thousands && a.thousands !== b.thousands) return false;
  return stylesAgree(groupingStyle(a), groupingStyle(b));
}

/**
 * One side of a format-mismatch message. Two numbers can share a pattern and
 * still differ (decimal-comma 0,123 and thousands 1,234 are both `#,###`), so
 * then each side also names its separators; two dates can share one too
 * (13-5-2026 and 5-13-2026 are both `date`), so then each names its order.
 */
function describeFormat(descriptor: FormatDescriptor, other: FormatDescriptor): string {
  const quoted = `"${descriptor.pattern}"`;
  if (descriptor.pattern !== other.pattern) return quoted;
  if (descriptor.dataType === 'date') {
    const order = dateFieldOrder(descriptor.example);
    if (order === 'day') return `${quoted} (day first)`;
    if (order === 'month') return `${quoted} (month first)`;
    return quoted;
  }
  const form = amountForm(descriptor);
  if (!form) return quoted;
  const parts: string[] = [];
  if (form.thousands) parts.push(`thousands "${form.thousands}"`);
  if (form.decimal) parts.push(`decimal "${form.decimal}"`);
  return `${quoted} (${parts.length > 0 ? parts.join(', ') : 'no separators'})`;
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
        description: `Format differs: source uses ${describeFormat(source, target)}, target uses ${describeFormat(target, source)}`,
      });
    }
  }

  return mismatches;
}
