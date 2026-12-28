import { cache, displaySetRegistry, metaData } from '@cornerstonejs/core';
import { addTool, ToolGroupManager, WindowLevelTool } from '../src';
import { openBrushScene } from './brushScene';

const { toolName } = WindowLevelTool;
const SLICES = 3;

/** What the headers say, over those of the scene. */
let header;
const provider = (type) => header[type];

let scene;
beforeAll(() => {
  addTool(WindowLevelTool);
  metaData.addProvider(provider, 40000);
});
afterAll(() => metaData.removeProvider(provider));
afterEach(() => {
  scene.close();
  header = {};
});

/**
 * Open images whose pixels go from `low` to `high`, with one pixel of `burned`,
 * and drag by one pixel to the right.
 * @returns how much the window width changes
 */
async function drag({
  low = 0,
  high = 4095,
  burned,
  bitsStored = 12,
  slope = 1,
  modality = 'CT',
  scaled = true,
  modalityLUTSequence,
  mode,
}) {
  header = {
    imagePixelModule: {
      bitsAllocated: 16,
      bitsStored,
      highBit: 15,
      samplesPerPixel: 1,
      pixelRepresentation: low < 0 ? 1 : 0,
      photometricInterpretation: 'MONOCHROME2',
    },
    modalityLutModule: {
      rescaleSlope: slope,
      rescaleIntercept: 0,
      modalityLUTSequence,
    },
    generalSeriesModule: { modality, seriesInstanceUID: 'series' },
  };
  scene = await openBrushScene({ slices: SLICES });
  const { viewport, key } = scene;
  const group = ToolGroupManager.getToolGroup(key);
  const { imageIds } = displaySetRegistry.get(key);
  for (const imageId of imageIds) {
    const image = cache.getImage(imageId);
    const pixels = new Float32Array(image.width * image.height).fill(low);
    pixels[1] = high;
    pixels[2] = burned ?? high;
    image.voxelManager = image.voxelManager.constructor.createImageVoxelManager(
      {
        width: image.width,
        height: image.height,
        scalarData: pixels,
        numberOfComponents: 1,
      }
    );
    image.getPixelData = () => pixels;
    image.minPixelValue = low;
    image.maxPixelValue = Math.max(high, burned ?? high);
    image.preScale = {
      enabled: scaled,
      scaled,
      scalingParameters: { rescaleSlope: slope, rescaleIntercept: 0 },
    };
  }
  if (mode === 'volume') {
    await viewport.setDisplaySets({
      displaySetId: key,
      options: { orientation: 'sagittal' },
    });
    await viewport.ensureVolume();
  }
  expect(viewport.getCurrentMode()).toBe(mode);
  viewport.setDisplaySetAppearance(key, {
    voiRange: { lower: 0, upper: 1000 },
  });
  const width = () => {
    const { lower, upper } =
      viewport.getEffectiveDisplaySetAppearance(key).voiRange;
    return upper - lower;
  };
  const before = width();
  group.addTool(toolName);
  group.getToolInstance(toolName).mouseDragCallback({
    detail: { element: viewport.element, deltaPoints: { canvas: [1, 0] } },
  });
  return width() - before;
}

describe.each(['stack', 'volume'])('a window drag in %s mode', (mode) => {
  it.each([
    ['a 12 bit image', {}, 4],
    ['a burned in pixel above 12 bits', { burned: 65535 }, 4],
    ['a CT below 0 with a burned in pixel', { low: -1024, burned: 60000 }, 4],
    ['a CT with values below 0 only', { low: -1024, high: -142 }, 0.86],
    ['all 12 bits of a signed image', { low: -2048, high: 2047 }, 4],
    ['slope 10', { slope: 10, high: 40950 }, 40],
    ['slope 10 and a burned in pixel', { slope: 10, burned: 655350 }, 40],
    ['slope -10', { slope: -10, low: -40950, high: 0 }, 40],
    ['slope 0.5 and a burned in pixel', { slope: 0.5, burned: 32767 }, 2],
    ['PET counts', { modality: 'PT', slope: 20, high: 75776 }, 74],
    [
      'pixels that went through a Modality LUT',
      { high: 65535, modalityLUTSequence: [{ lut: [0, 65535] }] },
      64,
    ],
    ['no stored bits in the header', { high: 65535, bitsStored: null }, 64],
  ])('changes the width for %s', async (_name, image, change) => {
    expect(await drag({ mode, ...image })).toBeCloseTo(change, 1);
  });
});

it('limits stored values that no loader rescaled by the stored bits alone', async () => {
  const image = { slope: 0.5, scaled: false, burned: 65535 };

  expect(await drag({ mode: 'stack', ...image })).toBeCloseTo(4, 1);
});
