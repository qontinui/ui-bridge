import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * The argv prefix that runs npm without a shell. On Windows `npm` is a `.cmd`
 * shim, which Node cannot spawn directly (ENOENT, or EINVAL for `npm.cmd`), so
 * the CLI that ships beside this Node is run instead.
 */
export function npmCommand() {
  if (process.platform === 'win32') {
    const cli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
    if (existsSync(cli)) return [process.execPath, cli];
  }
  return ['npm'];
}
