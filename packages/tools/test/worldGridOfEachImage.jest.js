import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { Enums, metaData, utilities } from '@cornerstonejs/core';
import ECGViewport from '../../core/src/RenderingEngine/Viewports/ECG/ECGViewport';
import { buildPlanarImageData } from '../../core/src/RenderingEngine/Viewports/Planar/planarImageData';
import { buildWSIImageData } from '../../core/src/RenderingEngine/Viewports/WSI/wsiTransformUtils';
import {
  FIRST,
  VIDEO,
  createVideoPane,
} from '../../core/test/utils/videoStandIn';
import EllipticalROITool from '../src/tools/annotation/EllipticalROITool';
import SplineROITool from '../src/tools/annotation/SplineROITool';
import PanTool from '../src/tools/PanTool';
import getWorldGrid from '../src/utilities/getWorldGrid';

/**
 * The world is in millimetres on a stack, a volume and a slide, in pixels on a
 * video and on an image without a pixel spacing, and in samples and amplitudes
 * on an ECG. One rule holds for all: a pixel lies where `imageData.indexToWorld`
 * says, and the grid that the tools read says the same.
 */

const SIZE = 64;
const TILTED = [0.6, 0.8, 0, -0.8, 0.6, 0, 0, 0, 1];

/** The value of a pixel names its column and its row. */
const valueOf = (column, row) => column + 100 * row;

let modules;
const provider = (type) => modules[type];

/** An image of a stack, as a planar viewport gives it to the tools. */
function stackImage({ spacing, regions, calibration }) {
  const [columnPixelSpacing, rowPixelSpacing] = spacing ?? [1, 1];
  const pixels = Float32Array.from({ length: SIZE * SIZE }, (_, index) =>
    valueOf(index % SIZE, Math.floor(index / SIZE))
  );

  modules = {
    imagePlaneModule: {
      rows: SIZE,
      columns: SIZE,
      rowCosines: TILTED.slice(0, 3),
      columnCosines: TILTED.slice(3, 6),
      imageOrientationPatient: TILTED.slice(0, 6),
      imagePositionPatient: [-120.5, 33.25, 8],
      columnPixelSpacing,
      rowPixelSpacing,
      hasPixelSpacing: !!spacing,
      usingDefaultValues: !spacing,
    },
    imagePixelModule: {
      photometricInterpretation: 'MONOCHROME2',
      bitsAllocated: 16,
    },
    generalSeriesModule: { modality: 'CT' },
    calibrationModule: regions && { sequenceOfUltrasoundRegions: regions },
    calibratedPixelSpacing: calibration,
  };

  return buildPlanarImageData({
    imageId: 'test:image',
    rows: SIZE,
    columns: SIZE,
    columnPixelSpacing,
    rowPixelSpacing,
    getPixelData: () => pixels,
    voxelManager: utilities.VoxelManager.createImageVoxelManager({
      width: SIZE,
      height: SIZE,
      scalarData: pixels,
    }),
    calibration: regions && { sequenceOfUltrasoundRegions: regions },
  });
}

function volumeImage() {
  const imageData = vtkImageData.newInstance();

  imageData.setDimensions([20, 30, 10]);
  imageData.setSpacing([0.7, 0.9, 2.5]);
  imageData.setDirection(TILTED);
  imageData.setOrigin([-80.25, 14, 300]);

  return {
    dimensions: imageData.getDimensions(),
    spacing: imageData.getSpacing(),
    origin: imageData.getOrigin(),
    direction: imageData.getDirection(),
    imageData,
  };
}

const slideImage = () =>
  buildWSIImageData({
    metadata: {
      dimensions: [4000, 3000, 1],
      spacing: [0.005, 0.005, 0.005],
      origin: [12, 7, 0],
      direction: [0, -1, 0, -1, 0, 0, 0, 0, -1],
      hasPixelSpacing: true,
    },
  });

/** An ECG of six leads on a canvas of 800 by 600 pixels. */
async function openEcg() {
  const element = document.createElement('div');
  const viewport = new ECGViewport({
    id: 'ecg',
    element,
    renderingEngineId: 'engine',
    dataProvider: {
      load: async () => ({
        id: 'ecg:1',
        type: 'ecg',
        channels: ['I', 'II', 'III', 'aVR', 'aVL', 'aVF'].map((name) => ({
          name,
          data: new Int16Array(5000),
          min: -800,
          max: 800,
          mvPerUnit: 0.001,
        })),
        numberOfChannels: 6,
        numberOfSamples: 5000,
        samplingFrequency: 500,
        bitsAllocated: 16,
        sampleInterpretation: 'SS',
      }),
    },
  });

  [element, viewport.canvas].forEach((node) => {
    Object.defineProperty(node, 'clientWidth', { value: 800 });
    Object.defineProperty(node, 'clientHeight', { value: 600 });
  });
  await viewport.setDisplaySets({ displaySetId: 'ecg:1' });

  return viewport;
}

async function videoImage() {
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: () => undefined,
    getImageData: () => ({
      data: new Uint8ClampedArray(4 * VIDEO.width * VIDEO.height),
    }),
  });

  const pane = createVideoPane({
    metadata: {
      spacing: [0.5, 1.25, 1],
      origin: [5, 6, 7],
      direction: TILTED,
    },
  });

  await pane.setDisplaySets({ displaySetId: FIRST });

  const image = pane.viewport.getImageData();

  pane.close();

  return image;
}

beforeEach(() => {
  modules = {};
  metaData.addProvider(provider, 100000);
});

afterEach(() => {
  metaData.removeProvider(provider);
  jest.restoreAllMocks();
});

