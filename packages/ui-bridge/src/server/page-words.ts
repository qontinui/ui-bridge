/**
 * Whether a page reports a failure, that it is loading, or that it is empty:
 * the rule of page health's `text_signals` check.
 *
 * Words such as "could not" stand in the content of healthy pages too, so a
 * word alone decides nothing. What counts is who speaks: the page itself (an
 * alert, a status region, the only thing the page shows) or its content.
 *
 * No imports: `@qontinui/ui-bridge-native` carries a generated copy
 * (`npm run observation:sync`).
 */

export type WordKind = 'error' | 'loading' | 'empty';

/** One text of the page, and what its place says about it. */
export interface PageText {
  /** `null`: something stands there that has no text or may not be read. */
  text: string | null;
  /**
   * `alert`, `status`: the page put it into an alert or a small live region.
   * `data`: it is part of a list, a table row, an article, a log or the like.
   * `null`: none of these. Absent: not known.
   */
  sign?: 'alert' | 'status' | 'data' | null;
  /** The alert or status region it stands in: the texts of one are one message. */
  region?: number;
  heading?: boolean;
  /** A button, link, tab, menu item or option. */
  control?: boolean;
  /** Beside the page's main part: navigation, a banner, a footer, a sidebar. */
  aside?: boolean;
}

export type WordSeverity = 'OK' | 'WARNING' | 'CRITICAL';

/** A text that counts as the page's own word. */
export interface OwnWord {
  kind: WordKind;
  text: string;
  why: string;
  severity: WordSeverity;
}

/** Texts with such words that do not count: how many, and the first different ones. */
export interface SeenWords {
  count: number;
  texts: string[];
}

export interface PageWords {
  own: OwnWord[];
  seen: Record<WordKind, SeenWords>;
  /** How many of the seen texts nobody could place: no sign was given for them. */
  untold: number;
}

const KINDS: readonly WordKind[] = ['error', 'loading', 'empty'];

/** Texts listed per kind. The counts are complete. */
const MAX_LISTED = 20;
const MAX_TEXT = 120;
/** A control with a longer text is content, such as a row built as a button. */
const MAX_CONTROL_TEXT = 24;
/** An error page may show this many more lines: what to do now, whom to ask. */
const MAX_LINES_OF_HELP = 3;
/** "Loading…" is a state. A longer text that opens with the word says something else. */
const MAX_STATE_WORDS = 5;

const FAILURE =
  "(?:something went wrong|errors? (?:has |have )?occurred|failed to|could not|couldn't|" +
  "cannot|can't|didn't|unable to|unavailable|exceptions?|crash(?:ed|es)?)";

const WORDS: Record<WordKind, RegExp> = {
  error: new RegExp(`\\b${FAILURE}(?!\\w)`),
  loading: /\b(?:loading|starting|connecting|please wait|initializing|fetching)\b/,
  empty: /\b(?:no data|no results|nothing here|empty|no items|get started)\b/,
};

/** A state is the whole message: "Loading…", "No results yet". */
const STATES: Record<'loading' | 'empty', RegExp> = {
  loading: new RegExp(`^${WORDS.loading.source}`),
  empty: new RegExp(`^${WORDS.empty.source}`),
};

/** What may stand before a sentence: an earlier one, or "Sorry," and the like. */
const OPENING = String.raw`(?:^|[.!?] )(?:(?:sorry|oops|unfortunately|error)\b[^\w]*(?:but )?)*`;

/** "Something went wrong", "An unexpected error occurred". */
const FULL_STATEMENT = new RegExp(
  String.raw`${OPENING}(?:something went wrong|(?:an? )?(?:\w+ )?errors? (?:has |have )?occurred)\b`
);

/** "We couldn't load the list", "This page is currently unavailable". */
const PAGE_IS_SUBJECT = new RegExp(
  `${OPENING}(?:we|(?:this |the )?(?:page|site|app|application|server|service)) ` +
    `(?:(?:is|are|was|were|has|have|currently|temporarily|just) )*${FAILURE}(?!\\w)`
);

