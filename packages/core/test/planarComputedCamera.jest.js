jest.mock('../src/metaData', () => ({
  addProvider: jest.fn(),
  get: jest.fn(),
}));

import { OrientationAxis, VOILUTFunctionType } from '../src/enums';
import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import * as metaData from '../src/metaData';
import {
  PlanarStackResolvedView,
  PlanarVolumeResolvedView,
  resolvePlanarRenderPathProjection,
  resolvePlanarStackImageIdIndex,
} from '../src/RenderingEngine/Viewports/Planar';
import { CanvasFrameRenderPath } from '../src/RenderingEngine/Viewports/Planar/CanvasFrameRenderPath';
import { canvasToWorldPlanarViewState } from '../src/RenderingEngine/Viewports/Planar/planarAdapterCoordinateTransforms';
import { resolvePlanarCpuImageDisplayedArea } from '../src/RenderingEngine/Viewports/Planar/planarCpuViewportMath';

function createImage(imageId = 'image-1') {
  return {
    imageId,
    minPixelValue: 0,
    maxPixelValue: 255,
    slope: 1,
    intercept: 0,
    windowCenter: 127,
    windowWidth: 255,
    voiLUTFunction: VOILUTFunctionType.LINEAR,
    getPixelData: () => new Uint8Array(64 * 64),
    getCanvas: () => document.createElement('canvas'),
    rows: 64,
    columns: 64,
    height: 64,
    width: 64,
    color: false,
    rgba: false,
    numberOfComponents: 1,
    columnPixelSpacing: 1,
    rowPixelSpacing: 1,
    invert: false,
    sizeInBytes: 64 * 64,
    photometricInterpretation: 'MONOCHROME2',
    dataType: 'Uint8Array',
  };
}

function createImageVolume() {
  return {
    dimensions: [8, 10, 12],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    spacing: [1, 2, 3],
    metadata: {
      FrameOfReferenceUID: 'volume-for',
    },
    imageData: {
      isDeleted: () => false,
      getDimensions: () => [8, 10, 12],
      getDirection: () => [1, 0, 0, 0, 1, 0, 0, 0, 1],
      getExtent: () => [0, 7, 0, 9, 0, 11],
      extentToBounds: () => [10, 17, 20, 38, 30, 63],
      indexToWorld: ([i, j, k]) => [10 + i, 20 + j * 2, 30 + k * 3],
    },
  };
}

function createProjectionContext({
  sourceDisplaySetId = 'source',
  canvasHeight = 256,
  canvasWidth = 256,
  renderMode = PlanarRenderModeId.CANVAS_FRAME,
  useVtk = false,
} = {}) {
  const canvas = document.createElement('canvas');

  canvas.height = canvasHeight;
  canvas.width = canvasWidth;

  const context = {
    viewportId: 'viewport',
    renderingEngineId: 'rendering-engine',
    type: 'planar',
    viewport: {
      element: document.createElement('div'),
      getSourceDisplaySetId: () => sourceDisplaySetId,
      getOverlayActors: () => [],
      getViewState: () => ({ orientation: OrientationAxis.AXIAL }),
      isCurrentDisplaySetId: (displaySetId) =>
        displaySetId === sourceDisplaySetId,
    },
    renderPath: {
      renderMode,
    },
    view: {},
    display: {
      activateRenderMode: jest.fn(),
      renderNow: jest.fn(),
      requestRender: jest.fn(),
    },
  };

  if (useVtk) {
    return {
      ...context,
      vtk: {
        canvas,
        renderer: {},
      },
    };
  }

  return {
    ...context,
    cpu: {
      canvas,
      composition: {
        clearedRenderPassId: 0,
        renderPassId: 0,
      },
      context: {},
    },
  };
}

function expectPoint2Close(actual, expected, precision = 5) {
  expect(actual[0]).toBeCloseTo(expected[0], precision);
  expect(actual[1]).toBeCloseTo(expected[1], precision);
}

