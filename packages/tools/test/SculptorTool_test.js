import { annotation as lockAnnotations } from '@cornerstonejs/tools';
import * as cornerstone3D from '@cornerstonejs/core';
import * as csTools3d from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import {
  encodeImageIdInfo,
  createViewports,
} from '../../../utils/test/testUtils';

const {
  cache,
  RenderingEngine,
  Enums,
  utilities,
  imageLoader,
  eventTarget,
  metaData,
  volumeLoader,
  triggerEvent,
} = cornerstone3D;

const { Events, ViewportType } = Enums;

const {
  PlanarFreehandROITool,
  SculptorTool,
  ToolGroupManager,
  Enums: csToolsEnums,
  annotation,
} = csTools3d;

const { Events: csToolsEvents } = csToolsEnums;

const {
  fakeImageLoader,
  fakeVolumeLoader,
  fakeMetaDataProvider,
  createNormalizedMouseEvent,
} = testUtils;

const renderingEngineId = utilities.uuidv4();

const viewportId = 'VIEWPORT';

const volumeId = testUtils.encodeVolumeIdInfo({
  loader: 'fakeVolumeLoader',
  name: 'volumeURI',
  rows: 100,
  columns: 100,
  slices: 4,
  xSpacing: 1,
  ySpacing: 1,
});

