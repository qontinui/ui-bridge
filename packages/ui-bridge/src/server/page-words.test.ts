/** The rule for who speaks (`page-words.ts`), on texts alone. */

import { describe, expect, it } from 'vitest';
import { collectPageWords, isPageWords, textSignals, type PageText } from './page-words';

const t = (text: string | null, more: Partial<PageText> = {}): PageText => ({
  text,
  sign: null,
  ...more,
});
const h = (text: string) => t(text, { heading: true });
const button = (text: string) => t(text, { control: true });
const data = (text: string) => t(text, { sign: 'data' });
const alert = (text: string, region = 0) => t(text, { sign: 'alert', region });
const status = (text: string, region = 0) => t(text, { sign: 'status', region });
const rows = (text: string, n = 14) => Array.from({ length: n }, (_, i) => t(`Row ${i}: ${text}`));

const signals = (page: PageText[]) => textSignals(collectPageWords(page), [], null);
const severity = (...page: PageText[]) => signals(page).severity;

describe('the twelve pages of the plan', () => {
  const again = button('Try again');
  const pages: Array<[string, PageText[], string]> = [
    ['calm-row', rows('a new date is agreed'), 'OK'],
    ['content-row', rows('the supplier could not deliver'), 'OK'],
    ['content-heading', [h('Failed to arrive'), ...rows('a new date')], 'OK'],
    ['content-table', Array.from({ length: 16 }, () => data('Failed to arrive')), 'OK'],
    [
      'content-article',
      [
        h('Exceptions in the delivery rules'),
        t('The supplier makes an exception when a holiday falls on a Monday.'),
        t('Goods that are unavailable are ordered again after two days.'),
        t('If the truck could not come, the warehouse calls the customer.'),
        t('Starting on Monday the boxes stay empty until noon.'),
      ],
      'OK',
    ],
    ['content-log', [data('09:01 failed to read the label'), data('09:02 exception')], 'OK'],
    ['calm-loading-words', rows('starting price 12, the box is empty'), 'OK'],
    ['own-wrong-only', [h('Requests'), t('Something went wrong.'), again], 'CRITICAL'],
    [
      'own-alert-over-list',
      [alert('An error occurred. Your change was not saved.'), ...rows('a new date')],
      'WARNING',
    ],
    ['own-alert-only', [h('Requests'), alert("We couldn't load the requests."), again], 'CRITICAL'],
    ['own-plain-only', [h('Requests'), t("We couldn't load the requests."), again], 'CRITICAL'],
    ['own-status-over-list', [status('3 requests loaded.'), ...rows('a new date')], 'OK'],
  ];
  it.each(pages)('%s', (_name, page, expected) => {
    expect(signals(page).severity).toBe(expected);
  });
});

describe('the content never speaks for the page', () => {
  it.each([
    "We couldn't reach the supplier",
    'Failed to load image',
    'Something went wrong',
    'An error occurred',
  ])('rows that all say "%s" are rows', (text) => {
    const found = signals(Array.from({ length: 14 }, () => t(text)));
    expect(found.severity).toBe('OK');
    expect(found.data.errors).toEqual([]);
    expect(found.data.seen).toMatchObject({ errors: [text] });
    expect(found.data.seen_counts).toEqual({ errors: 14, loading: 0, empty: 0 });
  });

  it('a text in a data container is content even when it stands alone', () => {
    expect(severity(data('Something went wrong'))).toBe('OK');
  });

  it('a text beside the main part is content, unless the page marks it', () => {
    expect(severity(t('Something went wrong', { aside: true }))).toBe('OK');
    expect(severity(t('Something went wrong', { aside: true, sign: 'alert', region: 0 }))).toBe(
      'CRITICAL'
    );
  });

  it('the text of a control is not searched', () => {
    expect(signals([button('Something went wrong')]).data.seen_counts).toEqual({
      errors: 0,
      loading: 0,
      empty: 0,
    });
  });
});

describe('a text without a sign', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => t(`Line of help ${i}`));

  it('a full statement may have three lines of help, and not four', () => {
    expect(severity(h('Something went wrong'), ...lines(3))).toBe('CRITICAL');
    expect(severity(h('Something went wrong'), ...lines(4))).toBe('OK');
  });

  it('a sentence with the page as subject is a warning beside other lines', () => {
    expect(severity(t("We couldn't load it."))).toBe('CRITICAL');
    expect(severity(t("We couldn't load it."), ...lines(3))).toBe('WARNING');
    expect(severity(t("We couldn't load it."), ...lines(4))).toBe('OK');
  });

  it('neither counts beside data', () => {
    expect(severity(t('Something went wrong'), data('Order 1'))).toBe('OK');
  });

  it('a sentence that opens with the failure counts only alone', () => {
    expect(severity(t('Failed to load the list'))).toBe('CRITICAL');
    expect(severity(t('Failed to load the list'), t('A line'))).toBe('OK');
  });

  it('a sentence about something else is a warning when it is alone', () => {
    expect(severity(t('The supplier could not deliver'))).toBe('WARNING');
    expect(severity(h('Failed to arrive'))).toBe('WARNING');
  });

  it.each([
    'Sorry, something went wrong',
    'Oops! An unexpected error occurred.',
    'Please wait. We can’t show the list.',
    'This page is currently unavailable',
    'The server is unavailable',
    'Unable to connect',
    "Error: couldn't load the list",
  ])('"%s" alone is the page speaking', (text) => {
    expect(severity(t(text))).toBe('CRITICAL');
  });
});

