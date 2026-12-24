/**
 * The one test file `scripts/scene-oracle.mjs` runs: it executes one command in
 * the oracle's own environment and writes the result where the script reads it.
 */
import { writeFileSync } from 'node:fs';
import { test } from 'vitest';
import { main, type CliRequest, type CliResult } from './commands';

test('scene-oracle command', async () => {
  const request = JSON.parse(process.env.SCENE_ORACLE_REQUEST!) as CliRequest;
  let result: CliResult;
  try {
    result = await main(request);
  } catch (e) {
    result = { text: `scene-oracle: ${e instanceof Error ? e.message : String(e)}`, exit: 2 };
  }
  writeFileSync(process.env.SCENE_ORACLE_RESULT!, JSON.stringify(result));
}, 3_600_000);
