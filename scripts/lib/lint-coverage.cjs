// The lint-coverage half of the redaction-surface ratchet
// (scripts/check-redaction-surface.cjs).
//
// Every guard the ratchet proves (the §4.6 Layer-1 / projection blocks, the
// density core's purity block) is a lint rule, so it guards nothing in a file
// the lint run never reaches. Narrowing the root `lint` script's file
// patterns, or CI's lint job running something narrower, would silently drop
// every guard for the files left out — and every other check here would
// still pass, because they ask ESLint what a file WOULD resolve, not whether
// the run lints it. So this asserts that the root `lint` script and the CI
// lint job's eslint invocations each cover every guarded file.
//
// Plan 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 4
// (follow-up a75007b9).

'use strict';

// The glob matcher ESLint itself resolves file patterns with (a declared
// root devDependency, at the version ESLint's own tree resolves).
const { minimatch } = require('minimatch');
const YAML = require('yaml');
const { words, isEslintBin } = require('./redaction-guard-reach.cjs');

const MAX_EXAMPLES = 3;
/** eslint CLI options that take a separate value (`--max-warnings 0`). */
const VALUE_OPTIONS = new Set([
  '--max-warnings',
  '-f',
  '--format',
  '-o',
  '--output-file',
  '--ext',
  '--cache-location',
  '--cache-strategy',
  '--rulesdir',
  '--plugin',
  '--resolve-plugins-relative-to',
  '--ignore-path',
  '--ignore-pattern',
  '--env',
  '--global',
  '--parser',
  '--parser-options',
  '--rule',
  '-c',
  '--config',
  '--report-unused-disable-directives-severity',
  '--report-unused-inline-configs',
  '--concurrency',
  '--flag',
  '--suppressions-location',
  '--stdin-filename',
]);
/**
 * A package manager option that runs another package's script (or every
 * workspace's) rather than this root's: `-w x`, `--workspace=x`, `-ws`,
 * `--workspaces`, `--prefix`, pnpm's `--filter` / `-C` / `--dir`, yarn's `--cwd`.
 */
const OTHER_PACKAGE =
  /^(-w|-ws|--workspaces?|--prefix|-C|--filter|--dir|--cwd|-r|--recursive)(=(?!false$)|$)/;
/** The verbs that run a named script (npm, pnpm and yarn all accept `run`). */
const NPM_RUN_VERBS = new Set(['run', 'run-script', 'rr']);
/** npm's built-in lifecycle verbs, and the script each runs. */
const NPM_LIFECYCLE_VERBS = {
  test: 'test',
  t: 'test',
  tst: 'test',
  start: 'start',
  stop: 'stop',
  restart: 'restart',
};
/** Package manager options that take a separate value (`--loglevel silent`). */
const PM_VALUE_OPTIONS = new Set(['--loglevel', '--userconfig', '--cache', '--registry']);

