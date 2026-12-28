import assert from 'node:assert/strict';
import { globSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { relative, resolve } from 'node:path';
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

test('the first Karma job gets fewer files when it also runs the decoders', () => {
  const files = ['a.js', 'b.js', 'c.js', 'd.js'];
  const [first, second] = split('karma', files, 2, 2);

  assert.deepEqual([...first, ...second].sort(), files);
  assert.equal(first.length + 2, second.length);
});

test('an unmeasured browser file gets the median cost of a measured file', () => {
  const costs = Object.values(times.vitest);
  const estimate = secondsOf(
    'vitest',
    'tests/vitest-browser/new.browser.test.ts'
  );

  assert.ok(
    costs.filter((cost) => cost <= estimate).length >= costs.length / 2
  );
  assert.ok(
    costs.filter((cost) => cost >= estimate).length >= costs.length / 2
  );
  assert.equal(secondsOf('karma', 'new.js'), 1);
  assert.equal(secondsOf('jest', 'new.js'), 1);
});

test('the four browser jobs use the same split for absolute and relative paths', () => {
  const root = resolve(import.meta.dirname, '../../..');
  // Vitest can also create screenshot directories named after the test files.
  const files = globSync('tests/vitest-browser/**/*.browser.test.ts', {
    cwd: root,
  }).filter((file) => statSync(resolve(root, file)).isFile());
  const absolute = files.map((file) => resolve(root, file));
  const parts = split('vitest', absolute, 4);
  const loads = parts.map((part) =>
    part.reduce((sum, file) => sum + secondsOf('vitest', file), 0)
  );

  assert.ok(files.length > 0);
  assert.deepEqual(parts.flat().sort(), absolute.sort());
  assert.deepEqual(
    parts.map((part) => part.map((file) => relative(root, file))),
    split('vitest', files.reverse(), 4)
  );
  assert.ok(Math.max(...loads) - Math.min(...loads) <= 1, loads.join(', '));
});

test('a shard is a number of a part and of all parts', () => {
  assert.deepEqual(readShard('2/5'), { index: 2, count: 5 });
  for (const wrong of ['0/3', '4/3', '3', 'a/b', '1/0', '']) {
    assert.throws(() => readShard(wrong), /written as 2\/5/);
  }
});
