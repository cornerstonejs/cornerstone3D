import { setFlagsFromString } from 'v8';
import { runInNewContext } from 'vm';
import { clipAndCacheSurfacesForViewport } from './clipAndCacheSurfacesForViewport';
import { extractContourData } from '../Contour/utils/extractContourData';

setFlagsFromString('--expose_gc');

/** The garbage collector of the engine, which a test may run. */
const collectGarbage = runInNewContext('gc') as () => void;

/**
 * The worker returns every view separately. A contour's first point
 * identifies its surface, slice and the bounds used to cut it.
 */
const mockWorker = {
  aabbRequests: [] as string[][],
  executeTask: jest.fn(async (_name, task, args) => {
    expect(task).toBe('cutSurfacesIntoPlanes');
    const { surfacesInfo, planesByView, surfacesAABB } = args;
    const missing = surfacesInfo.filter(({ id }) => !surfacesAABB.has(id));
    if (missing.length) {
      mockWorker.aabbRequests.push(missing.map(({ id }) => id));
      for (const { id, points } of missing) {
        surfacesAABB.set(id, [points[0], points[1]]);
      }
    }
    const cuts = planesByView.map(
      (planes) =>
        new Map(
          planes.map(({ sliceIndex }) => [
            sliceIndex,
            new Map(
              surfacesInfo.map(({ id, segmentIndex }) => [
                segmentIndex,
                {
                  points: [`${id}@${sliceIndex}`, surfacesAABB.get(id)[0]],
                  lines: [],
                  numberOfCells: 1,
                },
              ])
            ),
          ])
        )
    );
    return { cuts, surfacesAABB };
  }),
};

jest.mock('@cornerstonejs/core', () => ({
  Enums: { Events: { WEB_WORKER_PROGRESS: 'WEB_WORKER_PROGRESS' } },
  eventTarget: {},
  triggerEvent: jest.fn(),
  getWebWorkerManager: () => ({
    executeTask: (...args) => mockWorker.executeTask(...args),
  }),
  utilities: {
    getSlicesClippingPlanes: (viewport) => viewport.planes,
    logger: {
      polySegLog: { getLogger: () => ({ error: jest.fn() }) },
    },
  },
}));

jest.mock('@cornerstonejs/tools', () => ({
  Enums: { WorkerTypes: { SURFACE_CLIPPING: 'SURFACE_CLIPPING' } },
  utilities: { pointToString: (point) => point.join(',') },
}));

jest.mock('../registerPolySegWorker', () => ({
  registerPolySegWorker: jest.fn(),
}));

/** A viewport stand-in that shows two slices of one orientation. */
function viewportOf(id: string) {
  return {
    id,
    planes: [{ sliceIndex: 0 }, { sliceIndex: 1 }],
    getSliceIndex: () => 0,
    getViewReference: () => ({ viewPlaneNormal: [0, 0, 1] }),
  };
}

/** A surface of one segment of one segmentation. */
function surfaceOf(id: string, segmentIndex: number, firstPoint = 0) {
  return {
    id,
    segmentIndex,
    points: [firstPoint, 1, 2],
    polys: [3, 0, 0, 0],
  };
}

/** The names that the contours of a segment carry, in order. */
function contoursOf(polyDataCache, segmentIndex: number) {
  return (extractContourData(polyDataCache).get(segmentIndex) ?? [])
    .map(({ points }) => points[0])
    .sort();
}

/** The box that the cut of each contour of a segment was given. */
function boxesOf(polyDataCache, segmentIndex: number) {
  return (extractContourData(polyDataCache).get(segmentIndex) ?? []).map(
    ({ points }) => points[1]
  );
}

