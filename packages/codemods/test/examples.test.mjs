import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { METRICS, migrate } from '../scripts/run-registry.mjs';
import {
  exampleProject,
  upgradeExample,
} from '../scripts/examples/project.mjs';

const read = (path) => readFileSync(path, 'utf8');
const version = JSON.parse(
  read(new URL('../package.json', import.meta.url))
).version;
const options = { 'example-project': true };
const core = '@cornerstonejs/core';
const addon = '@cornerstonejs/polymorphic-segmentation';
const plugin = 'rollup-plugin-terser';

function example(t, next = false) {
  const root = mkdtempSync(join(tmpdir(), 'cs3d-example-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = {
    name: next ? 'viewer' : 'vite-react-cornerstone-3d',
    private: true,
    dependencies: {
      react: '18',
      [core]: '^2.1.16',
      '@cornerstonejs/tools': '^2.1.16',
      '@cornerstonejs/calculate-suv': '1.1.0',
      ...(next
        ? { next: '16' }
        : { '@cornerstonejs/nifti-volume-loader': '^2.1.16' }),
    },
    devDependencies: next
      ? {}
      : { vite: '5', rollup: '^4.24.3', [plugin]: '^7.0.2' },
  };
  const manifest = join(root, 'package.json');
  writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n');
  mkdirSync(join(root, next ? 'app' : 'src'));
  return { root, manifest, pkg };
}

const nifti = `import { RenderingEngine, Enums, init } from '@cornerstonejs/core'
import { createNiftiImageIdsAndCacheMetadata as readIds } from '@cornerstonejs/nifti-volume-loader'
import { useEffect, useRef } from 'react'

export default function Example() {
  const running = useRef(false)
  useEffect(() => {
    const setup = async () => {
      if (running.current) { return }
      running.current = true
      await init()
      const niftiURL = 'https://ohif-assets.s3.us-east-2.amazonaws.com/nifti/CTACardio.nii.gz'
      const ids = await readIds({ url: niftiURL })
      const engine = new RenderingEngine('study')
      const id = 'axial'
      const inputs = [{ viewportId:id, type:Enums.ViewportType.STACK, element }]
      engine.setViewports(inputs)
      const list = engine.getStackViewports()
      const vp = list[0]
      vp.setStack(ids)
      engine.render()
    }
    setup()
  }, [running])
  return <div />
}`;

test('React project preview, apply and rerun include the manifest and the NIfTI viewer', (t) => {
  const { root, manifest } = example(t);
  const original = read(manifest);
  const file = join(root, 'src/Nifti.tsx');
  const main = join(root, 'src/main.tsx');
  writeFileSync(file, nifti);
  writeFileSync(
    main,
    `import Nifti from './Nifti.tsx'
import App from './App.tsx'
root.render(<React.StrictMode><App />{/* <Nifti /> */}</React.StrictMode>)`
  );
  const diff = join(root, 'migration.patch');
  const preview = migrate([root], { ...options, diff, 'dry-run': true });
  const patch = read(diff);
  assert.equal(read(file), nifti);
  assert.equal(read(manifest), original);
  assert.match(patch, /package\.json/);
  const applied = migrate([root], { ...options, diff });
  assert.equal(read(diff), patch);
  assert.deepEqual(preview.entries, applied.entries);
  assert.equal(applied.summary.totals.manual, 0);
  const output = read(file);
  assert.match(output, /getViewport\(id\)/);
  assert.match(output, /splitImageIdsBy4DTags\(ids\).imageIdGroups\[0\]/);
  assert.match(output, /await vp\.setDisplaySets/);
  assert.match(output, /displaySetRegistry\.remove/);
  assert.match(output, /engine\.destroy\(\)/);
  assert.match(output, /ohif-assets-new\.s3\.us-east-1/);
  assert.match(read(main), /has\("nifti"\)/);
  const { dependencies, devDependencies } = JSON.parse(read(manifest));
  assert.equal(dependencies[core], version);
  assert.equal(dependencies['@cornerstonejs/metadata'], version);
  assert.equal(dependencies['@cornerstonejs/calculate-suv'], '1.1.0');
  assert.equal(dependencies[addon], undefined);
  assert.equal(devDependencies[plugin], undefined);
  assert.equal(
    migrate([root], { ...options, diff, 'dry-run': true }).summary.totals
      .filesChanged,
    0
  );
  assert.equal(read(diff), '');
});

const poly = `"use client"
import { RenderingEngine, Enums, CONSTANTS, utilities, setVolumesForViewports } from '@cornerstonejs/core'
import { segmentation as seg, Enums as Tools, init as start } from '@cornerstonejs/tools'
const a = 'a', b = 'b', surface = 'mesh', segmentationId = 'mask'
let engine
async function setup() {
  await start()
  engine = new RenderingEngine('example')
  const views = [
    { viewportId:a, type:Enums.ViewportType.PLANAR },
    { viewportId:b, type:Enums.ViewportType.PLANAR },
    { viewportId:surface, type:Enums.ViewportType.VOLUME_3D },
  ]
  engine.setViewports(views)
  await setVolumesForViewports(engine, [{ volumeId }], [a, b, surface])
  const actor = engine.getViewport(surface).getDefaultActor().actor
  utilities.applyPreset(actor, CONSTANTS.VIEWPORT_PRESETS.find(p => p.name === 'CT'))
  actor.setVisibility(false)
  await seg.addSegmentations([{ segmentationId, representation: {
    type: Tools.SegmentationRepresentations.Labelmap, data: { volumeId:segmentationId }
  }}])
  const rep = {segmentationId, type: Tools.SegmentationRepresentations.Labelmap}
  await seg.addLabelmapRepresentationToViewportMap({ [a]:[rep], [b]:[rep] })
  engine.render()
}
function convert() {
  seg.addSegmentationRepresentations(surface, [{segmentationId, type: Tools.SegmentationRepresentations.Surface}])
}`;
const home = `"use client"
import { init as toolsInit } from '@cornerstonejs/tools'
const polySeg = 1
function home() { toolsInit() }`;

function convert(root, viewer = poly, first = home) {
  return upgradeExample(
    exampleProject([root], options),
    new Map([
      ['app/home.tsx', first],
      ['app/viewer.tsx', viewer],
    ]),
    METRICS
  ).changes;
}

test('Next.js configures both entry points and mounts only the planar views', (t) => {
  const { root } = example(t, true);
  const result = convert(root);
  const viewer = result.get('app/viewer.tsx');
  assert.match(viewer, /^"use client"/);
  assert.match(viewer, /start\(\{ addons: \{ polySeg:/);
  assert.match(
    viewer,
    /setVolumesForViewports\(engine, \[\{ volumeId \}\], \[a, b\]\)/
  );
  assert.doesNotMatch(
    viewer,
    /getDefaultActor|addLabelmapRepresentationToViewportMap|addSegmentationRepresentations/
  );
  assert.match(
    viewer,
    /seg\.get\(segmentationId\)\?\.display\.forViewport\(engine.getViewport\(surface\)\).setRepresentation\('Surface'\)/
  );
  assert.match(
    result.get('app/home.tsx'),
    /toolsInit\(\{ addons: \{ polySeg: _polySeg/
  );
  assert.equal(
    JSON.parse(result.get('package.json')).dependencies[addon],
    version
  );
});

test('custom PolySeg configuration, partial maps and visible or reused anatomy stay manual', (t) => {
  const { root } = example(t, true);
  for (const viewer of [
    poly.replace('setVisibility(false)', 'setVisibility(true)'),
    poly.replace(
      'setVisibility(false)',
      'setVisibility(false); observe(actor)'
    ),
    poly.replace(', [b]:[rep]', ''),
    poly.replace(
      'type: Tools.SegmentationRepresentations.Surface',
      'colorLUTOrIndex: 1, type: Tools.SegmentationRepresentations.Surface'
    ),
    poly.replace(
      'const rep = {segmentationId,',
      'const rep = {segmentationId: other,'
    ),
    poly.replace('engine.getViewport(surface)', 'engine.getViewport(b)'),
    poly.replace(
      'engine.render()',
      'readActor(engine.getViewport(surface)); engine.render()'
    ),
    poly.replace('[{ volumeId }]', '[{ volumeId, callback: decorate }]'),
    poly.replace('@cornerstonejs/tools', 'another-library'),
  ]) {
    const result = convert(root, viewer);
    assert.equal(result.has('app/viewer.tsx'), false);
    assert.equal(result.has('app/home.tsx'), false);
    assert.equal(
      JSON.parse(result.get('package.json')).dependencies[addon],
      undefined
    );
  }
  const custom = convert(
    root,
    poly,
    home.replace('toolsInit()', 'toolsInit(options)')
  );
  assert.equal(custom.has('app/viewer.tsx'), false);
  assert.equal(custom.has('app/home.tsx'), false);
});

test('project mode protects sources, custom dependencies and configured plugins', (t) => {
  const { root, manifest, pkg } = example(t);
  writeFileSync(
    join(root, 'vite.config.ts'),
    "import terser from 'rollup-plugin-terser'"
  );
  const { changes } = upgradeExample(
    exampleProject([root], options),
    new Map(),
    METRICS
  );
  assert.equal(
    JSON.parse(changes.get('package.json')).devDependencies[plugin],
    '^7.0.2'
  );
  assert.throws(
    () => migrate([root], { ...options, diff: manifest }),
    /distinct output paths/
  );
  assert.throws(
    () => migrate([root], { ...options, steps: 'tools' }),
    /full built-in workflow/
  );
  pkg.dependencies[core] = 'workspace:*';
  writeFileSync(manifest, JSON.stringify(pkg));
  assert.throws(
    () => migrate([root], options),
    /Unsupported example dependency/
  );
  pkg.private = false;
  writeFileSync(manifest, JSON.stringify(pkg));
  assert.throws(() => migrate([root], options), /private/);
  rmSync(manifest);
  symlinkSync('vite.config.ts', manifest);
  assert.throws(() => migrate([root], options), /unlinked package.json/);
});

// Both pages load exactly the same public study. Preserve their separate
// requests if any of the literal options differ.
function page(hasSurface, series = '2.3') {
  const setup = hasSurface
    ? poly.slice(poly.indexOf('  engine ='), poly.indexOf('  engine.render()'))
    : `  const engine = new RenderingEngine('viewer')
  const vp = engine.getViewport('axial')
  vp.setVolumes([{volumeId}])`;
  return `"use client"
import { useEffect, useRef } from 'react'
import { init, volumeLoader, RenderingEngine, Enums, CONSTANTS, utilities, setVolumesForViewports } from '@cornerstonejs/core'
import { segmentation as seg, Enums as Tools, init as start } from '@cornerstonejs/tools'
import { init as dicomInit } from '@cornerstonejs/dicom-image-loader'
import readSeries from '../lib/series'
const a = 'a', b = 'b', surface = 'mesh', segmentationId = 'mask'
${hasSurface ? 'let engine' : ''}
export default function Viewer() {
 const running = useRef(false)
 useEffect(() => {
  const setup = async () => {
   if (running.current) { return }
   running.current = true
   await init()
   await start()
   dicomInit({maxWebWorkers: 1})
   const imageIds = await readSeries({ StudyInstanceUID:'1', SeriesInstanceUID:'${series}', wadoRsRoot:'https://d14fa38qiwhyfd.cloudfront.net/dicomweb' })
   const volumeId = '${hasSurface ? 'second' : 'first'}'
   await volumeLoader.createAndCacheVolume(volumeId,{imageIds})
   ${setup}
   engine.render()
  }
  setup();
 }, [running])
 return ${hasSurface ? '<button onClick={() => { seg.addSegmentationRepresentations(surface, [{segmentationId, type: Tools.SegmentationRepresentations.Surface}]) }}>Convert</button>' : '<div />'}
}`;
}

test('the two routes can share one public series and clean up the viewer independently', (t) => {
  const { root } = example(t, true);
  const app = (series) =>
    upgradeExample(
      exampleProject([root], options),
      new Map([
        ['app/home.tsx', page(false)],
        ['app/mask.tsx', page(true, series)],
        [
          'lib/series.ts',
          `import {api} from 'dicomweb-client'
export default async function createImageIdsAndCacheMetaData(options) { return api.read(options) }`,
        ],
      ]),
      METRICS
    ).changes;
  const result = app('2.3');
  assert.match(
    result.get('lib/series.ts'),
    /export function loadExampleSeries\(\)/
  );
  assert.match(result.get('app/home.tsx'), /loadExampleSeries as/);
  const mask = result.get('app/mask.tsx');
  assert.match(mask, /loadExampleSeries as/);
  assert.match(mask, /volumeId = "first"/);
  assert.match(mask, /disabled=\{!_ready\}/);
  assert.match(mask, /unload\(\{ segmentationId/);
  assert.match(mask, /removeVolumeLoadObject/);
  assert.match(mask, /engine\.destroy/);
  const different = app('2.4');
  assert.equal(different.has('lib/series.ts'), false);
  assert.match(different.get('app/mask.tsx'), /volumeId = 'second'/);
});
