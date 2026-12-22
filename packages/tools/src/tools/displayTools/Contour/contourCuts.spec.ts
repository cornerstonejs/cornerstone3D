import {
  getViewportContourCutsState,
  removeContourCuts,
  updateContourCuts,
  updateContourCutsOfModifiedSegmentation,
} from './contourCuts';
import { getAddOns, getPolySeg } from '../../../config';
import {
  drawsAsOutline,
  projectedContours,
} from '../../../display/projectedContours';
import { removeAnnotation } from '../../../stateManagement/annotation/annotationState';
import { utilities } from '@cornerstonejs/core';

const AXIAL = [0, 0, -1];
const SAGITTAL = [1, 0, 0];
const CORONAL = [0, -1, 0];

const mockAnnotations = new Map();
const mockSegmentations = new Map();
const mockViewports = new Map();
const mockGeometries = new Map();
const mockTriggerEvent = jest.fn();

jest.mock('@cornerstonejs/core', () => ({
  cache: {
    getGeometry: (geometryId) => mockGeometries.get(geometryId),
    removeGeometryLoadObject: (geometryId) => mockGeometries.delete(geometryId),
  },
  CONSTANTS: { EPSILON: 1e-3 },
  eventTarget: {},
  triggerEvent: (...args) => mockTriggerEvent(...args),
  Enums: {
    ViewportType: { VOLUME_3D: 'volume3d' },
    Events: { IMAGE_RENDERED: 'IMAGE_RENDERED' },
  },
  getEnabledElementByViewportId: (viewportId) =>
    mockViewports.has(viewportId)
      ? { viewport: mockViewports.get(viewportId) }
      : undefined,
  utilities: {
    logger: {
      toolsLog: {
        getLogger: (() => {
          const logger = { warn: jest.fn(), debug: jest.fn() };

          return () => logger;
        })(),
      },
    },
    uuidv4: () => 'temporary-cut',
    getImageDimensionGroup: () => undefined,
  },
}));

jest.mock('../../../config', () => {
  const polySeg = {
    computeContourCuts: jest.fn(),
    convertContourToSurface: jest.fn(),
    clipAndCacheSurfacesForViewport: jest.fn(async () => new Map()),
    extractContourData: jest.fn(
      () =>
        new Map([
          [1, [{ points: [], lines: [], numberOfCells: 1, sliceIndex: 0 }]],
        ])
    ),
    createContourAnnotations: jest.fn(),
  };

  return {
    getAddOns: jest.fn(() => ({ polySeg })),
    getPolySeg: () => polySeg,
  };
});

jest.mock('../../../stateManagement/annotation/annotationState', () => ({
  getAnnotation: (annotationUID) => mockAnnotations.get(annotationUID),
  removeAnnotation: jest.fn(),
}));

jest.mock('../../../utilities/triggerAnnotationRender', () => ({
  triggerAnnotationRender: jest.fn(),
}));

jest.mock('../../../stateManagement/segmentation/getSegmentation', () => ({
  getSegmentation: (segmentationId) => mockSegmentations.get(segmentationId),
}));

/**
 * Adds a contour segmentation whose segments have contour annotations with
 * the view plane normals given, and the surfaces that the mocked PolySeg
 * add-on gives for them.
 */
function addSegmentation(segmentationId, normalsBySegment) {
  const annotationUIDsMap = new Map();

  Object.entries(normalsBySegment).forEach(([segmentIndex, normals]) => {
    const annotationUIDs = new Set<string>();

    (normals as number[][]).forEach((viewPlaneNormal, index) => {
      const annotationUID = `${segmentationId}-${segmentIndex}-${index}`;

      mockAnnotations.set(annotationUID, { metadata: { viewPlaneNormal } });
      annotationUIDs.add(annotationUID);
    });
    annotationUIDsMap.set(Number(segmentIndex), annotationUIDs);
    mockGeometries.set(`${segmentationId}-surface-${segmentIndex}`, {
      data: { points: [0, 0, 0], polys: [1, 0] },
    });
  });

  mockSegmentations.set(segmentationId, {
    segmentationId,
    representationData: {
      Contour: { geometryIds: ['geometry'], annotationUIDsMap },
    },
  });
}

