import { cache, eventTarget } from '@cornerstonejs/core';
import { LabelmapBaseTool, Enums } from '@cornerstonejs/tools';
import ONNXSegmentationController from './ONNXSegmentationController';

jest.mock('onnxruntime-web/webgpu', () => ({
  __esModule: true,
  default: { env: { wasm: {} }, Tensor: class Tensor {} },
}));

/**
 * With auto segment mode on, every render of the controller's viewport runs
 * the propagation step. `LabelmapSlicePropagationTool` re-points the controller
 * at whichever viewport becomes active, so that render can come from a viewport
 * that has no segmentation of its own.
 */
describe('ONNXSegmentationController auto segment mode', () => {
  const viewportWithoutSegmentation = {
    id: 'viewport-without-segmentation',
    renderingEngineId: 'test-engine',
    element: document.createElement('div'),
    getCurrentImageId: () => 'imageId:2',
    getViewReferenceId: () => undefined,
    getCurrentImageIdIndex: () => 1,
    getImageIds: () => ['imageId:1', 'imageId:2', 'imageId:3'],
  };

  let controller: ONNXSegmentationController;
  let internals: {
    viewport: typeof viewportWithoutSegmentation;
    randomPoints: unknown[];
    viewportRenderedListener: (event?: unknown) => void;
    currentImage: unknown;
    decode: (...args: unknown[]) => Promise<void>;
    runDecode: () => Promise<void>;
  };

  beforeEach(() => {
    controller = new ONNXSegmentationController({ autoSegmentMode: true });
    controller.enabled = true;
    internals = controller as unknown as typeof internals;
    // No model is loaded here, so there is nothing for it to encode.
    jest.spyOn(controller, 'tryLoad').mockImplementation(() => undefined);
    // jsdom has no 2d canvas context.
    jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ clearRect: jest.fn() } as never);
  });

  afterEach(() => {
    if (internals.viewport) {
      controller.disconnectViewport(internals.viewport);
    }
    jest.restoreAllMocks();
  });

  it('still encodes on a viewport with no active segmentation, without propagation points', () => {
    internals.viewport = viewportWithoutSegmentation;
    internals.randomPoints = [[10, 20, 30]];

    expect(() => internals.viewportRenderedListener()).not.toThrow();
    expect(controller.tryLoad).toHaveBeenCalled();
    expect(internals.randomPoints).toEqual([]);
  });

  it('clears the propagation points for an unchanged image when the segmentation is gone', () => {
    internals.viewport = viewportWithoutSegmentation;
    internals.currentImage = { imageId: 'imageId:2' };
    internals.randomPoints = [[10, 20, 30]];

    internals.viewportRenderedListener();

    expect(controller.tryLoad).not.toHaveBeenCalled();
    expect(internals.randomPoints).toEqual([]);
  });

  it('does not decode on a viewport with no active segmentation', async () => {
    internals.viewport = viewportWithoutSegmentation;
    internals.currentImage = { imageId: 'imageId:2', imageEmbeddings: {} };
    const decode = jest.spyOn(internals, 'decode').mockResolvedValue(undefined);

    await internals.runDecode();

    expect(decode).not.toHaveBeenCalled();
  });

  it('does not carry propagation points over to the next viewport', () => {
    // Left over from painting on the previous viewport; decoding them against
    // the next one previews into a segmentation that viewport may not have.
    internals.randomPoints = [[10, 20, 30]];

    controller.initViewport(viewportWithoutSegmentation);

    expect(internals.randomPoints).toEqual([]);
  });
});

/**
 * A view of a volume that shows no single image has a view reference id that
 * starts with `volumeId:`. The controller then takes the first image of the
 * volume as its sample image. A next planar viewport takes no argument in
 * `getImageIds`, so the image ids come from the volume of the cache.
 */
describe('ONNXSegmentationController sample image of a volume view', () => {
  const volumeImageIds = ['volume:0', 'volume:1'];
  let controller: ONNXSegmentationController;
  let internals: {
    viewport: unknown;
    desiredImage: { imageId?: string; sampleImageId?: string };
    viewportRenderedListener: (event?: unknown) => void;
  };
  let getImageIds: jest.Mock;
  let viewport: Record<string, unknown>;

  beforeEach(() => {
    controller = new ONNXSegmentationController({ autoSegmentMode: true });
    controller.enabled = true;
    internals = controller as unknown as typeof internals;
    getImageIds = jest.fn(() => ['source:0', 'source:1']);
    viewport = {
      id: 'volume-view',
      renderingEngineId: 'test-engine',
      element: document.createElement('div'),
      getCurrentImageId: () => undefined,
      getViewReferenceId: () =>
        'volumeId:volume-1?sliceIndex=3&viewPlaneNormal=1.000,0.000,0.000',
      getCurrentImageIdIndex: () => 3,
      getVolumeId: () => 'volume-1',
      getImageIds,
    };
    jest.spyOn(controller, 'tryLoad').mockImplementation(() => undefined);
    jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ clearRect: jest.fn() } as never);
  });

  afterEach(() => {
    if (internals.viewport) {
      controller.disconnectViewport(internals.viewport);
    }
    jest.restoreAllMocks();
  });

  it('takes the first image of the volume of the cache, and gives getImageIds no argument', () => {
    const getVolume = jest
      .spyOn(cache, 'getVolume')
      .mockReturnValue({ imageIds: volumeImageIds } as never);

    controller.initViewport(viewport);

    expect(internals.desiredImage.sampleImageId).toBe('volume:0');

    internals.desiredImage.sampleImageId = undefined;
    internals.viewportRenderedListener();

    expect(internals.desiredImage.sampleImageId).toBe('volume:0');
    expect(getVolume).toHaveBeenCalledWith('volume-1');
    expect(getImageIds.mock.calls.every((args) => args.length === 0)).toBe(
      true
    );
  });

  it('uses the pane’s dimension group for the sample image without changing the volume cursor', () => {
    const volume = {
      imageIds: volumeImageIds,
      dimensionGroupNumber: 1,
      numDimensionGroups: 20,
      isDynamicVolume: () => true,
      getDimensionGroupImageIds: (group) => ['group:' + group],
    };
    jest.spyOn(cache, 'getVolume').mockReturnValue(volume as never);
    viewport.getViewState = () => ({ dimensionGroupNumber: 20 });
    controller.initViewport(viewport);
    expect(internals.desiredImage.sampleImageId).toBe('group:20');
    expect(volume.dimensionGroupNumber).toBe(1);
  });

  it('takes the first image id of the viewport when the viewport gives no volume id', () => {
    viewport.getVolumeId = () => undefined;

    controller.initViewport(viewport);
    internals.viewportRenderedListener();

    expect(internals.desiredImage.sampleImageId).toBe('source:0');
  });

  it('takes the first image id of the viewport when the volume is not in the cache', () => {
    jest.spyOn(cache, 'getVolume').mockReturnValue(undefined as never);

    controller.initViewport(viewport);
    internals.viewportRenderedListener();

    expect(internals.desiredImage.sampleImageId).toBe('source:0');
    expect(getImageIds.mock.calls.every((args) => args.length === 0)).toBe(
      true
    );
  });
});

