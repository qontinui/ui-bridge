/**
 * Hand-built comparable snapshots for the design-compare and style-fingerprint
 * tests. Every style value is spelled the way Chrome's `getComputedStyle`
 * serialises it (jsdom returns declared values instead): `rgb(…)` /
 * `rgba(…)` colours, a colour-first `outline`, a `0px none rgb(…)` border,
 * multi-layer Tailwind shadows with transparent placeholder layers, quoted
 * font families.
 *
 * Two token sets (`TOKENS_A`, `TOKENS_B`) and two layouts (`layoutOne`,
 * `layoutTwo`) combine into the four pages the tests compare.
 */

import type { ElementDesignData, ExtendedComputedStyles } from '../../core/types';
import {
  DESIGN_SNAPSHOT_SCHEMA,
  type CompareElement,
  type DesignCompareSnapshot,
} from '../design-snapshot';

export interface Tokens {
  text: string;
  muted: string;
  page: string;
  surface: string;
  accent: string;
  onAccent: string;
  border: string;
  footer: string;
  onFooter: string;
  card: string[];
  family: string;
  size: { small: string; body: string; h2: string; h1: string };
  lineHeight: { small: string; body: string; h2: string; h1: string };
  radius: { card: string; pill: string };
  shadow: { card: string };
  space: { sm: string; md: string; lg: string; xl: string };
}

/** A Tailwind-like light theme. */
export const TOKENS_A: Tokens = {
  text: 'rgb(17, 24, 39)',
  muted: 'rgb(75, 85, 99)',
  page: 'rgb(255, 255, 255)',
  surface: 'rgb(243, 244, 246)',
  accent: 'rgb(37, 99, 235)',
  onAccent: 'rgb(255, 255, 255)',
  border: 'rgb(229, 231, 235)',
  footer: 'rgb(17, 24, 39)',
  onFooter: 'rgb(255, 255, 255)',
  card: ['rgb(255, 255, 255)', 'rgb(255, 255, 255)', 'rgb(255, 255, 255)'],
  family:
    '"Inter var", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  size: { small: '14px', body: '16px', h2: '24px', h1: '36px' },
  lineHeight: { small: '20px', body: '24px', h2: '32px', h1: '40px' },
  radius: { card: '8px', pill: '9999px' },
  shadow: {
    card: 'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0.1) 0px 4px 6px -1px, rgba(0, 0, 0, 0.1) 0px 2px 4px -2px',
  },
  space: { sm: '8px', md: '16px', lg: '24px', xl: '48px' },
};

/** A different design language: warm serif, steeper type scale, soft deep shadows, round cards. */
export const TOKENS_B: Tokens = {
  text: 'rgb(127, 29, 29)',
  muted: 'rgb(180, 83, 9)',
  page: 'rgb(254, 249, 195)',
  surface: 'rgb(187, 247, 208)',
  accent: 'rgb(124, 58, 237)',
  onAccent: 'rgb(253, 224, 71)',
  border: 'rgb(244, 114, 182)',
  footer: 'rgb(30, 58, 138)',
  onFooter: 'rgb(253, 186, 116)',
  card: ['rgb(254, 215, 170)', 'rgb(165, 243, 252)', 'rgb(217, 249, 157)'],
  family: 'Georgia, "Times New Roman", serif',
  size: { small: '15px', body: '18px', h2: '32px', h1: '54px' },
  lineHeight: { small: '22px', body: '30px', h2: '40px', h1: '60px' },
  radius: { card: '20px', pill: '9999px' },
  shadow: {
    card: 'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(120, 53, 15, 0.3) 0px 20px 40px 0px',
  },
  space: { sm: '6px', md: '14px', lg: '22px', xl: '42px' },
};