it.each([
  ['an image with a pixel spacing', () => stackImage({ spacing: [0.5, 0.8] })],
  ['an image without a pixel spacing', () => stackImage({})],
  ['a volume', volumeImage],
  ['a slide', slideImage],
  ['an ECG', async () => (await openEcg()).getImageData()],
  ['a video', videoImage],
])('the grid of %s places its pixels where its points are', async (_, make) => {
  const image = await make();
  const { dimensions, origin, direction, spacing } = getWorldGrid(image);

  [
    [0, 0, 0],
    [dimensions[0] - 1, 0, 0],
    [0, dimensions[1] - 1, 0],
    [7, 11, dimensions[2] - 1],
  ].forEach((index) => {
    const world = image.imageData.indexToWorld(index);

    [0, 1, 2].forEach((axis) =>
      expect(
        origin[axis] +
          index.reduce(
            (sum, steps, i) =>
              sum + steps * spacing[i] * direction[3 * i + axis],
            0
          )
      ).toBeCloseTo(world[axis], 6)
    );
  });
});

/** A viewport that looks straight at an image, four canvas pixels per pixel. */
function lookAt({ imageData }) {
  return {
    element: document.createElement('div'),
    worldToCanvas: (world) => {
      const [column, row] = imageData.worldToIndex(world);

      return [4 * column, 4 * row];
    },
    canvasToWorld: ([x, y]) => imageData.indexToWorld([x / 4, y / 4, 0]),
    getViewReference: () => ({
      viewPlaneNormal: TILTED.slice(6, 9),
      viewUp: TILTED.slice(3, 6).map((value) => -value),
    }),
  };
}

/** The area of a square of 10 by 10 pixels, in the unit of its image. */
function areaOfSquare(image) {
  const points = [
    [10, 10, 0],
    [20, 10, 0],
    [20, 20, 0],
    [10, 20, 0],
  ].map((index) => image.imageData.indexToWorld(index));
  const { area, calibrate } = new SplineROITool().getCalibratedContourArea(
    lookAt(image),
    image,
    points
  );

  return [Number(area.toPrecision(6)), calibrate.areaUnit];
}

/** The mean, and the area, of an ellipse around the pixel [30, 20]. */
function measureEllipse(image) {
  const tool = new EllipticalROITool();
  const annotation = {
    metadata: { viewPlaneNormal: TILTED.slice(6, 9) },
    data: {
      cachedStats: { 'imageId:test': {} },
      handles: {
        points: [
          [30, 25.4, 0],
          [30, 14.6, 0],
          [21.7, 20, 0],
          [38.3, 20, 0],
        ].map((index) => image.imageData.indexToWorld(index)),
      },
    },
  };

  tool.getTargetImageData = () => image;
  tool.isSuvScaled = () => false;
  tool.configuration.statsCalculator.statsInit({ storePointData: false });
  tool._calculateCachedStats(annotation, lookAt(image));

  const { mean, area, areaUnit } = annotation.data.cachedStats['imageId:test'];

  return [Math.round(mean * 1e6) / 1e6, Number(area.toPrecision(6)), areaUnit];
}

const ELLIPSE_PIXELS = Math.PI * 8.3 * 5.4;
/** 0.02 cm for each pixel, over the whole image. */
const REGION = {
  regionLocationMinX0: 0,
  regionLocationMinY0: 0,
  regionLocationMaxX1: SIZE - 1,
  regionLocationMaxY1: SIZE - 1,
  regionDataType: 1,
  physicalUnitsXDirection: 3,
  physicalUnitsYDirection: 3,
  physicalDeltaX: 0.02,
  physicalDeltaY: 0.02,
};

it.each([
  ['with a pixel spacing', { spacing: [0.5, 0.8] }, 0.4, 'mm²'],
  ['without a pixel spacing', {}, 1, 'px²'],
  ['of an ultrasound region', { regions: [REGION] }, 0.0004, 'cm² US Region'],
  [
    'of an ultrasound region beside a pixel spacing',
    { spacing: [0.5, 0.5], regions: [REGION] },
    0.0004,
    'cm² US Region',
  ],
  [
    'that the user calibrated',
    {
      spacing: [0.5, 0.5],
      calibration: { type: Enums.CalibrationTypes.USER, scale: 2 },
    },
    0.0625,
    'mm² User',
  ],
])(
  'an image %s has its values and its areas',
  (_, options, areaOfPixel, unit) => {
    const image = stackImage(options);

    expect(areaOfSquare(image)).toEqual([
      Number((100 * areaOfPixel).toPrecision(6)),
      unit,
    ]);
    // The ellipse is symmetric, so its mean is the value at its centre.
    expect(measureEllipse(image)).toEqual([
      valueOf(30, 20),
      Number((ELLIPSE_PIXELS * areaOfPixel).toPrecision(6)),
      unit,
    ]);
  }
);

it('a slide has its areas in millimetres', () => {
  const [area, unit] = areaOfSquare(slideImage());

  // A slide converts its points in single precision.
  expect(area / 0.0025).toBeCloseTo(1, 3);
  expect(unit).toBe('mm²');
});

it('an ECG has its areas in samples and amplitudes', async () => {
  const viewport = await openEcg();

  expect(areaOfSquare(viewport.getImageData())).toEqual([100, 'px²']);
});

it('an ECG moves up and down alike under a pan with limitToViewport', async () => {
  const viewport = await openEcg();
  const tool = new PanTool({ configuration: { limitToViewport: true } });
  const isKept = (delta) => tool.isPictureKeptInCanvas(viewport, delta);

  expect([isKept([0, 20]), isKept([0, -20])]).toEqual([false, false]);
  viewport.setZoom(3);
  expect([isKept([0, 20]), isKept([0, -20])]).toEqual([true, true]);
});