/** The file patterns of the eslint argument list `args`; `[]` when none (eslint's default `.`). */
function patternsOf(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') continue;
    if (a.startsWith('-')) {
      if (!a.includes('=') && VALUE_OPTIONS.has(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

/**
 * The commands of a shell script, in order, each with the operator that
 * follows it: `&&`, `||`, `|`, `;` (a newline too), `&` (background), or ''
 * at the end. Quote-aware; a `#` that starts a word outside quotes begins a
 * comment that runs to the end of the line; backslash-newline joins lines;
 * `>&` / `&>` redirections are not the background operator.
 */
function commandsOf(script) {
  const s = script.replace(/\\\r?\n/g, ' ').replace(/\r/g, '');
  const out = [];
  let cur = '';
  let quote = null;
  const heredocs = [];
  const emit = (op) => {
    out.push({ text: cur.trim(), op });
    cur = '';
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      cur += c;
      if (c === '\\' && quote === '"' && i + 1 < s.length) cur += s[++i];
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    if (c === '\\' && i + 1 < s.length) {
      cur += c + s[++i];
      continue;
    }
    if (c === '#' && (cur === '' || /\s$/.test(cur))) {
      while (i + 1 < s.length && s[i + 1] !== '\n') i++;
      continue;
    }
    // A here-document: `<<DELIM`, `<<-DELIM`, `<<'DELIM'`, `<<"DELIM"`. Its
    // body (the lines after this one, up to the delimiter line) is data, not
    // commands. `<<<` is a here-string and has no body.
    if (s.startsWith('<<', i) && s[i + 2] !== '<' && s[i - 1] !== '<') {
      const m = /^<<(-?)[ \t]*(['"]?)([A-Za-z0-9_]+)\2/.exec(s.slice(i));
      if (m) {
        heredocs.push({ delim: m[3], tabs: m[1] === '-' });
        cur += m[0];
        i += m[0].length - 1;
        continue;
      }
    }
    if (c === '\n' && heredocs.length) {
      // Skip each pending here-document's body, in order.
      let at = i + 1;
      for (const { delim, tabs } of heredocs) {
        for (;;) {
          if (at >= s.length) break;
          const end = s.indexOf('\n', at);
          const line = s.slice(at, end === -1 ? s.length : end);
          at = end === -1 ? s.length : end + 1;
          // Exactly the delimiter (`<<-` also strips leading tabs); with no
          // such line the body runs to the end of the script, as in bash.
          if ((tabs ? line.replace(/^\t+/, '') : line) === delim) break;
        }
      }
      heredocs.length = 0;
      emit(';');
      i = at - 1;
      continue;
    }
    // A newline right after `&&`, `||` or `|` (with nothing but blanks or a
    // comment since) does not end the list: bash reads the next line as the
    // operator's right side.
    if (
      c === '\n' &&
      cur.trim() === '' &&
      out.length &&
      ['&&', '||', '|'].includes(out[out.length - 1].op)
    ) {
      cur += ' ';
      continue;
    }
    const two = s.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      emit(two);
      i++;
    } else if (c === '&' && (s[i - 1] === '>' || s[i + 1] === '>')) {
      cur += c;
    } else if (c === ';' || c === '|' || c === '&' || c === '\n') {
      emit(c === '\n' ? ';' : c);
    } else {
      cur += c;
    }
  }
  emit('');
  return out;
}

/**
 * The lists of a script: runs of commands joined by `&&`, `||` or `|`, ended
 * by `;`, a newline, `&` or the end. Empty commands (blank lines, a comment
 * line) are dropped.
 */
function listsOf(script) {
  const lists = [];
  let cur = [];
  for (const cmd of commandsOf(script)) {
    const end = cmd.op === ';' || cmd.op === '&' || cmd.op === '';
    if (cmd.text === '') {
      // A blank line or a comment: it only ends the list being built.
      if (end && cur.length) {
        cur[cur.length - 1] = { ...cur[cur.length - 1], op: cur[cur.length - 1].op || ';' };
        lists.push(cur);
        cur = [];
      }
      continue;
    }
    cur.push(cmd);
    if (end) {
      lists.push(cur);
      cur = [];
    }
  }
  if (cur.length) lists.push(cur);
  return lists;
}

/** Words that open (or, for the second set, close) a compound command or a function body. */
const OPENS = new Set(['if', 'while', 'until', 'for', 'select', 'case', 'function', '{', '(']);
const CLOSES = new Set(['fi', 'done', 'esac', '}', ')']);
const BODY_KEYWORDS = new Set(['then', 'do', 'else', 'elif']);

/**
 * Where a command's command word is: after a leading `!`, `VAR=value`
 * assignments, `env [VAR=value...]` and `exec`. Returns `{ at, negated }`.
 */
function commandWord(ws) {
  let i = 0;
  let negated = false;
  if (ws[i] === '!') {
    negated = true;
    i++;
  }
  for (;;) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[i] || '')) i++;
    else if (ws[i] === 'env') {
      i++;
      while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[i] || '')) i++;
    } else if (ws[i] === 'exec') i++;
    // Wrappers that run their command and pass its exit status through:
    // `time` (and `time -p`), and `timeout <duration>` / `nice` only with
    // no options — an option can change the status (`timeout --preserve-status`
    // aside, `-k`/`-s` reshape it) or what runs, so a flagged form is not read.
    else if (ws[i] === 'time') i += ws[i + 1] === '-p' ? 2 : 1;
    else if (ws[i] === 'timeout' && /^\d+(\.\d+)?[smhd]?$/.test(ws[i + 1] || '')) i += 2;
    else if (ws[i] === 'nice' && !(ws[i + 1] || '').startsWith('-')) i++;
    else break;
  }
  return { at: i, negated };
}