/** Chrome's computed defaults for a static block box. */
export function chromeStyles(
  t: Tokens,
  overrides: Partial<Record<keyof ExtendedComputedStyles, string>> = {}
): Partial<Record<keyof ExtendedComputedStyles, string>> {
  const color = overrides.color ?? t.text;
  return {
    display: 'block',
    position: 'static',
    visibility: 'visible',
    opacity: '1',
    width: 'auto',
    height: 'auto',
    marginTop: '0px',
    marginRight: '0px',
    marginBottom: '0px',
    marginLeft: '0px',
    paddingTop: '0px',
    paddingRight: '0px',
    paddingBottom: '0px',
    paddingLeft: '0px',
    gap: 'normal',
    flexDirection: 'row',
    gridTemplateColumns: 'none',
    fontFamily: t.family,
    fontSize: t.size.body,
    fontWeight: '400',
    lineHeight: t.lineHeight.body,
    letterSpacing: 'normal',
    textTransform: 'none',
    color,
    backgroundColor: 'rgba(0, 0, 0, 0)',
    backgroundImage: 'none',
    border: `0px none ${color}`,
    borderRadius: '0px',
    boxShadow: 'none',
    outline: `${color} none 0px`,
    ...overrides,
  };
}

interface Node {
  id: string;
  type: string;
  role?: string;
  label?: string;
  rect: { x: number; y: number; width: number; height: number };
  styles: Partial<Record<keyof ExtendedComputedStyles, string>>;
  children?: Node[];
}

function flatten(node: Node, parentId?: string, out: CompareElement[] = []): CompareElement[] {
  const el: CompareElement = {
    elementId: node.id,
    type: node.type,
    rect: node.rect,
    styles: node.styles,
  };
  if (node.role) el.role = node.role;
  if (node.label) el.label = node.label;
  if (parentId) el.parentId = parentId;
  out.push(el);
  for (const c of node.children ?? []) flatten(c, node.id, out);
  return out;
}

function text(
  t: Tokens,
  id: string,
  type: string,
  label: string,
  rect: Node['rect'],
  size: keyof Tokens['size'],
  extra: Partial<Record<keyof ExtendedComputedStyles, string>> = {}
): Node {
  return {
    id,
    type,
    label,
    rect,
    styles: chromeStyles(t, {
      fontSize: t.size[size],
      lineHeight: t.lineHeight[size],
      fontWeight: size === 'h1' || size === 'h2' ? '700' : '400',
      marginBottom: size === 'body' ? t.space.md : '0px',
      ...extra,
    }),
  };
}

function button(
  t: Tokens,
  id: string,
  label: string,
  rect: Node['rect'],
  bg: string,
  fg: string
): Node {
  return {
    id,
    type: 'button',
    label,
    rect,
    styles: chromeStyles(t, {
      display: 'inline-flex',
      color: fg,
      backgroundColor: bg,
      fontWeight: '600',
      borderRadius: t.radius.pill,
      paddingTop: t.space.sm,
      paddingBottom: t.space.sm,
      paddingLeft: t.space.lg,
      paddingRight: t.space.lg,
    }),
  };
}

function header(t: Tokens, y: number): Node {
  return {
    id: 'header',
    type: 'header',
    role: 'banner',
    rect: { x: 0, y, width: 1280, height: 80 },
    styles: chromeStyles(t, {
      display: 'flex',
      paddingLeft: t.space.xl,
      paddingRight: t.space.xl,
      gap: t.space.lg,
    }),
    children: [
      {
        id: 'logo',
        type: 'link',
        label: 'Acme',
        rect: { x: 40, y: y + 24, width: 120, height: 32 },
        styles: chromeStyles(t, {
          fontWeight: '700',
          fontSize: t.size.h2,
          lineHeight: t.lineHeight.h2,
        }),
      },
      ...['Home', 'Pricing', 'Docs'].map(
        (label, i): Node => ({
          id: `nav-${i}`,
          type: 'link',
          label,
          rect: { x: 600 + i * 120, y: y + 28, width: 96, height: 24 },
          styles: chromeStyles(t, { color: t.muted }),
        })
      ),
      button(
        t,
        'signin',
        'Sign in',
        { x: 1120, y: y + 20, width: 120, height: 40 },
        t.accent,
        t.onAccent
      ),
    ],
  };
}

