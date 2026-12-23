import { cache, eventTarget, Enums } from '@cornerstonejs/core';
import { convertLabelmapToSurfaces } from './convertLabelmapToSurface';

const mockExecuteTask = jest.fn();
let mockInstanceCount = 1;

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getWebWorkerManager: () => ({
    registerWorker: jest.fn(),
    executeTask: (...args) => mockExecuteTask(...args),
    get workerRegistry() {
      return { polySeg: { instances: Array(mockInstanceCount) } };
    },
  }),
}));

describe('convertLabelmapToSurfaces', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockExecuteTask.mockReset();
    mockInstanceCount = 1;
  });

  it('reads physical labels from each layer and reports the public segment IDs in request order', async () => {
    const makeVolume = (offset: number) => ({
      dimensions: [2, 2, 2],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      voxelManager: {
        getWritableScalarData: () => Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0),
        getConstructor: () => Uint8Array,
      },
      imageData: { indexToWorld: ([x, y, z]) => [x + offset, y, z] },
    });
    const volumes = { a: makeVolume(10), b: makeVolume(27) };
    jest.spyOn(cache, 'getVolume').mockImplementation((id) => volumes[id]);
    mockExecuteTask.mockImplementation(
      async (_worker, _method, { origin, segmentIndex }) => ({
        points: [origin[0], segmentIndex],
        polys: [],
      })
    );
    const events = [];
    const listen = ({ detail }) => events.push(detail.id);
    eventTarget.addEventListener(
      Enums.Events.WEB_WORKER_PROGRESS,
      listen as EventListener
    );
    try {
      const surfaces = await convertLabelmapToSurfaces(
        {
          volumeId: 'a',
          primaryLabelmapId: 'first',
          labelmaps: {
            first: {
              labelmapId: 'first',
              volumeId: 'a',
              storageKind: 'volume',
            },
            second: {
              labelmapId: 'second',
              volumeId: 'b',
              storageKind: 'volume',
            },
          },
          segmentBindings: {
            900: { labelmapId: 'first', labelValue: 1 },
            3: { labelmapId: 'second', labelValue: 1 },
          },
        },
        [3, 900]
      );
      expect(surfaces.map((s) => s.points)).toEqual([
        [27, 1],
        [10, 1],
      ]);
      expect(events).toEqual([3, 3, 900, 900]);
    } finally {
      eventTarget.removeEventListener(
        Enums.Events.WEB_WORKER_PROGRESS,
        listen as EventListener
      );
    }
  });

  it('gives no surface for a failed segment, reports it, and still converts the rest', async () => {
    const dimensions = [8, 8, 8];
    const data = new Uint8Array(512);
    data[1 * 64 + 1 * 8 + 1] = 1; // segment 1 at [1, 1, 1]
    data[5 * 64 + 5 * 8 + 5] = 2; // segment 2 at [5, 5, 5], the same block size
    jest.spyOn(cache, 'getVolume').mockReturnValue({
      dimensions,
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      voxelManager: {
        getWritableScalarData: () => data,
        getConstructor: () => Uint8Array,
      },
      imageData: { indexToWorld: (index) => index },
    } as never);
    mockExecuteTask.mockResolvedValueOnce([
      { error: 'Aborted()', progress: [15] },
      {
        surface: { points: [0, 0, 0], polys: [3, 0, 0, 0] },
        progress: [15, 75],
      },
    ]);
    const events = [];
    const listener = ({ detail }) => events.push(detail);
    eventTarget.addEventListener(
      Enums.Events.WEB_WORKER_PROGRESS,
      listener as EventListener
    );

    const surfaces = await convertLabelmapToSurfaces(
      { volumeId: 'v' },
      [1, 2, 3]
    );

    eventTarget.removeEventListener(
      Enums.Events.WEB_WORKER_PROGRESS,
      listener as EventListener
    );
    expect(mockExecuteTask).toHaveBeenCalledTimes(1);
    const [, method, { blocks }] = mockExecuteTask.mock.calls[0];
    expect(method).toBe('convertLabelmapBlocks');
    expect(blocks.map((block) => block.segmentIndex)).toEqual([1, 2]);
    expect(
      blocks.every((block) => block.scalarData.buffer !== data.buffer)
    ).toBe(true);
    expect(
      events.filter((event) => event.id === 2).map((event) => event.progress)
    ).toEqual([0, 15, 75, 100]);
    expect(surfaces[0]).toBeUndefined();
    expect(surfaces[1].points).toEqual([0, 0, 0]);
    expect(surfaces[2]).toEqual({ points: [], polys: [] });
    const failures = events.filter((detail) => detail.error);
    expect(failures.map(({ id, progress }) => [id, progress])).toEqual([
      [1, 100],
    ]);
  });

  it('bounds each message and retains order across batches, missing labels and duplicates', async () => {
    const data = Uint8Array.from({ length: 27 }, (_, i) => i + 1);
    jest.spyOn(cache, 'getVolume').mockReturnValue({
      dimensions: [3, 3, 3],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      voxelManager: {
        getWritableScalarData: () => data,
        getConstructor: () => Uint8Array,
      },
      imageData: { indexToWorld: (index) => index },
    } as never);
    const indices = [...data, 0, 5, 2];
    const sizes = [];
    mockExecuteTask.mockImplementation(async (_, method, { blocks }) => {
      expect(method).toBe('convertLabelmapBlocks');
      sizes.push(blocks.length);
      return blocks.map(({ segmentIndex }) => ({
        surface: { points: [segmentIndex], polys: [] },
      }));
    });
    const out = await convertLabelmapToSurfaces({ volumeId: 'v' }, indices);
    expect(sizes).toEqual([16, 13]);
    expect(out.map((s) => s.points[0] ?? 0)).toEqual(indices);
  });

  it.each([1, 2, 4])(
    'uses available workers up to two batches and preserves order with %i workers',
    async (count) => {
      mockInstanceCount = count;
      const data = Uint8Array.from({ length: 80 }, (_, i) => i + 1);
      jest.spyOn(cache, 'getVolume').mockReturnValue({
        dimensions: [5, 4, 4],
        spacing: [1, 1, 1],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        voxelManager: {
          getWritableScalarData: () => data,
          getConstructor: () => Uint8Array,
        },
        imageData: { indexToWorld: (p) => p },
      } as never);
      let active = 0,
        peak = 0;
      mockExecuteTask.mockImplementation(async (_, method, { blocks }) => {
        peak = Math.max(peak, ++active);
        await new Promise((resolve) => setTimeout(resolve, 0));
        active--;
        return blocks.map(({ segmentIndex }) => ({
          surface: { points: [segmentIndex], polys: [] },
        }));
      });
      const out = await convertLabelmapToSurfaces(
        { volumeId: 'v' },
        Array.from(data)
      );
      expect(peak).toBe(Math.min(count, 2));
      expect(active).toBe(0);
      expect(out.map((s) => s.points[0])).toEqual(Array.from(data));
    }
  );

  it('isolates a rejected single request and never transfers the source volume', async () => {
    const data = new Uint8Array(27).fill(1);
    jest.spyOn(cache, 'getVolume').mockReturnValue({
      dimensions: [3, 3, 3],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      voxelManager: {
        getWritableScalarData: () => data,
        getConstructor: () => Uint8Array,
      },
      imageData: { indexToWorld: (index) => index },
    } as never);
    mockExecuteTask.mockRejectedValueOnce(new Error('Aborted()'));
    expect(await convertLabelmapToSurfaces({ volumeId: 'v' }, [1])).toEqual([
      undefined,
    ]);
    const [, method, request] = mockExecuteTask.mock.calls[0];
    expect(method).toBe('convertLabelmapToSurface');
    expect(request.scalarData.buffer).not.toBe(data.buffer);
    expect(data.byteLength).toBe(27);
  });

  it('borrows dense frames without transferring cached data, falling back for other grids and missing frames', async () => {
    const backing = new Uint16Array(12 * 5 + 2);
    const data = backing.subarray(2);
    data[12 + 4 + 1] = 500;
    const getSliceData = jest.fn(({ sliceIndex }) =>
      data.slice(sliceIndex * 12, (sliceIndex + 1) * 12)
    );
    jest.spyOn(cache, 'getVolume').mockReturnValue({
      dimensions: [4, 3, 5],
      imageIds: ['0', '1', '2', '3', '4'],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      voxelManager: {
        numberOfComponents: 1,
        getSliceData,
        getConstructor: () => Uint16Array,
      },
      imageData: { indexToWorld: (index) => index },
    } as never);
    jest.spyOn(cache, 'getImage').mockImplementation((imageId) => {
      const k = Number(imageId);
      if (k === 4) return undefined;
      return {
        columns: k === 3 ? 3 : 4,
        rows: k === 3 ? 4 : 3,
        voxelManager: {
          getWritableScalarData: () => data.subarray(k * 12, (k + 1) * 12),
        },
      } as never;
    });
    mockExecuteTask.mockResolvedValueOnce({ points: [500], polys: [] });
    await convertLabelmapToSurfaces({ volumeId: 'slices' }, [500]);
    expect(getSliceData).toHaveBeenCalledTimes(2);
    expect(getSliceData).toHaveBeenCalledWith({ sliceIndex: 3, slicePlane: 2 });
    expect(getSliceData).toHaveBeenCalledWith({ sliceIndex: 4, slicePlane: 2 });
    const [, , request] = mockExecuteTask.mock.calls[0];
    expect(request.scalarData.buffer).not.toBe(data.buffer);
    expect(request.scalarData.length).toBe(27);
    expect(request.scalarData[13]).toBe(500);
    request.scalarData[13] = 2;
    expect(data[17]).toBe(500);
  });
});
