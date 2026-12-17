import { getWebWorkerManager } from '@cornerstonejs/core';
import { transfer } from 'comlink';
import { fromVolume, editableContours } from './addon.js';
import { compareMasks, compareMeshes } from './geometry.mjs';
import {
  rings,
  paddedVolume,
  labeledVolume,
  hollowSlice,
  hollowVolume,
} from './inputs.mjs';
import { describe, hash } from './outputs.mjs';
import { ms } from './timing.mjs';
import { multiPlane, signature } from './cuts.mjs';

function surface(api, { points, counts }) {
  return api.convertContourRoiToSurface(points, counts);
}

function extract(api, { data, dimensions, spacing, direction, origin, iso }) {
  return api.convertLabelmapToSurface(
    data,
    dimensions,
    spacing,
    direction,
    origin,
    iso
  );
}

function flatten({ points, counts }) {
  return { polylines: Array.from(points), numPointsArray: Array.from(counts) };
}

async function shapes({ api, time, result, worker }) {
  // Run an independent, hash-pinned ICR module outside the measured intervals.
  const { default: createModule } = await import(
    /* webpackIgnore: true */ '/reference/ICRPolySeg.js'
  );
  const reference = await createModule({
    locateFile: (file) => '/reference/' + file,
  });
  const checks = (result.geometry = {});
  for (const [name, options] of Object.entries({
    axial: {},
    sagittal: { plane: 'sagittal' },
    coronal: { plane: 'coronal' },
    oblique: { plane: 'oblique' },
    uneven: { irregular: true },
    alternating: { reversed: true },
  })) {
    const input = rings(options);
    const output = await time(name, () => surface(api, input));
    checks[name] = compareMeshes(surface(reference, input), output);
  }
  const volume = hollowVolume();
  const mesh = await time('anisotropic', () => extract(api, volume));
  checks.anisotropic = compareMeshes(extract(reference, volume), mesh);

  const work = worker();
  const { stack, volume: slice, mask } = hollowSlice();
  const actualVolume = await time('worker.hole.volume', async () => ({
    ...mask,
    data: await work('convertContourToVolumeLabelmap', slice),
  }));
  const actualStack = await time('worker.hole.stack', async () => ({
    ...mask,
    data: (await work('convertContourToStackLabelmap', stack)).get('plane')
      .scalarData,
  }));
  checks['worker.hole.volume'] = compareMasks(mask, actualVolume);
  checks['worker.hole.stack'] = compareMasks(mask, actualStack);
}

async function scalePoints(scenario, { api, result, time, worker }) {
  const input = rings(scenario);
  result.points = input.points.length / 3;
  result.contours = input.counts.length;
  result.inputBytes = input.points.byteLength + input.counts.byteLength;
  await time('convertContourRoiToSurface', () => surface(api, input));
  await time('convertContourRoiToRibbon', () =>
    api.convertContourRoiToRibbon(input.points, input.counts)
  );
  if (!scenario.profile) {
    const work = worker();
    const args = flatten(input);
    await time('worker.convertContourToSurface', () =>
      work('convertContourToSurface', args)
    );
  }
}

async function scaleVolumes(
  { kind, side, labels, profile },
  { api, result, time, worker }
) {
  const input = kind === 'labels' ? labeledVolume(labels) : paddedVolume(side);
  const { data, iso, ...grid } = input;
  Object.assign(result, grid, { iso, inputBytes: data.byteLength });
  await time('convertLabelmapToSurface', () => extract(api, input));
  if (profile || kind === 'memory') return;

  // Preserve a whole-volume worker stress test alongside the add-on's
  // cropped, cached conversion. Both receive the same input and label IDs.
  const inspect = async (meshes) => {
    const descriptions = await Promise.all(meshes.map(describe));
    const bytes = new TextEncoder().encode(JSON.stringify(descriptions));
    return {
      labels: descriptions.length,
      points: descriptions.reduce((sum, x) => sum + x.points, 0),
      cells: descriptions.reduce((sum, x) => sum + x.cells, 0),
      hashes: [await hash(bytes)],
    };
  };
  const work = worker();
  const args = { ...grid, scalarData: data };
  await time(
    'worker.allLabels',
    async (_, parts) => {
      const output = [];
      const start = performance.now();
      for (const segmentIndex of iso) {
        output.push(
          await work('convertLabelmapToSurface', { ...args, segmentIndex })
        );
        if (output.length === 1) parts.firstLabel = performance.now() - start;
      }
      return output;
    },
    { inspect }
  );
  await fromVolume(input, time, inspect);
}