function hero(t: Tokens, y: number): Node {
  return {
    id: 'hero',
    type: 'section',
    rect: { x: 0, y, width: 1280, height: 400 },
    styles: chromeStyles(t, {
      backgroundColor: t.accent,
      color: t.onAccent,
      paddingTop: t.space.xl,
      paddingBottom: t.space.xl,
    }),
    children: [
      text(
        t,
        'hero-title',
        'h1',
        'Build faster interfaces',
        { x: 40, y: y + 80, width: 800, height: 48 },
        'h1',
        {
          color: t.onAccent,
        }
      ),
      text(
        t,
        'hero-lead',
        'p',
        'A toolkit for teams who ship every day.',
        { x: 40, y: y + 144, width: 700, height: 48 },
        'body',
        { color: t.onAccent }
      ),
      button(
        t,
        'hero-cta',
        'Get started',
        { x: 40, y: y + 220, width: 160, height: 48 },
        t.onAccent,
        t.accent
      ),
    ],
  };
}

const CARD_TITLES = ['Fast', 'Safe', 'Simple'];
const CARD_BODIES = [
  'Pages render in under a second.',
  'Every change is reviewed and tested.',
  'One command sets everything up.',
];

function card(t: Tokens, i: number, x: number, y: number): Node {
  return {
    id: `card-${i}`,
    type: 'article',
    rect: { x, y, width: 384, height: 200 },
    styles: chromeStyles(t, {
      backgroundColor: t.card[i],
      border: `1px solid ${t.border}`,
      borderRadius: t.radius.card,
      boxShadow: t.shadow.card,
      paddingTop: t.space.lg,
      paddingLeft: t.space.lg,
      paddingRight: t.space.lg,
      paddingBottom: t.space.lg,
    }),
    children: [
      text(
        t,
        `card-${i}-title`,
        'h3',
        CARD_TITLES[i],
        { x: x + 24, y: y + 24, width: 336, height: 32 },
        'h2',
        {
          fontWeight: '600',
        }
      ),
      text(
        t,
        `card-${i}-body`,
        'p',
        CARD_BODIES[i],
        { x: x + 24, y: y + 72, width: 336, height: 48 },
        'small',
        {
          color: t.muted,
        }
      ),
    ],
  };
}

function features(t: Tokens, y: number, columns: 2 | 3): Node {
  const positions =
    columns === 3
      ? [0, 1, 2].map((i) => ({ x: 40 + i * 408, y: y + 112 }))
      : [
          { x: 40, y: y + 112 },
          { x: 660, y: y + 112 },
          { x: 40, y: y + 336 },
        ];
  const height = columns === 3 ? 360 : 584;
  return {
    id: 'features',
    type: 'section',
    rect: { x: 0, y, width: 1280, height },
    styles: chromeStyles(t, {
      display: 'grid',
      gridTemplateColumns: columns === 3 ? '384px 384px 384px' : '600px 600px',
      gap: t.space.lg,
      paddingTop: t.space.xl,
      paddingBottom: t.space.xl,
    }),
    children: [
      text(
        t,
        'features-title',
        'h2',
        'Features',
        { x: 40, y: y + 48, width: 600, height: 32 },
        'h2'
      ),
      ...positions.map((p, i) => card(t, i, p.x, p.y)),
    ],
  };
}

function cta(t: Tokens, y: number): Node {
  return {
    id: 'cta',
    type: 'section',
    rect: { x: 0, y, width: 1280, height: 200 },
    styles: chromeStyles(t, { backgroundColor: t.surface, paddingTop: t.space.xl }),
    children: [
      text(
        t,
        'cta-title',
        'h2',
        'Ready to start?',
        { x: 40, y: y + 48, width: 600, height: 32 },
        'h2'
      ),
      button(
        t,
        'cta-button',
        'Contact sales',
        { x: 40, y: y + 104, width: 160, height: 48 },
        t.accent,
        t.onAccent
      ),
    ],
  };
}

