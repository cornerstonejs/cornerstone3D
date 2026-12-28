import ort from 'onnxruntime-web/webgpu';
import { eventTarget, utilities } from '@cornerstonejs/core';
import { getEnabledElementByViewportId } from '../../core/src/getEnabledElement';
import ONNXSegmentationController from './ONNXSegmentationController';
import MarkerLabelmapTool from './MarkerLabelmapTool';
import { Events } from './enums';

jest.mock('../../core/src/utilities/loadImageToCanvas', () => ({
  __esModule: true,
  default: jest.fn(async () => ({ origin: [0, 0, 0] })),
}));
jest.mock('../../core/src/getEnabledElement', () => ({
  ...jest.requireActual('../../core/src/getEnabledElement'),
  __esModule: true,
  getEnabledElementByViewportId: jest.fn(),
}));
jest.mock('onnxruntime-web/webgpu', () => ({
  __esModule: true,
  default: {
    env: { wasm: {} },
    InferenceSession: { create: jest.fn() },
    Tensor: class Tensor {
      static fromImage = async () => ({});
    },
  },
}));

const models = {
  sam_test: [
    { name: 'encoder', url: '/encoder.onnx', size: 1, key: 'encoder' },
    { name: 'decoder', url: '/decoder.onnx', size: 1, key: 'decoder' },
  ],
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const pane = () => ({
  id: 'pane',
  element: document.createElement('div'),
  isDestroyed: false,
  renderingEngineId: 'engine',
  getRenderingEngine: () => ({ id: 'engine' }),
  getCurrentImageId: () => 'one',
  getViewReferenceId: () => 'one',
});

/** The files of the model by name: given, missing, or on their way. */
let files: Record<string, () => Promise<unknown>>;
let downloads: string[];
let encode: jest.Mock;
let reported: jest.SpyInstance;

beforeEach(() => {
  downloads = [];
  files = {};
  encode = jest.fn(async () => ({ embeddings: { cpuData: [1] } }));
  Object.assign(globalThis, {
    caches: { open: async () => ({ match: async () => undefined }) },
  });
  (ort.InferenceSession.create as jest.Mock).mockImplementation(async () => ({
    run: encode,
  }));
  jest
    .spyOn(ONNXSegmentationController.prototype, 'fetchAndCacheModel')
    .mockImplementation(async (_url, name) => {
      downloads.push(name);
      return files[name]?.() as never;
    });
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
});
afterEach(() => {
  delete (globalThis as { caches?: unknown }).caches;
  jest.restoreAllMocks();
});

const offline = async () => {
  throw new Error('offline');
};

describe('a model that does not load', () => {
  let controller: ONNXSegmentationController;
  let view: ReturnType<typeof pane>;

  beforeEach(() => {
    controller = new ONNXSegmentationController({
      listeners: [],
      models,
      modelName: 'sam_test',
    });
    Object.assign(controller, {
      storeImageEncoding: jest.fn(),
      restoreImageEncoding: jest.fn(),
    });
    controller.enabled = true;
    view = pane();
  });
  afterEach(async () => {
    await tick();
    controller.disconnectViewport(view);
  });

  it('is asked for once when it loads', async () => {
    await controller.initModel();
    await controller.initModel();
    controller.initViewport(view);
    await tick();

    expect(downloads).toEqual(['encoder', 'decoder']);
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it('gives an image that waited for it its encoding', async () => {
    let arrive: () => void;
    files.encoder = () => new Promise((resolve) => (arrive = resolve as never));
    const loading = controller.initModel();
    controller.initViewport(view);
    await tick();
    expect(encode).not.toHaveBeenCalled();

    arrive();
    await loading;
    await tick();

    expect(encode).toHaveBeenCalledTimes(1);
    expect(reported).not.toHaveBeenCalled();
  });

  it.each(['encoder', 'decoder'])(
    'names the reason, and loads on the next call: %s',
    async (file) => {
      files[file] = offline;
      await controller.initModel();
      controller.initViewport(view);
      await tick();

      expect(encode).not.toHaveBeenCalled();
      expect(reported.mock.calls.map(([, , error]) => error.message)).toEqual([
        'The model is not loaded',
      ]);

      files = {};
      downloads = [];
      await controller.initModel();
      await tick();

      expect(downloads).toEqual(['encoder', 'decoder']);
      expect(encode).toHaveBeenCalledTimes(1);
      expect(
        (controller as unknown as { sessions: unknown[] }).sessions
      ).toHaveLength(2);
    }
  );
});

describe('the event of a model that does not load', () => {
  const failed = jest.fn();
  const create = () =>
    new ONNXSegmentationController({
      listeners: [],
      models,
      modelName: 'sam_test',
    });
  beforeEach(() =>
    eventTarget.addEventListener(Events.MODEL_LOADING_ERROR, failed)
  );
  afterEach(() => {
    eventTarget.removeEventListener(Events.MODEL_LOADING_ERROR, failed);
    failed.mockReset();
  });

  it('is sent once for each failed attempt, with the error', async () => {
    files.decoder = offline;
    await create().initModel();

    expect(failed.mock.calls.map(([{ detail }]) => detail)).toEqual([
      { modelConfig: 'sam_test', error: new Error('offline') },
    ]);
  });

  it('is not sent for a model that loads', async () => {
    await create().initModel();

    expect(failed).not.toHaveBeenCalled();
  });

  it('can start the next attempt', async () => {
    const controller = create();
    let next: Promise<unknown>;
    failed.mockImplementationOnce(() => {
      files = {};
      next = controller.initModel();
    });
    files.encoder = offline;

    expect(await controller.initModel()).toBe(false);
    expect(await next).toBe(true);
    expect(downloads).toEqual(['encoder', 'encoder', 'decoder']);
  });

  it('names the status of a file that the server does not have', async () => {
    jest
      .mocked(ONNXSegmentationController.prototype.fetchAndCacheModel)
      .mockRestore();
    const cached = { match: async () => undefined, add: offline };
    Object.assign(globalThis, {
      caches: { open: async () => cached },
      fetch: async () => ({
        ok: false,
        status: 404,
        arrayBuffer: async () => new ArrayBuffer(9),
      }),
    });
    await create().initModel();
    delete (globalThis as { fetch?: unknown }).fetch;

    const [[{ detail }]] = failed.mock.calls;
    expect(detail.error.message).toBe('/encoder.onnx: HTTP status 404');
  });
});

describe('the marker tool', () => {
  const open = () =>
    new MarkerLabelmapTool(
      {},
      {
        supportedInteractionTypes: ['Mouse'],
        configuration: {
          sourceViewportId: 'pane',
          modelName: 'sam_test',
          models,
        } as never,
      }
    );

  it('takes its hotkey before it was active', () => {
    expect(open().interpolateScroll()).toBe(false);
  });

  it('loads the model again when it becomes active after a failure', async () => {
    const view = pane();
    (getEnabledElementByViewportId as jest.Mock).mockReturnValue({
      viewport: view,
    });
    const tool = open();
    const connect = jest.spyOn(
      ONNXSegmentationController.prototype,
      'initViewport'
    );
    files.encoder = offline;
    tool.onSetToolActive();
    await tick();
    expect(connect).not.toHaveBeenCalled();
    expect(tool.interpolateScroll()).toBe(false);

    files = {};
    tool.onSetToolActive();
    await tick();
    expect(connect).toHaveBeenCalledTimes(1);

    tool.onSetToolActive();
    await tick();
    expect(downloads).toEqual(['encoder', 'encoder', 'decoder']);
    connect.mock.contexts[0].disconnectViewport(view);
  });
});
