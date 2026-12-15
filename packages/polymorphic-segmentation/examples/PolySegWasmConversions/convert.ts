import PolySeg from '@cornerstonejs/polyseg-wasm';
import { readContours } from '../../../polyseg-wasm/test/fixtures/contours.mjs';
import { readVolume } from '../../../polyseg-wasm/test/fixtures/volume.mjs';

const polySeg = new PolySeg();
const ready = polySeg.initialize();

async function convert(file: string, method: string, labels?: number[]) {
  const response = await fetch(file);
  if (!response.ok) throw new Error('Cannot fetch the sample file.');
  const input = labels
    ? await readVolume(response)
    : readContours(await response.arrayBuffer());
  await ready;
  const api = polySeg.instance;

  // Build intermediate inputs before starting the clock.
  if ('data' in input || method === 'Labelmap → surface') {
    const { data, dimensions, spacing, direction, origin } =
      'data' in input
        ? input
        : api.convertContourRoiToLabelmap(input.points, input.counts);
    return time(() =>
      api.convertLabelmapToSurface(
        data,
        dimensions,
        spacing,
        direction,
        origin,
        labels ?? [1]
      )
    );
  }

  const { points, counts } = input;
  switch (method) {
    case 'Contour → surface':
      return time(() => api.convertContourRoiToSurface(points, counts));
    case 'Contour → ribbon':
      return time(() => api.convertContourRoiToRibbon(points, counts));
    case 'Contour → labelmap':
      return time(() => api.convertContourRoiToLabelmap(points, counts));
    case 'Surface → labelmap': {
      const mesh = api.convertContourRoiToSurface(points, counts);
      // The native rasterizers determine their own grid. The ICR ABI
      // still requires dimensions, spacing, direction and origin arguments.
      return time(() =>
        api.convertSurfaceToLabelmap(mesh.points, mesh.polys, [], [], [], [])
      );
    }
    case 'Ribbon → labelmap': {
      const mesh = api.convertContourRoiToRibbon(points, counts);
      return time(() =>
        api.convertRibbonToLabelmap(mesh.points, mesh.polys, [], [], [], [])
      );
    }
    default:
      throw new Error('Unknown conversion');
  }
}

function time(run: () => object) {
  const start = performance.now();
  const output = run();
  return { output, elapsed: performance.now() - start };
}

self.onmessage = async ({ data }) => {
  try {
    const result = await convert(data.file, data.method, data.labels);
    const buffers = Object.values(result.output)
      .filter(ArrayBuffer.isView)
      .map((array) => array.buffer);
    self.postMessage(result, { transfer: buffers });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
