import * as cornerstone3D from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';

import * as cpu_imageURI_64_64_20_5_1_1_0 from './groundTruth/cpu_imageURI_64_64_20_5_1_1_0.png';
import * as cpu_imageURI_64_33_20_5_1_1_0 from './groundTruth/cpu_imageURI_64_33_20_5_1_1_0.png';
import * as cpu_imageURI_64_64_30_10_5_5_0 from './groundTruth/cpu_imageURI_64_64_30_10_5_5_0.png';
import * as cpu_imageURI_64_64_0_10_5_5_0 from './groundTruth/cpu_imageURI_64_64_0_10_5_5_0.png';
import * as cpu_imageURI_64_64_54_10_5_5_0 from './groundTruth/cpu_imageURI_64_64_54_10_5_5_0.png';
import * as cpu_imageURI_256_256_100_100_1_1_0_voi from './groundTruth/cpu_imageURI_256_256_100_100_1_1_0_voi.png';
import * as cpu_imageURI_256_256_100_100_1_1_0 from './groundTruth/cpu_imageURI_256_256_100_100_1_1_0.png';
import * as cpu_imageURI_256_256_50_10_1_1_0 from './groundTruth/cpu_imageURI_256_256_50_10_1_1_0.png';
import * as cpu_imageURI_256_256_50_10_1_1_0_invert from './groundTruth/cpu_imageURI_256_256_50_10_1_1_0_invert.png';
import * as cpu_imageURI_256_256_50_10_1_1_0_rotate from './groundTruth/cpu_imageURI_256_256_50_10_1_1_0_rotate.png';
import * as cpu_imageURI_256_256_100_100_1_1_0_hotIron from './groundTruth/cpu_imageURI_256_256_100_100_1_1_0_hotIron.png';

const {
  cache,
  RenderingEngine,
  utilities,
  imageLoader,
  metaData,
  Enums,
  CONSTANTS,
  viewportProjection,
} = cornerstone3D;

const { Events, ViewportType } = Enums;
const { CPU_COLORMAPS } = CONSTANTS;
const { fakeImageLoader, fakeMetaDataProvider, compareImages } = testUtils;

const renderingEngineId = utilities.uuidv4();
const viewportId = 'VIEWPORT';

// The DICOM image loader marks MONOCHROME1 images as inverted
function registerMonochrome1ImageLoader() {
  imageLoader.registerImageLoader('fakeImageLoader', (imageId) => ({
    promise: fakeImageLoader(imageId).promise.then((image) => ({
      ...image,
      invert: true,
    })),
  }));
}