/**
 * The eslint runs of a shell script whose failure FAILS it: each is the list
 * of file patterns of one eslint invocation at the repo root, following
 * `npm|pnpm|yarn run <script>` into the root `scripts` (with forwarded
 * arguments). Only a command word counts — `eslint`, `npx [opts] eslint`, or
 * a package manager, after `!`, `VAR=…`, `env VAR=…` or `exec` — never a word
 * further along (`echo npm run lint`), and never a comment.
 *
 * A run is credited only when it surely runs:
 *   - no `||` before it in its list (`true || npm run lint`), no literal
 *     `false` before it in its list (`false && npm run lint`), no `exit`
 *     anywhere before it, no `cd`/`pushd` away from the root before it;
 *   - not inside an `if` / `case` / loop / function body: whether a body runs
 *     depends on a condition this reader does not evaluate, so none of its
 *     runs is credited — conservative, it can only under-credit;
 * and only when its failure fails the script:
 *   - not negated, not backgrounded (`&`), not piped onward unless pipefail is
 *     on, and no `||` after it in its list;
 *   - with errexit on (`bash -e`), it ends its `&&` chain or its list is the
 *     script's last; with errexit off (a package script under `sh -c`, a
 *     non-bash step shell, after `set +e`), its list is the script's last,
 *     since only the last list's status is the script's.
 *
 * @param {string} script  a package script, or a step's `run:`
 * @param {Record<string,string>} scripts  the root package.json scripts
 * @param {{errexit?: boolean, pipefail?: boolean, wrappers?: Set<string>}} [opts]  the shell's
 *   starting state; `wrappers`, when given, collects each uncredited command word found
 *   in front of an eslint or package-manager word
 */