describe('Sculptor Tool:', () => {
  let testEnv;
  let renderingEngine;
  let stackToolGroup;

  const imageId = encodeImageIdInfo({
    loader: 'fakeImageLoader',
    name: 'imageURI',
    rows: 64,
    columns: 64,
    barStart: 10,
    barWidth: 5,
    xSpacing: 1,
    ySpacing: 1,
    sliceIndex: 0,
  });
  const annotationUID = 'dfb767d6-1302-4535-a0e8-d80fb3d62c2f';

  /**
   * Creates an open freehand contour on imageId. The overrides replace
   * top-level fields of the annotation, such as highlighted and invalidated.
   */
  const createContourAnnotation = (overrides = {}) => ({
    highlighted: false,
    invalidated: false,
    metadata: {
      viewPlaneNormal: [0, 0, -1],
      viewUp: [0, -1, 0],
      referencedImageId: imageId,
      toolName: PlanarFreehandROITool.toolName,
    },
    data: {
      handles: {
        points: [
          [10, 10, 0],
          [11, 12, 0],
        ],
        activeHandleIndex: null,
        textBox: {
          hasMoved: false,
          worldPosition: [0, 0, 0],
          worldBoundingBox: {
            topLeft: [0, 0, 0],
            topRight: [0, 0, 0],
            bottomLeft: [0, 0, 0],
            bottomRight: [0, 0, 0],
          },
        },
      },
      contour: {
        closed: false,
        polyline: [
          [10, 10, 0],
          [10, 10.2, 0],
          [10, 10.4, 0],
          [10, 10.6, 0],
          [10, 10.8, 0],
          [10, 11, 0],
          [10.2, 11.2, 0],
          [10.4, 11.4, 0],
          [10.6, 11.6, 0],
          [10.8, 11.8, 0],
          [11, 12, 0],
        ],
      },
      label: '',
      cachedStats: {},
    },
    annotationUID,
    isLocked: false,
    isVisible: true,
    ...overrides,
  });

  beforeEach(function () {
    testEnv = testUtils.setupTestEnvironment({
      renderingEngineId: renderingEngineId,
      toolGroupIds: ['stack'],
      tools: [SculptorTool, PlanarFreehandROITool],
      toolActivations: {
        [SculptorTool.toolName]: {
          bindings: [{ mouseButton: 1 }],
        },
      },
      viewportIds: [viewportId],
    });

    renderingEngine = testEnv.renderingEngine;
    stackToolGroup = testEnv.toolGroups.stack;

    stackToolGroup.addTool(PlanarFreehandROITool.toolName, {
      configuration: { volumeId: volumeId },
    });
  });

  afterEach(function () {
    testUtils.cleanupTestEnvironment({
      renderingEngineId: renderingEngineId,
      toolGroupIds: ['stack'],
      cleanupDOMElements: true,
    });
  });

  it('Should successfully add a freeHand tool on a canvas and sculpt it with mouse drag - 512 x 128', function (done) {
    let initialPoints;
    const freehandAnnotation = createContourAnnotation({
      highlighted: true,
      invalidated: true,
    });

    const element = createViewports(renderingEngine, {
      viewportType: ViewportType.PLANAR,
      width: 512,
      height: 128,
      viewportId: viewportId,
    });

    const vp = renderingEngine.getViewport(viewportId);

    const addEventListenerForAnnotationModified = () => {
      element.addEventListener(csToolsEvents.ANNOTATION_MODIFIED, () => {
        const freehandRoiAnnotations = annotation.state.getAnnotations({
          toolName: PlanarFreehandROITool.toolName,
        });

        expect(freehandRoiAnnotations).toBeDefined();
        expect(freehandRoiAnnotations.length).toBe(1);

        const freehandRoiAnnotation = freehandRoiAnnotations[0];
        const pointsAfterSculpt = freehandRoiAnnotation.data.contour.polyline;
        expect(freehandRoiAnnotation.data.contour.polyline).toBeDefined();
        expect(pointsAfterSculpt).not.toEqual(initialPoints);
        annotation.state.removeAnnotation(freehandRoiAnnotation.annotationUID);
        done();
      });
    };

    const addEventListenerForAnnotationAdded = () => {
      element.addEventListener(csToolsEvents.ANNOTATION_ADDED, () => {
        const freehandRoiAnnotations = annotation.state.getAnnotations({
          toolName: PlanarFreehandROITool.toolName,
        });

        expect(freehandRoiAnnotations).toBeDefined();
        expect(freehandRoiAnnotations.length).toBe(1);

        const freehandRoiAnnotation = freehandRoiAnnotations[0];
        expect(freehandRoiAnnotation.data.contour.polyline).toBeDefined();
        expect(freehandRoiAnnotation.metadata.toolName).toBe(
          PlanarFreehandROITool.toolName
        );
        initialPoints = structuredClone(
          freehandRoiAnnotation.data.contour.polyline
        );
      });
    };

    element.addEventListener(Events.IMAGE_RENDERED, () => {
      addEventListenerForAnnotationAdded();
      annotation.state.addAnnotation(freehandAnnotation, element);
      triggerEvent(element, csToolsEnums.Events.ANNOTATION_ADDED);

      const index1 = [10, 10, 0];
      const index2 = [11, 12, 0];

      const { imageData } = vp.getImageData();

      const {
        pageX: pageX1,
        pageY: pageY1,
        clientX: clientX1,
        clientY: clientY1,
        worldCoord: worldCoord1,
      } = createNormalizedMouseEvent(imageData, index1, element, vp);

      const {
        pageX: pageX2,
        pageY: pageY2,
        clientX: clientX2,
        clientY: clientY2,
        worldCoord: worldCoord2,
      } = createNormalizedMouseEvent(imageData, index2, element, vp);

      // Mouse Down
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

      // Mouse Up instantly after
      evt = new MouseEvent('mouseup');

      addEventListenerForAnnotationModified();
      document.dispatchEvent(evt);

      triggerEvent(
        element,
        csToolsEnums.Events.ANNOTATION_MODIFIED,
        evt.detail
      );
    });

    try {
      testUtils.setStackOnNextViewport(vp, [imageId], 0);
      renderingEngine.render();
    } catch (e) {
      done.fail(e);
    }
  });

  describe('with a locked contour', () => {
    /**
     * Renders the stack, adds the contour, and calls back with what a test
     * needs to press the sculptor on the contour and drag it.
     */
    const setUp = (done, callback) => {
      const element = createViewports(renderingEngine, {
        viewportType: ViewportType.PLANAR,
        width: 512,
        height: 128,
        viewportId: viewportId,
      });
      const vp = renderingEngine.getViewport(viewportId);

      element.addEventListener(Events.IMAGE_RENDERED, () => {
        try {
          annotation.state.addAnnotation(createContourAnnotation(), element);

          const { imageData } = vp.getImageData();
          const eventDetailAt = (index) => {
            const { worldCoord } = createNormalizedMouseEvent(
              imageData,
              index,
              element,
              vp
            );
            return {
              element,
              // The event dispatchers read the button and modifier keys from it.
              event: new MouseEvent('mousemove', { buttons: 1 }),
              currentPoints: {
                world: worldCoord,
                canvas: vp.worldToCanvas(worldCoord),
              },
            };
          };
          const sculptorTool = stackToolGroup.getToolInstance(
            SculptorTool.toolName
          );

          callback({
            element,
            sculptorTool,
            // Presses on the contour, then drags across it.
            mouseDownEvent: { detail: eventDetailAt([10, 11, 0]) },
            drag: () =>
              triggerEvent(
                element,
                csToolsEvents.MOUSE_DRAG,
                eventDetailAt([12, 11, 0])
              ),
          });
        } catch (e) {
          done.fail(e);
        }
      });

      try {
        testUtils.setStackOnNextViewport(vp, [imageId], 0);
        renderingEngine.render();
      } catch (e) {
        done.fail(e);
      }
    };

    const getPolyline = () =>
      annotation.state.getAnnotation(annotationUID).data.contour.polyline;

    afterEach(() => {
      // Locks live in a global set that removing the annotation leaves alone.
      lockAnnotations.get(annotationUID)?.unlock();
      annotation.state.removeAnnotation(annotationUID);
    });

    it('Should ignore a press on a locked contour without throwing', function (done) {
      setUp(done, ({ element, sculptorTool, mouseDownEvent, drag }) => {
        lockAnnotations.get(annotationUID)?.lock();
        const polylineBefore = structuredClone(getPolyline());

        let result;
        expect(() => {
          result = sculptorTool.preMouseDownCallback(mouseDownEvent);
        }).not.toThrow();

        expect(result).toBeFalsy();
        expect(sculptorTool.isActive).toBe(false);

        drag();
        expect(getPolyline()).toEqual(polylineBefore);

        // Unlocked, the same press and drag must change the contour: that
        // shows the drag above reached it, and was refused only for the lock.
        lockAnnotations.get(annotationUID)?.unlock();
        expect(sculptorTool.preMouseDownCallback(mouseDownEvent)).toBe(true);
        drag();
        triggerEvent(element, csToolsEvents.MOUSE_UP, { element });
        expect(getPolyline()).not.toEqual(polylineBefore);
        done();
      });
    });

    it('Should not resume sculpting a contour that was locked after it was last sculpted', function (done) {
      setUp(done, ({ element, sculptorTool, mouseDownEvent, drag }) => {
        // Press and release on the unlocked contour, so the tool remembers it
        // without changing its shape.
        expect(sculptorTool.preMouseDownCallback(mouseDownEvent)).toBe(true);
        triggerEvent(element, csToolsEvents.MOUSE_UP, { element });
        expect(sculptorTool.isActive).toBe(false);

        lockAnnotations.get(annotationUID)?.lock();
        const polylineBefore = structuredClone(getPolyline());

        expect(sculptorTool.preMouseDownCallback(mouseDownEvent)).toBeFalsy();
        expect(sculptorTool.isActive).toBe(false);

        // The previous test shows this drag changes the unlocked contour.
        drag();
        expect(getPolyline()).toEqual(polylineBefore);
        done();
      });
    });
  });
});