function expectPoint3Close(actual, expected, precision = 5) {
  expect(actual[0]).toBeCloseTo(expected[0], precision);
  expect(actual[1]).toBeCloseTo(expected[1], precision);
  expect(actual[2]).toBeCloseTo(expected[2], precision);
}

describe('Planar resolved cameras', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    metaData.get.mockImplementation((type) => {
      if (type === 'imagePixelModule') {
        return {
          bitsAllocated: 16,
          bitsStored: 16,
          highBit: 15,
          photometricInterpretation: 'MONOCHROME2',
          pixelRepresentation: 0,
          samplesPerPixel: 1,
        };
      }

      if (type === 'generalSeriesModule') {
        return {
          modality: 'CT',
        };
      }

      if (type === 'scalingModule' || type === 'calibratedPixelSpacing') {
        return undefined;
      }

      if (type === 'imagePlaneModule') {
        return {
          columnPixelSpacing: 1,
          rowPixelSpacing: 1,
          columnCosines: [0, 1, 0],
          rowCosines: [1, 0, 0],
          frameOfReferenceUID: 'image-for',
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          imagePositionPatient: [0, 0, 0],
        };
      }
    });
  });

  it('round-trips between world and canvas for stack cameras', () => {
    const camera = new PlanarStackResolvedView({
      viewState: {
        orientation: OrientationAxis.AXIAL,
      },
      canvasHeight: 256,
      canvasWidth: 256,
      currentImageIdIndex: 0,
      frameOfReferenceUID: 'image-for',
      image: createImage(),
      maxImageIdIndex: 0,
      usePixelGridCenter: false,
    });
    const canvasPoint = [47, 123];
    const worldPoint = camera.canvasToWorld(canvasPoint);

    expectPoint2Close(camera.worldToCanvas(worldPoint), canvasPoint);
  });

  it('resolves identical stack image cameras for cpu and vtk image paths', () => {
    const state = {
      viewState: {
        orientation: OrientationAxis.AXIAL,
      },
      canvasHeight: 257,
      canvasWidth: 513,
      currentImageIdIndex: 0,
      frameOfReferenceUID: 'image-for',
      image: createImage(),
      maxImageIdIndex: 0,
    };
    const vtkCamera = new PlanarStackResolvedView({
      ...state,
      usePixelGridCenter: false,
    });
    const cpuCamera = new PlanarStackResolvedView({
      ...state,
      usePixelGridCenter: true,
    });
    const referenceCanvasPoint = [173, 91];
    const vtkResolvedCamera = vtkCamera.toICamera();
    const cpuResolvedCamera = cpuCamera.toICamera();

    expectPoint3Close(
      cpuResolvedCamera.focalPoint,
      vtkResolvedCamera.focalPoint
    );
    expectPoint3Close(cpuResolvedCamera.position, vtkResolvedCamera.position);
    expectPoint3Close(
      cpuResolvedCamera.viewPlaneNormal,
      vtkResolvedCamera.viewPlaneNormal
    );
    expectPoint3Close(cpuResolvedCamera.viewUp, vtkResolvedCamera.viewUp);
    expect(cpuResolvedCamera.parallelScale).toBeCloseTo(
      vtkResolvedCamera.parallelScale,
      5
    );
    expectPoint3Close(
      cpuCamera.canvasToWorld(referenceCanvasPoint),
      vtkCamera.canvasToWorld(referenceCanvasPoint)
    );

    const cpuTransformedCamera = cpuCamera
      .withZoom(1.75, referenceCanvasPoint)
      .withPan([24, -18])
      .flipHorizontal();
    const vtkTransformedCamera = vtkCamera
      .withZoom(1.75, referenceCanvasPoint)
      .withPan([24, -18])
      .flipHorizontal();
    const cpuResolvedTransformed = cpuTransformedCamera.toICamera();
    const vtkResolvedTransformed = vtkTransformedCamera.toICamera();

    expectPoint3Close(
      cpuResolvedTransformed.focalPoint,
      vtkResolvedTransformed.focalPoint
    );
    expectPoint3Close(
      cpuResolvedTransformed.position,
      vtkResolvedTransformed.position
    );
    expect(cpuResolvedTransformed.parallelScale).toBeCloseTo(
      vtkResolvedTransformed.parallelScale,
      5
    );
    expectPoint2Close(cpuTransformedCamera.pan, vtkTransformedCamera.pan);
    expectPoint2Close(
      cpuTransformedCamera.worldToCanvas(
        cpuTransformedCamera.canvasToWorld(referenceCanvasPoint)
      ),
      vtkTransformedCamera.worldToCanvas(
        vtkTransformedCamera.canvasToWorld(referenceCanvasPoint)
      )
    );
  });

  it.each([PlanarRenderModeId.CANVAS_FRAME, PlanarRenderModeId.VTK_FRAME])(
    'keeps the %s raster aligned with CSS picking when rounding at DPR 2.625',
    (renderMode) => {
      const useVtk = renderMode === PlanarRenderModeId.VTK_FRAME;
      const ctx = createProjectionContext({
        renderMode,
        useVtk,
        canvasWidth: 853,
        canvasHeight: 711,
      });
      const { canvas } = useVtk ? ctx.vtk : ctx.cpu;
      canvas.getBoundingClientRect = () => ({ width: 325, height: 271 });
      const image = createImage();
      const { resolvedView, activeSourceICamera } =
        resolvePlanarRenderPathProjection({
          ctx,
          displaySetId: 'source',
          rendering: {
            renderMode,
            currentImageIdIndex: 0,
            ...(useVtk
              ? { currentImage: image }
              : { enabledElement: { image } }),
          },
          viewState: {
            orientation: OrientationAxis.AXIAL,
            scale: [1.25, 1.75],
            rotation: 23,
            flipHorizontal: true,
          },
        });

      expect(resolvedView.toICamera().framingScale).toEqual([1.25, 1.75]);
      expectPoint3Close(
        canvasToWorldPlanarViewState({
          camera: activeSourceICamera,
          canvasWidth: canvas.width,
          canvasHeight: canvas.height,
          canvasPos: [202.5, 300.5],
        }),
        resolvedView.canvasToWorld([(202.5 * 325) / 853, (300.5 * 271) / 711])
      );
    }
  );

  it('resolves image render path projections through the shared Planar view', () => {
    const image = createImage();
    const viewState = {
      orientation: OrientationAxis.AXIAL,
      scale: 1.75,
      anchorCanvas: [0.25, 0.75],
      flipHorizontal: true,
    };
    const cpuProjection = resolvePlanarRenderPathProjection({
      ctx: createProjectionContext({
        sourceDisplaySetId: 'cpu',
        renderMode: PlanarRenderModeId.CANVAS_FRAME,
      }),
      displaySetId: 'cpu',
      rendering: {
        renderMode: PlanarRenderModeId.CANVAS_FRAME,
        currentImageIdIndex: 0,
        enabledElement: {
          image,
        },
      },
      viewState,
    });
    const vtkProjection = resolvePlanarRenderPathProjection({
      ctx: createProjectionContext({
        sourceDisplaySetId: 'vtk',
        renderMode: PlanarRenderModeId.VTK_FRAME,
        useVtk: true,
      }),
      displaySetId: 'vtk',
      rendering: {
        renderMode: PlanarRenderModeId.VTK_FRAME,
        currentImage: image,
        currentImageIdIndex: 0,
      },
      viewState,
    });

    expectPoint3Close(
      cpuProjection.resolvedICamera.focalPoint,
      vtkProjection.resolvedICamera.focalPoint
    );
    expectPoint3Close(
      cpuProjection.resolvedICamera.viewPlaneNormal,
      vtkProjection.resolvedICamera.viewPlaneNormal
    );
    expect(cpuProjection.resolvedICamera.parallelScale).toBeCloseTo(
      vtkProjection.resolvedICamera.parallelScale,
      5
    );
    expect(cpuProjection.framing.zoom).toBeCloseTo(
      vtkProjection.framing.zoom,
      5
    );
    expect(cpuProjection.framing.flipHorizontal).toBe(true);
  });

  it('preserves acquisition volume fallback index in render path cameras', () => {
    const imageVolume = createImageVolume();
    const rendering = {
      renderMode: PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      currentImageIdIndex: 2,
      imageVolume,
    };
    const fallbackProjection = resolvePlanarRenderPathProjection({
      ctx: createProjectionContext({
        sourceDisplaySetId: 'volume',
        renderMode: PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
        useVtk: true,
      }),
      displaySetId: 'volume',
      rendering,
      viewState: {
        orientation: OrientationAxis.ACQUISITION,
      },
    });
    const explicitProjection = resolvePlanarRenderPathProjection({
      ctx: createProjectionContext({
        sourceDisplaySetId: 'volume',
        renderMode: PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
        useVtk: true,
      }),
      displaySetId: 'volume',
      rendering,
      viewState: {
        orientation: OrientationAxis.ACQUISITION,
        slice: {
          kind: 'stackIndex',
          imageIdIndex: 2,
        },
      },
    });

    expect(fallbackProjection.currentImageIdIndex).toBe(2);
    expectPoint3Close(
      fallbackProjection.resolvedICamera.focalPoint,
      explicitProjection.resolvedICamera.focalPoint
    );
  });

  it('keeps overlay projections tied to the active source camera', () => {
    const ctx = createProjectionContext();
    const sourceProjection = resolvePlanarRenderPathProjection({
      ctx,
      displaySetId: 'source',
      rendering: {
        renderMode: PlanarRenderModeId.CANVAS_FRAME,
        currentImageIdIndex: 0,
        enabledElement: {
          image: createImage('source-image'),
        },
      },
      viewState: {
        orientation: OrientationAxis.AXIAL,
      },
    });
    const overlayProjection = resolvePlanarRenderPathProjection({
      ctx,
      displaySetId: 'overlay',
      rendering: {
        renderMode: PlanarRenderModeId.CANVAS_FRAME,
        currentImageIdIndex: 0,
        enabledElement: {
          image: createImage('overlay-image'),
        },
      },
      viewState: {
        orientation: OrientationAxis.AXIAL,
      },
    });

    expect(ctx.view.activeSourceICamera).toBe(sourceProjection.resolvedICamera);
    expect(overlayProjection.isSourceBinding).toBe(false);
    expect(overlayProjection.activeSourceICamera).toBe(
      sourceProjection.resolvedICamera
    );
    expect(overlayProjection.resolvedICamera).not.toBe(
      sourceProjection.resolvedICamera
    );
  });

  it('resolves requested stack image index from Planar slice state', () => {
    expect(
      resolvePlanarStackImageIdIndex({
        fallbackImageIdIndex: 2,
        viewState: {
          slice: {
            kind: 'stackIndex',
            imageIdIndex: 7,
          },
        },
      })
    ).toBe(7);
    expect(
      resolvePlanarStackImageIdIndex({
        fallbackImageIdIndex: 2,
        viewState: {
          slice: {
            kind: 'volumePoint',
            sliceWorldPoint: [0, 0, 0],
          },
        },
      })
    ).toBe(2);
  });

  it('uses vtk half-voxel physical domain for stack image transforms', () => {
    const image = {
      ...createImage(),
      columns: 512,
      rows: 512,
      width: 512,
      height: 512,
    };
    const canvas = document.createElement('canvas');

    canvas.width = 500;
    canvas.height = 500;

    const state = {
      canvasHeight: canvas.height,
      canvasWidth: canvas.width,
      currentImageIdIndex: 0,
      frameOfReferenceUID: 'image-for',
      image,
      maxImageIdIndex: 0,
    };
    const vtkCamera = new PlanarStackResolvedView({
      ...state,
      usePixelGridCenter: false,
    });
    const cpuCamera = new PlanarStackResolvedView({
      ...state,
      usePixelGridCenter: true,
    });

    for (const camera of [vtkCamera, cpuCamera]) {
      expectPoint3Close(
        camera.canvasToWorld([0, canvas.height / 2]),
        [-0.5, 255.5, 0]
      );
      expectPoint3Close(
        camera.canvasToWorld([canvas.width, canvas.height / 2]),
        [511.5, 255.5, 0]
      );
      expectPoint2Close(camera.worldToCanvas([-0.5, 255.5, 0]), [
        0,
        canvas.height / 2,
      ]);
      expectPoint2Close(camera.worldToCanvas([511.5, 255.5, 0]), [
        canvas.width,
        canvas.height / 2,
      ]);
    }
  });

  it('uses source pixel edge bounds for cpu stack image rasterization', () => {
    const image = {
      ...createImage(),
      columns: 512,
      rows: 512,
      width: 512,
      height: 512,
      columnPixelSpacing: 0.976562,
      rowPixelSpacing: 0.976562,
    };

    expect(resolvePlanarCpuImageDisplayedArea(image)).toEqual({
      tlhc: {
        x: 1,
        y: 1,
      },
      brhc: {
        x: 512,
        y: 512,
      },
      rowPixelSpacing: 0.976562,
      columnPixelSpacing: 0.976562,
      presentationSizeMode: 'NONE',
    });
  });

  it('keeps the zoom anchor stable when zooming at a canvas point', () => {
    const camera = new PlanarStackResolvedView({
      canvasHeight: 256,
      canvasWidth: 256,
      currentImageIdIndex: 0,
      frameOfReferenceUID: 'image-for',
      image: createImage(),
      maxImageIdIndex: 0,
      usePixelGridCenter: false,
    });
    const anchorCanvasPoint = [96, 144];
    const anchorWorldPoint = camera.canvasToWorld(anchorCanvasPoint);
    const zoomedCamera = camera.withZoom(2, anchorCanvasPoint);

    expectPoint3Close(
      zoomedCamera.canvasToWorld(anchorCanvasPoint),
      anchorWorldPoint
    );
    expect(zoomedCamera.zoom).toBeCloseTo(2, 5);
  });

  it('updates pan-derived transforms without recomputing ad hoc viewport math', () => {
    const camera = new PlanarStackResolvedView({
      canvasHeight: 256,
      canvasWidth: 256,
      currentImageIdIndex: 0,
      frameOfReferenceUID: 'image-for',
      image: createImage(),
      maxImageIdIndex: 0,
      usePixelGridCenter: false,
    });
    const centerWorldPoint = camera.canvasToWorld([128, 128]);
    const pannedCamera = camera.withPan([24, -18]);

    expectPoint2Close(pannedCamera.pan, [24, -18]);
    expectPoint2Close(pannedCamera.worldToCanvas(centerWorldPoint), [152, 110]);
  });

  it('mirrors transforms when flipped horizontally or vertically', () => {
    const camera = new PlanarStackResolvedView({
      canvasHeight: 256,
      canvasWidth: 256,
      currentImageIdIndex: 0,
      frameOfReferenceUID: 'image-for',
      image: createImage(),
      maxImageIdIndex: 0,
      usePixelGridCenter: false,
    });
    const referencePoint = [196, 84];
    const worldPoint = camera.canvasToWorld(referencePoint);
    const horizontalFlip = camera.flipHorizontal();
    const verticalFlip = camera.flipVertical();

    expectPoint2Close(horizontalFlip.worldToCanvas(worldPoint), [60, 84]);
    expectPoint2Close(verticalFlip.worldToCanvas(worldPoint), [196, 172]);
    expect(horizontalFlip.state.viewState.flipHorizontal).toBe(true);
    expect(verticalFlip.state.viewState.flipVertical).toBe(true);
  });

  it('exposes indexToWorld for volume cameras', () => {
    const camera = new PlanarVolumeResolvedView({
      viewState: {
        imageIdIndex: 4,
        orientation: OrientationAxis.AXIAL,
      },
      canvasHeight: 256,
      canvasWidth: 256,
      currentImageIdIndex: 4,
      frameOfReferenceUID: 'volume-for',
      imageVolume: createImageVolume(),
      maxImageIdIndex: 11,
    });

    expectPoint3Close(camera.indexToWorld([2, 3, 4]), [12, 26, 42]);
    expect(camera.getFrameOfReferenceUID()).toBe('volume-for');
  });
});

