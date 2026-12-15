// Webpack loads the installed ESM packages, including the real worker.
import PolySeg from '@cornerstonejs/polyseg-wasm';
import { getWebWorkerManager } from '@cornerstonejs/core';
import { init } from '@cornerstonejs/polymorphic-segmentation';
import { readVolume } from '../../polyseg-wasm/test/fixtures/volume.mjs';
import { readContours } from '../../polyseg-wasm/test/fixtures/contours.mjs';

import { describe } from './outputs.mjs';
import { createTimer, ms } from './timing.mjs';
import { runSynthetic } from './workloads.js';

function sliceInputs({ counts, points }, image, volume) {
  const contours = [];
  let start = 0;
  for (const count of counts) {
    const polyline = [];
    for (let i = 0; i < count; i++, start += 3) {
      polyline.push([points[start], points[start + 1], points[start + 2]]);
    }
    contours.push({ polyline, isClosed: true });
  }
  return {
    ...volume,
    segmentIndices: [1],
    scalarData: new Uint8Array(image.data.length),
    annotationUIDsInSegmentMap: new Map([[1, contours]]),
  };
}

export function worker() {
  init({ maxWorkerInstances: 1, autoTerminateOnIdle: { enabled: false } });
  const manager = getWebWorkerManager();
  return (method, args, update) =>
    manager.executeTask('polySeg', method, args, {
      callbacks: update ? [() => {}, update] : [() => {}],
    });
}

window.measure = async (scenario) => {
  const { path, n, iso, profile } = scenario;
  const result = { path, n, tests: [], profile };
  const start = performance.now();
  let api;
  if (!scenario.workerOnly) {
    const wrapper = new PolySeg();
    await wrapper.initialize();
    result.initMs = ms(performance.now() - start);
    api = wrapper.instance;
    // Keep the module alive during the post-GC memory sample, as a worker would.
    if (scenario.kind === 'memory') window.retainedModule = api;
  }
  const time = createTimer(result, api, describe);
  if (scenario.kind) {
    await runSynthetic(scenario, { api, result, time, worker });
    return result;
  }
  const loadStart = performance.now();
  const response = await fetch('/' + path);
  if (!response.ok) throw new Error('Missing fixture ' + path);
  const input = iso
    ? await readVolume(response)
    : readContours(await response.arrayBuffer());
  result.loadMs = ms(performance.now() - loadStart);

  if (iso) {
    const { data, dimensions, spacing, direction, origin } = input;
    const direct = (labels) =>
      api.convertLabelmapToSurface(
        data,
        dimensions,
        spacing,
        direction,
        origin,
        labels
      );
    await time('convertLabelmapToSurface', () => direct(iso));
    if (iso.length > 1) {
      await time('convertLabelmapToSurface.single', () => direct([iso[0]]));
    }
    if (profile) return { ...result, dimensions, spacing, iso };
    const work = worker();
    const args = {
      dimensions,
      spacing,
      direction,
      origin,
      scalarData: data,
      segmentIndex: iso[0],
    };
    await time('worker.convertLabelmapToSurface', () =>
      work('convertLabelmapToSurface', args)
    );
    return { ...result, dimensions, spacing, iso };
  }

  const { counts, points } = input;
  const surface = await time('convertContourRoiToSurface', () =>
    api.convertContourRoiToSurface(points, counts)
  );
  const image = await time('convertContourRoiToLabelmap', () =>
    api.convertContourRoiToLabelmap(points, counts)
  );
  const { dimensions, spacing, direction, origin } = image;
  const grid = [dimensions, spacing, direction, origin];
  const segmentIndex = image.data.find((value) => value > 0);
  const labels = [segmentIndex];
  await time('convertLabelmapToSurface', () =>
    api.convertLabelmapToSurface(image.data, ...grid, labels)
  );
  await time('convertSurfaceToLabelmap', () =>
    api.convertSurfaceToLabelmap(surface.points, surface.polys, ...grid)
  );
  const ribbon = await time('convertContourRoiToRibbon', () =>
    api.convertContourRoiToRibbon(points, counts)
  );
  await time('convertRibbonToLabelmap', () =>
    api.convertRibbonToLabelmap(ribbon.points, ribbon.polys, ...grid)
  );

  if (profile)
    return { ...result, contours: counts.length, points: points.length / 3 };
  const work = worker();
  const flat = { polylines: [...points], numPointsArray: [...counts] };
  const volume = {
    dimensions: [...dimensions],
    spacing: [...spacing],
    direction: [...direction],
    origin: [...origin],
  };
  await time('worker.convertContourToSurface', () =>
    work('convertContourToSurface', flat)
  );
  await time('worker.convertLabelmapToSurface', () =>
    work('convertLabelmapToSurface', {
      ...volume,
      scalarData: image.data,
      segmentIndex,
    })
  );
  await time('worker.convertSurfaceToVolumeLabelmap', () =>
    work('convertSurfaceToVolumeLabelmap', { ...volume, ...surface })
  );
  const args = sliceInputs(input, image, volume);
  await time('worker.convertContourToVolumeLabelmap', async () => ({
    ...volume,
    data: await work('convertContourToVolumeLabelmap', args),
  }));
  return { ...result, contours: counts.length, points: points.length / 3 };
};