function eslintRuns(script, scripts, opts = {}, seen = new Set()) {
  const runs = [];
  let errexit = Boolean(opts.errexit);
  let pipefail = Boolean(opts.pipefail);
  let moved = false;
  let exited = false;
  let depth = 0;
  const lists = listsOf(script);
  lists.forEach((list, li) => {
    const lastList = li === lists.length - 1;
    list.forEach((cmd, k) => {
      let ws = words(cmd.text);
      // Compound commands: track how deep we are; a body keyword is stripped
      // so the command after it is read (and, at depth > 0, not credited).
      while (ws.length && (BODY_KEYWORDS.has(ws[0]) || CLOSES.has(ws[0]))) {
        if (CLOSES.has(ws[0])) depth = Math.max(0, depth - 1);
        ws = ws.slice(1);
      }
      // A function definition opens a body too: `name() {`, `name () {`, and
      // `function name {` (the `function` keyword is in OPENS).
      if (ws.length && (OPENS.has(ws[0]) || /^[\w-]+\(\)$/.test(ws[0]) || ws[1] === '()')) {
        depth++;
      }
      if (ws.length === 0) return;
      if (ws[0] === 'set') {
        const flags = ws.slice(1).join(' ');
        if (/(^|\s)-[a-z]*o\s+pipefail\b/.test(flags)) pipefail = true;
        if (/(^|\s)\+[a-z]*o\s+pipefail\b/.test(flags)) pipefail = false;
        if (/(^|\s)-[a-z]*o\s+errexit\b/.test(flags)) errexit = true;
        if (/(^|\s)\+[a-z]*o\s+errexit\b/.test(flags)) errexit = false;
        if (/(^|\s)\+[a-df-z]*e/.test(flags)) errexit = false;
        if (/(^|\s)-[a-df-z]*e/.test(flags)) errexit = true;
        return;
      }
      if (/^(cd|pushd)$/.test(ws[0])) {
        const to = ws[1];
        const home =
          to === '.' ||
          to === './' ||
          /^(\$GITHUB_WORKSPACE|\$\{\{\s*github\.workspace\s*\}\})\/?$/.test(to || '');
        if (!home) moved = true;
        return;
      }
      const { at, negated } = commandWord(ws);
      if (ws[at] === 'exit') {
        exited = true;
        return;
      }

      // The patterns of the eslint invocations this command makes, if any.
      const found = [];
      let binAt = -1;
      if (ws[at] === 'npx') {
        let n = at + 1;
        while (n < ws.length && ws[n].startsWith('-')) n++;
        if (n < ws.length && isEslintBin(ws[n])) binAt = n;
      } else if (at < ws.length && isEslintBin(ws[at])) binAt = at;
      if (binAt !== -1) {
        found.push(patternsOf(ws.slice(binAt + 1)));
      } else if (/^(npm|pnpm|yarn)$/.test(ws[at] || '')) {
        const rest = ws.slice(at + 1);
        // Another package's script lints that package, not this root's.
        if (rest.some((w) => OTHER_PACKAGE.test(w))) return;
        // The script name: after the verb and any flags. npm runs a script only
        // through `run` / `run-script` / `rr`, or a built-in lifecycle verb
        // (`npm test`) — `npm lint` is no script run. pnpm and yarn also run a
        // script named as the verb (`pnpm lint`).
        const skipFlags = (n) => {
          while (n < rest.length && rest[n].startsWith('-')) {
            n += !rest[n].includes('=') && PM_VALUE_OPTIONS.has(rest[n]) ? 2 : 1;
          }
          return n;
        };
        const verbAt = skipFlags(0);
        if (verbAt >= rest.length) return;
        const verb = rest[verbAt];
        let nameAt;
        let name;
        if (NPM_RUN_VERBS.has(verb)) {
          nameAt = skipFlags(verbAt + 1);
          name = rest[nameAt];
        } else if (ws[at] === 'npm') {
          if (!Object.prototype.hasOwnProperty.call(NPM_LIFECYCLE_VERBS, verb)) return;
          nameAt = verbAt;
          name = NPM_LIFECYCLE_VERBS[verb];
        } else {
          nameAt = verbAt;
          name = verb;
        }
        if (!name || !Object.prototype.hasOwnProperty.call(scripts, name) || seen.has(name)) {
          return;
        }
        // Arguments the package manager forwards to the script: npm only
        // those after `--`, pnpm and yarn every one after the name.
        const forwarded = rest.slice(nameAt + 1);
        const dashes = forwarded.indexOf('--');
        const extra =
          ws[at] === 'npm'
            ? dashes === -1
              ? []
              : forwarded.slice(dashes + 1)
            : forwarded.filter((w) => w !== '--');
        const added = patternsOf(extra);
        // npm, pnpm and yarn run a script under `sh -c`: no errexit, no pipefail.
        const inner = eslintRuns(
          scripts[name],
          scripts,
          { wrappers: opts.wrappers },
          new Set([...seen, name])
        );
        for (const run of inner) found.push([...run, ...added]);
      }
      if (found.length === 0) {
        // An eslint or package-manager word behind a command word this reader
        // does not credit (`xargs npm run lint`, `timeout -k 5 60 npx eslint`):
        // record the word, so the refusal can name it.
        const PM_OR_ESLINT = (w) => isEslintBin(w) || /^(npm|pnpm|yarn|npx)$/.test(w);
        if (
          opts.wrappers &&
          at < ws.length &&
          !PM_OR_ESLINT(ws[at]) &&
          ws.slice(at + 1).some(PM_OR_ESLINT)
        ) {
          opts.wrappers.add(ws[at]);
        }
        return;
      }

      const before = list.slice(0, k);
      const after = list.slice(k);
      const surelyRuns =
        !moved &&
        !exited &&
        depth === 0 &&
        !before.some((c) => c.op === '||') &&
        !before.some((c) => /^\s*false\s*$/.test(c.text));
      const pipedOn = cmd.op === '|';
      const failureCounts =
        !negated &&
        cmd.op !== '&' &&
        (!pipedOn || pipefail) &&
        !after.some((c) => c.op === '||') &&
        // In a list that is not the script's last, bash -e ignores a failure
        // anywhere but the list's final command, and a command to the left of
        // `&&` may not run this one at all — so only a run that starts its
        // list and ends its and-chain is credited there.
        (lastList || (errexit && before.length === 0 && !after.some((c) => c.op === '&&')));
      if (surelyRuns && failureCounts) runs.push(...found);
    });
  });
  return runs;
}