function footer(t: Tokens, y: number, withCta: boolean): Node {
  const children: Node[] = [];
  if (withCta) {
    children.push(
      text(
        t,
        'cta-title',
        'h2',
        'Ready to start?',
        { x: 40, y: y + 32, width: 600, height: 32 },
        'h2',
        {
          color: t.onFooter,
        }
      ),
      button(
        t,
        'cta-button',
        'Contact sales',
        { x: 40, y: y + 80, width: 160, height: 48 },
        t.accent,
        t.onAccent
      )
    );
  }
  children.push(
    text(
      t,
      'footer-note',
      'p',
      '© 2026 Acme Inc.',
      { x: 40, y: y + (withCta ? 152 : 48), width: 400, height: 24 },
      'small',
      { color: t.onFooter, marginBottom: '0px' }
    )
  );
  return {
    id: 'footer',
    type: 'footer',
    role: 'contentinfo',
    rect: { x: 0, y, width: 1280, height: withCta ? 200 : 120 },
    styles: chromeStyles(t, { backgroundColor: t.footer, color: t.onFooter }),
    children,
  };
}

function shell(t: Tokens, height: number, children: Node[]): Node {
  return {
    id: 'shell',
    type: 'div',
    rect: { x: 0, y: 0, width: 1280, height },
    styles: chromeStyles(t, { backgroundColor: t.page, display: 'flex', flexDirection: 'column' }),
    children,
  };
}

export const VIEWPORT = {
  width: 1280,
  height: 800,
  devicePixelRatio: 1,
  colorScheme: 'light' as const,
};

function envelope(elements: CompareElement[], height: number): DesignCompareSnapshot {
  return {
    schema: DESIGN_SNAPSHOT_SCHEMA,
    viewport: { ...VIEWPORT },
    page: { scrollWidth: 1280, scrollHeight: height },
    coordinateSpace: 'document',
    scope: 'registered',
    elementCapReached: false,
    rootFontSizePx: 16,
    elements,
  };
}

/** Layout one: header, hero, three-column features, call to action, footer (5 bands). */
export function layoutOne(t: Tokens): DesignCompareSnapshot {
  const root = shell(t, 1160, [
    header(t, 0),
    hero(t, 80),
    features(t, 480, 3),
    cta(t, 840),
    footer(t, 1040, false),
  ]);
  return envelope(flatten(root), 1160);
}

/**
 * Layout two, from the same elements: header, two-column features, hero, and
 * a footer that absorbs the call to action (its section wrapper is gone): 4 bands.
 */
export function layoutTwo(t: Tokens): DesignCompareSnapshot {
  const root = shell(t, 1268, [
    header(t, 0),
    features(t, 80, 2),
    hero(t, 664),
    footer(t, 1064, true),
  ]);
  // The footer here is 200 px tall: 1064 + 200 = 1264; the shell keeps 4 px of slack.
  return envelope(flatten(root), 1268);
}

/** The same snapshot as plain design data (what `/design/snapshot` returns): no viewport, no parentage. */
export function asBareDesignData(s: DesignCompareSnapshot): ElementDesignData[] {
  return s.elements.map((el) => ({
    elementId: el.elementId,
    type: el.type,
    ...(el.label ? { label: el.label } : {}),
    rect: el.rect,
    styles: el.styles as ExtendedComputedStyles,
  }));
}

/** A deep copy, so a test may mutate a fixture freely. */
export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * Replace every label with a string of the same length that no element of
 * the original carries (structure-only fixture T). Roles, structure, rects,
 * styles and ids are unchanged.
 */
export function disjointLabels(s: DesignCompareSnapshot): DesignCompareSnapshot {
  const out = clone(s);
  const taken = new Set(s.elements.map((e) => e.label).filter(Boolean));
  out.elements.forEach((el, i) => {
    if (!el.label) return;
    const n = el.label.length;
    let replacement = `#${i}`.padEnd(n, 'q').slice(0, n);
    if (n < 2 || taken.has(replacement)) replacement = '~'.repeat(n);
    el.label = replacement;
  });
  return out;
}
