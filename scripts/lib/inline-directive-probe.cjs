// The inline-directive canary of the redaction-surface ratchet
// (scripts/check-redaction-surface.cjs, through scripts/lib/redaction-guard-reach.cjs),
// parameterised by RULE and by the files a guard block reaches.
//
// A config-level guard (a `no-restricted-*` rule set by a block of
// eslint.config.js) can be switched off from inside the file it guards:
// `/* eslint <rule>: off */`, `/* eslint-disable <rule> */`,
// `// eslint-disable-next-line <rule>`, a blanket `/* eslint-disable */`, ...
// eslint.config.js does not set `noInlineConfig`, because the SDK carries
// legitimate directives for OTHER rules. So each guarded file's REAL text is
// linted with the guarded rule re-set to a nonce-tagged probe, through the
// same config lookup the CLI uses, inline config allowed exactly as the CLI
// allows it, and any probe report the file's own comments suppress,
// re-severity or replace is refused, whatever the directive's spelling.
//
// The probe for each rule (`RULE_PROBES`):
//   - `no-restricted-syntax`: the selector `*`, one report per node, so every
//     line that holds code carries one (the original §4.6 canary).
//   - `no-restricted-globals`: the block's own restricted names, plus a probe
//     global the probe text references.
//   - `no-restricted-imports`: a pattern matching every specifier, plus a probe
//     import.
// The probe text is appended after the file's text (`tail`), so an inline
// `/* eslint <rule>: ... */` comment, which applies to the whole file, or an
// unterminated `eslint-disable`, always has a report to remove. A directive
// whose range holds no report today suppresses nothing; the day a violation
// lands in it, the suppression is reported here.
//
// A positive control proves on every run that the detector still sees each
// directive form (`directiveControls(rule)`, returned so the caller can
// ratchet the list): each form, prepended to the rule's canary and linted as
// the first guarded file, must be refused, and a form whose text does not
// parse counts as NOT seen. The bare canary, and the canary under a directive
// for another rule, must not be refused.
//
// Plan 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 4
// (follow-ups b771dc76, 697bfc0f); the §4.6 original is follow-up e9c61900.

'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_EXAMPLES = 3;
/** A global no SDK file declares, referenced by the probe text. */
const PROBE_GLOBAL = '__uibInlineDirectiveProbe';
/** A module specifier no SDK file imports, imported by the probe text. */
const PROBE_MODULE = 'uib-inline-directive-probe';

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The names a `no-restricted-globals` value restricts. */
function restrictedGlobalNames(value) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(1)
    .map((e) => (typeof e === 'string' ? e : isPlainObject(e) ? e.name : null))
    .filter((n) => typeof n === 'string');
}

/**
 * How each guardable rule is probed. `probe(nonce, value)` is the rule value
 * that reports with `nonce` in its message (`value` is the rule value the
 * guard block sets); `codeLine` is one line of code the probe reports on;
 * `tail` is appended to every probed text; `replacement` is a valid
 * replacement option list for the "replaces its options" control.
 */
const RULE_PROBES = {
  'no-restricted-syntax': {
    noun: 'selectors',
    codeLine: 'void 0;',
    tail: '',
    replacement: '{ "selector": "DebuggerStatement" }',
    probe: (nonce) => ['error', { selector: '*', message: nonce }],
  },
  'no-restricted-globals': {
    noun: 'options',
    codeLine: `void ${PROBE_GLOBAL};`,
    tail: `\nvoid ${PROBE_GLOBAL};\n`,
    replacement: '"event"',
    probe: (nonce, value) => [
      'error',
      ...[...new Set([...restrictedGlobalNames(value), PROBE_GLOBAL])].map((name) => ({
        name,
        message: nonce,
      })),
    ],
  },
  'no-restricted-imports': {
    noun: 'options',
    codeLine: `import '${PROBE_MODULE}';`,
    tail: `\nimport '${PROBE_MODULE}';\n`,
    replacement: '"lodash"',
    probe: (nonce) => ['error', { patterns: [{ regex: '^', message: nonce }] }],
  },
};

/**
 * Every inline-configuration shape that can switch `rule` off (or weaken it)
 * for the code it covers: the positive control's forms for that rule.
 */