/** Whether a step's or job's `if:` is trivially true (absent, or one of GitHub's always-true forms). */
function triviallyTrue(cond) {
  if (cond === undefined || cond === true) return true;
  if (typeof cond !== 'string') return false;
  const c = cond.replace(/^\s*\$\{\{\s*([\s\S]*?)\s*\}\}\s*$/, '$1').trim();
  return ['true', 'success()', 'always()', '!cancelled()'].includes(c);
}
/** Whether `continue-on-error` can let a failure through (anything but absent or false). */
function mayContinue(value) {
  return !(
    value === undefined ||
    value === false ||
    /^\s*(false|\$\{\{\s*false\s*\}\})\s*$/.test(String(value))
  );
}

/** Whether the eslint pattern `pattern` (relative to the repo root) reaches `file`. */
function covers(pattern, file) {
  const p = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
  if (p === '.' || p === '') return true;
  if (/[*?[\]{}!]/.test(p)) return minimatch(file, p, { dot: true });
  return file === p || file.startsWith(`${p}/`);
}

function uncovered(runs, files) {
  // A run with no patterns lints eslint's default `.`.
  return files.filter(
    (f) => !runs.some((run) => (run.length ? run : ['.']).some((p) => covers(p, f)))
  );
}

/** The refusal's note naming the command words it saw an eslint run behind and did not credit. */
function wrapperNote(wrappers) {
  if (!wrappers.size) return '';
  const list = [...wrappers].map((w) => `\`${w}\``).join(', ');
  return ` (an eslint run behind ${list} is not credited: only \`time\`, and \`timeout <duration>\` or \`nice\` without options, pass its status through as read here)`;
}

function missingProblem(what, missing) {
  return (
    `${what} does not lint ${missing.length} guarded SDK file(s) ` +
    `(e.g. ${missing.slice(0, MAX_EXAMPLES).join(', ')}), so every lint guard is off for them — ` +
    `widen its file patterns back to cover packages/ui-bridge/src`
  );
}

/**
 * @param {object} opts
 * @param {string[]} opts.guardedFiles  repo-relative files some guard block reaches
 * @param {string} opts.packageJson     the root package.json text
 * @param {{rel: string, text: string}} opts.workflow  the CI workflow that holds the lint job
 * @param {string} opts.job             that job's id (`lint-and-test`)
 * @returns {string[]} problems
 */
