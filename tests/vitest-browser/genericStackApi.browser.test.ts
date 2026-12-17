import { afterEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import {
  cache,
  Enums,
  getRenderingEngine,
  imageLoader,
  init,
  metaData,
  type PlanarViewport,
  RenderingEngine,
  utilities,
  type IImage,
  type Types,
  displaySetRegistry,
} from '@cornerstonejs/core';

const { Events, InterpolationType, OrientationAxis, ViewportType } = Enums;

const renderingEngineId = 'vitest-next-stack-rendering-engine';
const viewportId = 'vitest-next-stack-viewport';
const stackDisplaySetId = 'vitest-next-stack:primary';
const baselineName = 'next_imageURI_64_64_20_5_1_1_0_nearest';

const imageInfo = {
  loader: 'fakeImageLoader',
  name: 'imageURI',
  rows: 64,
  columns: 64,
  barStart: 20,
  barWidth: 5,
  xSpacing: 1,
  ySpacing: 1,
  sliceIndex: 0,
};

function encodeImageIdInfo(info: typeof imageInfo) {
  return `fakeImageLoader:${encodeURIComponent(JSON.stringify(info))}`;
}

function decodeImageIdInfo(imageId: string) {
  const [scheme, encodedInfo] = imageId.split(':');

  if (scheme !== 'fakeImageLoader') {
    return null;
  }

  return JSON.parse(decodeURIComponent(encodedInfo)) as typeof imageInfo;
}

function fillVerticalBar(
  imageVoxelManager: Types.IVoxelManager<number>,
  rows: number,
  barStart: number,
  barWidth: number
) {
  for (let i = 0; i < rows; i++) {
    for (let j = barStart; j < barStart + barWidth; j++) {
      // Keep the same ijk write pattern as the Karma fake-image tests.
      imageVoxelManager.setAtIJK(j, i, 0, 255);
    }
  }
}

function fakeImageLoader(imageId: string) {
  const info = decodeImageIdInfo(imageId);

  if (!info) {
    throw new Error(`Unsupported fake imageId: ${imageId}`);
  }

  const { rows, columns, barStart, barWidth, xSpacing, ySpacing } = info;

  const pixelData = new Uint8Array(rows * columns);
  const imageVoxelManager = utilities.VoxelManager.createImageVoxelManager({
    height: rows,
    width: columns,
    numberOfComponents: 1,
    scalarData: pixelData,
  });

  fillVerticalBar(imageVoxelManager, rows, barStart, barWidth);

  const image: IImage = {
    rows,
    columns,
    width: columns,
    height: rows,
    imageId,
    intercept: 0,
    slope: 1,
    voxelManager: imageVoxelManager,
    invert: false,
    windowCenter: 40,
    windowWidth: 400,
    maxPixelValue: 255,
    minPixelValue: 0,
    rowPixelSpacing: ySpacing,
    columnPixelSpacing: xSpacing,
    getPixelData: () => imageVoxelManager.getScalarData(),
    sizeInBytes: rows * columns,
    FrameOfReferenceUID: 'Vitest_Stack_Frame_Of_Reference',
    imageFrame: {
      photometricInterpretation: 'MONOCHROME2',
    },
  };

  return {
    promise: Promise.resolve(image),
  };
}

function fakeMetaDataProvider(type: string, imageId: string) {
  const info = decodeImageIdInfo(imageId);

  if (!info) {
    return;
  }

  const { rows, columns, xSpacing, ySpacing, sliceIndex = 0 } = info;

  if (type === 'imagePixelModule') {
    return {
      photometricInterpretation: 'MONOCHROME2',
      rows,
      columns,
      samplesPerPixel: 1,
      bitsAllocated: 8,
      bitsStored: 8,
      highBit: 8,
      pixelRepresentation: 0,
    };
  }

  if (type === 'generalSeriesModule') {
    return {
      modality: 'MR',
    };
  }

  if (type === 'imagePlaneModule') {
    return {
      rows,
      columns,
      width: rows,
      height: columns,
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: [0, 0, sliceIndex],
      pixelSpacing: [xSpacing, ySpacing],
      rowPixelSpacing: ySpacing,
      columnPixelSpacing: xSpacing,
    };
  }

  if (type === 'voiLutModule') {
    return {
      windowWidth: undefined,
      windowCenter: undefined,
    };
  }

  if (type === 'modalityLutModule') {
    return {
      rescaleSlope: undefined,
      rescaleIntercept: undefined,
    };
  }
}

function waitForImageRendered(element: HTMLDivElement) {
  return new Promise<void>((resolve) => {
    element.addEventListener(Events.IMAGE_RENDERED, () => resolve(), {
      once: true,
    });
  });
}

async function renderNextStackViewport() {
  init();

  imageLoader.registerImageLoader('fakeImageLoader', fakeImageLoader);
  metaData.addProvider(fakeMetaDataProvider, 10000);

  const renderingEngine = new RenderingEngine(renderingEngineId);
  const element = document.createElement('div');
  element.dataset.testid = 'next-stack-viewport';
  element.style.width = '400px';
  element.style.height = '400px';
  document.body.appendChild(element);

  renderingEngine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      orientation: OrientationAxis.ACQUISITION,
      renderMode: 'vtkFrame',
    },
  });

  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
  const imageId = encodeImageIdInfo(imageInfo);

  displaySetRegistry.add(stackDisplaySetId, {
    imageIds: [imageId],
  });

  await viewport.setDisplaySets({
    displaySetId: stackDisplaySetId,
    options: {
      renderMode: 'vtkFrame',
    },
  });

  viewport.setDisplaySetAppearance(stackDisplaySetId, {
    interpolationType: InterpolationType.NEAREST,
  });

  const rendered = waitForImageRendered(element);
  viewport.render();
  await rendered;

  return { element, viewport, renderingEngine };
}

afterEach(() => {
  const renderingEngine = getRenderingEngine(renderingEngineId);
  renderingEngine?.destroy();
  cache.purgeCache();
  metaData.removeProvider(fakeMetaDataProvider);
  imageLoader.unregisterAllImageLoaders();
  displaySetRegistry.clear?.();

  document.body.innerHTML = '';
});

test('renders the full nearest-neighbor bar at the native pixel density', async () => {
  const { viewport } = await renderNextStackViewport();
  const canvas = viewport.getCanvas();

  expect(viewport.type).toBe(ViewportType.PLANAR);
  expect(viewport.constructor.name).toBe('PlanarViewport');

  // The reference screenshot is at 1x. Check the actual backing pixels
  // at every scale without resampling a high-density canvas down to 1x.
  const { width, height } = canvas;
  expect(width).toBe(Math.ceil(400 * window.devicePixelRatio));
  expect(height).toBe(Math.ceil(400 * window.devicePixelRatio));
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  const { columns, barStart, barWidth } = imageInfo;
  let differences = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const column = Math.floor(((x + 0.5) * columns) / width);
      // Center 40, width 400 maps the zero background to 102.
      const gray =
        column >= barStart && column < barStart + barWidth ? 255 : 102;
      const i = (y * width + x) * 4;
      if (
        data[i] !== gray ||
        data[i + 1] !== gray ||
        data[i + 2] !== gray ||
        data[i + 3] !== 255
      ) {
        differences++;
      }
    }
  }
  expect(differences).toBe(0);
  if (window.devicePixelRatio !== 1) {
    return;
  }

  await expect
    .element(page.elementLocator(canvas))
    .toMatchScreenshot(baselineName, {
      comparatorName: 'pixelmatch',
      comparatorOptions: {
        threshold: 0,
      },
    });
});