function directiveControls(rule) {
  const spec = RULE_PROBES[rule];
  if (!spec) throw new Error(`no inline-directive probe for rule \`${rule}\``);
  const code = spec.codeLine;
  return [
    `/* eslint ${rule}: off */`,
    `/* eslint ${rule}: warn */`,
    `/* eslint ${rule}: ["error", ${spec.replacement}] */`,
    '/* eslint-disable */',
    `/* eslint-disable ${rule} */`,
    `/* eslint-disable ${rule} -- with a justification */`,
    `// eslint-disable-next-line ${rule}`,
    `/* eslint-disable-next-line ${rule} */`,
    '// eslint-disable-next-line',
    // Shapes that need code on their own line, or a range: each is a prefix of
    // complete lines, so it still precedes the canary.
    `${code} // eslint-disable-line ${rule}`,
    `${code} /* eslint-disable-line no-console, ${rule} */`,
    `/* eslint-disable no-console, ${rule} */`,
    `/* eslint-disable ${rule} */\n${code}\n/* eslint-enable ${rule} */`,
  ];
}

/**
 * What a file's own inline configuration did to the nonce-tagged probe of
 * `rule`, or null when it did nothing. `result` is one ESLint lint result.
 */
function inlineSuppression(result, nonce, rule = 'no-restricted-syntax') {
  const noun = (RULE_PROBES[rule] || RULE_PROBES['no-restricted-syntax']).noun;
  const fatal = result.messages.find((m) => m.fatal);
  if (fatal) return `does not parse (${fatal.message}), so its directives cannot be read`;
  const suppressed = (result.suppressedMessages || []).filter((m) => m.ruleId === rule);
  if (suppressed.length) {
    const lines = [...new Set(suppressed.map((m) => m.line))].sort((a, b) => a - b);
    const shown =
      lines.slice(0, MAX_EXAMPLES).join(', ') + (lines.length > MAX_EXAMPLES ? ', ...' : '');
    return `an eslint-disable directive suppresses \`${rule}\` on ${lines.length} line(s) (${shown})`;
  }
  const own = result.messages.filter((m) => m.ruleId === rule);
  if (own.length === 0) {
    return `an inline \`/* eslint ${rule}: ... */\` comment switches the rule off or replaces its ${noun}`;
  }
  if (own.some((m) => typeof m.message !== 'string' || !m.message.includes(nonce))) {
    return `an inline \`/* eslint ${rule}: ... */\` comment replaces its ${noun}`;
  }
  if (own.some((m) => m.severity !== 2)) {
    return `an inline \`/* eslint ${rule}: ... */\` comment lowers it below error`;
  }
  return null;
}

/**
 * Inline configuration in the files the guards reach, for one or more guards
 * at once: every rule's probe is set in ONE ESLint instance and each file is
 * linted ONCE, carrying the probe tail of every guard that reaches it, so a
 * file several guards reach (the density core: the §4.6 guard and the
 * additive purity rules) costs one lint rather than one per rule.
 *
 * @param {object} opts
 * @param {typeof import('eslint').ESLint} opts.Eslint
 * @param {string} opts.cwd
 * @param {unknown[]} opts.configs     the config array (used when `lintOptions` is absent)
 * @param {object} [opts.lintOptions]  ESLint options for what actually runs
 * @param {{rule: string, value?: unknown, files: string[], canary: string, guard: string, remedy: string}} [opts.target]
 *   one guard: the guarded rule, the value its block sets, the repo-relative
 *   files it reaches, the canary the positive control prepends its forms to,
 *   the guard's name and what to do instead, for the messages
 * @param {Array<object>} [opts.targets]  several guards, each shaped as `target`
 *   (at most one per rule)
 * @param {(relFile: string) => string} opts.read  a guarded file's real text
 * @returns {Promise<{bypass: string[], check: string[]}>} `bypass`: a guarded
 *   file's own comments switch a guard off; `check`: this check itself could
 *   not establish that (a control is blind, a lint failed) — fail closed.
 */
