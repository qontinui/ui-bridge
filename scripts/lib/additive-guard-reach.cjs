// The additive-guard half of the redaction-surface ratchet's guard reach
// (scripts/lib/redaction-guard-reach.cjs step 6b, through
// scripts/check-redaction-surface.cjs).
//
// An ADDITIVE guard block adds rules to SDK files without touching the §4.6
// `no-restricted-syntax` value (the density core's purity block:
// `no-restricted-globals` and `no-restricted-imports` over
// packages/ui-bridge/src/density/**). Its rules can be switched off from
// inside a guarded file exactly as the §4.6 rule could, so each rule it sets
// gets the same inline-directive probe (scripts/lib/inline-directive-probe.cjs)
// over the SDK files the block reaches, and each of those files must resolve
// the rule as the block sets it (a later block or a nested config that weakens
// it is refused).
//
// Plan 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 4
// (follow-up b771dc76).

'use strict';

const path = require('node:path');
const {
  RULE_PROBES,
  directiveControls,
  inlineConfigProblems,
} = require('./inline-directive-probe.cjs');

const MAX_EXAMPLES = 3;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** `[severity, ...options]` with the severity as a number, or null when it is not a rule value. */
function normalisedRuleValue(value) {
  const arr = Array.isArray(value) ? value : [value];
  const sev = { off: 0, warn: 1, error: 2 }[arr[0]] ?? arr[0];
  if (![0, 1, 2].includes(sev)) return null;
  return [sev, ...arr.slice(1)];
}

/**
 * Step 6b of guardReachProblems, writing into `out` ({problems,
 * sourceBypassProblems, checkProblems, guardedFiles, controls}).
 * `probeReach(block)` resolves the repo-relative SDK files a block reaches;
 * `describeBlock(block, index)` names one in a message.
 */
async function additiveGuardProblems({
  Eslint,
  cwd,
  configs,
  lintOptions,
  additiveScopes,
  probeReach,
  describeBlock,
  ignored,
  whole,
  read,
  out,
}) {
  if (!Array.isArray(additiveScopes) || additiveScopes.length === 0) return;
  const scope = new Set(additiveScopes);
  const inScope = (list) => Array.isArray(list) && list.every((s) => scope.has(s));
  const blocks = [];
  configs.forEach((b, i) => {
    if (
      isPlainObject(b) &&
      Array.isArray(b.files) &&
      b.files.length > 0 &&
      inScope(b.files) &&
      (!('ignores' in b) || inScope(b.ignores)) &&
      isPlainObject(b.rules)
    ) {
      blocks.push(i);
    }
  });
  if (blocks.length === 0) {
    out.problems.push(
      'no config block is the additive guard block the additive-guard-scopes list names ' +
        '(its files/ignores no longer match the list), so its rules are unprobed (fail closed)'
    );
    return;
  }
  for (const i of blocks) {
    const block = configs[i];
    let reached;
    try {
      reached = (await probeReach(block)).filter((f) => !ignored.has(f));
    } catch (e) {
      out.checkProblems.push(
        `could not resolve which SDK files ${describeBlock(block, i)} reaches: ${e.message}`
      );
      continue;
    }
    if (reached.length === 0) {
      out.problems.push(
        `${describeBlock(block, i)} is an additive guard that reaches no SDK source file (fail closed)`
      );
      continue;
    }
    reached.sort();
    for (const f of reached) out.guardedFiles.add(f);
    for (const [rule, value] of Object.entries(block.rules)) {
      const want = normalisedRuleValue(value);
      if (!want || want[0] !== 2) {
        out.problems.push(
          `${describeBlock(block, i)} sets \`${rule}\` below error; an additive guard is ['error', ...]`
        );
        continue;
      }
      // What each reached file actually resolves: a later block or a nested
      // config that weakens or replaces the rule switches the guard off there.
      const weakened = [];
      try {
        for (const f of reached) {
          const cfg = await whole.calculateConfigForFile(path.resolve(cwd, f));
          const got = normalisedRuleValue(cfg && cfg.rules && cfg.rules[rule]);
          if (!got || JSON.stringify(got) !== JSON.stringify(want)) weakened.push(f);
        }
      } catch (e) {
        out.checkProblems.push(
          `could not resolve \`${rule}\` for the files ${describeBlock(block, i)} reaches: ${e.message}`
        );
        continue;
      }
      if (weakened.length) {
        out.problems.push(
          `${weakened.length} SDK file(s) the additive guard ${describeBlock(block, i)} reaches do not ` +
            `resolve \`${rule}\` as it sets it (e.g. ${weakened.slice(0, MAX_EXAMPLES).join(', ')}): a later ` +
            `block or a nested eslint.config.* weakens or replaces it there`
        );
      }
      if (RULE_PROBES[rule]) for (const c of directiveControls(rule)) out.controls.add(c);
      const verdict = await inlineConfigProblems({
        Eslint,
        cwd,
        configs,
        lintOptions,
        target: {
          rule,
          value,
          files: reached,
          canary: RULE_PROBES[rule] ? RULE_PROBES[rule].codeLine : '',
          guard: `the additive \`${rule}\` guard of ${describeBlock(block, i)}`,
          remedy:
            'remove the directive; where the guard applies is decided by that block in eslint.config.js',
        },
        read,
      });
      out.sourceBypassProblems.push(...verdict.bypass);
      out.checkProblems.push(...verdict.check);
    }
  }
}

module.exports = { additiveGuardProblems, normalisedRuleValue };