/** "Failed to load the list", "Unable to connect". */
const OPENS_WITH_FAILURE = new RegExp(`${OPENING}${FAILURE}(?!\\w)`);

type Opening = 'full' | 'subject' | 'failure' | null;

/** A sentence that speaks for the page stands near the start of its text. */
const MAX_OPENING = 500;

function openingOf(text: string): Opening {
  const plain = text.slice(0, MAX_OPENING);
  if (FULL_STATEMENT.test(plain)) return 'full';
  if (PAGE_IS_SUBJECT.test(plain)) return 'subject';
  return OPENS_WITH_FAILURE.test(plain) ? 'failure' : null;
}

interface ReadText extends PageText {
  /** Lower case, straight apostrophes, single spaces. */
  plain: string;
}

/** "No errors occurred" reports no failure. */
const NO_ERRORS =
  /\b(?:no|0|zero|without(?: any)?) (?:(?:further|other|more|new) )?errors? (?:has |have )?occurred\b/g;

function plainOf(text: string): string {
  return text
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(NO_ERRORS, '');
}

/** Could this be content of the page, when one asks whether there is any? */
function isContent(t: ReadText): boolean {
  if (t.heading || t.aside) return false;
  return !t.control || t.sign === 'data' || t.plain.length > MAX_CONTROL_TEXT;
}

const isState = (kind: WordKind, t: ReadText): boolean =>
  kind !== 'error' && STATES[kind].test(t.plain) && t.plain.split(' ').length <= MAX_STATE_WORDS;

function cut(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= MAX_TEXT ? line : [...line].slice(0, MAX_TEXT).join('');
}

function note(seen: SeenWords, text: string): void {
  seen.count++;
  const line = cut(text);
  if (seen.texts.length < MAX_LISTED && !seen.texts.includes(line)) seen.texts.push(line);
}

const PLACES = { alert: 'stands in an alert', status: 'stands in a status region' } as const;

/** Judge the texts of a page: all of them, in the order of the page. */
export function collectPageWords(page: readonly PageText[]): PageWords {
  const texts = page.map((t): ReadText => ({ ...t, plain: plainOf(t.text ?? '') }));
  const none = (): SeenWords => ({ count: 0, texts: [] });
  const words: PageWords = {
    own: [],
    seen: { error: none(), loading: none(), empty: none() },
    untold: 0,
  };
  for (const kind of KINDS) {
    const content = texts.filter((t) => isContent(t) && !isState(kind, t));
    for (const t of texts) {
      if (t.text === null || t.control || !WORDS[kind].test(t.plain)) continue;
      const own = judge(kind, t, content);
      if (own) words.own.push({ kind, text: cut(t.text), ...own });
      else {
        note(words.seen[kind], t.text);
        if (t.sign === undefined) words.untold++;
      }
    }
  }
  return words;
}

/** Why the text is the page's own word, and how bad that is. `null`: it is not. */
function judge(
  kind: WordKind,
  t: ReadText,
  content: readonly ReadText[]
): Pick<OwnWord, 'why' | 'severity'> | null {
  const place = t.sign === 'alert' || t.sign === 'status' ? PLACES[t.sign] : null;
  if (!place && (t.sign !== null || t.aside)) return null;

  let others = 0;
  let data = false;
  for (const o of content) {
    if (o === t || (t.region !== undefined && o.region === t.region)) continue;
    data ||= o.sign === 'data';
    // More than this is plainly content; the exact number does not matter.
    if (++others > MAX_LINES_OF_HELP) break;
  }
  const alone = others === 0;
  const opening = kind === 'error' ? openingOf(t.plain) : null;
  const errorPage =
    !data && others <= MAX_LINES_OF_HELP && (opening === 'full' || opening === 'subject');
  if (!place && !alone && !errorPage) return null;

  const reasons = [
    place,
    alone
      ? 'the page shows nothing else'
      : !place && 'speaks for the page, which shows little else',
  ];
  return {
    why: reasons.filter(Boolean).join('; '),
    severity: severityOf(kind, t, { alone, marked: place !== null, opening, errorPage }),
  };
}

