import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  METRICS,
  copyTargets,
  keepLineEndings,
  locatedEntries,
  migrate,
  parseMetrics,
  printSummary,
  slashed,
  snapshot,
  summarize,
  targetTexts,
  workflowSteps,
  writeBack,
} from '../scripts/run-registry.mjs';

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cs3d-migrate-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const read = (path) => readFileSync(path, 'utf8');
const consumer = (folder) => (name) =>
  fileURLToPath(new URL(`./${folder}/${name}.ts`, import.meta.url));
const viewer = consumer('viewer');
const editor = consumer('editor');

test('the API map and the agent guide run the full workflow in order', () => {
  const steps = workflowSteps();
  const guide = new URL(
    '../../docs/docs/migration-guides/6x/',
    import.meta.url
  );

  const map = read(new URL('for-agents/3-api-map.md', guide));
  const coverage = map
    .split(/^##+ /m)
    .find((section) => section.startsWith('What the codemods handle\n'));
  assert.ok(coverage, 'The API map must introduce the codemods');
  assert.deepEqual(
    Array.from(coverage.matchAll(/^\|\s*`([\w-]+)`\s*\|/gm), (m) => m[1]),
    steps,
    'The API map must explain each step in execution order'
  );

  // The landing page only links the two guides; the agent guide runs the steps.
  const text = read(new URL('for-agents/index.md', guide));
  const listed = Array.from(
    text.matchAll(/^\d+\. `([\w-]+)`/gm),
    (match) => match[1]
  );
  assert.deepEqual(listed, steps);

  const commands = text
    .split('\n')
    .filter((line) =>
      line.startsWith('./node_modules/.bin/cornerstone-migrate ')
    );
  assert.equal(commands.length, 2);
  assert.match(commands[0], / --dry-run\b/);
  assert.doesNotMatch(commands[1], / --dry-run\b/);
  for (const command of commands) {
    assert.doesNotMatch(command, / --steps\b/);
  }
});

test('an empty set of changes needs exactly one completion record per file', () => {
  const files = new Map([['viewer.ts', 'export {};']]);
  const start = 'Workflow completed in 1s\nMetrics:\n';
  const completion = '  cornerstone3d-6-completed:\n    file=viewer.ts: 1\n';
  assert.deepEqual(parseMetrics(start + completion, files), []);
  for (const broken of [
    '',
    'Workflow completed in 1s',
    'Metrics:\n' + completion,
    start,
    start + completion + completion,
    start + completion.replace('viewer.ts', 'other.ts'),
    start + completion + '  ' + METRICS.manual + ':\n',
    start + completion + '  unknown:\n',
    start + completion + '    truncated: ',
    start +
      completion +
      '  ' +
      METRICS.manual +
      ':\n    file=viewer.ts, line=0, rule=check: 1',
  ]) {
    assert.throws(() => parseMetrics(broken, files));
  }
});

test('a file that a step only deletes lines from counts as changed', () => {
  const step = (files, metrics = []) => ({
    step: 'api-names',
    status: 0,
    seconds: 1,
    files,
    metrics,
  });
  const { totals, files } = summarize([
    step({ 'src/deleted.ts': { changedLines: 0 } }),
    step({
      'src/deleted.ts': { changedLines: 0 },
      'src/edited.ts': { changedLines: 2 },
    }),
  ]);

  assert.equal(totals.filesChanged, 2);
  assert.equal(totals.changedLines, 2);
  assert.deepEqual(Object.keys(files), ['src/deleted.ts', 'src/edited.ts']);
  // A file that has only report entries stays out.
  const reported = summarize([
    step({}, [
      {
        metric: METRICS.manual,
        rule: 'rule',
        file: 'src/a.ts',
        line: 1,
        count: 1,
      },
    ]),
  ]);
  assert.equal(reported.totals.filesChanged, 0);
  assert.equal(reported.totals.manualFiles, 1);
});

test('summary distinguishes changed lines from optional rewrite counts', (t) => {
  const output = [];
  t.mock.method(console, 'log', (line) => output.push(line));
  const step = {
    step: 'display-sets',
    status: 0,
    files: { 'viewer.ts': { changedLines: 5 } },
    metrics: [],
  };
  printSummary(summarize([step]));
  assert.match(output.at(-1), /5 changed lines, manual 0/);
  assert.doesNotMatch(output.join('\n'), /rewritten/);

  const counted = {
    ...step,
    step: 'api-names',
    metrics: [
      { file: 'viewer.ts', metric: METRICS.rewritten, count: 1, rule: 'api' },
    ],
  };
  printSummary(summarize([step, counted]));
  assert.match(
    output.at(-1),
    /10 changed lines, rewritten 1 \(counted by api-names\)/
  );
});

test('two loose inputs with the same basename remain distinct and overlapping targets are counted once', (t) => {
  const root = sandbox(t);
  const sources = ['a', 'b'].map((name) => {
    const folder = join(root, name);
    mkdirSync(folder);
    const file = join(folder, 'entry.ts');
    writeFileSync(file, name);
    return file;
  });
  const work = join(root, 'work');
  const copy = copyTargets([...sources, join(root, 'a')], work);
  assert.equal(copy.files.length, 2);
  assert.deepEqual([...snapshot(work).values()].sort(), ['a', 'b']);
  assert.ok(
    copy.files.every(
      ({ work }) => work.endsWith('.ts') && !work.includes('entry.ts/entry.ts')
    )
  );
});

test('Markdown diagnostics follow earlier edits and preserve ambiguous step inputs', (t) => {
  const root = sandbox(t);
  const doc = join(root, 'readme.md');
  const work = join(root, 'work');
  writeFileSync(
    doc,
    [
      '# Test',
      '~~~ts',
      'first();',
      'second();',
      '~~~',
      '~~~js',
      'third();',
      '~~~',
    ].join('\n')
  );
  const copy = copyTargets([doc], work, { markdown: true });
  const [first, second] = copy.documents[0].snippetFiles;
  const before = snapshot(work);
  const after = new Map(before);
  after.set(first, 'combined();');
  const entries = locatedEntries(
    {
      inputs: [before],
      after,
      results: [
        {
          step: 'check',
          metrics: [
            { file: first, line: 2 },
            { file: second, line: 1 },
          ],
        },
      ],
    },
    copy
  );
  assert.equal(entries[0].location, 'step-input');
  assert.equal(entries[0].inputFile, first);
  assert.equal(entries[0].line, 2);
  assert.equal(entries[0].snippet, 'second();');
  assert.equal(entries[1].location, 'final');
  assert.equal(entries[1].line, 6);
  assert.equal(entries[1].target, doc);
  assert.equal(entries[1].snippet, 'third();');
});

test('do not overwrite edits while migrating or let a report replace a source', (t) => {
  const root = sandbox(t);
  const files = ['first.ts', 'last.ts'].map((f) => join(root, f));
  for (const file of files) writeFileSync(file, 'before');
  const work = join(root, 'copy');
  const copy = copyTargets(files, work);
  const before = snapshot(work);
  const after = new Map([...before].map(([key]) => [key, 'after']));
  writeFileSync(files[1], 'someone else edited this');
  assert.throws(() => writeBack(copy, before, after), /Source changed/);
  const link = join(root, 'report.json');
  symlinkSync(files[0], link);
  assert.throws(
    () => migrate(files, { json: files[0] }),
    /distinct output paths/
  );
  assert.throws(() => migrate(files, { diff: link }), /regular file/);
  assert.throws(() => migrate(files, { work: root }), /empty work/);
  assert.throws(
    () => migrate(files, { steps: 'does-not-exist' }),
    /Unknown step/
  );
  assert.equal(read(files[0]), 'before');
  assert.equal(read(files[1]), 'someone else edited this');
});

test('a Windows path gets the slashes that the report of the codemod tool has', () => {
  assert.equal(slashed('src\\panes\\viewer.ts', '\\'), 'src/panes/viewer.ts');
  // A backslash is a character of a file name on the other platforms.
  assert.equal(slashed('src/a\\b.ts', '/'), 'src/a\\b.ts');
});

test('a migrated file keeps its line endings', (t) => {
  assert.equal(keepLineEndings('a\nb\n', 'a\r\nc\r\nb\r\n'), 'a\nc\nb\n');
  assert.equal(keepLineEndings('a\r\nb', 'a\r\nc\nb'), 'a\r\nc\r\nb');
  // A file with both kinds has no single one to go back to.
  assert.equal(keepLineEndings('a\r\nb\nc', 'a\r\nd\nc'), 'a\r\nd\nc');

  const root = sandbox(t);
  const lines = [
    "import { Enums, RenderingEngine } from '@cornerstonejs/core';",
    "const engine = new RenderingEngine('engine');",
    'engine.enableElement({',
    "  viewportId: 'axial',",
    '  element,',
    '  type: Enums.ViewportType.ORTHOGRAPHIC,',
    '});',
    '',
  ];
  const files = ['\n', '\r\n'].map((ending, index) => {
    const file = join(root, `viewer-${index}.ts`);
    writeFileSync(file, lines.join(ending));
    return file;
  });
  const options = { steps: 'viewport-types', 'no-files': true };
  migrate(files, options);
  const [lf, crlf] = files.map(read);
  assert.match(lf, /PLANAR,\n {2}defaultOptions: /);
  assert.doesNotMatch(lf, /\r/);
  assert.equal(crlf, lf.replaceAll('\n', '\r\n'));
});

test('no file is written if a step fails after a successful transform', (t) => {
  const root = sandbox(t);
  const input = join(root, 'viewer.ts');
  copyFileSync(viewer('before'), input);
  const registry = join(root, 'registry');
  mkdirSync(registry);
  const stepPath = fileURLToPath(
    new URL('../registry/cornerstone3d/6/api-names', import.meta.url)
  );
  symlinkSync(stepPath, join(registry, 'api-names'), 'dir');
  writeFileSync(
    join(registry, 'workflow.yaml'),
    "source: '@cornerstonejs/cornerstone3d-6-api-names'\nsource: '@cornerstonejs/cornerstone3d-6-missing'\n"
  );
  assert.throws(() => migrate([input], { registry }), /Step missing/);
  assert.equal(read(input), read(viewer('before')));
});

test('a dry run predicts the report, edits and line numbers, then applying twice changes nothing more', (t) => {
  const root = sandbox(t);
  const file = join(root, 'viewer.ts');
  copyFileSync(viewer('before'), file);
  const clean = join(root, 'clean.js');
  writeFileSync(clean, 'const unrelated = 3;\n');
  const json = join(root, 'report.json');
  const diff = join(root, 'review.diff');
  const options = { json, diff, 'no-files': true };
  const dry = migrate([file, clean], { ...options, 'dry-run': true });
  assert.equal(read(file), read(viewer('before')));
  assert.equal(dry.steps.length, 8);
  assert.deepEqual(JSON.parse(read(json)).entries, dry.entries);
  assert.equal(dry.summary.totals.manual, 8);
  assert.equal(dry.summary.totals.review, 1);
  assert.equal(dry.summary.totals.rewritten, 3);
  const patch = read(diff);
  assert.match(patch, /getAnnotations\(\{ toolName:/);
  const result = migrate([file, clean], options);
  assert.deepEqual(result.entries, dry.entries);
  assert.equal(read(diff), patch);
  assert.equal(read(file), read(viewer('automatic')));
  const final = read(file).split('\n');
  for (const entry of result.entries) {
    assert.equal(entry.target, file);
    if (entry.location === 'final')
      assert.equal(final[entry.line - 1].trim(), entry.snippet);
  }
  const lock = result.entries.find(({ snippet }) =>
    snippet.includes('setAnnotationLocked')
  );
  assert.equal(lock.inputLine, 20);
  // The comment in place of the 5.x add call takes two lines.
  assert.equal(lock.line, 17);
  assert.equal(
    result.entries.find(({ snippet }) => snippet.includes('config:')).location,
    'step-input'
  );
  const repeat = migrate([file, clean], options);
  assert.equal(read(diff), '');
  assert.equal(repeat.summary.totals.filesChanged, 0);
  assert.equal(read(clean), 'const unrelated = 3;\n');
});

test('an editor gets each safe edit once and one entry for each decision', (t) => {
  const root = sandbox(t);
  const file = join(root, 'editor.ts');
  const done = join(root, 'done.ts');
  copyFileSync(editor('before'), file);
  // The second file is the result of an earlier run. Nothing in it changes.
  copyFileSync(editor('automatic'), done);
  const result = migrate([file, done], { 'no-files': true });
  assert.equal(read(file), read(editor('automatic')));
  assert.equal(read(done), read(editor('automatic')));
  const lines = read(file).split('\n');
  const decisions = (target) =>
    result.entries
      .filter((e) => e.target === target && e.metric !== METRICS.rewritten)
      .sort((a, b) => a.line - b.line)
      .map(({ metric, rule, line, location, snippet }) => {
        assert.equal(location, 'final');
        assert.equal(lines[line - 1].trim(), snippet);
        return [line, metric === METRICS.manual, rule.split(':')[0]];
      });
  const open = [
    [15, true, 'createNiftiImageIdsAndCacheMetadata'],
    [26, false, 'segmentation.updateSegment in a loop'],
    [39, true, 'segmentation.updateSegment'],
    [49, true, 'segmentation.editSegmentMask'],
    [60, true, 'utilities.segmentation.LabelmapMemo'],
  ];
  // 5.x sent a volume pane to its middle slice. The new name does not.
  const reset = [21, false, 'resetViewState'];
  assert.deepEqual(decisions(file), [open[0], reset, ...open.slice(1)]);
  assert.match(
    result.entries.find(({ line }) => line === reset[0]).rule,
    /keeps the slice.*middle slice.*setImageIdIndex/
  );
  // Only the edit itself can tell that a reset had another name before.
  assert.deepEqual(decisions(done), open);
  assert.equal(result.summary.totals.rewritten, 2);
});

test('beta display moves report ambiguous uses and migrate nested calls in one run', (t) => {
  const root = sandbox(t);
  const names = [
    'display-data-moves',
    'display-data-ambiguous',
    'display-typed-controls',
    'display-overlap',
  ];
  const fixture = (name, file) =>
    new URL(
      '../registry/cornerstone3d/6/api-names/tests/typescript/' +
        name +
        '/' +
        file +
        '.ts',
      import.meta.url
    );
  const inputs = names.map((name) => {
    const file = join(root, name + '.ts');
    copyFileSync(fixture(name, 'input'), file);
    return file;
  });
  const options = { steps: 'settings,api-names', 'no-files': true };
  const dry = migrate(inputs, { ...options, 'dry-run': true });
  inputs.forEach((f, i) =>
    assert.equal(read(f), read(fixture(names[i], 'input')))
  );
  const applied = migrate(inputs, options);
  assert.deepEqual(applied.entries, dry.entries);
  inputs.forEach((f, i) =>
    assert.equal(read(f), read(fixture(names[i], 'expected')))
  );
  const manual = applied.entries.filter((e) => e.metric.endsWith('-manual'));
  const lines = (i) =>
    manual
      .filter((e) => e.target === inputs[i])
      .map((e) => e.line)
      .sort((a, b) => a - b);
  assert.deepEqual(lines(0), []);
  assert.deepEqual(lines(1), [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16]);
  assert.deepEqual(lines(2), [10, 11, 12, 13, 19, 23, 24, 25, 26, 27, 28, 34]);
  assert.deepEqual(lines(3), []);
  assert.equal(migrate(inputs, options).summary.totals.filesChanged, 0);
});

test('generated stack mounts isolate shared first frames and release only owned registrations', async (t) => {
  // Run the fixture that jssg compares with the real transform. Only the
  // renderer is replaced, so this test needs no DOM or GPU.
  const root = sandbox(t);
  const directory = join(root, 'node_modules', '@cornerstonejs', 'core');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({ type: 'module', exports: './index.js' })
  );
  writeFileSync(
    join(directory, 'index.js'),
    `
    import { randomUUID } from 'node:crypto';
    export const utilities = { uuidv4: randomUUID };
    export const Enums = { ViewportType: { PLANAR: 'planar' } };
    export const displaySetRegistry = {
      add(id, descriptor) { this.records.set(id,descriptor); },
      get(id) { return this.records.get(id); },
      remove(id) { this.records.delete(id); },
      records: new Map(),
    };
    export class RenderingEngine {
      enableElement({element}) { this.viewport = element; }
      getViewport() { return this.viewport; }
    }
  `
  );
  copyFileSync(
    new URL(
      '../registry/cornerstone3d/6/display-sets/tests/tsx/positive-javascript/expected.js',
      import.meta.url
    ),
    join(root, 'mount.mjs')
  );
  const { default: mount } = await import(join(root, 'mount.mjs'));
  const { displaySetRegistry: registry } = await import(
    join(directory, 'index.js')
  );
  const ids = [];
  const pane = {
    setDisplaySets({ displaySetId }) {
      ids.push(displaySetId);
    },
  };
  await Promise.all([mount(pane, ['first', 'a']), mount(pane, ['first', 'b'])]);
  assert.notEqual(ids[0], ids[1]);
  assert.equal(registry.get(ids[0]).imageIds[1], 'a');
  assert.equal(registry.get(ids[1]).imageIds[1], 'b');
  for (const id of ids) registry.remove(id);
  for (let index = 0; index < 40; index++) {
    await mount(pane, ['first', String(index)]);
    const id = ids.at(-1);
    assert.equal(registry.records.size, 1);
    registry.remove(id);
  }
  await assert.rejects(
    mount(
      {
        async setDisplaySets() {
          throw new Error('failed');
        },
      },
      ['bad']
    ),
    /failed/
  );
  assert.equal(registry.records.size, 0);
  const other = { imageIds: ['other'] };
  await assert.rejects(
    mount(
      {
        setDisplaySets({ displaySetId }) {
          registry.add(displaySetId, other);
          throw new Error('superseded');
        },
      },
      ['bad']
    ),
    /superseded/
  );
  assert.deepEqual([...registry.records.values()], [other]);
});

test('a Vue setup ending in a volume render migrates across steps', (t) => {
  const root = sandbox(t);
  const file = join(root, 'Viewport.vue');
  writeFileSync(
    file,
    `<script setup lang="ts">
import { Enums, RenderingEngine, type Types, volumeLoader } from '@cornerstonejs/core'
const setup = async (element: HTMLDivElement, imageIds: string[]) => {
  const engine = new RenderingEngine('engine')
  const viewportId = 'ct'
  engine.enableElement({ element, viewportId, type: Enums.ViewportType.ORTHOGRAPHIC })
  const viewport = engine.getViewport(viewportId) as Types.IVolumeViewport
  const volumeId = 'series'
  const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds })
  volume.load()
  viewport.setVolumes([{ volumeId }])
  // Render the image
  viewport.render()
}
</script>
<template><div /></template>`
  );
  const options = { steps: 'viewport-types,classes-and-types,display-sets' };
  const result = migrate([file], options);
  const output = read(file);
  assert.match(output, /ViewportType\.PLANAR/);
  assert.match(output, /engine\.getViewport<PlanarViewport>/);
  assert.doesNotMatch(output, /\bTypes\b|\.setVolumes\(/);
  assert.match(output, /displaySetRegistry\.add\(volumeId,/);
  assert.match(
    output,
    /await viewport\.setDisplaySets\(.*\);\s+\/\/ Render the image\s+viewport\.render\(\)/
  );
  assert.equal(result.summary.totals.manual, 0);
  assert(
    result.entries.some(({ rule }) =>
      rule.includes('the final render now waits')
    )
  );
  assert.equal(migrate([file], options).summary.totals.filesChanged, 0);
});

test('Vue scripts run in source order and diagnostics point into the component', (t) => {
  const root = sandbox(t);
  const file = join(root, 'Viewport.vue');
  const template = `<template><code>Enums.ViewportType.STACK</code></template>`;
  const style = '<style scoped>p::after { content: "STACK" }</style>';
  const source = [
    template,
    '<!-- <script>notCode()</script> -->',
    '<script lang="ts">',
    "import { Enums, RenderingEngine } from '@cornerstonejs/core';",
    "const engine = new RenderingEngine('engine');",
    'engine.enableElement({',
    "  viewportId: 'axial',",
    '  element,',
    '  type: Enums.ViewportType.ORTHOGRAPHIC,',
    '});',
    '</script>',
    '<script setup lang="ts">',
    "import { annotation } from '@cornerstonejs/tools';",
    "annotation.locking.setAnnotationLocked('prior', true);",
    "const forUID = '1.2.3';",
    "const count = annotation.state.getNumberOfAnnotations('Length', forUID);",
    '</script>',
    style,
    '',
  ]
    .join('\n')
    .replaceAll('\n', '\r\n');
  writeFileSync(file, source);
  const diff = join(root, 'change.diff');
  const options = { steps: 'viewport-types,api-names' };
  const preview = migrate([root], { ...options, diff, 'dry-run': true });
  assert.equal(read(file), source);
  assert.match(read(diff), /Viewport\.vue/);
  assert.doesNotMatch(read(diff), /snippet-/);

  const result = migrate([file], options);
  const output = read(file);
  assert(output.startsWith(template));
  assert(output.endsWith(style + '\r\n'));
  assert.match(output, /ViewportType.PLANAR,\r\n  defaultOptions:/);
  assert.match(output, /annotation.state.getAnnotations\(\{ toolName:/);
  assert.doesNotMatch(output, /(?<!\r)\n/);
  assert.equal(result.summary.totals.filesChanged, 1);
  assert.deepEqual(Object.keys(result.summary.files), ['Viewport.vue']);
  assert.equal(preview.summary.totals.manual, result.summary.totals.manual);
  assert(
    result.entries.some(
      ({ snippet, location }) =>
        location === 'final' && snippet.includes('setAnnotationLocked')
    )
  );
  for (const entry of result.entries) {
    assert.equal(entry.target, file);
    assert.equal(entry.inputFile, undefined);
    if (entry.location === 'step-input')
      assert.equal(source.split('\n')[entry.line - 1].trim(), entry.snippet);
    if (entry.location === 'final')
      assert.equal(output.split('\n')[entry.line - 1].trim(), entry.snippet);
  }
  assert.equal(migrate([file], options).summary.totals.filesChanged, 0);
});

test('Vue script extraction preserves tags, adjacent markup and template-only files', (t) => {
  const root = sandbox(t);
  const file = join(root, 'App.vue');
  const template = '<template><p>Hello</p></template>';
  writeFileSync(join(root, 'Static.vue'), template);
  writeFileSync(file, template + '<script setup>before()</script>');
  const work = join(root, 'work');
  const copy = copyTargets([root], work);
  const [path] = copy.documents[0].snippetFiles;
  assert.match(path, /\.js$/);
  assert.equal(read(join(work, path)), 'before()');
  assert.equal(
    targetTexts(copy, new Map([[path, 'after()']])).get(copy.documents[0].work),
    template + '<script setup>after()</script>'
  );

  writeFileSync(file, '<script setup>oops');
  assert.throws(() => migrate([file]), /Cannot parse .*App.vue/);
  writeFileSync(file, '<script lang="coffee">oops</script>');
  assert.throws(() => migrate([file]), /unsupported script language coffee/);
});