async function inlineConfigProblems({ Eslint, cwd, configs, lintOptions, target, targets, read }) {
  const bypass = [];
  const check = [];
  const wanted = [];
  for (const t of targets || [target]) {
    if (!RULE_PROBES[t.rule]) {
      check.push(
        `no inline-directive probe exists for \`${t.rule}\`, so ${t.guard} is unprobed (fail closed)`
      );
    } else if (wanted.some((w) => w.rule === t.rule)) {
      check.push(`two guards of \`${t.rule}\` were probed together (fail closed)`);
    } else if (t.files.length) {
      wanted.push(t);
    }
  }
  if (!wanted.length) return { bypass, check };

  const nonce = `inline-directive probe ${randomUUID()}`;
  const probe = {
    files: ['**/*.ts', '**/*.tsx'],
    rules: Object.fromEntries(
      wanted.map((t) => [t.rule, RULE_PROBES[t.rule].probe(nonce, t.value)])
    ),
  };
  const rules = new Set(wanted.map((t) => t.rule));
  const base = lintOptions || { cwd, overrideConfigFile: true, overrideConfig: configs };
  const prior = base.overrideConfig;
  const priorList = prior === undefined ? [] : Array.isArray(prior) ? prior : [prior];
  let eslint;
  try {
    eslint = new Eslint({
      ...base,
      overrideConfig: [...priorList, probe],
      // What the CLI does: inline config is honoured unless the config itself
      // sets `linterOptions.noInlineConfig`.
      allowInlineConfig: true,
      ruleFilter: ({ ruleId }) => rules.has(ruleId),
    });
  } catch (e) {
    for (const t of wanted) {
      check.push(`could not build the inline-configuration probe for \`${t.rule}\`: ${e.message}`);
    }
    return { bypass, check };
  }
  /** Lint `text` as `f` with the probe tails of `ts` appended; each guard's verdict. */
  const lintAs = async (text, f, ts) => {
    const tails = [...new Set(ts.map((t) => RULE_PROBES[t.rule].tail))].join('');
    const [result] = await eslint.lintText(`${text}${tails}`, {
      filePath: path.resolve(cwd, f),
    });
    if (!result) throw new Error('no lint result');
    return {
      verdicts: new Map(ts.map((t) => [t, inlineSuppression(result, nonce, t.rule)])),
      fatal: result.messages.some((m) => m.fatal),
    };
  };

  // Positive control, on every run and per guard: each directive form,
  // prepended to the canary and linted as the guard's first file, must be
  // refused — and a form that does not parse was not SEEN, whatever the
  // verdict says. The canary alone, or under a directive for another rule,
  // must not be refused.
  const live = [];
  for (const t of wanted) {
    const host = t.files[0];
    try {
      const blind = [];
      for (const control of directiveControls(t.rule)) {
        const { verdicts, fatal } = await lintAs(`${control}\n${t.canary}`, host, [t]);
        if (verdicts.get(t) === null || fatal) blind.push(control);
      }
      if (blind.length) {
        check.push(
          `the inline-configuration check of \`${t.rule}\` did not see ${blind.length} injected ` +
            `directive(s) (first: ${JSON.stringify(blind[0])}) when the canary was linted as ${host}; ` +
            `it would pass a real one too (fail closed)`
        );
      }
      for (const clean of [t.canary, `// eslint-disable-next-line no-console\n${t.canary}`]) {
        const verdict = (await lintAs(clean, host, [t])).verdicts.get(t);
        if (verdict !== null) {
          check.push(
            `the inline-configuration check refused the clean canary linted as ${host} (${verdict}); ` +
              `it cannot tell a directive for another rule from one for \`${t.rule}\` (fail closed)`
          );
        }
      }
      live.push(t);
    } catch (e) {
      check.push(
        `could not run the inline-configuration control of \`${t.rule}\` as ${host}: ${e.message}`
      );
    }
  }

  // Every file once, with every guard that reaches it.
  const byFile = new Map();
  for (const t of live) {
    for (const f of t.files) {
      if (!byFile.has(f)) byFile.set(f, []);
      byFile.get(f).push(t);
    }
  }
  for (const [f, ts] of byFile) {
    let verdicts;
    try {
      ({ verdicts } = await lintAs(read(f), f, ts));
    } catch (e) {
      for (const t of ts) {
        check.push(`could not lint ${f} for inline configuration of \`${t.rule}\`: ${e.message}`);
      }
      break;
    }
    for (const t of ts) {
      const verdict = verdicts.get(t);
      if (verdict !== null) {
        bypass.push(
          `${f}: ${verdict}. Inline configuration may not switch ${t.guard} off — ${t.remedy}`
        );
      }
    }
  }
  return { bypass, check };
}

module.exports = {
  RULE_PROBES,
  PROBE_GLOBAL,
  PROBE_MODULE,
  directiveControls,
  inlineSuppression,
  inlineConfigProblems,
};