/** A planar viewport that cuts its slices from a volume, in this plane. */
function addViewport(id, viewPlaneNormal, volumeId = 'volume') {
  const viewport = {
    id,
    type: 'planar',
    getCurrentMode: () => 'volume',
    element: { addEventListener: jest.fn(), removeEventListener: jest.fn() },
    getVolumeId: () => volumeId,
    getViewReference: () => ({ viewPlaneNormal }),
    getSliceIndex: () => 0,
    render: jest.fn(),
  };

  mockViewports.set(id, viewport);

  return viewport;
}

/** Resolves after the next animation frame. */
function nextFrame() {
  return new Promise((resolve) => window.requestAnimationFrame(resolve));
}

const mockLogger = utilities.logger.toolsLog.getLogger() as unknown as {
  warn: jest.Mock;
};

describe('contourCuts', () => {
  const polySeg = getPolySeg();

  beforeEach(() => {
    jest.clearAllMocks();
    (polySeg.clipAndCacheSurfacesForViewport as jest.Mock).mockImplementation(
      async () => new Map()
    );
    (polySeg.extractContourData as jest.Mock).mockImplementation(
      () =>
        new Map([
          [1, [{ points: [], lines: [], numberOfCells: 1, sliceIndex: 0 }]],
        ])
    );
    (polySeg.convertContourToSurface as jest.Mock).mockImplementation(
      async ({ annotationUIDsMap }, segmentIndex) => {
        const [uid] = annotationUIDsMap.get(segmentIndex);
        const id = uid.split('-')[0];
        return mockGeometries.get(`${id}-surface-${segmentIndex}`)?.data;
      }
    );
    (polySeg.createContourAnnotations as jest.Mock).mockImplementation(
      (contours, { viewport }) =>
        [...contours.keys()].map((segmentIndex) => ({
          annotationUID: `cut-${viewport.id}-${segmentIndex}`,
          metadata: { toolName: 'contour' },
        }))
    );
  });

  it.each(['Labelmap', 'Surface'])(
    'projects a %s without adding any permanent annotations',
    async (source) => {
      const segmentationId = 'derived-' + source;
      const data = { [source]: {} };
      mockSegmentations.set(segmentationId, {
        segmentationId,
        sourceRepresentation: source,
        representationData: data,
        segments: { 1: {} },
      });
      const pane = addViewport('view-' + source, AXIAL);
      let slice = 0;
      pane.getSliceIndex = () => slice;
      const compute = polySeg.computeContourCuts as jest.Mock;
      compute.mockResolvedValue(
        new Map([[1, [{ sliceIndex: 0 }, { sliceIndex: 2 }]]])
      );
      await updateContourCuts(pane as never, segmentationId);
      expect(projectedContours(pane as never, 'contour')).toHaveLength(1);
      slice = 1;
      await updateContourCuts(pane as never, segmentationId);
      expect(projectedContours(pane as never, 'contour')).toHaveLength(0);
      slice = 2;
      await updateContourCuts(pane as never, segmentationId);
      expect(projectedContours(pane as never, 'contour')).toHaveLength(1);
      expect(Object.keys(data)).toEqual([source]);
      expect(compute).toHaveBeenCalledTimes(1);
      removeContourCuts(pane as never, segmentationId);
      expect(projectedContours(pane as never, 'contour')).toHaveLength(0);
      expect(removeAnnotation).not.toHaveBeenCalled();
    }
  );

  it('draws a slice whose regions cannot be built as the lines of its cut, keeps the regions of the other segments, throws nothing at a scroll, and reports it once for the plane', async () => {
    const segmentationId = 'failingRegions';
    const square = (size, z) => [
      0,
      0,
      z,
      size,
      0,
      z,
      size,
      size,
      z,
      0,
      size,
      z,
    ];
    const inner = (z) => [2, 2, z, 4, 2, z, 4, 4, z, 2, 4, z];
    // One closed loop: four points and the first again.
    const loop = (points, sliceIndex) => ({
      points,
      lines: [5, 0, 1, 2, 3, 0],
      numberOfCells: 1,
      sliceIndex,
    });

    mockSegmentations.set(segmentationId, {
      segmentationId,
      sourceRepresentation: 'Surface',
      representationData: { Surface: {} },
      segments: { 1: {}, 2: {} },
    });
    (polySeg.computeContourCuts as jest.Mock).mockResolvedValue(
      new Map([
        [1, [loop(square(1, 0), 0), loop(square(1, 1), 1)]],
        [
          2,
          [
            loop(square(10, 0), 0),
            loop(inner(0), 0),
            loop(square(10, 1), 1),
            loop(inner(1), 1),
          ],
        ],
      ])
    );
    // As the add-on does: a closed loop goes into the regions of its segment
    // and an open line stays open. Building the regions of segment 2 throws,
    // as it did on slices of a large surface.
    (polySeg.createContourAnnotations as jest.Mock).mockImplementation(
      (contours) => {
        const records = [];

        contours.forEach((cuts, segmentIndex) => {
          const rings = [];

          for (const { points, lines } of cuts) {
            for (let offset = 0; offset < lines.length; ) {
              const count = lines[offset];
              const polyline = lines
                .slice(offset + 1, offset + 1 + count)
                .map((id) => points.slice(id * 3, id * 3 + 3));
              const closed =
                polyline[0].join() === polyline[polyline.length - 1].join();

              offset += count + 1;
              if (closed) polyline.pop();
              (closed ? rings : records).push({
                annotationUID: `${segmentIndex}-${records.length}`,
                data: {
                  contour: { closed, polyline },
                  segmentation: { segmentationId, segmentIndex },
                },
                metadata: { toolName: 'contour' },
              });
            }
          }
          if (segmentIndex === 2 && rings.length > 1) {
            throw new Error(
              'Expected simple, non-overlapping holes inside a closed contour on the same plane'
            );
          }
          records.push(...rings);
        });

        return records;
      }
    );

    const pane = addViewport('failingRegionsAxial', AXIAL);
    let slice = 0;

    pane.getSliceIndex = () => slice;
    await updateContourCuts(pane as never, segmentationId);

    const bySegment = (segmentIndex) =>
      projectedContours(pane as never, 'contour').filter(
        (cut) => cut.data.segmentation.segmentIndex === segmentIndex
      );

    expect(bySegment(1)).toHaveLength(1);
    expect(drawsAsOutline(bySegment(1)[0])).toBe(false);
    expect(bySegment(2)).toHaveLength(2);
    bySegment(2).forEach((cut) => {
      expect(cut.data.contour.closed).toBe(true);
      expect(cut.data.contour.polyline).toHaveLength(4);
      expect(cut.isLocked).toBe(true);
      expect(drawsAsOutline(cut)).toBe(true);
    });
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn.mock.calls[0][0]).toContain(
      'failingRegions, segment 2, on slice 0 does not form regions'
    );
    expect(mockLogger.warn.mock.calls[0][0]).not.toContain(
      'not drawn on planes other than their own'
    );

    const [, onViewChanged] = pane.element.addEventListener.mock.calls.find(
      ([eventName]) => eventName === 'IMAGE_RENDERED'
    );

    slice = 1;
    expect(() => onViewChanged()).not.toThrow();
    expect(bySegment(1)).toHaveLength(1);
    expect(bySegment(2)).toHaveLength(2);
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    removeContourCuts(pane as never, segmentationId);
  });

  it('reads one membership snapshot per plane and rejects superseded worker requests', async () => {
    const id = 'snapshots';
    addSegmentation(
      id,
      Object.fromEntries(
        Array.from({ length: 31 }, (_, i) => [i + 1, [AXIAL, AXIAL]])
      )
    );
    const contour = mockSegmentations.get(id).representationData.Contour;
    const snapshot = contour.annotationUIDsMap;
    const read = jest.fn(() => snapshot);
    Object.defineProperty(contour, 'annotationUIDsMap', { get: read });
    const pane = addViewport('snapshots', CORONAL);
    await updateContourCuts(pane as never, id);
    expect(read).toHaveBeenCalledTimes(1);
    const convert = polySeg.convertContourToSurface as jest.Mock;
    expect(convert).toHaveBeenCalledTimes(31);
    const [, , { isCurrent }] = convert.mock.calls[0];
    expect(isCurrent()).toBe(true);
    await updateContourCuts(pane as never, id);
    expect(read).toHaveBeenCalledTimes(2);
    expect(convert).toHaveBeenCalledTimes(31);
    updateContourCutsOfModifiedSegmentation(id);
    expect(isCurrent()).toBe(false);
    await updateContourCuts(pane as never, id);
    expect(read).toHaveBeenCalledTimes(3);
    expect(convert).toHaveBeenCalledTimes(62);
    const latest = convert.mock.calls[61][2];
    expect(latest.isCurrent()).toBe(true);
    removeContourCuts(pane as never, id);
  });

  it('cuts only the segments whose contours do not lie in the plane of the viewport', async () => {
    addSegmentation('planes', { 1: [AXIAL, AXIAL], 2: [SAGITTAL] });

    await updateContourCuts(
      addViewport('planesSagittal', SAGITTAL) as never,
      'planes'
    );

    expect(polySeg.convertContourToSurface).toHaveBeenCalledTimes(1);
    expect(
      (polySeg.convertContourToSurface as jest.Mock).mock.calls[0][1]
    ).toBe(1);
    expect(
      (polySeg.clipAndCacheSurfacesForViewport as jest.Mock).mock.calls[0][0]
    ).toEqual([
      {
        id: 'temporary-cut',
        points: [0, 0, 0],
        polys: [1, 0],
        segmentIndex: 1,
      },
    ]);
  });

  it('shares one cut between the viewports of one plane, and converts each segment once for all planes', async () => {
    addSegmentation('shared', { 1: [AXIAL] });

    await updateContourCuts(
      addViewport('sharedSagittal1', SAGITTAL) as never,
      'shared'
    );
    await updateContourCuts(
      addViewport('sharedSagittal2', SAGITTAL) as never,
      'shared'
    );
    await updateContourCuts(
      addViewport('sharedCoronal', CORONAL) as never,
      'shared'
    );

    expect(polySeg.convertContourToSurface).toHaveBeenCalledTimes(1);
    expect(polySeg.clipAndCacheSurfacesForViewport).toHaveBeenCalledTimes(2);
  });

  it('takes the cut away when the last viewport of its plane leaves it', async () => {
    addSegmentation('leave', { 1: [AXIAL] });
    await updateContourCuts(
      addViewport('leaveSagittal1', SAGITTAL) as never,
      'leave'
    );
    await updateContourCuts(
      addViewport('leaveSagittal2', SAGITTAL) as never,
      'leave'
    );

    const cuts = (id) => projectedContours(mockViewports.get(id), 'contour');
    expect(cuts('leaveSagittal1')).toHaveLength(1);
    removeContourCuts('leaveSagittal1', 'leave');
    expect(cuts('leaveSagittal1')).toHaveLength(0);
    expect(cuts('leaveSagittal2')).toHaveLength(1);
    expect(removeAnnotation).not.toHaveBeenCalled();

    removeContourCuts('leaveSagittal2', 'leave');
    expect(cuts('leaveSagittal2')).toHaveLength(0);
    expect(removeAnnotation).not.toHaveBeenCalled();
  });

  it('converts again after a change of the contours, and leaves the cut of the old contours', async () => {
    addSegmentation('modified', { 1: [AXIAL] });
    const viewport = addViewport('modifiedSagittal', SAGITTAL);

    await updateContourCuts(viewport as never, 'modified');
    updateContourCutsOfModifiedSegmentation('modified');
    mockGeometries.set('modified-surface-1', {
      data: { points: [1, 1, 1], polys: [1, 0] },
    });
    await updateContourCuts(viewport as never, 'modified');

    expect(polySeg.convertContourToSurface).toHaveBeenCalledTimes(2);
    expect(projectedContours(viewport as never, 'contour')).toHaveLength(1);
    expect(removeAnnotation).not.toHaveBeenCalled();
  });

  it('keeps the surfaces when the segmentation state gives a new object for the segmentation, as it does at every change', async () => {
    addSegmentation('cloned', { 1: [AXIAL] });

    await updateContourCuts(
      addViewport('clonedSagittal', SAGITTAL) as never,
      'cloned'
    );
    mockSegmentations.set(
      'cloned',
      structuredClone(mockSegmentations.get('cloned'))
    );
    await updateContourCuts(
      addViewport('clonedCoronal', CORONAL) as never,
      'cloned'
    );

    expect(polySeg.convertContourToSurface).toHaveBeenCalledTimes(1);
    expect(polySeg.clipAndCacheSurfacesForViewport).toHaveBeenCalledTimes(2);
  });

  it('ignores a late conversion after the underlying contour changed', async () => {
    addSegmentation('racing', { 1: [AXIAL] });
    const finishes = [];
    (polySeg.convertContourToSurface as jest.Mock).mockImplementation(
      () =>
        new Promise((resolve) =>
          finishes.push((points) => resolve({ points, polys: [1, 0] }))
        )
    );
    const sagittal = addViewport('racingSagittal', SAGITTAL);
    const oldCut = updateContourCuts(sagittal as never, 'racing');
    updateContourCutsOfModifiedSegmentation('racing');
    const newCut = updateContourCuts(sagittal as never, 'racing');
    finishes[1]([2, 2, 2]);
    await newCut;
    finishes[0]([0, 0, 0]);
    await oldCut;
    const clipped = (polySeg.clipAndCacheSurfacesForViewport as jest.Mock).mock
      .calls;
    expect(clipped).toHaveLength(1);
    expect(clipped[0][0][0].points).toEqual([2, 2, 2]);
  });

  it('filters per contour before cutting two phases in equal viewport IDs', async () => {
    addSegmentation('phases', { 1: [AXIAL, CORONAL] });
    [10, 20].forEach((group, i) => {
      const item = mockAnnotations.get('phases-1-' + i);
      item.metadata.dimensionGroupNumber = group;
      item.data = {
        segmentation: { segmentationId: 'phases', segmentIndex: 1 },
      };
    });
    const pane = (group) => ({
      ...addViewport('same', SAGITTAL),
      renderingEngineId: 'engine-' + group,
      getViewReference: () => ({
        viewPlaneNormal: SAGITTAL,
        dimensionGroupNumber: group,
      }),
    });
    const a = pane(10);
    const b = pane(20);
    await Promise.all([
      updateContourCuts(a as never, 'phases'),
      updateContourCuts(b as never, 'phases'),
    ]);
    const conversions = (polySeg.convertContourToSurface as jest.Mock).mock
      .calls;
    expect(
      conversions.map(([data]) => [...data.annotationUIDsMap.get(1)])
    ).toEqual([['phases-1-0'], ['phases-1-1']]);
    expect(projectedContours(a as never, 'contour')[0].isLocked).toBe(true);
    removeContourCuts(a as never, 'phases');
    expect(projectedContours(a as never, 'contour')).toHaveLength(0);
    expect(projectedContours(b as never, 'contour')).toHaveLength(1);
    removeContourCuts(b as never, 'phases');
    expect(removeAnnotation).not.toHaveBeenCalled();
  });

  it('cuts each surface as soon as it is made, only the new ones, and adds the contours of its segment to the slice on display without taking the others away', async () => {
    addSegmentation('each', { 1: [AXIAL], 2: [AXIAL] });
    const answers = new Map();

    (polySeg.convertContourToSurface as jest.Mock).mockImplementation(
      (_data, segmentIndex) =>
        new Promise((resolve) =>
          answers.set(segmentIndex, () =>
            resolve({ points: [0, 0, 0], polys: [1, 0] })
          )
        )
    );
    (polySeg.clipAndCacheSurfacesForViewport as jest.Mock).mockImplementation(
      async (surfaces) =>
        new Map(surfaces.map(({ segmentIndex }) => [segmentIndex, true]))
    );
    (polySeg.extractContourData as jest.Mock).mockImplementation(
      (clipped) =>
        new Map(
          [...clipped.keys()].map((segmentIndex) => [
            segmentIndex,
            [{ points: [], lines: [], numberOfCells: 1, sliceIndex: 0 }],
          ])
        )
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    const cut = updateContourCuts(
      addViewport('eachSagittal', SAGITTAL) as never,
      'each'
    );
    await settle();
    answers.get(2)();
    await settle();

    const clip = polySeg.clipAndCacheSurfacesForViewport as jest.Mock;
    const add = polySeg.createContourAnnotations as jest.Mock;

    expect(
      clip.mock.calls.map(([surfaces]) =>
        surfaces.map((surface) => surface.segmentIndex)
      )
    ).toEqual([[2]]);
    expect(add.mock.calls.map(([contours]) => [...contours.keys()])).toEqual([
      [2],
    ]);

    answers.get(1)();
    await cut;

    expect(
      clip.mock.calls.map(([surfaces]) =>
        surfaces.map((surface) => surface.segmentIndex)
      )
    ).toEqual([[2], [1]]);
    expect(add.mock.calls.map(([contours]) => [...contours.keys()])).toEqual([
      [2],
      [1],
    ]);
    expect(removeAnnotation).not.toHaveBeenCalled();
  });

  it('converts first the segments whose contours reach the slice on display, and in each group the ones with fewer points first', async () => {
    const polylines = {
      1: [
        [5, 0, 0],
        [10, 0, 0],
        [7, 3, 0],
      ],
      2: Array.from({ length: 30 }, (_, i) => [
        Math.cos(i) - 0.5,
        Math.sin(i),
        0,
      ]),
      3: [
        [-2, 0, 0],
        [2, 0, 0],
        [0, 2, 0],
        [0, -2, 0],
        [1, 1, 0],
        [-1, 1, 0],
      ],
    };
    const annotationUIDsMap = new Map();

    Object.entries(polylines).forEach(([segmentIndex, polyline]) => {
      mockAnnotations.set(`order-${segmentIndex}`, {
        metadata: { viewPlaneNormal: AXIAL },
        data: { contour: { polyline } },
      });
      annotationUIDsMap.set(
        Number(segmentIndex),
        new Set([`order-${segmentIndex}`])
      );
    });
    mockSegmentations.set('order', {
      segmentationId: 'order',
      representationData: {
        Contour: { geometryIds: ['geometry'], annotationUIDsMap },
      },
    });
    const viewport = {
      ...addViewport('orderSagittal', SAGITTAL),
      getViewReference: () => ({
        viewPlaneNormal: SAGITTAL,
        cameraFocalPoint: [0, 0, 0],
      }),
    };
    mockViewports.set(viewport.id, viewport);

    await updateContourCuts(viewport as never, 'order');

    expect(
      (polySeg.convertContourToSurface as jest.Mock).mock.calls.map(
        ([, segmentIndex]) => segmentIndex
      )
    ).toEqual([3, 2, 1]);
  });

  describe('after a turn that no new slice announces', () => {
    const cuts = () =>
      (polySeg.clipAndCacheSurfacesForViewport as jest.Mock).mock.calls.length;
    let viewport;
    let render;
    beforeEach(async () => {
      addSegmentation('turn', { 1: [AXIAL] });
      viewport = addViewport('turning', SAGITTAL);
      await updateContourCuts(viewport as never, 'turn');
      [, render] = viewport.element.addEventListener.mock.calls.find(
        ([eventName]) => eventName === 'IMAGE_RENDERED'
      );
      expect(cuts()).toBe(1);
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
      removeContourCuts(viewport as never, 'turn');
    });
    const turn = (viewPlaneNormal) => {
      viewport.getViewReference = () => ({ viewPlaneNormal });
      render();
    };
    /** One frame of a loading volume arrives every 30 ms. */
    const load = async (ms) => {
      for (let t = 0; t < ms; t += 30) {
        await jest.advanceTimersByTimeAsync(30);
        render();
      }
    };

    it('cuts soon, however often the viewport renders meanwhile', async () => {
      turn(CORONAL);
      await load(120);
      expect(cuts()).toBe(1);
      await load(60);
      expect(cuts()).toBe(2);
      expect(getViewportContourCutsState(viewport.id, 'turn')).toBe('complete');
      await load(3000);
      expect(cuts()).toBe(2);
    });

    it('waits for the last plane of a rotation', async () => {
      for (let angle = 1; angle <= 20; angle++) {
        turn([Math.cos(angle / 20), Math.sin(angle / 20), 0]);
        await jest.advanceTimersByTimeAsync(100);
      }
      expect(cuts()).toBe(1);
      await load(180);
      expect(cuts()).toBe(2);
      // Another turn starts a wait of its own.
      turn(CORONAL);
      await load(180);
      expect(cuts()).toBe(3);
    });

    it('keeps the cut when the viewport turns back in time', async () => {
      turn(CORONAL);
      await jest.advanceTimersByTimeAsync(100);
      turn(SAGITTAL);
      await load(300);
      expect(cuts()).toBe(1);
      expect(projectedContours(viewport as never, 'contour')).toHaveLength(1);
    });
  });

  it('reports a segment with contours on planes that are not parallel once, and does not convert it', async () => {
    addSegmentation('mixed', { 1: [AXIAL, CORONAL] });

    await updateContourCuts(
      addViewport('mixedSagittal', SAGITTAL) as never,
      'mixed'
    );
    await updateContourCuts(
      addViewport('mixedCoronal', CORONAL) as never,
      'mixed'
    );

    expect(polySeg.convertContourToSurface).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn.mock.calls[0][0]).toContain('mixed, segment 1');
    expect(mockLogger.warn.mock.calls[0][0]).toContain('not parallel');
  });

  it('reports a conversion that gives no surface once, by the segmentation and the segment', async () => {
    addSegmentation('empty', { 3: [AXIAL] });
    (polySeg.convertContourToSurface as jest.Mock).mockResolvedValue(undefined);

    await updateContourCuts(
      addViewport('emptySagittal', SAGITTAL) as never,
      'empty'
    );
    await updateContourCuts(
      addViewport('emptyCoronal', CORONAL) as never,
      'empty'
    );

    expect(polySeg.convertContourToSurface).toHaveBeenCalledTimes(1);
    expect(polySeg.clipAndCacheSurfacesForViewport).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn.mock.calls[0][0]).toContain('empty, segment 3');
    expect(mockLogger.warn.mock.calls[0][0]).toContain('gave no surface');
  });

  it('reports once that the PolySeg add-on is missing, and cuts nothing', async () => {
    addSegmentation('noPolySeg', { 1: [AXIAL] });
    (getAddOns as jest.Mock).mockReturnValue({});

    await updateContourCuts(
      addViewport('noPolySegSagittal', SAGITTAL) as never,
      'noPolySeg'
    );
    await updateContourCuts(
      addViewport('noPolySegCoronal', CORONAL) as never,
      'noPolySeg'
    );

    expect(polySeg.convertContourToSurface).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn.mock.calls[0][0]).toContain(
      'init({ addons: { polySeg } })'
    );
  });

  it('cuts nothing on a 3D viewport and does not listen to it', async () => {
    addSegmentation('threeD', { 1: [AXIAL] });
    const viewport = { ...addViewport('threeD', SAGITTAL), type: 'volume3d' };

    await updateContourCuts(viewport as never, 'threeD');

    expect(polySeg.convertContourToSurface).not.toHaveBeenCalled();
    expect(viewport.element.addEventListener).not.toHaveBeenCalled();
  });

  describe('the state and the end of the cuts', () => {
    beforeEach(() => {
      (getAddOns as jest.Mock).mockReturnValue({ polySeg });
    });

    /** The details of the events fired for a viewport. */
    const eventsOf = (viewportId) =>
      mockTriggerEvent.mock.calls
        .map((call) => call[2])
        .filter((detail) => detail.viewportId === viewportId);

    it('gives the state pending until the cut of the plane is finished, and fires the event once at the next frame', async () => {
      addSegmentation('state', { 1: [AXIAL], 2: [AXIAL] });
      const viewport = addViewport('stateSagittal', SAGITTAL);

      expect(getViewportContourCutsState(viewport.id, 'state')).toBe('pending');

      const done = updateContourCuts(viewport as never, 'state');

      expect(getViewportContourCutsState(viewport.id, 'state')).toBe('pending');
      await done;
      expect(getViewportContourCutsState(viewport.id, 'state')).toBe(
        'complete'
      );
      expect(eventsOf(viewport.id)).toEqual([]);

      await nextFrame();
      await nextFrame();
      await updateContourCuts(viewport as never, 'state');
      await nextFrame();

      expect(eventsOf(viewport.id)).toEqual([
        {
          viewportId: 'stateSagittal',
          segmentationId: 'state',
          segmentIndices: [1, 2],
          failedSegmentIndices: [],
        },
      ]);
    });

    it('gives the state pending again after a change of the contours or of the plane, and fires again once the new cut is finished', async () => {
      addSegmentation('again', { 1: [AXIAL] });
      const viewport = addViewport('againSagittal', SAGITTAL);

      await updateContourCuts(viewport as never, 'again');
      await nextFrame();
      updateContourCutsOfModifiedSegmentation('again');

      expect(getViewportContourCutsState(viewport.id, 'again')).toBe('pending');

      await updateContourCuts(viewport as never, 'again');
      await nextFrame();

      viewport.getViewReference = () => ({ viewPlaneNormal: CORONAL });

      expect(getViewportContourCutsState(viewport.id, 'again')).toBe('pending');

      await updateContourCuts(viewport as never, 'again');
      await nextFrame();

      expect(getViewportContourCutsState(viewport.id, 'again')).toBe(
        'complete'
      );
      expect(eventsOf(viewport.id).length).toBe(3);
    });

    it('fires no event for a cut that is no longer the one of the viewport when its frame comes', async () => {
      addSegmentation('stale', { 1: [AXIAL] });
      const viewport = addViewport('staleSagittal', SAGITTAL);

      await updateContourCuts(viewport as never, 'stale');
      updateContourCutsOfModifiedSegmentation('stale');
      await nextFrame();

      expect(eventsOf(viewport.id)).toEqual([]);
      expect(getViewportContourCutsState(viewport.id, 'stale')).toBe('pending');
    });

    it('counts a segment whose conversion gives no surface as failed', async () => {
      addSegmentation('failed', { 1: [AXIAL], 2: [AXIAL] });
      mockGeometries.delete('failed-surface-2');

      await updateContourCuts(
        addViewport('failedSagittal', SAGITTAL) as never,
        'failed'
      );
      await nextFrame();

      expect(eventsOf('failedSagittal')).toEqual([
        {
          viewportId: 'failedSagittal',
          segmentationId: 'failed',
          segmentIndices: [1],
          failedSegmentIndices: [2],
        },
      ]);
    });
  });
});
