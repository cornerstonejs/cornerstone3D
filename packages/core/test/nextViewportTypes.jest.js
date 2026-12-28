import { beforeAll, describe, it, expect } from '@jest/globals';
import { spawnSync } from 'child_process';
import path from 'path';

const typesFolder = path.resolve(__dirname, 'types');
const compiler = require.resolve('typescript/bin/tsc');

/**
 * The result of the TypeScript compiler on both files of the `types` folder,
 * with the options of the repository, and the errors that it reports. One run
 * checks both, because it reads all the sources of core first.
 */
let result;
let errors;

beforeAll(() => {
  result = spawnSync(
    process.execPath,
    [
      compiler,
      '-p',
      path.join(typesFolder, 'tsconfig.contracts.json'),
      '--pretty',
      'false',
    ],
    { cwd: typesFolder, encoding: 'utf8' }
  );
  errors = `${result.stdout}${result.stderr}`
    .split('\n')
    .filter((line) => line.includes('error TS'));
}, 300000);

describe('The types of a next viewport', () => {
  it('accept the calls of the migration guide without a cast', () => {
    expect(errors.filter((line) => !/viewportContracts/.test(line))).toEqual(
      []
    );
  });

  it('refuse a registered class without the members that the rendering engine calls', () => {
    expect(errors.filter((line) => /viewportContracts/.test(line))).toEqual([]);
    expect(result.status).toBe(0);
  });
});
