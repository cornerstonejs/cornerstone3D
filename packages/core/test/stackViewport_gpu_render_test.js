import * as cornerstone3D from '../src/index';
import * as csTools3d from '../../tools/src/index';
import * as testUtils from '../../../utils/test/testUtils';
import { encodeImageIdInfo } from '../../../utils/test/testUtils';

// nearest neighbor interpolation
import * as imageURI_64_33_20_5_1_1_0_nearest from './groundTruth/imageURI_64_33_20_5_1_1_0_nearest.png';
import * as imageURI_64_64_20_5_1_1_0_nearest from './groundTruth/imageURI_64_64_20_5_1_1_0_nearest.png';
import * as imageURI_64_64_30_10_5_5_0_nearest from './groundTruth/imageURI_64_64_30_10_5_5_0_nearest.png';
import * as imageURI_256_256_100_100_1_1_0_nearest from './groundTruth/imageURI_256_256_100_100_1_1_0_nearest.png';
import * as imageURI_256_256_100_100_1_1_0_CT_nearest from './groundTruth/imageURI_256_256_100_100_1_1_0_CT_nearest.png';
import * as imageURI_64_64_54_10_5_5_0_nearest from './groundTruth/imageURI_64_64_54_10_5_5_0_nearest.png';
import * as imageURI_64_64_0_10_5_5_0_nearest from './groundTruth/imageURI_64_64_0_10_5_5_0_nearest.png';
import * as imageURI_100_100_0_10_1_1_1_nearest_color from './groundTruth/imageURI_100_100_0_10_1_1_1_nearest_color.png';
import * as imageURI_11_11_4_1_1_1_0_nearest_invert_90deg from './groundTruth/imageURI_11_11_4_1_1_1_0_nearest_invert_90deg.png';
import * as imageURI_64_64_20_5_1_1_0_nearestFlipH from './groundTruth/imageURI_64_64_20_5_1_1_0_nearestFlipH.png';
import * as imageURI_64_64_20_5_1_1_0_nearestFlipHRotate90 from './groundTruth/imageURI_64_64_20_5_1_1_0_nearestFlipHRotate90.png';

// linear interpolation
import * as imageURI_11_11_4_1_1_1_0 from './groundTruth/imageURI_11_11_4_1_1_1_0.png';
import * as imageURI_256_256_50_10_1_1_0 from './groundTruth/imageURI_256_256_50_10_1_1_0.png';
import * as imageURI_100_100_0_10_1_1_1_linear_color from './groundTruth/imageURI_100_100_0_10_1_1_1_linear_color.png';
import * as calibrated_1_5_imageURI_11_11_4_1_1_1_0_1 from './groundTruth/calibrated_1_5_imageURI_11_11_4_1_1_1_0_1.png';

const {
  cache,
  RenderingEngine,
  utilities,
  imageLoader,
  metaData,
  Enums,
  viewportProjection,
} = cornerstone3D;

const { Events, ViewportType, InterpolationType } = Enums;
const { calibratedPixelSpacingMetadataProvider, transferFunctionUtils } =
  utilities;

const { fakeImageLoader, fakeMetaDataProvider, compareImages } = testUtils;

const renderingEngineId = utilities.uuidv4();

const viewportId = 'VIEWPORT';

const AXIAL = 'AXIAL';
const SAGITTAL = 'SAGITTAL';
const CORONAL = 'CORONAL';

/**
 * Renders the viewport and resolves with the picture of its canvas at the
 * next IMAGE_RENDERED event.
 */
function renderAndCapture(vp, element) {
  return new Promise((resolve) => {
    const onRendered = () => {
      element.removeEventListener(Events.IMAGE_RENDERED, onRendered);
      resolve(vp.getCanvas().toDataURL('image/png'));
    };

    element.addEventListener(Events.IMAGE_RENDERED, onRendered);
    vp.render();
  });
}

/**
 * The properties that a stack on a direct next viewport draws with, in the
 * form of the legacy `getProperties`: the presentation of the source display
 * set, with linear interpolation and the default invert flag of the image
 * where the presentation does not set them.
 */
function getStackProperties(vp) {
  const displaySetId = vp.getSourceDisplaySetId();
  const presentation = vp.getDisplaySetAppearance(displaySetId) || {};

  return {
    ...presentation,
    interpolationType:
      presentation.interpolationType ?? InterpolationType.LINEAR,
    invert: presentation.invert ?? vp.getDefaultInvert(displaySetId) ?? false,
  };
}

/**
 * The image ids of a MONOCHROME2 and of a MONOCHROME1 image of the fake image
 * loader with the same pixels.
 */
function getMonochromeImageIds() {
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

  return {
    monochrome2: encodeImageIdInfo(imageInfo),
    monochrome1: encodeImageIdInfo({
      ...imageInfo,
      photometricInterpretation: 'MONOCHROME1',
    }),
    monochrome1Next: encodeImageIdInfo({
      ...imageInfo,
      sliceIndex: 1,
      photometricInterpretation: 'MONOCHROME1',
    }),
  };
}