function severityOf(
  kind: WordKind,
  t: ReadText,
  found: { alone: boolean; marked: boolean; opening: Opening; errorPage: boolean }
): WordSeverity {
  const { alone, marked, opening, errorPage } = found;
  if (kind === 'loading') return 'WARNING';
  if (kind === 'empty') return alone ? 'WARNING' : 'OK';
  if (!alone) return !marked && errorPage && opening === 'full' ? 'CRITICAL' : 'WARNING';
  const says = opening !== null && !(t.heading && opening === 'failure');
  return marked || says ? 'CRITICAL' : 'WARNING';
}

const isSeen = (v: unknown): v is SeenWords => {
  const seen = v as SeenWords | null | undefined;
  return (
    typeof seen?.count === 'number' &&
    Array.isArray(seen.texts) &&
    seen.texts.every((text) => typeof text === 'string')
  );
};

/** Is this what `collectPageWords` answers? For an answer from another SDK. */
export function isPageWords(v: unknown): v is PageWords {
  const words = v as PageWords | null | undefined;
  return (
    Array.isArray(words?.own) &&
    words.own.every(
      (o) =>
        KINDS.includes(o?.kind) &&
        typeof o.text === 'string' &&
        typeof o.why === 'string' &&
        ['OK', 'WARNING', 'CRITICAL'].includes(o.severity)
    ) &&
    KINDS.every((kind) => isSeen(words.seen?.[kind])) &&
    typeof words.untold === 'number'
  );
}

export interface TextSignals {
  severity: WordSeverity;
  detail: string;
  data: Record<string, unknown>;
}

/** Evidence named in `detail`; `data.evidence` has all of it. */
const MAX_IN_DETAIL = 3;

const RANK: Record<WordSeverity, number> = { OK: 0, WARNING: 1, CRITICAL: 2 };

/**
 * The `text_signals` finding. `errors`, `loading` and `empty` hold the page's
 * own word only. `notTold`: why nobody could say who speaks. Then a text with
 * such words is a WARNING: it may be the page's word or not.
 */
export function textSignals(
  words: PageWords,
  cssSignals: readonly string[],
  notTold: string | null
): TextSignals {
  const { own, seen, untold } = words;
  const textsOf = (kind: WordKind) => own.filter((o) => o.kind === kind).map((o) => o.text);
  const errors = textsOf('error');
  const loading = textsOf('loading');
  const empty = textsOf('empty');

  let severity: WordSeverity = untold > 0 || cssSignals.length > 0 ? 'WARNING' : 'OK';
  for (const o of own) if (RANK[o.severity] > RANK[severity]) severity = o.severity;

  const inContent = KINDS.reduce((n, kind) => n + seen[kind].count, 0) - untold;
  const detail = [
    `errors=${errors.length}, loading=${loading.length}, empty=${empty.length}, css_signals=${cssSignals.length}`,
    ...own.slice(0, MAX_IN_DETAIL).map((o) => `"${o.text}" ${o.why}`),
    own.length > MAX_IN_DETAIL && `${own.length - MAX_IN_DETAIL} more in evidence`,
    inContent > 0 && `${inContent} more with such words in the content, which do not count`,
    untold > 0 && `${untold} with such words, and who says them is not known: ${notTold}`,
  ];
  return {
    severity,
    detail: detail.filter(Boolean).join('; '),
    data: {
      errors,
      loading,
      empty,
      css_signals: [...cssSignals],
      evidence: own.map(({ kind, text, why }) => ({ kind, text, why })),
      seen: { errors: seen.error.texts, loading: seen.loading.texts, empty: seen.empty.texts },
      seen_counts: {
        errors: seen.error.count,
        loading: seen.loading.count,
        empty: seen.empty.count,
      },
      not_told: notTold,
    },
  };
}
