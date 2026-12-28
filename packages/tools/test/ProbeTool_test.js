import * as cornerstone3D from '@cornerstonejs/core';
import * as csTools3d from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import { performMouseDownAndUp } from '../../../utils/test/testUtilsMouseEvents';
import {
  encodeImageIdInfo,
  createViewports,
} from '../../../utils/test/testUtils';

const { Enums, utilities, volumeLoader } = cornerstone3D;
const { ViewportType } = Enums;
const { ProbeTool, Enums: csToolsEnums, annotation } = csTools3d;
const { Events: csToolsEvents } = csToolsEnums;
const { createNormalizedMouseEvent } = testUtils;

const renderingEngineId = utilities.uuidv4();

const viewportId = 'VIEWPORT';

const volumeId = testUtils.encodeVolumeIdInfo({
  loader: 'fakeVolumeLoader',
  name: 'volumeURI',
  rows: 100,
  columns: 100,
  slices: 10,
  xSpacing: 1,
  ySpacing: 1,
});

describe('Probe Tool:', () => {
  let renderingEngine;

  beforeEach(function () {
    const testEnv = testUtils.setupTestEnvironment({
      renderingEngineId: renderingEngineId,
      toolGroupIds: ['stack'],
      tools: [ProbeTool],
      toolActivations: {
        [ProbeTool.toolName]: {
          bindings: [{ mouseButton: 1 }],
        },
      },
      viewportIds: [viewportId],
    });

    renderingEngine = testEnv.renderingEngine;
  });

  afterEach(function () {
    testUtils.cleanupTestEnvironment({
      renderingEngineId: renderingEngineId,
      toolGroupIds: ['stack'],
      cleanupDOMElements: true,
    });
  });

  function imageWithBar(size, barStart, barWidth, sliceIndex = 0) {
    return encodeImageIdInfo({
      loader: 'fakeImageLoader',
      name: 'imageURI',
      rows: size,
      columns: size,
      barStart,
      barWidth,
      xSpacing: 1,
      ySpacing: 1,
      sliceIndex,
    });
  }

  const smallImageId = imageWithBar(64, 10, 5);
  for (const { name, width, height, imageIds, point, value } of [
    {
      name: 'reads the white bar on a wide canvas',
      width: 512,
      height: 128,
      imageIds: [smallImageId],
      point: [11, 20, 0],
      value: 255,
    },
    {
      name: 'reads the second image and reports its stack index',
      width: 512,
      height: 128,
      // The same point is black on the first slice.
      imageIds: [imageWithBar(64, 30, 5), imageWithBar(64, 10, 5, 1)],
      point: [11, 20, 0],
      value: 255,
    },
    {
      name: 'reads the white bar on a tall canvas',
      width: 256,
      height: 512,
      imageIds: [imageWithBar(256, 100, 100)],
      point: [150, 100, 0],
      value: 255,
    },
    {
      name: 'reads the background on a tall canvas',
      width: 256,
      height: 512,
      imageIds: [smallImageId],
      point: [35, 35, 0],
      value: 0,
    },
  ]) {
    it(name, async () => {
      const element = createViewports(renderingEngine, {
        viewportType: ViewportType.PLANAR,
        width,
        height,
        viewportId,
      });
      const viewport = renderingEngine.getViewport(viewportId);
      const slice = imageIds.length - 1;
      const imageRendered = new Promise((resolve) =>
        testUtils.onNextImageRendered(element, resolve)
      );
      await testUtils.setStackOnNextViewport(viewport, imageIds, slice);
      renderingEngine.render();
      await imageRendered;

      const { imageData } = viewport.getImageData();
      const coords = createNormalizedMouseEvent(
        imageData,
        point,
        element,
        viewport
      );
      // The mouse down also draws. Wait for the annotation drawn on release.
      let annotationRendered;
      await performMouseDownAndUp(
        element,
        new MouseEvent('mousedown', { ...coords, buttons: 1 }),
        new MouseEvent('mouseup'),
        () => {
          annotationRendered = new Promise((resolve) => {
            element.addEventListener(
              csToolsEvents.ANNOTATION_RENDERED,
              resolve,
              {
                once: true,
              }
            );
          });
        }
      );
      await annotationRendered;

      const probes = annotation.state.getAnnotations({
        toolName: ProbeTool.toolName,
      });
      expect(probes.length).toBe(1);
      const [probe] = probes;
      expect(probe.metadata.referencedImageId).toBe(imageIds[slice]);
      expect(probe.metadata.toolName).toBe(ProbeTool.toolName);
      expect(probe.invalidated).toBe(false);

      const stats = Object.values(probe.data.cachedStats);
      expect(stats.length).toBe(1);
      expect(stats[0].value).toBe(value);
      expect(stats[0].index[2]).toBe(slice);
      annotation.state.removeAnnotation(probe.annotationUID);
    });
  }

  it('Should successfully click to put two probe tools on a canvas - 256 x 256', function (done) {
    const element = createViewports(renderingEngine, {
      viewportType: ViewportType.PLANAR,
      width: 256,
      height: 256,
      viewportId: viewportId,
    });

    const vp = renderingEngine.getViewport(viewportId);

    const addEventListenerForAnnotationRendered = () => {
      element.addEventListener(csToolsEvents.ANNOTATION_RENDERED, () => {
        // Can successfully add probe tool to annotationManager
        const probeAnnotations = annotation.state.getAnnotations({
          toolName: ProbeTool.toolName,
        });
        expect(probeAnnotations).toBeDefined();
        expect(probeAnnotations.length).toBe(2);

        const firstProbeAnnotation = probeAnnotations[0];
        expect(firstProbeAnnotation.metadata.referencedImageId).toBe(
          smallImageId
        );
        expect(firstProbeAnnotation.metadata.toolName).toBe(ProbeTool.toolName);
        expect(firstProbeAnnotation.invalidated).toBe(false);

        let data = firstProbeAnnotation.data.cachedStats;
        let targets = Array.from(Object.keys(data));
        expect(targets.length).toBe(1);

        // The world coordinate is on the white bar so value is 255
        expect(data[targets[0]].value).toBe(255);

        // Second click
        const secondProbeAnnotation = probeAnnotations[1];
        expect(secondProbeAnnotation.metadata.toolName).toBe(
          ProbeTool.toolName
        );
        expect(secondProbeAnnotation.invalidated).toBe(false);

        data = secondProbeAnnotation.data.cachedStats;
        targets = Array.from(Object.keys(data));
        expect(targets.length).toBe(1);

        // The world coordinate is on the white bar so value is 255
        expect(data[targets[0]].value).toBe(0);

        //
        annotation.state.removeAnnotation(firstProbeAnnotation.annotationUID);
        annotation.state.removeAnnotation(secondProbeAnnotation.annotationUID);

        done();
      });
    };

    testUtils.onNextImageRendered(element, async () => {
      const index1 = [11, 20, 0]; // 255
      const index2 = [20, 20, 0]; // 0

      const { imageData } = vp.getImageData();

      const {
        pageX: pageX1,
        pageY: pageY1,
        clientX: clientX1,
        clientY: clientY1,
      } = createNormalizedMouseEvent(imageData, index1, element, vp);

      const {
        pageX: pageX2,
        pageY: pageY2,
        clientX: clientX2,
        clientY: clientY2,
      } = createNormalizedMouseEvent(imageData, index2, element, vp);

      // Mouse Down
      const mouseDownEvt1 = new MouseEvent('mousedown', {
        target: element,
        buttons: 1,
        pageX: pageX1,
        pageY: pageY1,
        clientX: clientX1,
        clientY: clientY1,
      });

      // Mouse Up instantly after
      const mouseUpEvt1 = new MouseEvent('mouseup');

      await performMouseDownAndUp(element, mouseDownEvt1, mouseUpEvt1);

      // Mouse Down
      const mouseDownEvt2 = new MouseEvent('mousedown', {
        target: element,
        buttons: 1,
        pageX: pageX2,
        pageY: pageY2,
        clientX: clientX2,
        clientY: clientY2,
      });

      // Mouse Up instantly after
      const mouseUpEvt2 = new MouseEvent('mouseup');

      performMouseDownAndUp(
        element,
        mouseDownEvt2,
        mouseUpEvt2,
        addEventListenerForAnnotationRendered
      );
    });

    try {
      testUtils.setStackOnNextViewport(vp, [smallImageId], 0);
      renderingEngine.render();
    } catch (e) {
      done.fail(e);
    }
  });

  it('Should successfully create a probe tool on a canvas with mouse drag in a Volume viewport - 512 x 128', function (done) {
    const element = createViewports(renderingEngine, {
      viewportType: ViewportType.PLANAR,
      width: 512,
      height: 128,
      viewportId: viewportId,
    });

    const vp = renderingEngine.getViewport(viewportId);

    const addEventListenerForAnnotationRendered = () => {
      element.addEventListener(csToolsEvents.ANNOTATION_RENDERED, () => {
        const probeAnnotations = annotation.state.getAnnotations({
          toolName: ProbeTool.toolName,
        });
        // Can successfully add probe tool to annotationManager
        expect(probeAnnotations).toBeDefined();
        expect(probeAnnotations.length).toBe(1);

        const probeAnnotation = probeAnnotations[0];
        expect(probeAnnotation.metadata.toolName).toBe(ProbeTool.toolName);
        expect(probeAnnotation.invalidated).toBe(false);

        const data = probeAnnotation.data.cachedStats;
        const targets = Array.from(Object.keys(data));
        expect(targets.length).toBe(1);

        expect(data[targets[0]].value).toBe(255);

        annotation.state.removeAnnotation(probeAnnotation.annotationUID);
        done();
      });
    };

    testUtils.onNextImageRendered(element, () => {
      const index1 = [45, 50, 4];

      const { imageData } = vp.getImageData();

      const {
        pageX: pageX1,
        pageY: pageY1,
        clientX: clientX1,
        clientY: clientY1,
      } = createNormalizedMouseEvent(imageData, index1, element, vp);

      // Mouse Down
      const mouseDownEvt = new MouseEvent('mousedown', {
        target: element,
        buttons: 1,
        clientX: clientX1,
        clientY: clientY1,
        pageX: pageX1,
        pageY: pageY1,
      });

      // Mouse Up instantly after
      const mouseUpEvt = new MouseEvent('mouseup');

      performMouseDownAndUp(
        element,
        mouseDownEvt,
        mouseUpEvt,
        addEventListenerForAnnotationRendered
      );
    });

    try {
      volumeLoader.createAndCacheVolume(volumeId, { imageIds: [] }).then(() => {
        testUtils.setVolumesOnNextViewport(vp, [volumeId]);
        vp.render();
      });
    } catch (e) {
      done.fail(e);
    }
  });

  it('Should successfully create a Probe tool and select AND move it', function (done) {
    const element = createViewports(renderingEngine, {
      viewportType: ViewportType.PLANAR,
      width: 256,
      height: 256,
      viewportId: viewportId,
    });

    const vp = renderingEngine.getViewport(viewportId);

    let p2;

    const addEventListenerForAnnotationRendered = () => {
      element.addEventListener(csToolsEvents.ANNOTATION_RENDERED, () => {
        const probeAnnotations = annotation.state.getAnnotations({
          toolName: ProbeTool.toolName,
        });
        // Can successfully add probe tool to annotationManager
        expect(probeAnnotations).toBeDefined();
        expect(probeAnnotations.length).toBe(1);

        const probeAnnotation = probeAnnotations[0];
        expect(probeAnnotation.metadata.referencedImageId).toBe(smallImageId);
        expect(probeAnnotation.metadata.toolName).toBe(ProbeTool.toolName);
        expect(probeAnnotation.invalidated).toBe(false);

        const data = probeAnnotation.data.cachedStats;
        const targets = Array.from(Object.keys(data));
        expect(targets.length).toBe(1);

        // We expect the probeTool which was original on 255 strip should be 0 now
        expect(data[targets[0]].value).toBe(0);

        const handles = probeAnnotation.data.handles.points;

        expect(handles[0]).toEqual(p2);

        annotation.state.removeAnnotation(probeAnnotation.annotationUID);
        done();
      });
    };

    testUtils.onNextImageRendered(element, async () => {
      const index1 = [11, 20, 0]; // 255
      const index2 = [40, 40, 0]; // 0

      const { imageData } = vp.getImageData();

      const {
        pageX: pageX1,
        pageY: pageY1,
        clientX: clientX1,
        clientY: clientY1,
      } = createNormalizedMouseEvent(imageData, index1, element, vp);

      const {
        pageX: pageX2,
        pageY: pageY2,
        clientX: clientX2,
        clientY: clientY2,
        worldCoord: worldCoord2,
      } = createNormalizedMouseEvent(imageData, index2, element, vp);
      p2 = worldCoord2;

      // Mouse Down
      const mouseDownEvt = new MouseEvent('mousedown', {
        target: element,
        buttons: 1,
        clientX: clientX1,
        clientY: clientY1,
        pageX: pageX1,
        pageY: pageY1,
      });

      // Mouse Up instantly after
      const mouseUpEvt = new MouseEvent('mouseup');

      await performMouseDownAndUp(element, mouseDownEvt, mouseUpEvt);

      // Grab the probe tool again
      let evt = new MouseEvent('mousedown', {
        target: element,
        buttons: 1,
        clientX: clientX1,
        clientY: clientY1,
        pageX: pageX1,
        pageY: pageY1,
      });
      element.dispatchEvent(evt);

      // Mouse move to put the end somewhere else
      evt = new MouseEvent('mousemove', {
        target: element,
        buttons: 1,
        clientX: clientX2,
        clientY: clientY2,
        pageX: pageX2,
        pageY: pageY2,
      });
      document.dispatchEvent(evt);

      evt = new MouseEvent('mouseup');

      addEventListenerForAnnotationRendered();
      document.dispatchEvent(evt);
    });

    try {
      testUtils.setStackOnNextViewport(vp, [smallImageId], 0);
      renderingEngine.render();
    } catch (e) {
      done.fail(e);
    }
  });
});