describe('decoding a marker change while a previous inference is outstanding', () => {
  const originalBitmap = globalThis.createImageBitmap;
  let controller: ONNXSegmentationController;
  let records;
  const pane = (id: string) => ({
    id,
    renderingEngineId: 'engine',
    element: document.createElement('div'),
    getCurrentImageId: () => 'one',
    getViewReferenceId: () => 'one',
    render: jest.fn(),
  });
  let left: ReturnType<typeof pane>;
  let release: () => void;
  let publish: jest.Mock;
  let decode: jest.Mock;
  const kept = new Map<string, unknown>();
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(async () => {
    kept.clear();
    left = pane('left');
    records = [1, 2].map((n) => ({
      annotationUID: 'M' + n,
      metadata: { toolName: 'MarkerInclude' },
      data: { handles: { points: [[n, 0, 0]] } },
    }));
    controller = new ONNXSegmentationController({
      getPromptAnnotations: (view) => (Object.is(view, left) ? records : []),
    });
    controller.enabled = true;
    const mask = {
      width: 3,
      height: 1,
      data: Uint8ClampedArray.from([0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0]),
    };
    const result = { masks: { toImageData: () => mask } };
    publish = jest.fn().mockReturnValue(true);
    decode = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(result);
          })
      )
      .mockResolvedValue(result);
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: jest.fn(),
      putImageData: jest.fn(),
      fillRect: jest.fn(),
      drawImage: jest.fn(),
    } as never);
    globalThis.createImageBitmap = jest
      .fn()
      .mockResolvedValue({ close: jest.fn() });
    jest
      .spyOn(LabelmapBaseTool.prototype, 'prepareMask')
      .mockImplementation((_view, inputs) => ({
        target: { segmentationId: 'mask', segmentIndex: 1 },
        needsMask: !!inputs?.annotations.length,
        isShown: () => true,
        keep: (answer) => kept.set(inputs?.key, answer),
        kept: () => kept.get(inputs?.key),
        dimensions: [3, 1, 1],
        worldToIndex: (p) => p,
        publish: (indices) => publish(inputs?.key, indices),
      }));
    jest
      .spyOn(LabelmapBaseTool.prototype, 'runPreview')
      .mockImplementation(async (_view, compute, apply) => {
        apply(await compute(new AbortController().signal));
        return true;
      });
    Object.assign(controller, {
      imageImageData: mask,
      islandFillOptions: undefined,
      getActiveSegmentation: () => ({ segmentationId: 'mask' }),
      sessions: [
        {
          imageId: 'one',
          decoder: { run: decode },
          imageEmbeddings: {
            embeddings: { data: [1], type: 'float32', dims: [1] },
          },
          canvasPosition: {
            origin: [0, 0, 0],
            rightVector: [1, 0, 0],
            downVector: [0, 1, 0],
          },
        },
      ],
    });
    controller.initViewport(left);
    await tick();
    expect(decode).toHaveBeenCalledTimes(1);
  });
  afterEach(() => {
    controller.disconnectViewport(left);
    globalThis.createImageBitmap = originalBitmap;
    jest.restoreAllMocks();
  });
  it.each(['move', 'remove', 'return'])(
    'only publishes the current mask after a %s',
    async (action) => {
      const annotation = records[1];
      if (action === 'return') {
        controller.initViewport(pane('right'));
        controller.initViewport(left);
      } else {
        if (action === 'remove') records.pop();
        else annotation.data.handles.points[0][0] = 0;
        const type =
          action === 'remove'
            ? Enums.Events.ANNOTATION_REMOVED
            : Enums.Events.ANNOTATION_MODIFIED;
        eventTarget.dispatchEvent(
          new CustomEvent(type, { detail: { annotation } })
        );
      }
      release();
      await tick();
      expect(decode).toHaveBeenCalledTimes(2);
      expect(publish).toHaveBeenCalledTimes(1);
      const key = JSON.stringify(
        records.map((a) => [
          a.annotationUID,
          a.metadata.toolName,
          a.data.handles.points,
        ])
      );
      expect(publish).toHaveBeenCalledWith(key, new Set([1]));
    }
  );
  it('does not put back a removed mask or start another job after disconnect', async () => {
    controller.disconnectViewport(left);
    release();
    await tick();
    expect(decode).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });
});
