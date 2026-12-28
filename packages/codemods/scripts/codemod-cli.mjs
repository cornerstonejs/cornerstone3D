import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cli = require.resolve('codemod/codemod');

/** Use the same bundled dependency for fixtures, validation and migration. */
export function runCodemod(args, options) {
  const result = spawnSync(
    process.execPath,
    [cli, '--disable-analytics', ...args],
    options
  );
  if (result.error) {
    throw result.error;
  }
  return result;
}