describe('StackViewport CPU -- ', () => {
  let renderingEngine;

  beforeEach(() => {
    const testEnv = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
    renderingEngine = testEnv.renderingEngine;
  });

  afterEach(() => {
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
  });

  describe('Basic Rendering --- ', function () {
    it('Should render one cpu stack viewport of square size properly', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.DISPLAY_SETS_CHANGED, () => {
        testUtils.expectNextViewportToDrawOnCPU(vp);

        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        testUtils
          .compareImages(
            image,
            cpu_imageURI_64_64_20_5_1_1_0,
            'cpu_imageURI_64_64_20_5_1_1_0'
          )
          .then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0, {
          renderBackend: 'cpu',
        });
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one cpu stack viewport of rectangle size properly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.DISPLAY_SETS_CHANGED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        testUtils
          .compareImages(
            image,
            cpu_imageURI_64_33_20_5_1_1_0,
            'cpu_imageURI_64_33_20_5_1_1_0'
          )
          .then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0, {
          renderBackend: 'cpu',
        });
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should use enableElement API to render one cpu stack viewport of square size and 5mm spacing properly: nearest', function (done) {
      const element = document.createElement('div');
      element.style.width = `256px`;
      element.style.height = `256px`;
      document.body.appendChild(element);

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
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      renderingEngine.enableElement({
        viewportId: viewportId,
        type: ViewportType.PLANAR,
        element: element,
        defaultOptions: {
          background: [1, 0, 1], // pinkish background
        },
      });

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.DISPLAY_SETS_CHANGED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        testUtils
          .compareImages(
            image,
            cpu_imageURI_64_64_30_10_5_5_0,
            'cpu_imageURI_64_64_30_10_5_5_0'
          )
          .then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0, {
          renderBackend: 'cpu',
        });
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one cpu stack viewport, first slice correctly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId1 = testUtils.encodeImageIdInfo(imageInfo1);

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
      const imageId2 = testUtils.encodeImageIdInfo(imageInfo2);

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
      const imageId3 = testUtils.encodeImageIdInfo(imageInfo3);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.DISPLAY_SETS_CHANGED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        testUtils
          .compareImages(
            image,
            cpu_imageURI_64_64_0_10_5_5_0,
            'cpu_imageURI_64_64_0_10_5_5_0'
          )
          .then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(
          vp,
          [imageId1, imageId2, imageId3],
          0,
          {
            renderBackend: 'cpu',
          }
        );
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one cpu stack viewport, last slice correctly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId1 = testUtils.encodeImageIdInfo(imageInfo1);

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
      const imageId2 = testUtils.encodeImageIdInfo(imageInfo2);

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
      const imageId3 = testUtils.encodeImageIdInfo(imageInfo3);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.DISPLAY_SETS_CHANGED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        testUtils
          .compareImages(
            image,
            cpu_imageURI_64_64_54_10_5_5_0,
            'cpu_imageURI_64_64_54_10_5_5_0'
          )
          .then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(
          vp,
          [imageId1, imageId2, imageId3],
          2,
          {
            renderBackend: 'cpu',
          }
        );
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });
  });

  describe('setProperties cpu', function () {
    it('Should render one cpu stack viewport with voi presets correctly: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);

      const compareOnImageRendered = () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        testUtils
          .compareImages(
            image,
            cpu_imageURI_256_256_100_100_1_1_0_voi,
            'cpu_imageURI_256_256_100_100_1_1_0_voi'
          )
          .then(done, done.fail);
      };

      try {
        testUtils
          .setStackOnNextViewport(vp, [imageId], 0, {
            renderBackend: 'cpu',
          })
          .then(() => {
            vp.setDisplaySetAppearance({
              voiRange: { lower: 0, upper: 440 },
            });
            element.addEventListener(
              Events.IMAGE_RENDERED,
              compareOnImageRendered,
              { once: true }
            );
            vp.render();
          });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one cpu stack viewport with multiple imageIds of different size and different spacing: nearest', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId1 = testUtils.encodeImageIdInfo(imageInfo1);

      const imageInfo2 = {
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
      const imageId2 = testUtils.encodeImageIdInfo(imageInfo2);

      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.DISPLAY_SETS_CHANGED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');

        testUtils
          .compareImages(
            image,
            cpu_imageURI_256_256_100_100_1_1_0,
            'cpu_imageURI_256_256_100_100_1_1_0'
          )
          .then(done, done.fail);
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId1, imageId2], 0, {
          renderBackend: 'cpu',
        });
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one cpu stack viewport with multiple images with linear interpolation correctly', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId1 = testUtils.encodeImageIdInfo(imageInfo1);

      const imageInfo2 = {
        loader: 'fakeImageLoader',
        name: 'imageURI',
        rows: 256,
        columns: 256,
        barStart: 50,
        barWidth: 10,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex: 0,
      };
      const imageId2 = testUtils.encodeImageIdInfo(imageInfo2);

      const vp = renderingEngine.getViewport(viewportId);
      element.addEventListener(Events.DISPLAY_SETS_CHANGED, () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        testUtils
          .compareImages(
            image,
            cpu_imageURI_256_256_50_10_1_1_0,
            'cpu_imageURI_256_256_50_10_1_1_0'
          )
          .then(done, done.fail);
      });
      try {
        testUtils.setStackOnNextViewport(vp, [imageId1, imageId2], 1, {
          renderBackend: 'cpu',
        });
        vp.render();
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should render one cpu stack viewport with invert', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      const compareOnImageRendered = () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        testUtils
          .compareImages(
            image,
            cpu_imageURI_256_256_50_10_1_1_0_invert,
            'cpu_imageURI_256_256_50_10_1_1_0_invert'
          )
          .then(done, done.fail);
      };
      try {
        testUtils
          .setStackOnNextViewport(vp, [imageId], 0, {
            renderBackend: 'cpu',
          })
          .then(() => {
            vp.setDisplaySetAppearance({ invert: true });
            element.addEventListener(
              Events.IMAGE_RENDERED,
              compareOnImageRendered,
              { once: true }
            );
            vp.render();
          });
      } catch (e) {
        done.fail(e);
      }
    });

    it('Should keep a MONOCHROME1 image inverted after resetProperties', async function () {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
        photometricInterpretation: 'MONOCHROME1',
        sliceIndex: 0,
      });

      registerMonochrome1ImageLoader();

      const vp = renderingEngine.getViewport(viewportId);
      await testUtils.setStackOnNextViewport(vp, [imageId], 0, {
        renderBackend: 'cpu',
      });
      const invert = () =>
        vp.getEffectiveDisplaySetAppearance(vp.getSourceDisplaySetId()).invert;
      expect(invert()).withContext('loaded').toBe(true);
      vp.setDisplaySetAppearance({ invert: false });
      vp.resetDisplaySetAppearance();
      vp.render();
      expect(invert()).withContext('reset').toBe(true);
      await testUtils.compareImages(
        vp.getCanvas().toDataURL('image/png'),
        cpu_imageURI_256_256_50_10_1_1_0_invert,
        'cpu_imageURI_256_256_50_10_1_1_0_invert'
      );
    });

    it('Should keep the invert set by the user when scrolling a MONOCHROME1 stack', function (done) {
      testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
      });

      const imageIds = [0, 1].map((sliceIndex) =>
        testUtils.encodeImageIdInfo({
          loader: 'fakeImageLoader',
          name: 'imageURI',
          rows: 64,
          columns: 64,
          barStart: 20,
          barWidth: 5,
          xSpacing: 1,
          ySpacing: 1,
          photometricInterpretation: 'MONOCHROME1',
          sliceIndex,
        })
      );
      registerMonochrome1ImageLoader();

      const vp = renderingEngine.getViewport(viewportId);
      testUtils
        .setStackOnNextViewport(vp, imageIds, 0)
        .then(() => {
          vp.setDisplaySetAppearance({ invert: false });
          return vp.setImageIdIndex(1);
        })
        .then(() => {
          expect(
            vp.getEffectiveDisplaySetAppearance(vp.getSourceDisplaySetId())
              .invert
          )
            .withContext('scrolled')
            .toBe(false);
        })
        .then(done, done.fail);
    });

    it('Should render one cpu stack viewport with rotation', function (done) {
      const element = testUtils.createViewports(renderingEngine, {
        viewportId,
        viewportType: ViewportType.PLANAR,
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
      const imageId = testUtils.encodeImageIdInfo(imageInfo);

      const vp = renderingEngine.getViewport(viewportId);
      const compareOnImageRendered = () => {
        const canvas = vp.getCanvas();
        const image = canvas.toDataURL('image/png');
        testUtils
          .compareImages(
            image,
            cpu_imageURI_256_256_50_10_1_1_0_rotate,
            'cpu_imageURI_256_256_50_10_1_1_0_rotate'
          )
          .then(done, done.fail);
      };
      try {
        testUtils
          .setStackOnNextViewport(vp, [imageId], 0, {
            renderBackend: 'cpu',
          })
          .then(() => {
            vp.setViewState(
              viewportProjection.withFraming(vp, { rotation: 90 })
            );
            element.addEventListener(
              Events.IMAGE_RENDERED,
              compareOnImageRendered,
              { once: true }
            );
            vp.render();
          });
      } catch (e) {
        done.fail(e);
      }
    });
  });

  // Uncomment and adapt the following block if needed
  // describe('false colormap cpu', function () {
  //   it('Should render one cpu stack viewport with presets correctly', function (done) {
  //     const element = testUtils.createViewports(renderingEngine, {
  //       viewportId,
  //     });

  //     const imageId = 'fakeImageLoader:imageURI_256_256_100_100_1_1_0';

  //     const vp = renderingEngine.getViewport(viewportId);

  //     element.addEventListener(Events.IMAGE_RENDERED, () => {
  //       const canvas = vp.getCanvas();
  //       const image = canvas.toDataURL('image/png');

  //       testUtils.compareImages(
  //         image,
  //         cpu_imageURI_256_256_100_100_1_1_0_hotIron,
  //         'cpu_imageURI_256_256_100_100_1_1_0_hotIron'
  //       ).then(done, done.fail);
  //     });

  //     try {
  //       testUtils.setStackOnNextViewport(vp, [imageId], 0).then(() => {
  //         vp.setColormap(CPU_COLORMAPS.hotIron);
  //         vp.render();
  //       });
  //     } catch (e) {
  //       done.fail(e);
  //     }
  //   });
  // });
});