describe('renderingCore -- Stack', () => {
  let renderingEngine;

  beforeEach(function () {
    const testEnv = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
    renderingEngine = testEnv.renderingEngine;
  });

  afterEach(function () {
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
  });

  describe('Stack Viewport Nearest Neighbor Interpolation --- ', function () {
    it('Should render one stack viewport of square size properly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 20,
        barWidth: 5,
        xSpacing: 1,
        ySpacing: 1,
      };
      const imageId = encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        compareImages(
          image,
          imageURI_64_64_20_5_1_1_0_nearest,
          'imageURI_64_64_20_5_1_1_0_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
          });
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one stack viewport of rectangle size properly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 33,
        barStart: 20,
        barWidth: 5,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId = encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        compareImages(
          image,
          imageURI_64_33_20_5_1_1_0_nearest,
          'imageURI_64_33_20_5_1_1_0_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
          });
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one stack viewport of square size and 5mm spacing properly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 30,
        barWidth: 10,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 0,
      };
      const imageId = encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        compareImages(
          image,
          imageURI_64_64_30_10_5_5_0_nearest,
          'imageURI_64_64_30_10_5_5_0_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
          });
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should use enableElement API to render one stack viewport of square size and 5mm spacing properly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 30,
        barWidth: 10,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 0,
      };
      const imageId = encodeImageIdInfo(imageInfo);

      renderingEngine.enableElement({
        viewportId: viewportId,
        type: ViewportType.PLANAR,
        element: element,
        defaultOptions: {
          background: [1, 0, 1], // pinkish background
        },
      });

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        compareImages(
          image,
          imageURI_64_64_30_10_5_5_0_nearest,
          'imageURI_64_64_30_10_5_5_0_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
          });
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one stack viewport, first slice correctly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo1 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 0,
        barWidth: 10,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 0,
      };
      const imageId1 = encodeImageIdInfo(imageInfo1);

      const imageInfo2 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 10,
        barWidth: 20,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 1,
      };
      const imageId2 = encodeImageIdInfo(imageInfo2);

      const imageInfo3 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 20,
        barWidth: 30,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 2,
      };
      const imageId3 = encodeImageIdInfo(imageInfo3);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        compareImages(
          image,
          imageURI_64_64_0_10_5_5_0_nearest,
          'imageURI_64_64_0_10_5_5_0_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils
          .setStackOnNextViewport(vp, [imageId1, imageId2, imageId3], 0)
          .then(() => {
            vp.setDisplaySetAppearance({
              interpolationType: InterpolationType.NEAREST,
            });
            vp.render();
          });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one stack viewport, last slice correctly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo1 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 0,
        barWidth: 10,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 0,
      };
      const imageId1 = encodeImageIdInfo(imageInfo1);

      const imageInfo2 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 10,
        barWidth: 20,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 1,
      };
      const imageId2 = encodeImageIdInfo(imageInfo2);

      const imageInfo3 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 54,
        barWidth: 10,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 2,
      };
      const imageId3 = encodeImageIdInfo(imageInfo3);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        compareImages(
          image,
          imageURI_64_64_54_10_5_5_0_nearest,
          'imageURI_64_64_54_10_5_5_0_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils
          .setStackOnNextViewport(vp, [imageId1, imageId2, imageId3], 2)
          .then(() => {
            vp.setDisplaySetAppearance({
              interpolationType: InterpolationType.NEAREST,
            });
            vp.render();
          });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one stack viewport with CT presets correctly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 256,
        columns: 256,
        barStart: 100,
        barWidth: 100,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId = encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        compareImages(
          image,
          imageURI_256_256_100_100_1_1_0_CT_nearest,
          'imageURI_256_256_100_100_1_1_0_CT_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            voiRange: { lower: -160, upper: 240 },
            interpolationType: InterpolationType.NEAREST,
          });
        });

        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one stack viewport with multiple imageIds of different size and different spacing: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo1 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 256,
        columns: 256,
        barStart: 100,
        barWidth: 100,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId1 = encodeImageIdInfo(imageInfo1);

      const imageInfo2 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 30,
        barWidth: 10,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 1,
      };
      const imageId2 = encodeImageIdInfo(imageInfo2);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        compareImages(
          image,
          imageURI_256_256_100_100_1_1_0_nearest,
          'imageURI_256_256_100_100_1_1_0_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils
          .setStackOnNextViewport(vp, [imageId1, imageId2], 0)
          .then(() => {
            vp.setDisplaySetAppearance({
              interpolationType: InterpolationType.NEAREST,
            });
            vp.render();
          });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one stack viewport with multiple imageIds of different size and different spacing, second slice: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo1 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 256,
        columns: 256,
        barStart: 100,
        barWidth: 100,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId1 = encodeImageIdInfo(imageInfo1);

      const imageInfo2 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 30,
        barWidth: 10,
        xSpacing: 5,
        ySpacing: 5,
        sliceIndex: 1,
      };
      const imageId2 = encodeImageIdInfo(imageInfo2);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        compareImages(
          image,
          imageURI_64_64_30_10_5_5_0_nearest,
          'imageURI_64_64_30_10_5_5_0_nearest'
        ).then(done, done.fail);
      });

      try {
        testUtils
          .setStackOnNextViewport(vp, [imageId1, imageId2], 1)
          .then(() => {
            vp.setDisplaySetAppearance({
              interpolationType: InterpolationType.NEAREST,
            });
            vp.render();
          });
      } catch (e) {
        done.fail(e);
      }
    });
  });

  describe('Stack Viewport Linear Interpolation --- ', () => {
    it('Should render one stack viewport with linear interpolation correctly', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 11,
        columns: 11,
        barStart: 4,
        barWidth: 1,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId = encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        compareImages(
          image,
          imageURI_11_11_4_1_1_1_0,
          'imageURI_11_11_4_1_1_1_0'
        ).then(done, done.fail);
      });
      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            voiRange: { lower: -160, upper: 240 },
          });
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one stack viewport with multiple images with linear interpolation correctly', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo1 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 11,
        columns: 11,
        barStart: 4,
        barWidth: 1,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId1 = encodeImageIdInfo(imageInfo1);

      const imageInfo2 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 256,
        columns: 256,
        barStart: 50,
        barWidth: 10,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 1,
      };
      const imageId2 = encodeImageIdInfo(imageInfo2);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        compareImages(
          image,
          imageURI_256_256_50_10_1_1_0,
          'imageURI_256_256_50_10_1_1_0'
        ).then(done, done.fail);
      });
      try {
        testUtils
          .setStackOnNextViewport(vp, [imageId1, imageId2], 1)
          .then(() => {
            vp.render();
          });
      } catch (e) {
        done.fail(e);
      }
    });
  });

  describe('Color Stack Images', () => {
    it('Should render color images: linear', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.SAGITTAL,
        width: 512,
        height: 512,
      });

      // color image generation with 10 strips of different colors
      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 100,
        columns: 100,
        barStart: 0,
        barWidth: 10,
        xSpacing: 1,
        ySpacing: 1,
        rgb: 1,
        pt: 0,
        sliceIndex: 0,
      };
      const imageId = encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        compareImages(
          image,
          imageURI_100_100_0_10_1_1_1_linear_color,
          'imageURI_100_100_0_10_1_1_1_linear_color'
        ).then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render color images: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
        width: 512,
        height: 512,
      });

      // color image generation with 10 strips of different colors
      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 100,
        columns: 100,
        barStart: 0,
        barWidth: 10,
        xSpacing: 1,
        ySpacing: 1,
        rgb: 1,
        pt: 0,
        sliceIndex: 0,
      };
      const imageId = encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        compareImages(
          image,
          imageURI_100_100_0_10_1_1_1_nearest_color,
          'imageURI_100_100_0_10_1_1_1_nearest_color'
        ).then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
          });
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });
  });

  describe('Stack Viewport Calibration and Scaling --- ', () => {
    it('Should be able to render a stack viewport with PET modality scaling', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 11,
        columns: 11,
        barStart: 4,
        barWidth: 1,
        xSpacing: 1,
        ySpacing: 1,
        PT: 1,
        sliceIndex: 0,
      };
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        expect(vp.getImageData().scaling.PT).toEqual({
          suvbwToSuvlbm: 1,
          suvbwToSuvbsa: 1,
        });
        done();
      });
      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0);
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should be able to calibrate the pixel spacing', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 11,
        columns: 11,
        barStart: 4,
        barWidth: 1,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);

      const imageRenderedCallback = () => {
        calibratedPixelSpacingMetadataProvider.add(imageId, {
          scale: 0.5,
        });

        vp.calibrateSpacing(imageId);
        element.removeEventListener(
          Events.IMAGE_RENDERED,
          imageRenderedCallback
        );
        element.addEventListener(
          Events.IMAGE_RENDERED,
          secondImageRenderedCallbackAfterCalibration
        );
      };

      const secondImageRenderedCallbackAfterCalibration = () => {
        done();
      };

      element.addEventListener(Events.IMAGE_RENDERED, imageRenderedCallback);

      element.addEventListener(Events.IMAGE_SPACING_CALIBRATED, (evt) => {
        const { calibration } = evt.detail;
        expect(calibration?.scale).toBe(0.5);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0);
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });
  });

  describe('Stack Viewport setProperties API --- ', () => {
    it('Should be able to use setProperties API', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 11,
        columns: 11,
        barStart: 4,
        barWidth: 1,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);

      const subscribeToImageRendered = () => {
        element.addEventListener(Events.IMAGE_RENDERED, (evt) => {
          const canvas = vp.getCanvas();
          const image = canvas.toDataURL('image/png');

          let props = getStackProperties(vp);
          const rotation = viewportProjection.getFraming(vp).rotation;
          expect(rotation).toBe(90);
          expect(props.interpolationType).toBe(InterpolationType.NEAREST);
          expect(props.invert).toBe(true);

          testUtils
            .compareImages(
              image,
              imageURI_11_11_4_1_1_1_0_nearest_invert_90deg,
              'imageURI_11_11_4_1_1_1_0_nearest_invert_90deg'
            )
            .then(done, done.fail);
        });
      };

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          subscribeToImageRendered();
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
            voiRange: { lower: -260, upper: 140 },
            invert: true,
          });
          vp.setViewState(viewportProjection.withFraming(vp, { rotation: 90 }));

          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should preserve stack properties when actor recreation is only caused by a data type mismatch', function (done) {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo1 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 11,
        columns: 11,
        barStart: 4,
        barWidth: 1,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
        dataType: 'Uint8Array',
      };
      const imageInfo2 = {
        ...imageInfo1,
        sliceIndex: 1,
        dataType: 'Uint16Array',
      };

      const imageId1 = testUtils.encodeImageIdInfo(imageInfo1);
      const imageId2 = testUtils.encodeImageIdInfo(imageInfo2);

      const vp = renderingEngine.getViewport(viewportId);
      const expectedVOIRange = { lower: -260, upper: 140 };
      const expectedColormap = { name: 'hsv' };
      let firstImageData;

      testUtils
        .setStackOnNextViewport(vp, [imageId1, imageId2], 0)
        .then(() => {
          firstImageData = vp
            .getDefaultActor()
            .actor.getMapper()
            .getInputData();
          vp.setDisplaySetAppearance(vp.getSourceDisplaySetId(), {
            colormap: expectedColormap,
            interpolationType: InterpolationType.NEAREST,
            voiRange: expectedVOIRange,
            invert: true,
          });

          return vp.setImageIdIndex(1);
        })
        .then(() => {
          const props = getStackProperties(vp);

          expect(
            vp.getDefaultActor().actor.getMapper().getInputData()
          ).not.toBe(firstImageData);
          expect(props.interpolationType).toBe(InterpolationType.NEAREST);
          expect(props.invert).toBe(true);
          expect(props.colormap).toEqual(expectedColormap);
          expect(props.voiRange).toEqual(expectedVOIRange);

          done();
        })
        .catch(done.fail);
    });

    it('Should preserve inversion when scrolling after resetProperties', function (done) {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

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
      const imageId1 = testUtils.encodeImageIdInfo(imageInfo);
      const imageId2 = testUtils.encodeImageIdInfo({
        ...imageInfo,
        sliceIndex: 1,
      });

      const vp = renderingEngine.getViewport(viewportId);
      const getTransferFunctionColors = () => {
        const actor = vp.getDefaultActor().actor;
        const transferFunction = actor.getProperty().getRGBTransferFunction(0);

        return transferFunctionUtils
          .getTransferFunctionNodes(transferFunction)
          .map(([, red, green, blue]) => [red, green, blue]);
      };

      testUtils
        .setStackOnNextViewport(vp, [imageId1, imageId2], 0)
        .then(() => {
          vp.resetDisplaySetAppearance();
          vp.setDisplaySetAppearance({ invert: true });

          const invertedColors = getTransferFunctionColors();

          return vp.setImageIdIndex(1).then(() => {
            expect(getStackProperties(vp).invert).toBe(true);
            expect(getTransferFunctionColors()).toEqual(invertedColors);
          });
        })
        .then(done)
        .catch(done.fail);
    });

    // Regression guard for the reset order of #2856. It does not reach the
    // matched-colormap branch of _resetProperties.
    it('Should keep a MONOCHROME1 image inverted after resetProperties (#2856 guard)', function (done) {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageId = testUtils.encodeImageIdInfo({
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 20,
        barWidth: 5,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      });

      // The fake loader only describes MONOCHROME2 images
      metaData.addProvider((type, id) => {
        if (type === 'imagePixelModule' && id === imageId) {
          return {
            ...fakeMetaDataProvider(type, id),
            photometricInterpretation: 'MONOCHROME1',
          };
        }
      }, 20000);

      const vp = renderingEngine.getViewport(viewportId);
      // Displayed color, 0-255, of the window edges: MONOCHROME1 shows low values white
      const getWindowEdgeColors = () => {
        const { lower, upper } = vp.getEffectiveDisplaySetAppearance(
          vp.getSourceDisplaySetId()
        ).voiRange;
        const transferFunction = vp
          .getDefaultActor()
          .actor.getProperty()
          .getRGBTransferFunction(0);

        return [lower, upper].map((value) => {
          const rgb = [];
          transferFunction.getColor(value, rgb);
          return rgb.map((channel) => Math.round(channel * 255));
        });
      };
      const inverted = [
        [255, 255, 255],
        [0, 0, 0],
      ];

      testUtils
        .setStackOnNextViewport(vp, [imageId], 0)
        .then(() => {
          expect(
            vp.getEffectiveDisplaySetAppearance(vp.getSourceDisplaySetId())
              .invert
          )
            .withContext('loaded')
            .toBe(true);
          expect(getWindowEdgeColors()).withContext('loaded').toEqual(inverted);

          vp.resetDisplaySetAppearance();

          expect(
            vp.getEffectiveDisplaySetAppearance(vp.getSourceDisplaySetId())
              .invert
          )
            .withContext('reset')
            .toBe(true);
          expect(getWindowEdgeColors()).withContext('reset').toEqual(inverted);
        })
        .then(done)
        .catch(done.fail);
    });

    it('Should remove a colormap recorded on another frame on resetProperties', async function () {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'resetColormap',
        rows: 64,
        columns: 64,
        barStart: 20,
        barWidth: 5,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageIds = [0, 1].map((sliceIndex) =>
        encodeImageIdInfo({ ...imageInfo, sliceIndex })
      );
      metaData.addProvider((type, id) => {
        if (type === 'imagePixelModule' && imageIds.includes(id)) {
          return {
            ...fakeMetaDataProvider(type, id),
            photometricInterpretation: 'MONOCHROME1',
          };
        }
      }, 20000);
      const [, image2] = await Promise.all(
        imageIds.map((imageId) => imageLoader.loadAndCacheImage(imageId))
      );
      image2.voiLUTFunction = Enums.VOILUTFunctionType.SAMPLED_SIGMOID;

      const vp = renderingEngine.getViewport(viewportId);
      await testUtils.setStackOnNextViewport(vp, imageIds, 0);
      vp.resetDisplaySetAppearance();
      vp.setDisplaySetAppearance({ colormap: { name: 'hsv' } });
      // The new VOI LUT Function records the hsv nodes as the initial nodes
      await vp.setImageIdIndex(1);
      vp.resetDisplaySetAppearance();

      const transferFunction = vp
        .getDefaultActor()
        .actor.getProperty()
        .getRGBTransferFunction(0);
      const nodes =
        transferFunctionUtils.getTransferFunctionNodes(transferFunction);
      const { lower, upper } = vp.getEffectiveDisplaySetAppearance(
        vp.getSourceDisplaySetId()
      ).voiRange;

      expect(
        vp.getEffectiveDisplaySetAppearance(vp.getSourceDisplaySetId()).colormap
      ).toBeUndefined();
      expect(
        nodes.every(([, red, green, blue]) => red === green && green === blue)
      )
        .withContext('grey')
        .toBe(true);
      expect(transferFunction.getRedValue(lower))
        .withContext('MONOCHROME1 inverted')
        .toBeGreaterThan(transferFunction.getRedValue(upper));
    });

    it('Should be able to resetProperties API', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 11,
        columns: 11,
        barStart: 4,
        barWidth: 1,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);

      const firstImageRenderedCallback = () => {
        element.removeEventListener(
          Events.IMAGE_RENDERED,
          firstImageRenderedCallback
        );

        let props = getStackProperties(vp);
        const rotation = viewportProjection.getFraming(vp).rotation;
        expect(rotation).toBe(90);
        expect(props.interpolationType).toBe(InterpolationType.NEAREST);
        expect(props.invert).toBe(true);

        setTimeout(() => {
          console.log('reseting properties');
          vp.resetDisplaySetAppearance();
        });

        element.addEventListener(
          Events.IMAGE_RENDERED,
          secondImageRenderedCallback
        );
      };

      const secondImageRenderedCallback = () => {
        console.log('resetProperties callback');
        const props = getStackProperties(vp);
        expect(props.interpolationType).toBe(InterpolationType.LINEAR);
        expect(props.invert).toBe(false);

        done();
        console.log('done');
      };

      element.addEventListener(
        Events.IMAGE_RENDERED,
        firstImageRenderedCallback
      );

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
            voiRange: { lower: -260, upper: 140 },
            invert: true,
          });
          vp.setViewState(viewportProjection.withFraming(vp, { rotation: 90 }));
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });
  });

  describe('VOI LUT Sequence state', function () {
    it('rebuilds for a different LUT with the same input range', async function () {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });
      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'voiLUT',
        rows: 16,
        columns: 16,
        barStart: 4,
        barWidth: 4,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId1 = encodeImageIdInfo(imageInfo);
      const imageId2 = encodeImageIdInfo({ ...imageInfo, sliceIndex: 1 });
      const [image1, image2] = await Promise.all([
        imageLoader.loadAndCacheImage(imageId1),
        imageLoader.loadAndCacheImage(imageId2),
      ]);

      image1.voiLUT = {
        firstValueMapped: 0,
        numBitsPerEntry: 8,
        lut: [0, 64, 255],
      };
      image2.voiLUT = {
        firstValueMapped: 0,
        numBitsPerEntry: 8,
        lut: [0, 192, 255],
      };

      const viewport = renderingEngine.getViewport(viewportId);
      await testUtils.setStackOnNextViewport(viewport, [imageId1, imageId2], 0);
      const firstTransferFunction = viewport
        .getDefaultActor()
        .actor.getProperty()
        .getRGBTransferFunction(0);

      await viewport.setImageIdIndex(1);

      expect(
        viewport.getDefaultActor().actor.getProperty().getRGBTransferFunction(0)
      ).not.toBe(firstTransferFunction);
      expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(true);

      // The two LUTs map the input 1 to 64 and to 192
      const rgb = [0, 0, 0];
      firstTransferFunction.getColor(1, rgb);
      expect(rgb[0]).toBeCloseTo(64 / 255, 2);
      viewport
        .getDefaultActor()
        .actor.getProperty()
        .getRGBTransferFunction(0)
        .getColor(1, rgb);
      expect(rgb[0]).toBeCloseTo(192 / 255, 2);
    });

    it('clears the VOI LUT Sequence decision state for a new stack', async function () {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });
      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'voiState',
        rows: 16,
        columns: 16,
        barStart: 4,
        barWidth: 4,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId1 = encodeImageIdInfo(imageInfo);
      const imageId2 = encodeImageIdInfo({ ...imageInfo, sliceIndex: 1 });
      const viewport = renderingEngine.getViewport(viewportId);

      await testUtils.setStackOnNextViewport(viewport, [imageId1], 0);
      viewport.setDisplaySetAppearance({ useVOILUTSequence: false });
      expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(false);

      await testUtils.setStackOnNextViewport(viewport, [imageId2], 0);

      expect(
        viewport.getEffectiveDisplaySetAppearance(
          viewport.getSourceDisplaySetId()
        ).useVOILUTSequence
      ).toBeUndefined();
      expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(false);
    });

    it('does not retry an unbuildable LUT for an unchanged range', async function () {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });
      const imageId = encodeImageIdInfo({
        loader: 'fakeImageLoader',
        name: 'emptyVOILUT',
        rows: 16,
        columns: 16,
        barStart: 4,
        barWidth: 4,
        xSpacing: 1,
        ySpacing: 1,
      });
      const image = await imageLoader.loadAndCacheImage(imageId);
      image.voiLUT = {
        firstValueMapped: 0,
        numBitsPerEntry: 8,
        lut: [0, 0, 0],
      };

      const viewport = renderingEngine.getViewport(viewportId);
      await testUtils.setStackOnNextViewport(viewport, [imageId], 0);
      const property = viewport.getDefaultActor().actor.getProperty();
      const curve = property.getRGBTransferFunction(0);
      const { voiRange } = viewport.getEffectiveDisplaySetAppearance(
        viewport.getSourceDisplaySetId()
      );

      viewport.setDisplaySetAppearance({ voiRange });
      viewport.setDisplaySetAppearance({ voiRange });

      expect(property.getRGBTransferFunction(0)).toBe(curve);
      expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(false);
    });

    it('does not let resetProperties record a colormap for a grey ramp', async function () {
      // findMatchingColormap compares the colors of the nodes only, so the grey
      // ramp of a plain window matched the vtk.js `Grayscale` preset and
      // resetProperties recorded a colormap that no person selected. setVOIGPU
      // reads a colormap as a display choice and stops the VOI LUT Sequence and
      // the sigmoid, and nothing clears this.colormap again. Thus one reset made
      // both permanently inert on that viewport.
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });
      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'resetColormap',
        rows: 16,
        columns: 16,
        barStart: 4,
        barWidth: 4,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const plainImageId = encodeImageIdInfo(imageInfo);
      const voiLUTImageId = encodeImageIdInfo({ ...imageInfo, sliceIndex: 1 });
      const [, voiLUTImage] = await Promise.all([
        imageLoader.loadAndCacheImage(plainImageId),
        imageLoader.loadAndCacheImage(voiLUTImageId),
      ]);

      voiLUTImage.voiLUT = {
        firstValueMapped: 0,
        numBitsPerEntry: 8,
        lut: [0, 64, 255],
      };

      const viewport = renderingEngine.getViewport(viewportId);
      await testUtils.setStackOnNextViewport(
        viewport,
        [plainImageId, voiLUTImageId],
        0
      );

      viewport.resetDisplaySetAppearance();

      expect(
        viewport.getEffectiveDisplaySetAppearance(
          viewport.getSourceDisplaySetId()
        ).colormap
      ).toBeUndefined();

      // The next image of the stack still gets its curve
      await viewport.setImageIdIndex(1);

      expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(true);
    });

    it('keeps a sigmoid after resetProperties', async function () {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });
      const imageId = encodeImageIdInfo({
        loader: 'fakeImageLoader',
        name: 'resetSigmoid',
        rows: 16,
        columns: 16,
        barStart: 4,
        barWidth: 4,
        xSpacing: 1,
        ySpacing: 1,
      });
      await imageLoader.loadAndCacheImage(imageId);

      const viewport = renderingEngine.getViewport(viewportId);
      await testUtils.setStackOnNextViewport(viewport, [imageId], 0);

      viewport.resetDisplaySetAppearance();
      viewport.setDisplaySetAppearance({
        voiLUTFunction: Enums.VOILUTFunctionType.SAMPLED_SIGMOID,
      });

      expect(viewport.getVOILUTState().VOILUTFunction).toBe(
        Enums.VOILUTFunctionType.SAMPLED_SIGMOID
      );
      // A sigmoid holds hundreds of nodes; a linear window holds two. A
      // colormap that the reset recorded suppressed the rebuild, so the ramp
      // stayed and the sigmoid never reached the actor.
      expect(
        viewport
          .getDefaultActor()
          .actor.getProperty()
          .getRGBTransferFunction(0)
          .getSize()
      ).toBeGreaterThan(2);
    });

    it('removes a sigmoid that the user selected on resetProperties', async function () {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });
      const imageId = encodeImageIdInfo({
        loader: 'fakeImageLoader',
        name: 'resetUserSigmoid',
        rows: 16,
        columns: 16,
        barStart: 4,
        barWidth: 4,
        xSpacing: 1,
        ySpacing: 1,
      });
      await imageLoader.loadAndCacheImage(imageId);

      const viewport = renderingEngine.getViewport(viewportId);
      await testUtils.setStackOnNextViewport(viewport, [imageId], 0);
      viewport.setDisplaySetAppearance({
        voiLUTFunction: Enums.VOILUTFunctionType.SAMPLED_SIGMOID,
      });

      viewport.resetDisplaySetAppearance();

      expect(viewport.getVOILUTState().VOILUTFunction).toBe(
        Enums.VOILUTFunctionType.LINEAR
      );
      expect(
        viewport
          .getDefaultActor()
          .actor.getProperty()
          .getRGBTransferFunction(0)
          .getSize()
      ).toBe(2);
    });

    // Both GPU navigation paths: actor reuse (same size), new actor (new size)
    [16, 32].forEach((rows) => {
      it(`keeps an application VOI LUT Function across frames (${rows} rows)`, async function () {
        testUtils.createViewports(renderingEngine, {
          viewportId,
          viewportType: ViewportType.PLANAR,
          orientation: Enums.OrientationAxis.AXIAL,
        });
        const imageInfo = {
          loader: 'fakeImageLoader',
          name: `appFunction${rows}`,
          rows: 16,
          columns: 16,
          barStart: 4,
          barWidth: 4,
          xSpacing: 1,
          ySpacing: 1,
          sliceIndex: 0,
        };
        const imageId1 = encodeImageIdInfo(imageInfo);
        const imageId2 = encodeImageIdInfo({
          ...imageInfo,
          rows,
          sliceIndex: 1,
        });
        const [, image2] = await Promise.all([
          imageLoader.loadAndCacheImage(imageId1),
          imageLoader.loadAndCacheImage(imageId2),
        ]);
        image2.voiLUT = {
          firstValueMapped: 0,
          numBitsPerEntry: 8,
          lut: [0, 192, 255],
        };

        const viewport = renderingEngine.getViewport(viewportId);
        await testUtils.setStackOnNextViewport(
          viewport,
          [imageId1, imageId2],
          0
        );
        viewport.setDisplaySetAppearance({
          voiLUTFunction: Enums.VOILUTFunctionType.SAMPLED_SIGMOID,
        });

        await viewport.setImageIdIndex(1);

        expect(viewport.getVOILUTState().VOILUTFunction).toBe(
          Enums.VOILUTFunctionType.SAMPLED_SIGMOID
        );
        expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(false);
        expect(
          viewport
            .getDefaultActor()
            .actor.getProperty()
            .getRGBTransferFunction(0)
            .getSize()
        ).toBeGreaterThan(2);
      });

      it(`uses the function of each frame without an application value (${rows} rows)`, async function () {
        testUtils.createViewports(renderingEngine, {
          viewportId,
          viewportType: ViewportType.PLANAR,
          orientation: Enums.OrientationAxis.AXIAL,
        });
        const imageInfo = {
          loader: 'fakeImageLoader',
          name: `frameFunction${rows}`,
          rows: 16,
          columns: 16,
          barStart: 4,
          barWidth: 4,
          xSpacing: 1,
          ySpacing: 1,
          sliceIndex: 0,
        };
        const imageId1 = encodeImageIdInfo(imageInfo);
        const imageId2 = encodeImageIdInfo({
          ...imageInfo,
          rows,
          sliceIndex: 1,
        });
        const [, image2] = await Promise.all([
          imageLoader.loadAndCacheImage(imageId1),
          imageLoader.loadAndCacheImage(imageId2),
        ]);
        image2.voiLUTFunction = Enums.VOILUTFunctionType.SAMPLED_SIGMOID;

        const viewport = renderingEngine.getViewport(viewportId);
        await testUtils.setStackOnNextViewport(
          viewport,
          [imageId1, imageId2],
          0
        );

        await viewport.setImageIdIndex(1);

        expect(viewport.getVOILUTState().VOILUTFunction).toBe(
          Enums.VOILUTFunctionType.SAMPLED_SIGMOID
        );
        expect(
          viewport
            .getDefaultActor()
            .actor.getProperty()
            .getRGBTransferFunction(0)
            .getSize()
        ).toBeGreaterThan(2);
      });
    });
  });

  describe('Flipping', function () {
    it('Should be able to flip a stack viewport horizontally', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 20,
        barWidth: 5,
        xSpacing: 1,
        ySpacing: 1,
      };
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        testUtils
          .compareImages(
            image,
            imageURI_64_64_20_5_1_1_0_nearestFlipH,
            'imageURI_64_64_20_5_1_1_0_nearestFlipH'
          )
          .then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
          });

          vp.setViewState({ flipHorizontal: true });

          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should be able to flip a stack viewport vertically and rotate it', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });

      const imageInfo = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 64,
        columns: 64,
        barStart: 20,
        barWidth: 5,
        xSpacing: 1,
        ySpacing: 1,
      };
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        testUtils
          .compareImages(
            image,
            imageURI_64_64_20_5_1_1_0_nearestFlipHRotate90,
            'imageURI_64_64_20_5_1_1_0_nearestFlipHRotate90'
          )
          .then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
          vp.setDisplaySetAppearance({
            interpolationType: InterpolationType.NEAREST,
          });

          vp.setViewState(viewportProjection.withFraming(vp, { rotation: 90 }));
          vp.setViewState({ flipVertical: true });
          vp.render();
        });
      } catch (e) {
        done.fail(e);
      }
    });
  });

  describe('MONOCHROME1 images', function () {
    it('Should render a MONOCHROME1 image inverted, as its MONOCHROME2 image with invert set', async function () {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });
      const vp = renderingEngine.getViewport(viewportId);
      const { monochrome2, monochrome1 } = getMonochromeImageIds();

      await testUtils.setStackOnNextViewport(vp, [monochrome2], 0);
      const notInverted = await renderAndCapture(vp, element);

      expect(getStackProperties(vp).invert).toBe(false);

      vp.setDisplaySetAppearance({ invert: true });
      const inverted = await renderAndCapture(vp, element);

      expect(inverted).not.toEqual(notInverted);

      await testUtils.setStackOnNextViewport(vp, [monochrome1], 0);
      const image = await renderAndCapture(vp, element);

      expect(getStackProperties(vp).invert).toBe(true);
      await compareImages(image, { default: inverted }, 'monochrome1_default');
    });

    it('Should keep an invert flag set on a MONOCHROME1 image and reset it to the default of the image', async function () {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
        orientation: Enums.OrientationAxis.AXIAL,
      });
      const vp = renderingEngine.getViewport(viewportId);
      const { monochrome2, monochrome1, monochrome1Next } =
        getMonochromeImageIds();

      await testUtils.setStackOnNextViewport(vp, [monochrome2], 0);
      const notInverted = await renderAndCapture(vp, element);

      await testUtils.setStackOnNextViewport(
        vp,
        [monochrome1, monochrome1Next],
        0
      );
      vp.setDisplaySetAppearance({ invert: false });
      const setByHand = await renderAndCapture(vp, element);

      expect(getStackProperties(vp).invert).toBe(false);
      await compareImages(
        setByHand,
        { default: notInverted },
        'monochrome1_invert_false'
      );

      await vp.setImageIdIndex(1);
      const scrolled = await renderAndCapture(vp, element);

      expect(getStackProperties(vp).invert).toBe(false);
      await compareImages(
        scrolled,
        { default: notInverted },
        'monochrome1_invert_false_scrolled'
      );

      vp.resetDisplaySetAppearance();

      expect(getStackProperties(vp).invert).toBe(true);

      await testUtils.setStackOnNextViewport(vp, [monochrome2], 0);
      await renderAndCapture(vp, element);

      expect(getStackProperties(vp).invert).toBe(false);
    });
  });
});
