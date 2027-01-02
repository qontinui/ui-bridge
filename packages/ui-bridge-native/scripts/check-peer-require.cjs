#!/usr/bin/env node
// Of the `require` forms, Metro collects a dependency only from a literal
// `require('name')` call. This fails the build when the bundled output calls
// esbuild's `__require` shim, or has no literal require of the optional peer.
const fs = require('node:fs');
const path = require('node:path');

const dist = path.join(__dirname, '..', 'dist');
const files = fs
  .readdirSync(dist, { recursive: true })
  .filter((file) => /\.m?js$/.test(file));

const problems = [];
let literal = 0;
for (const file of files) {
  const code = fs.readFileSync(path.join(dist, file), 'utf8');
  for (const [call] of code.matchAll(/__require\d*\([^)]*\)/g)) {
    problems.push(`${file}: ${call}`);
  }
  literal += (code.match(/(?<!_)require\(["']@qontinui\/ui-bridge\/specs["']\)/g) ?? []).length;
}
if (literal === 0) problems.push('no literal require of @qontinui/ui-bridge/specs in dist');

if (problems.length > 0) {
  console.error(`check-peer-require: Metro cannot bundle these:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-peer-require: ${literal} literal require(s) of the optional peer`);