describe('Planar CPU image render path', () => {
  it('passes PET modality into the CPU fallback viewport for prescaled stacks', async () => {
    const canvas = document.createElement('canvas');
    const image = createImage('pet-image');

    Object.defineProperties(canvas, {
      clientHeight: { configurable: true, value: 64 },
      clientWidth: { configurable: true, value: 64 },
    });

    image.preScale = {
      enabled: true,
      scaled: true,
      scalingParameters: {
        modality: 'PT',
        suvbw: 1,
      },
    };

    const renderPath = new CanvasFrameRenderPath();
    const attachment = await renderPath.addData(
      {
        viewportId: 'viewport',
        renderingEngineId: 'rendering-engine',
        viewport: {
          element: document.createElement('div'),
        },
        display: {
          activateRenderMode: jest.fn(),
        },
        cpu: {
          canvas,
        },
      },
      {
        id: 'pet-stack',
        type: 'image',
        image,
        imageIds: [image.imageId],
        initialImageIdIndex: 0,
      },
      {}
    );

    expect(attachment.rendering.enabledElement.viewport.modality).toBe('PT');
    expect(attachment.rendering.enabledElement.viewport.voi).toEqual({
      windowCenter: 2.5,
      windowWidth: 5,
      voiLUTFunction: VOILUTFunctionType.LINEAR,
    });
  });

  it('applies the requested VOI LUT function and sequence choice', async () => {
    const canvas = document.createElement('canvas');
    const image = createImage('voi-image');
    const voiLUT = {
      firstValueMapped: 0,
      numBitsPerEntry: 8,
      lut: [0, 64, 255],
    };

    image.voiLUT = voiLUT;
    Object.defineProperties(canvas, {
      clientHeight: { configurable: true, value: 64 },
      clientWidth: { configurable: true, value: 64 },
    });

    const renderPath = new CanvasFrameRenderPath();
    const attachment = await renderPath.addData(
      {
        viewportId: 'viewport',
        renderingEngineId: 'rendering-engine',
        viewport: { element: document.createElement('div') },
        display: { activateRenderMode: jest.fn() },
        cpu: { canvas },
      },
      {
        id: 'voi-stack',
        type: 'image',
        image,
        imageIds: [image.imageId],
        initialImageIdIndex: 0,
      },
      {}
    );

    attachment.updateAppearance({
      voiRange: { lower: 0, upper: 100 },
      voiLUTFunction: VOILUTFunctionType.SAMPLED_SIGMOID,
      useVOILUTSequence: false,
    });

    expect(attachment.rendering.enabledElement.viewport.voi).toEqual({
      windowCenter: 50.5,
      windowWidth: 101,
      voiLUTFunction: VOILUTFunctionType.SAMPLED_SIGMOID,
    });
    expect(attachment.rendering.enabledElement.viewport.voiLUT).toBeUndefined();

    attachment.updateAppearance({
      voiRange: { lower: 0, upper: 100 },
      useVOILUTSequence: true,
    });
    expect(attachment.rendering.enabledElement.viewport.voiLUT).toBe(voiLUT);
  });
});

