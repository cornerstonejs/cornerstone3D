import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { readShard, secondsOf, split } = require('./split.cjs');
const times = require('./times.json');

for (const suite of Object.keys(times)) {
  const files = [
    ...Object.keys(times[suite]),
    ...Array.from({ length: 200 }, (_, i) => `packages/new/${i}.js`),
  ];

  for (const count of [1, 3, 5, 8]) {
    test(`${suite} in ${count} parts: each file once, in any order of the input`, () => {
      const parts = split(suite, files, count);

      assert.equal(parts.length, count);
      assert.deepEqual(parts.flat().sort(), [...files].sort());
      assert.deepEqual(split(suite, [...files].reverse(), count), parts);
    });
  }

  test(`${suite}: the parts take about the same time`, () => {
    const sums = split(suite, files, 3).map((part) =>
      part.reduce((sum, file) => sum + secondsOf(suite, file), 0)
    );
    const longest = Math.max(...files.map((file) => secondsOf(suite, file)));

    assert.ok(Math.max(...sums) - Math.min(...sums) <= longest);
  });
}

test('a shard is a number of a part and of all parts', () => {
  assert.deepEqual(readShard('2/5'), { index: 2, count: 5 });
  for (const wrong of ['0/3', '4/3', '3', 'a/b', '1/0', '']) {
    assert.throws(() => readShard(wrong), /written as 2\/5/);
  }
});