function lintCoverageProblems({ guardedFiles, packageJson, workflow, job }) {
  const problems = [];
  if (!Array.isArray(guardedFiles) || guardedFiles.length === 0) {
    return ['no guarded files were passed, so lint coverage cannot be checked (fail closed)'];
  }
  let scripts;
  try {
    scripts = (JSON.parse(packageJson) || {}).scripts || {};
  } catch (e) {
    return [`package.json does not parse as JSON (${e.message}) (fail closed)`];
  }

  // The root `lint` script.
  if (typeof scripts.lint !== 'string') {
    problems.push('the root package.json has no `lint` script, so nothing lints the guarded files');
  } else {
    // npm runs a script under `sh -c`: no errexit, no pipefail.
    const wrappers = new Set();
    const runs = eslintRuns(scripts.lint, scripts, { wrappers }, new Set(['lint']));
    if (runs.length === 0) {
      problems.push(
        `the root \`lint\` script (${JSON.stringify(scripts.lint)}) runs no eslint${wrapperNote(wrappers)}`
      );
    } else {
      const missing = uncovered(runs, guardedFiles);
      if (missing.length)
        problems.push(missingProblem('the root `lint` script (package.json)', missing));
    }
  }

  // The CI lint job: the union of its eslint runs at the repo root.
  let doc;
  try {
    doc = YAML.parse(workflow.text);
  } catch (e) {
    return [
      ...problems,
      `${workflow.rel} does not parse as YAML (${e.message.split('\n')[0]}) (fail closed)`,
    ];
  }
  const jobDef = doc && doc.jobs && doc.jobs[job];
  if (!jobDef || !Array.isArray(jobDef.steps)) {
    return [
      ...problems,
      `${workflow.rel} has no job \`${job}\` with steps, so CI's lint run cannot be read (fail closed)`,
    ];
  }
  // working-directory and shell: step, then job, then workflow defaults.
  const runDefault = (key) =>
    (jobDef.defaults && jobDef.defaults.run && jobDef.defaults.run[key]) ??
    (doc.defaults && doc.defaults.run && doc.defaults.run[key]);
  const runs = [];
  const ciWrappers = new Set();
  // A job that may be skipped, or whose failure is let through, credits nothing.
  const jobCounts = triviallyTrue(jobDef.if) && !mayContinue(jobDef['continue-on-error']);
  for (const step of jobCounts ? jobDef.steps : []) {
    if (!step || typeof step.run !== 'string') continue;
    if (!triviallyTrue(step.if) || mayContinue(step['continue-on-error'])) continue;
    const dir = step['working-directory'] ?? runDefault('working-directory');
    if (dir !== undefined && !['.', './', ''].includes(String(dir))) continue;
    // GitHub runs a Linux step under `bash -e {0}` by default, under
    // `bash --noprofile --norc -eo pipefail {0}` when `shell: bash` is named,
    // and under `sh -e {0}` for `shell: sh`. Any other shell (`bash {0}`,
    // `pwsh`, `cmd`, `python`, ...) is read with errexit off, so only a run
    // whose failure is the step's final status is credited.
    const shell = step.shell ?? runDefault('shell');
    const errexit = shell === undefined || shell === 'bash' || shell === 'sh';
    runs.push(
      ...eslintRuns(step.run, scripts, {
        errexit,
        pipefail: shell === 'bash',
        wrappers: ciWrappers,
      })
    );
  }
  if (runs.length === 0) {
    problems.push(
      `${workflow.rel} job \`${job}\` runs no eslint at the repo root whose failure fails the job, so CI lints no guarded file${wrapperNote(ciWrappers)}`
    );
  } else {
    const missing = uncovered(runs, guardedFiles);
    if (missing.length) problems.push(missingProblem(`${workflow.rel} job \`${job}\``, missing));
  }
  return problems;
}

module.exports = {
  lintCoverageProblems,
  eslintRuns,
  patternsOf,
  covers,
  triviallyTrue,
  mayContinue,
};
