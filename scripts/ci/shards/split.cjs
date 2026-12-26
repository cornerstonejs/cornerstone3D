/**
 * Splits the test files of a suite into parts that take about the same time,
 * so that CI can run the parts on machines of their own.
 *
 * Jest and Vitest have a `--shard` option that counts files. One file of this
 * repository takes two minutes and most take less than a second, so equal
 * counts give very unequal times. `times.json` holds the seconds of the files
 * that take long, from a CI run. A file that is not in it counts as short.
 */
const path = require('path');
const times = require('./times.json');

const ROOT = path.resolve(__dirname, '../../..');
const SHORT = 1;

/** The path of a file as `times.json` writes it. */
function toKey(file) {
  return path
    .relative(ROOT, path.resolve(ROOT, file))
    .split(path.sep)
    .join('/');
}

/** The seconds that a file of a suite is expected to take. */
function secondsOf(suite, file) {
  return times[suite]?.[toKey(file)] ?? SHORT;
}

/**
 * The longest files go first, each into the part that has the least to do so
 * far. The result depends on the names and times only, so every machine
 * splits the same way, and each file is in exactly one part.
 *
 * @param {string} suite - `jest`, `karma` or `vitest`
 * @param {string[]} files - every test file of the suite
 * @param {number} count - the number of parts
 * @returns {string[][]} the files of each part, longest first
 */
function split(suite, files, count) {
  const parts = Array.from({ length: count }, () => ({
    seconds: 0,
    files: [],
  }));
  const byTime = files
    .map((file) => ({
      file,
      key: toKey(file),
      seconds: secondsOf(suite, file),
    }))
    .sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : 1));

  for (const { file, seconds } of byTime) {
    const part = parts.reduce((least, next) =>
      next.seconds < least.seconds ? next : least
    );

    part.files.push(file);
    part.seconds += seconds;
  }

  return parts.map((part) => part.files);
}

/**
 * Reads `2/5`.
 *
 * @param {string} value - the number of the part, from 1, and of all parts
 */
function readShard(value) {
  const [, index, count] = /^(\d+)\/(\d+)$/.exec(value) ?? [];

  if (!(Number(index) >= 1 && Number(index) <= Number(count))) {
    throw new Error(`A shard is written as 2/5, not as "${value}".`);
  }

  return { index: Number(index), count: Number(count) };
}

module.exports = { split, readShard, secondsOf, toKey };