describe('what counts as other content', () => {
  const alone = t('Failed to load the list');
  it.each<[string, PageText, string]>([
    ['a heading', h('Requests'), 'CRITICAL'],
    ['a short control', button('Try again'), 'CRITICAL'],
    ['a sidebar', t('Acme', { aside: true }), 'CRITICAL'],
    ['a control of 24 characters', button('x'.repeat(24)), 'CRITICAL'],
    ['a control of 25 characters', button('x'.repeat(25)), 'OK'],
    ['a control in a row', { ...button('Open'), sign: 'data' }, 'OK'],
    ['a field or a picture', t(null), 'OK'],
  ])('%s', (_name, other, expected) => {
    expect(severity(alone, other)).toBe(expected);
  });
});

describe('a text with a sign', () => {
  it('the texts of one alert are one message, those of another are not', () => {
    const more = 'Your change is kept.';
    expect(severity(alert("We couldn't save."), alert(more))).toBe('CRITICAL');
    expect(severity(alert("We couldn't save."), alert(more, 1))).toBe('WARNING');
  });

  it('counts beside anything, also with a subject of its own', () => {
    expect(severity(alert('The supplier could not deliver'), ...rows('a date'))).toBe('WARNING');
    expect(severity(status("Couldn't save"), ...rows('a date'))).toBe('WARNING');
  });

  it('a form with an alert can still be used', () => {
    expect(severity(h('Sign in'), alert("We couldn't sign you in."), t(null))).toBe('WARNING');
  });
});

describe('loading and empty', () => {
  it('a page with nothing but "Loading…" is a warning, also in four panels', () => {
    expect(severity(h('Requests'), t('Loading…'))).toBe('WARNING');
    expect(severity(t('Loading…'), t('Loading…'), t('Loading…'), t('Loading…'))).toBe('WARNING');
  });
  it('"Loading…" beside content is seen, in a status region it is a warning', () => {
    expect(severity(t('Loading…'), ...rows('a date'))).toBe('OK');
    expect(severity(status('Loading…'), ...rows('a date'))).toBe('WARNING');
  });
  it('an empty region is a warning alone, and listed beside content', () => {
    expect(severity(t('No results'))).toBe('WARNING');
    const found = signals([status('No results'), ...rows('a date')]);
    expect(found.severity).toBe('OK');
    expect(found.data.empty).toEqual(['No results']);
  });
});

describe('the words', () => {
  const hits = (text: string) => collectPageWords([t(text)]).own.map((o) => o.kind);
  it.each(["couldn't", 'couldn’t', "can't", 'cannot', "didn't", 'could  not', 'crashed'])(
    'finds "%s"',
    (word) => expect(hits(`It ${word} go`)).toEqual(['error'])
  );
  it.each(['No errors occurred.', 'Done without any errors occurred', '0 errors occurred'])(
    '"%s" reports no failure',
    (text) => expect(hits(text)).toEqual([])
  );
  it('a long text that repeats an opening takes no time', () => {
    const start = performance.now();
    hits(`${'error. '.repeat(16_000)}could not`);
    expect(performance.now() - start).toBeLessThan(500);
  });
  it.each(['exceptional', 'an emptying box', 'reloadings', 'crashing'])('not in "%s"', (word) =>
    expect(hits(word)).toEqual([])
  );
});

describe('the finding', () => {
  it('names each text and why it counts', () => {
    const found = signals([alert("We couldn't load it.")]);
    expect(found.data.evidence).toEqual([
      {
        kind: 'error',
        text: "We couldn't load it.",
        why: 'stands in an alert; the page shows nothing else',
      },
    ]);
    expect(found.detail).toBe(
      'errors=1, loading=0, empty=0, css_signals=0; ' +
        '"We couldn\'t load it." stands in an alert; the page shows nothing else'
    );
  });

  it('counts all seen texts, and lists twenty different ones of 120 characters', () => {
    const page = Array.from({ length: 30 }, (_, i) => data(`${i} could not ${'x'.repeat(200)}`));
    const { data: found, detail } = signals([...page, ...page]);
    const { errors } = found.seen as { errors: string[] };
    expect(errors).toHaveLength(20);
    expect(errors.every((text) => text.length === 120)).toBe(true);
    expect(found.seen_counts).toMatchObject({ errors: 60 });
    expect(detail).toContain('60 more with such words in the content');
  });

  it('a class signal alone is a warning', () => {
    const found = textSignals(collectPageWords([]), ["class contains 'spin' on div"], null);
    expect(found.severity).toBe('WARNING');
  });

  it('says when nobody knows who speaks: a warning, neither CRITICAL nor OK', () => {
    const words = collectPageWords([{ text: 'Something went wrong' }]);
    const found = textSignals(words, [], 'an older SDK');
    expect(found.severity).toBe('WARNING');
    expect(found.data).toMatchObject({
      errors: [],
      seen: { errors: ['Something went wrong'] },
      not_told: 'an older SDK',
    });
    expect(found.detail).toContain('who says them is not known: an older SDK');
  });

  it('without such words, not knowing who speaks changes nothing', () => {
    const found = textSignals(collectPageWords([{ text: 'Order 1' }]), [], 'an older SDK');
    expect(found.severity).toBe('OK');
    expect(found.data.not_told).toBe('an older SDK');
  });
});

describe('isPageWords', () => {
  const words = collectPageWords([alert('An error occurred'), data('exception')]);
  it('takes what the rule answers, also after JSON', () => {
    expect(isPageWords(JSON.parse(JSON.stringify(words)))).toBe(true);
  });
  it.each([
    null,
    undefined,
    'text',
    {},
    { ...words, own: [null] },
    { ...words, own: [{ kind: 'error', text: 1, why: '', severity: 'OK' }] },
    { ...words, own: [{ kind: 'error', text: '', why: '', severity: 'BAD' }] },
    { ...words, seen: { error: words.seen.error } },
    { ...words, untold: undefined },
  ])('refuses %j', (v) => {
    expect(isPageWords(v)).toBe(false);
  });
});