describe('clipAndCacheSurfacesForViewport', () => {
  beforeEach(() => {
    mockWorker.executeTask.mockClear();
    mockWorker.aabbRequests = [];
  });

  it('shares a mesh across simultaneous cuts and keeps each view separate', async () => {
    const surface = surfaceOf('shared', 2);
    const a = viewportOf('sagittal');
    const b = viewportOf('coronal');
    b.planes = [{ sliceIndex: 0 }, { sliceIndex: 4 }];
    const [first, second] = await Promise.all([
      clipAndCacheSurfacesForViewport([surface], a as never),
      clipAndCacheSurfacesForViewport([{ ...surface }], b as never),
    ]);
    expect(mockWorker.executeTask).toHaveBeenCalledTimes(1);
    expect(contoursOf(first, 2)).toEqual(['shared@0', 'shared@1']);
    expect(contoursOf(second, 2)).toEqual(['shared@0', 'shared@4']);
    expect([...second.get(2).keys()]).toEqual([
      'coronal-0,0,1-0',
      'coronal-0,0,1-4',
    ]);
  });

  it('uses the nearest slice first without changing a shared plane list', async () => {
    const view = viewportOf('v');
    view.getSliceIndex = () => 1;
    const result = await clipAndCacheSurfacesForViewport(
      [surfaceOf('a', 1)],
      view as never
    );
    expect([...result.get(1).keys()]).toEqual(['v-0,0,1-1', 'v-0,0,1-0']);
    expect(view.planes.map((p) => p.sliceIndex)).toEqual([0, 1]);
  });

  it('reports a failed shared worker to both views and can retry the cut', async () => {
    const surface = surfaceOf('a', 1);
    mockWorker.executeTask.mockRejectedValueOnce(new Error('clip failed'));
    const cut = (id: string) =>
      clipAndCacheSurfacesForViewport([surface], viewportOf(id) as never);
    await Promise.all([
      expect(cut('a')).rejects.toThrow('clip failed'),
      expect(cut('b')).rejects.toThrow('clip failed'),
    ]);
    expect(mockWorker.executeTask).toHaveBeenCalledTimes(1);
    expect(contoursOf(await cut('b'), 1)).toEqual(['a@0', 'a@1']);
  });

  it('keeps distinct topology and segment assignments out of a shared cut', async () => {
    const surface = surfaceOf('mesh', 1);
    const viewport = viewportOf('axial') as never;
    await Promise.all([
      clipAndCacheSurfacesForViewport([surface], viewport),
      clipAndCacheSurfacesForViewport(
        [{ ...surface, polys: [...surface.polys] }],
        viewport
      ),
      clipAndCacheSurfacesForViewport(
        [{ ...surface, segmentIndex: 2 }],
        viewport
      ),
    ]);
    expect(mockWorker.executeTask).toHaveBeenCalledTimes(3);
  });

  it('gives a viewport its own contours when another viewport of the same series and orientation was cut before', async () => {
    const surfaces = [surfaceOf('sameSeriesSurface', 1)];

    await clipAndCacheSurfacesForViewport(
      surfaces,
      viewportOf('sameSeriesA') as never
    );

    const second = await clipAndCacheSurfacesForViewport(
      surfaces,
      viewportOf('sameSeriesB') as never
    );

    expect(contoursOf(second, 1)).toEqual([
      'sameSeriesSurface@0',
      'sameSeriesSurface@1',
    ]);
  });

  it('gives a segmentation its own contours when another segmentation with the same segment index was cut before', async () => {
    await clipAndCacheSurfacesForViewport(
      [surfaceOf('firstSegmentation-1', 1)],
      viewportOf('twoSegmentationsA') as never
    );

    const second = await clipAndCacheSurfacesForViewport(
      [surfaceOf('secondSegmentation-1', 1)],
      viewportOf('twoSegmentationsB') as never
    );

    expect(contoursOf(second, 1)).toEqual([
      'secondSegmentation-1@0',
      'secondSegmentation-1@1',
    ]);
  });

  it('keeps the bounding box of each surface by its id, so two surfaces of the same segment index each get their own box', async () => {
    const viewport = viewportOf('twoBoxes') as never;
    const first = await clipAndCacheSurfacesForViewport(
      [surfaceOf('firstBox-1', 1, 10)],
      viewport
    );
    const second = await clipAndCacheSurfacesForViewport(
      [surfaceOf('secondBox-1', 1, 20)],
      viewport
    );

    expect(boxesOf(first, 1)).toEqual([10, 10]);
    expect(boxesOf(second, 1)).toEqual([20, 20]);
  });

  it('keeps the bounding box of a surface that stays, and computes it again when the surface changes', async () => {
    const viewport = viewportOf('changedSurface') as never;
    const surface = surfaceOf('changingSurface', 1, 10);

    await clipAndCacheSurfacesForViewport([surface], viewport);

    const unchanged = await clipAndCacheSurfacesForViewport(
      [surface],
      viewport
    );
    const changed = await clipAndCacheSurfacesForViewport(
      [{ ...surface, points: [30, 1, 2] }],
      viewport
    );

    expect(boxesOf(unchanged, 1)).toEqual([10, 10]);
    expect(boxesOf(changed, 1)).toEqual([30, 30]);
    expect(mockWorker.aabbRequests).toEqual([
      ['changingSurface'],
      ['changingSurface'],
    ]);
  });

  it('keeps no array of a surface reachable once the surface is gone', async () => {
    const viewport = viewportOf('goneSurface') as never;
    let surface = surfaceOf('goneSurface-1', 1, 40);
    const points = new WeakRef(surface.points);
    const polys = new WeakRef(surface.polys);

    await clipAndCacheSurfacesForViewport([surface], viewport);
    surface = undefined;
    mockWorker.executeTask.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 0));
    collectGarbage();

    expect(points.deref()).toBeUndefined();
    expect(polys.deref()).toBeUndefined();
  });

  it('keeps no contour of a conversion once the caller drops its result', async () => {
    const viewport = viewportOf('droppedResult') as never;
    let result = await clipAndCacheSurfacesForViewport(
      [surfaceOf('droppedResult-1', 1, 50)],
      viewport
    );
    const contour = new WeakRef([...result.get(1).values()][0]);

    result = undefined;
    mockWorker.executeTask.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 0));
    collectGarbage();

    expect(contour.deref()).toBeUndefined();
  });
});
