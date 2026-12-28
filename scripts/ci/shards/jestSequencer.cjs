/** Splits `jest --shard` by time, and starts the longest files first. */
const Sequencer = require('@jest/test-sequencer').default;
const { secondsOf, split } = require('./split.cjs');

module.exports = class TimedSequencer extends Sequencer {
  shard(tests, { shardIndex, shardCount }) {
    const paths = new Set(
      split(
        'jest',
        tests.map((test) => test.path),
        shardCount
      )[shardIndex - 1]
    );

    return tests.filter((test) => paths.has(test.path));
  }

  sort(tests) {
    return [...tests].sort(
      (a, b) => secondsOf('jest', b.path) - secondsOf('jest', a.path)
    );
  }
};
