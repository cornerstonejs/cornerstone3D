import { utilities } from '@cornerstonejs/core';
import loadImageToCanvas from '../../core/src/utilities/loadImageToCanvas';
import ONNXSegmentationController from './ONNXSegmentationController';

jest.mock('../../core/src/utilities/loadImageToCanvas', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('onnxruntime-web/webgpu', () => ({
  __esModule: true,
  default: {
    env: { wasm: {} },
    Tensor: class Tensor {
      static fromImage = async () => ({});
    },
  },
}));

/**
 * The controller draws each image into a hidden viewport of the engine, for the
 * model. The drawing or the model can fail, and the engine can go away first.
 */
describe('an image that the model could not get', () => {
  type Drawing = {
    imageId: string;
    engineId: string;
    done(): void;
    fail(error?: Error): void;
  };
  let drawings: Drawing[];
  let shown: string[];
  let encode: jest.Mock;
  let listener: jest.Mock;
  let reported: jest.SpyInstance;
  let handled: jest.SpyInstance;
  let controller: ONNXSegmentationController;
  let internals: {
    sessions: { imageId?: string; imageEmbeddings?: unknown }[];
    isGpuInUse: boolean;
  };
  const gone = new Error('Thumbnail viewport was disabled');

  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  function pane(id: string, imageId: string) {
    const element = document.createElement('div');
    const view = {
      id,
      element,
      imageId,
      isDestroyed: false,
      renderingEngineId: `engine of ${id}`,
      getRenderingEngine: () => ({ id: `engine of ${id}` }),
      getCurrentImageId: () => view.imageId,
      getViewReferenceId: () => view.imageId,
      getCurrentImageIdIndex: () => 0,
      getImageIds: () => ['one', 'two', 'three'],
      getViewReference: ({ sliceIndex = 0 } = {}) =>
        sliceIndex < 3
          ? { referencedImageId: ['one', 'two', 'three'][sliceIndex] }
          : undefined,
      render: () =>
        element.dispatchEvent(new CustomEvent('CORNERSTONE_IMAGE_RENDERED')),
      /** Another image comes on display. */
      show(next: string) {
        view.imageId = next;
        view.render();
      },
    };
    return view;
  }
  /** What the model has seen of the image on display. */
  const encodedImage = () =>
    internals.sessions[0].imageEmbeddings && internals.sessions[0].imageId;

  beforeEach(() => {
    drawings = [];
    shown = [];
    (loadImageToCanvas as jest.Mock).mockImplementation(
      ({ imageId, renderingEngineId }) =>
        new Promise((resolve, reject) => {
          shown.push(imageId);
          drawings.push({
            imageId,
            engineId: renderingEngineId,
            done: () => resolve({ origin: [0, 0, 0] }),
            fail: (error = gone) => reject(error),
          });
        })
    );
    encode = jest.fn(async () => ({ embeddings: { cpuData: [1] } }));
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: jest.fn(),
      getImageData: jest.fn(() => ({})),
    } as never);
    reported = jest
      .spyOn(
        utilities.logger.aiLog.getLogger('ONNXSegmentationController'),
        'error'
      )
      .mockImplementation(() => undefined);
    listener = jest.fn();
    controller = new ONNXSegmentationController({ listeners: [listener] });
    controller.enabled = true;
    internals = controller as unknown as typeof internals;
    const session = () => ({
      encoder: { run: encode },
      canvas: document.createElement('canvas'),
    });
    Object.assign(controller, {
      config: { encoder: {}, decoder: {} },
      sessions: [session(), session()],
      storeImageEncoding: jest.fn(),
      restoreImageEncoding: jest.fn(),
      loadStorageImageEncoding: jest.fn(),
    });
    handled = jest.spyOn(controller as never, 'handleImage');
  });

  afterEach(async () => {
    // Nobody waits for these promises, so each has to end well.
    await Promise.all(handled.mock.results.map(({ value }) => value));
    expect(internals.isGpuInUse).toBe(false);
    jest.restoreAllMocks();
  });

  const failures = () =>
    listener.mock.calls.filter(([, message]) => message === 'Unable to encode');

  it('gets each image once when nothing fails', async () => {
    const view = pane('left', 'one');
    controller.initViewport(view);
    drawings[0].done();
    await tick();
    view.render();
    view.render();
    expect([shown, encodedImage()]).toEqual([['one'], 'one']);
    controller.initViewport(pane('right', 'one'));
    expect(shown).toEqual(['one']);
    expect(failures()).toEqual([]);
  });

  it('gets the same image in a new pane after its engine went away', async () => {
    const left = pane('left', 'one');
    controller.initViewport(left);
    controller.disconnectViewport(left);
    left.isDestroyed = true;
    drawings[0].fail();
    await tick();
    expect(encodedImage()).toBeUndefined();
    // The listeners hear of it. Closing a pane is no error for the console.
    expect(failures()).toEqual([
      [expect.anything(), 'Unable to encode', 'one', gone],
    ]);
    expect(reported).not.toHaveBeenCalled();

    controller.initViewport(pane('right', 'one'));
    expect(drawings.map(({ engineId }) => engineId)).toEqual([
      'engine of left',
      'engine of right',
    ]);
    drawings[1].done();
    await tick();
    expect([shown, encodedImage()]).toEqual([['one', 'one'], 'one']);
  });

  it.each([
    ['the same image', 'one'],
    ['another image', 'two'],
  ])(
    'lets a newer pane with %s wait, and an old failure takes nothing from it',
    async (_, imageId) => {
      const left = pane('left', 'one');
      controller.initViewport(left);
      left.isDestroyed = true;
      const right = pane('right', imageId);
      controller.initViewport(right);
      right.render();
      // One at a time, so the old one always ends before the new one starts.
      expect(shown).toEqual(['one']);
      drawings[0].fail();
      await tick();
      expect(shown).toEqual(['one', imageId]);
      expect(drawings[1].engineId).toBe('engine of right');
      drawings[1].done();
      await tick();
      right.render();
      expect([shown, encodedImage()]).toEqual([['one', imageId], imageId]);
      expect(reported).not.toHaveBeenCalled();
    }
  );

  it('takes the result of the old pane when that one arrives after all', async () => {
    controller.initViewport(pane('left', 'one'));
    controller.initViewport(pane('right', 'one'));
    drawings[0].done();
    await tick();
    expect([shown, encodedImage()]).toEqual([['one'], 'one']);
  });

  it('tries a lasting failure once for each visit and each connection', async () => {
    const error = new Error('No such image');
    const failLast = async () => {
      drawings.at(-1).fail(error);
      await tick();
    };
    const view = pane('left', 'one');
    controller.initViewport(view);
    await failLast();
    for (let i = 0; i < 5; i++) view.render();
    await tick();
    expect(shown).toEqual(['one']);
    expect(reported.mock.calls).toEqual([['Unable to encode', 'one', error]]);

    view.show('two');
    await failLast();
    view.show('one');
    await failLast();
    for (let i = 0; i < 5; i++) view.render();
    await tick();
    expect(shown).toEqual(['one', 'two', 'one']);

    controller.initViewport(view);
    await failLast();
    for (let i = 0; i < 5; i++) view.render();
    await tick();
    expect(shown).toEqual(['one', 'two', 'one', 'one']);
    expect(reported).toHaveBeenCalledTimes(4);
    expect(failures()).toHaveLength(4);

    // It works again, and stays.
    controller.initViewport(view);
    drawings.at(-1).done();
    await tick();
    view.render();
    expect([shown.length, encodedImage()]).toEqual([5, 'one']);
  });

  it('tries an image again that failed before another one worked', async () => {
    const view = pane('left', 'one');
    controller.initViewport(view);
    drawings[0].fail();
    await tick();
    view.show('two');
    drawings[1].done();
    await tick();
    view.show('one');
    drawings[2].done();
    await tick();
    expect([shown, encodedImage()]).toEqual([['one', 'two', 'one'], 'one']);
  });

  it('reports a failure also when the user is in another pane by then', async () => {
    const error = new Error('No such image');
    controller.initViewport(pane('left', 'one'));
    controller.initViewport(pane('right', 'two'));
    drawings[0].fail(error);
    await tick();
    drawings[1].done();
    await tick();
    expect(reported.mock.calls).toEqual([['Unable to encode', 'one', error]]);
    expect(encodedImage()).toBe('two');
  });

  it('keeps nothing of a run that the encoder refused', async () => {
    const error = new Error('Out of memory');
    encode.mockRejectedValueOnce(error);
    const view = pane('left', 'one');
    controller.initViewport(view);
    drawings[0].done();
    await tick();
    expect(encodedImage()).toBeUndefined();
    expect(reported.mock.calls).toEqual([['Unable to encode', 'one', error]]);
    controller.initViewport(view);
    drawings[1].done();
    await tick();
    expect([encode.mock.calls.length, encodedImage()]).toEqual([2, 'one']);
  });

  it('goes on with the image that the user went to meanwhile', async () => {
    const view = pane('left', 'one');
    controller.initViewport(view);
    view.show('two');
    expect(shown).toEqual(['one']);
    drawings[0].fail();
    await tick();
    drawings[1].done();
    await tick();
    expect([shown, encodedImage()]).toEqual([['one', 'two'], 'two']);
  });

  it('tries again after the user turned the controller off and on', async () => {
    const view = pane('left', 'one');
    controller.initViewport(view);
    drawings[0].fail();
    await tick();
    controller.enabled = false;
    controller.enabled = true;
    view.render();
    drawings[1].done();
    await tick();
    expect([shown, encodedImage()]).toEqual([['one', 'one'], 'one']);
  });

  it('ends the caching when the pane closes meanwhile', async () => {
    const view = pane('left', 'one');
    controller.initViewport(view);
    drawings[0].done();
    await tick();
    const caching = jest.spyOn(controller, 'cacheImageEncodings');
    await controller.cacheImageEncodings(0, 1);
    controller.disconnectViewport(view);
    drawings[1].done();
    await tick();
    expect(caching).toHaveBeenCalledTimes(2);
    await Promise.all(caching.mock.results.map(({ value }) => value));
    expect(shown).toEqual(['one', 'two']);
  });

  it('ends the caching at a failure and leaves the image on display alone', async () => {
    const view = pane('left', 'one');
    controller.initViewport(view);
    drawings[0].done();
    await tick();
    await controller.cacheImageEncodings(0, 1);
    drawings[1].fail();
    await tick();
    expect([shown, encodedImage()]).toEqual([['one', 'two'], 'one']);
    // The application can start it again behind that image.
    await controller.cacheImageEncodings(0, 2);
    drawings[2].done();
    await tick();
    expect([shown, encodedImage()]).toEqual([['one', 'two', 'three'], 'one']);
  });
});