async function edit(scenario, { result, time, worker }) {
  const work = worker();
  const original = rings(scenario);
  const changed = rings({ ...scenario, edited: true });
  const middle = Math.floor(scenario.slices / 2);
  const planesInfo = Array.from({ length: scenario.slices }, (_, i) => ({
    sliceIndex: i,
    planes: [{ normal: [0, 0, 1], origin: [0, 0, 2 * i + 0.125] }],
  }));
  const build = editableContours(original, changed, middle);
  result.points = original.points.length / 3;
  result.contours = planesInfo.length;

  async function regenerate(move, parts) {
    const start = performance.now();
    const mesh = await build(move);
    const built = performance.now();
    const surfacesInfo = [{ ...mesh, id: 'object', segmentIndex: 1 }];
    const cuts = new Map();
    const receive = ({ sliceIndex, polyDataResults }) =>
      cuts.set(sliceIndex, polyDataResults.get(1));
    await work(
      'cutSurfacesIntoPlanes',
      { planesInfo: [planesInfo[middle]], surfacesInfo },
      (event) => {
        receive(event);
      }
    );
    const cut = performance.now();
    const current = cuts.get(middle);
    cuts.clear();
    await work(
      'cutSurfacesIntoPlanes',
      { planesInfo, surfacesInfo },
      (event) => {
        receive(event);
      }
    );
    parts.surface = built - start;
    parts.currentSlice = cut - built;
    parts.toFirstSlice = cut - start;
    parts.allSlices = performance.now() - cut;
    return { mesh, current, cuts };
  }

  async function inspect({ mesh, current, cuts }) {
    if (!current?.numberOfCells || cuts.size !== planesInfo.length)
      throw new Error('Missing slice after edit');
    const all = await Promise.all(
      planesInfo.map((p) => signature(cuts.get(p.sliceIndex)))
    );
    const active = await signature(current);
    if (JSON.stringify(active) !== JSON.stringify(all[middle]))
      throw new Error('Preview differs from final slice');
    return {
      surface: await describe(mesh),
      active,
      slices: cuts.size,
      hashes: [await hash(new TextEncoder().encode(JSON.stringify(all)))],
    };
  }

  const initial = await inspect(await regenerate(false, {}));
  await time('addon.editAndCut', (i, parts) => regenerate(i % 2 === 0, parts), {
    variant: (i) => (i % 2 ? 'restored' : 'edited'),
    inspect: async (output, i) => {
      const current = await inspect(output);
      if (
        i % 2
          ? JSON.stringify(current) !== JSON.stringify(initial)
          : current.active[0] === initial.active[0]
      ) {
        throw new Error('Edit did not change and restore the expected cut');
      }
      return current;
    },
  });
}

async function transport({ side }, { time, result, worker }) {
  const input = paddedVolume(side);
  result.inputBytes = input.data.byteLength;
  const { data, iso: _iso, ...grid } = input;
  const work = worker();
  // This call includes lazy loading of the actual PolySeg worker and WASM.
  await time('worker.convertLabelmapToSurface', () =>
    work('convertLabelmapToSurface', {
      ...grid,
      scalarData: data,
      segmentIndex: 1,
    })
  );
  const manager = getWebWorkerManager();
  manager.registerWorker(
    'diagnostic',
    () =>
      new Worker(new URL('./transport.js', import.meta.url), { type: 'module' })
  );
  const dispatch = (method, args) =>
    manager.executeTask('diagnostic', method, args);
  const start = performance.now();
  const setup = await dispatch('start', {});
  result.probeStartup = {
    totalMs: ms(performance.now() - start),
    importMs: ms(setup.importMs),
    initMs: ms(setup.initMs),
  };
  const expected = await hash(data);
  const inspect = async (bytes) => {
    if ((await hash(bytes)) !== expected)
      throw new Error('Payload changed during transport');
    return { bytes: bytes.byteLength, hashes: [expected] };
  };
  await time(
    'probe.empty',
    () => dispatch('echo', { data: new Uint8Array(0) }),
    {
      inspect: (out) => {
        if (out.byteLength !== 0) throw new Error('Expected empty buffer');
        return { bytes: 0 };
      },
    }
  );
  await time('probe.clone', () => dispatch('echo', { data }), { inspect });
  let moving = data.slice();
  await time(
    'probe.transfer',
    async () => {
      const payload = transfer({ data: moving, move: true }, [moving.buffer]);
      const received = await dispatch('echo', payload);
      if (moving.byteLength !== 0)
        throw new Error('Transfer failed to detach input');
      moving = received;
      return received;
    },
    { inspect }
  );
  await time('probe.convert', async (_, parts) => {
    const sent = performance.timeOrigin + performance.now();
    const { begin, end, output, wasmBytes } = await dispatch('convert', input);
    const received = performance.timeOrigin + performance.now();
    parts.inbound = Math.max(0, begin - sent);
    parts.compute = end - begin;
    parts.outbound = Math.max(0, received - end);
    result.probeWasmBytes = wasmBytes;
    return output;
  });
}

export async function runSynthetic(scenario, ctx) {
  switch (scenario.kind) {
    case 'geometry':
      return shapes(ctx);
    case 'points':
      return scalePoints(scenario, ctx);
    case 'volume':
    case 'memory':
    case 'labels':
      return scaleVolumes(scenario, ctx);
    case 'edit':
      return edit(scenario, ctx);
    case 'mpr':
      return multiPlane(ctx);
    case 'transport':
      return transport(scenario, ctx);
    default:
      throw new Error('Unknown scenario ' + scenario.kind);
  }
}
