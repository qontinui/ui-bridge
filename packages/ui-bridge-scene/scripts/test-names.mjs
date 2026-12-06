#!/usr/bin/env node
/**
 * The full name of every test vitest collects from one test file under one
 * config, as one JSON array on stdout, without running a test or a hook:
 * `node scripts/test-names.mjs <config> <test file>`, from the package.
 *
 * Each name is built as vitest's JSON reporter builds `fullName` (the titles
 * of the test's suites, outermost first, then its own, joined by a space),
 * which is what scripts/mutation-verdict.mjs matches a mutant's `kills`
 * against. So src/mutation-verdict.test.ts can hold scripts/mutants.mjs to
 * the names the suite really declares. A test that would skip (a smoke on a
 * box with no Chromium) is listed like any other: skipping changes no name.
 *
 * The config's globalSetup is not run, since collecting runs no test; the
 * unit suite that calls this has already built what the files import.
 * Vitest's own output goes to stderr. Exit 1, with the reason, when the file
 * is not collected exactly once or does not load; exit 2 on a bad argument.
 */
import { createVitest } from 'vitest/node';

const [config, file, ...extra] = process.argv.slice(2);
if (!config || !file || extra.length > 0) {
  console.error('usage: node scripts/test-names.mjs <config> <test file>');
  process.exit(2);
}

const vitest = await createVitest(
  'test',
  { config, watch: false, globalSetup: [] },
  {},
  { stdout: process.stderr }
);
/** @type {string[]} */
const names = [];
/** @type {string[]} */
const problems = [];
try {
  const { testModules, unhandledErrors } = await vitest.collect([file]);
  const modules = testModules.filter((m) => m.moduleId.endsWith(`/${file}`));
  if (modules.length !== 1 || testModules.length !== 1) {
    problems.push(`collected ${testModules.length} file(s) for ${file}, not exactly that one`);
  }
  for (const module of modules) {
    for (const error of module.errors()) problems.push(`${file} failed to load: ${error.message}`);
    for (const test of module.children.allTests()) {
      /** @type {string[]} */
      const titles = [];
      for (let suite = test.task.suite; suite; suite = suite.suite) titles.unshift(suite.name);
      names.push(test.task.name ? [...titles, test.task.name].join(' ') : titles.join(' '));
    }
  }
  for (const error of unhandledErrors) problems.push(`unhandled error: ${String(error)}`);
} finally {
  await vitest.close();
}
if (problems.length > 0) {
  for (const problem of problems) console.error(`[test-names] ${problem}`);
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(names)}\n`);