// The fractional ratios are those of a zoomed browser or a scaled display:
// the canvas is not a whole multiple of its CSS size there.
describe.each([1.25, 1.5, 2])(
  'Planar CPU image render path at devicePixelRatio %s',
  (devicePixelRatio) => {
    const displaySetId = 'cpu-stack';
    const cssSize = 64;
    const deviceSize = Math.round(cssSize * devicePixelRatio);
    const originalDevicePixelRatio = window.devicePixelRatio;

    beforeEach(() => {
      metaData.get.mockImplementation((type) => {
        if (type === 'imagePixelModule') {
          return {
            bitsAllocated: 16,
            bitsStored: 16,
            highBit: 15,
            photometricInterpretation: 'MONOCHROME2',
            pixelRepresentation: 0,
            samplesPerPixel: 1,
          };
        }

        if (type === 'generalSeriesModule') {
          return { modality: 'CT' };
        }

        if (type === 'imagePlaneModule') {
          return {
            columnPixelSpacing: 1,
            rowPixelSpacing: 1,
            columnCosines: [0, 1, 0],
            rowCosines: [1, 0, 0],
            frameOfReferenceUID: 'image-for',
            imageOrientationPatient: [1, 0, 0, 0, 1, 0],
            imagePositionPatient: [0, 0, 0],
          };
        }
      });
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        value: devicePixelRatio,
      });
    });

    afterEach(() => {
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        value: originalDevicePixelRatio,
      });
    });

    /**
     * Mounts a stack image on the CPU image path with the canvas sized the way
     * PlanarViewport.resize sizes it: CSS size times devicePixelRatio, rounded.
     */
    async function mountCpuImage() {
      const ctx = createProjectionContext({
        sourceDisplaySetId: displaySetId,
        canvasHeight: deviceSize,
        canvasWidth: deviceSize,
      });
      const { canvas } = ctx.cpu;
      const image = createImage('cpu-image');

      Object.defineProperties(canvas, {
        clientHeight: { configurable: true, value: cssSize },
        clientWidth: { configurable: true, value: cssSize },
      });

      const attachment = await new CanvasFrameRenderPath().addData(
        ctx,
        {
          id: displaySetId,
          type: 'image',
          image,
          imageIds: [image.imageId],
          initialImageIdIndex: 0,
        },
        {}
      );

      return { attachment, canvas, ctx };
    }

    it('keeps the device pixel size the viewport gave the CPU canvas', async () => {
      const { attachment, canvas } = await mountCpuImage();

      expect([canvas.width, canvas.height]).toEqual([deviceSize, deviceSize]);

      attachment.resize();

      expect([canvas.width, canvas.height]).toEqual([deviceSize, deviceSize]);
    });

    it('resolves a CSS canvas point to the world point drawn under it', async () => {
      const { attachment, canvas, ctx } = await mountCpuImage();
      const viewState = { orientation: OrientationAxis.AXIAL };

      attachment.applyViewState(viewState);

      const { resolvedView } = resolvePlanarRenderPathProjection({
        ctx,
        displaySetId,
        rendering: attachment.rendering,
        viewState,
      });
      const { transform } = attachment.rendering.enabledElement;

      [
        [32, 32],
        [16, 20],
        [50, 8],
      ].forEach((cssPoint) => {
        const worldPoint = resolvedView.canvasToWorld(cssPoint);
        const drawnBackingPoint = transform.transformPoint([
          worldPoint[0] + 0.5,
          worldPoint[1] + 0.5,
        ]);
        const drawnCssPoint = [
          (drawnBackingPoint[0] * canvas.clientWidth) / canvas.width,
          (drawnBackingPoint[1] * canvas.clientHeight) / canvas.height,
        ];

        expectPoint2Close(drawnCssPoint, cssPoint);
        expectPoint2Close(resolvedView.worldToCanvas(worldPoint), cssPoint);
      });
    });
  }
);
