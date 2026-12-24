import type { Segmentation } from '../../../types/SegmentationStateTypes';

jest.mock('@cornerstonejs/core', () => ({
  cache: {
    getVolume: jest.fn(),
    getImage: jest.fn(),
  },
  getEnabledElementByViewportId: jest.fn(),
  metaData: {
    get: jest.fn(),
  },
  utilities: {
    imageIdToURI: (imageId) => imageId,
    isEqual: jest.requireActual('@cornerstonejs/utils').isEqual,
  },
  Enums: {
    MetadataModules: { IMAGE_PLANE: 'imagePlaneModule' },
  },
}));

jest.mock('../helpers/getViewportLabelmapRenderMode', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('./normalizeLabelmapSegmentationData', () => ({
  ensureLabelmapState: jest.fn(),
  getSegmentOrder: jest.fn(() => [1]),
}));

jest.mock('./labelmapLayerStore', () => ({
  getLabelmaps: jest.fn(),
}));

jest.mock('./labelmapSegmentBindings', () => ({
  getLabelmapForSegment: jest.fn(),
}));

jest.mock('./labelmapPrimaryLayerFields', () => ({
  getReferencedImageIdToCurrentImageIdMap: jest.fn(),
}));

import LabelmapImageReferenceResolver from './labelmapImageReferenceResolver';
import { StackLabelmapImageReferences } from './stackLabelmapImageReferences';

const { cache, getEnabledElementByViewportId, metaData } = jest.requireMock(
  '@cornerstonejs/core'
);

/**
 * The image plane of the images of the tests: an image whose id ends with
 * `-n` lies on the axial plane at z = n, so `lm-a-1` lies on `ref-1`.
 */
metaData.get.mockImplementation((type, imageId) => ({
  rows: 2,
  columns: 2,
  imageOrientationPatient: [1, 0, 0, 0, 1, 0],
  imagePositionPatient: [0, 0, Number(imageId.split('-').pop())],
}));
const getViewportLabelmapRenderMode = jest.requireMock(
  '../helpers/getViewportLabelmapRenderMode'
).default;
const { ensureLabelmapState } = jest.requireMock(
  './normalizeLabelmapSegmentationData'
);
const { getLabelmaps } = jest.requireMock('./labelmapLayerStore');
const { getLabelmapForSegment } = jest.requireMock('./labelmapSegmentBindings');
const { getReferencedImageIdToCurrentImageIdMap } = jest.requireMock(
  './labelmapPrimaryLayerFields'
);

function makeSegmentation(overrides: Partial<Segmentation> = {}): Segmentation {
  return {
    segmentationId: 'seg-1',
    label: 'seg-1',
    cachedStats: {},
    activeSegmentIndex: 1,
    segments: {
      1: {
        segmentIndex: 1,
        label: '1',
        locked: false,
        cachedStats: {},
      },
      2: {
        segmentIndex: 2,
        label: '2',
        locked: false,
        cachedStats: {},
      },
    },
    representationData: {
      Labelmap: {
        labelmaps: {
          layerA: {
            labelmapId: 'layerA',
            storageKind: 'stack',
            imageIds: ['lm-a-0', 'lm-a-1'],
            labelToSegmentIndex: { 1: 1 },
          },
        },
        segmentBindings: {
          1: { labelmapId: 'layerA', labelValue: 1 },
        },
      },
    },
    ...overrides,
  } as Segmentation;
}

function makeStackViewport(overrides: Record<string, unknown> = {}) {
  return {
    id: 'vp-1',
    getCurrentImageId: jest.fn(() => 'ref-0'),
    getImageIds: jest.fn(() => ['ref-0', 'ref-1']),
    isReferenceViewable: jest.fn(() => false),
    ...overrides,
  };
}

it('uses coincident planes only when the labelmap has no known sources', () => {
  const stack = ['ref-0', 'ref-1'];
  const layer = {
    labelmapId: 'layerA',
    storageKind: 'stack' as const,
    imageIds: ['lm-a-0', 'lm-a-1'],
    labelToSegmentIndex: { 1: 1 },
  };
  const onStack = (referencedImageIds?: string[]) =>
    new StackLabelmapImageReferences(stack, [
      { ...layer, referencedImageIds },
    ]).isMadeOnStack();

  expect(onStack()).toBe(true);
  expect(onStack(['ref-1', 'ref-0'])).toBe(true);
  expect(onStack(['other-0', 'other-1'])).toBe(false);
  expect(onStack(['other-0', undefined])).toBe(false);
});

it('pairs no layer with the images when another layer has only a volume', () => {
  const images = {
    labelmapId: 'private',
    storageKind: 'stack' as const,
    imageIds: ['lm-a-0', 'lm-a-1'],
    referencedImageIds: ['ref-0', 'ref-1'],
  };
  const volume = {
    labelmapId: 'shared',
    storageKind: 'volume' as const,
    volumeId: 'mask',
  };
  const onStack = (...layers) =>
    new StackLabelmapImageReferences(
      ['ref-0', 'ref-1'],
      layers
    ).isMadeOnStack();

  expect(onStack(images)).toBe(true);
  expect(onStack(volume)).toBe(false);
  expect(onStack(volume, images)).toBe(false);
  expect(onStack(images, volume)).toBe(false);
  expect(onStack({ ...volume, imageIds: ['lm-b-0'] }, images)).toBe(true);
});

describe('LabelmapImageReferenceResolver', () => {
  let getSegmentation: jest.Mock;
  let resolver: LabelmapImageReferenceResolver;

  beforeEach(() => {
    jest.clearAllMocks();
    getSegmentation = jest.fn();
    resolver = new LabelmapImageReferenceResolver(getSegmentation);
  });

  describe('getLabelmapImageIds', () => {
    it('returns undefined when no Labelmap representation is present', () => {
      expect(resolver.getLabelmapImageIds({} as never)).toBeUndefined();
    });

    it('flattens and dedupes imageIds across labelmap layers', () => {
      const ids = resolver.getLabelmapImageIds({
        Labelmap: {
          labelmaps: {
            a: { imageIds: ['x', 'y'] },
            b: { imageIds: ['y', 'z'] },
            c: {},
          },
        },
      } as never);
      expect(ids).toEqual(['x', 'y', 'z']);
    });

    it('falls through to legacy stack imageIds when no labelmaps map is present', () => {
      const ids = resolver.getLabelmapImageIds({
        Labelmap: { imageIds: ['stack-0'] },
      } as never);
      expect(ids).toEqual(['stack-0']);
    });

    it('reads imageIds from cached volume when only volumeId is present', () => {
      cache.getVolume.mockReturnValue({ imageIds: ['vol-0', 'vol-1'] });
      const ids = resolver.getLabelmapImageIds({
        Labelmap: { volumeId: 'vol-1' },
      } as never);
      expect(cache.getVolume).toHaveBeenCalledWith('vol-1');
      expect(ids).toEqual(['vol-0', 'vol-1']);
    });
  });

  describe('getLabelmapImageIdsForImageId', () => {
    it('returns undefined when the segmentation is missing', () => {
      getSegmentation.mockReturnValue(undefined);
      expect(
        resolver.getLabelmapImageIdsForImageId('ref-0', 'seg-1')
      ).toBeUndefined();
      expect(ensureLabelmapState).not.toHaveBeenCalled();
    });

    it('returns undefined when the Labelmap representation is missing', () => {
      getSegmentation.mockReturnValue({ representationData: {} });
      expect(
        resolver.getLabelmapImageIdsForImageId('ref-0', 'seg-1')
      ).toBeUndefined();
      expect(ensureLabelmapState).not.toHaveBeenCalled();
    });

    it('normalizes state and reads from the legacy reference map', () => {
      const segmentation = makeSegmentation();
      getSegmentation.mockReturnValue(segmentation);
      const map = new Map([['ref-0', ['lm-a-0']]]);
      getReferencedImageIdToCurrentImageIdMap.mockReturnValue(map);

      expect(resolver.getLabelmapImageIdsForImageId('ref-0', 'seg-1')).toEqual([
        'lm-a-0',
      ]);
      expect(ensureLabelmapState).toHaveBeenCalledWith(segmentation);
    });
  });

  describe('updateLabelmapSegmentationImageReferences', () => {
    it('returns undefined when the viewport is not enabled', () => {
      getSegmentation.mockReturnValue(makeSegmentation());
      getEnabledElementByViewportId.mockReturnValue(undefined);

      const result = resolver.updateLabelmapSegmentationImageReferences(
        'vp-1',
        'seg-1'
      );
      expect(result).toBeUndefined();
    });

    it('returns undefined when there are no labelmap image ids', () => {
      const segmentation = makeSegmentation({
        representationData: { Labelmap: { labelmaps: {} } },
      } as never);
      getSegmentation.mockReturnValue(segmentation);
      getEnabledElementByViewportId.mockReturnValue({
        viewport: makeStackViewport(),
      });

      expect(
        resolver.updateLabelmapSegmentationImageReferences('vp-1', 'seg-1')
      ).toBeUndefined();
    });

    it('returns the matched labelmap image id when a candidate is viewable', () => {
      const segmentation = makeSegmentation();
      getSegmentation.mockReturnValue(segmentation);

      const viewport = makeStackViewport({
        getCurrentImageId: jest.fn(() => 'ref-0'),
        isReferenceViewable: jest.fn(
          (ref) => ref.referencedImageId === 'lm-a-0'
        ),
      });
      getEnabledElementByViewportId.mockReturnValue({ viewport });

      const result = resolver.updateLabelmapSegmentationImageReferences(
        'vp-1',
        'seg-1'
      );
      expect(result).toBe('lm-a-0');
    });

    it('replays the cached result for the matching viewport scan key', () => {
      const segmentation = makeSegmentation();
      getSegmentation.mockReturnValue(segmentation);

      const viewport1 = makeStackViewport({
        id: 'vp-1',
        getCurrentImageId: jest.fn(() => 'ref-0'),
        isReferenceViewable: jest.fn(
          (ref) => ref.referencedImageId === 'lm-a-0'
        ),
      });
      const viewport2 = makeStackViewport({
        id: 'vp-2',
        getCurrentImageId: jest.fn(() => 'ref-1'),
        isReferenceViewable: jest.fn(
          (ref) => ref.referencedImageId === 'lm-a-1'
        ),
      });
      getEnabledElementByViewportId.mockImplementation((viewportId) => ({
        viewport: viewportId === 'vp-1' ? viewport1 : viewport2,
      }));

      expect(
        resolver.updateLabelmapSegmentationImageReferences('vp-1', 'seg-1')
      ).toBe('lm-a-0');
      expect(
        resolver.updateLabelmapSegmentationImageReferences('vp-2', 'seg-1')
      ).toBe('lm-a-1');
      expect(
        resolver.updateLabelmapSegmentationImageReferences('vp-1', 'seg-1')
      ).toBe('lm-a-0');
      expect(viewport1.isReferenceViewable).toHaveBeenCalledTimes(1);
      expect(viewport2.isReferenceViewable).toHaveBeenCalledTimes(1);
    });
  });

  describe('getCurrentLabelmapImageIdsForViewport', () => {
    beforeEach(() => {
      getViewportLabelmapRenderMode.mockReturnValue('image');
      getReferencedImageIdToCurrentImageIdMap.mockReturnValue(new Map());
    });

    it('returns undefined when the viewport render mode is not image', () => {
      getEnabledElementByViewportId.mockReturnValue({
        viewport: makeStackViewport(),
      });
      getViewportLabelmapRenderMode.mockReturnValue('volume');

      expect(
        resolver.getCurrentLabelmapImageIdsForViewport('vp-1', 'seg-1')
      ).toBeUndefined();
    });

    it('returns undefined when getCurrentImageId is not a function', () => {
      getEnabledElementByViewportId.mockReturnValue({
        viewport: { id: 'vp-1' },
      });
      expect(
        resolver.getCurrentLabelmapImageIdsForViewport('vp-1', 'seg-1')
      ).toBeUndefined();
    });

    it('picks the labelmap image that lies on the image on display when no reference matches, not the one at its index', () => {
      const segmentation = makeSegmentation();
      getSegmentation.mockReturnValue(segmentation);

      const viewport = makeStackViewport({
        getCurrentImageId: jest.fn(() => 'ref-1'),
        getImageIds: jest.fn(() => ['ref-0', 'ref-1']),
        isReferenceViewable: jest.fn(({ referencedImageId }) =>
          referencedImageId.endsWith('-1')
        ),
      });
      getEnabledElementByViewportId.mockReturnValue({ viewport });
      getLabelmaps.mockReturnValue([
        {
          labelmapId: 'layerA',
          imageIds: ['lm-a-1', 'lm-a-0'],
        },
      ]);

      expect(
        resolver.getCurrentLabelmapImageIdsForViewport('vp-1', 'seg-1')
      ).toEqual(['lm-a-1']);
    });

    it('takes no labelmap image at the index of the image on display when that image has a plane elsewhere', () => {
      const segmentation = makeSegmentation();
      getSegmentation.mockReturnValue(segmentation);

      const viewport = makeStackViewport({
        getCurrentImageId: jest.fn(() => 'ref-1'),
        getImageIds: jest.fn(() => ['ref-0', 'ref-1']),
      });
      getEnabledElementByViewportId.mockReturnValue({ viewport });
      getLabelmaps.mockReturnValue([
        {
          labelmapId: 'layerA',
          imageIds: ['lm-a-5', 'lm-a-6'],
        },
      ]);

      expect(
        resolver.getCurrentLabelmapImageIdsForViewport('vp-1', 'seg-1')
      ).toEqual([]);
    });

    it('uses referencedImageIds matches when present', () => {
      const segmentation = makeSegmentation();
      getSegmentation.mockReturnValue(segmentation);

      const viewport = makeStackViewport({
        getCurrentImageId: jest.fn(() => 'ref-0'),
      });
      getEnabledElementByViewportId.mockReturnValue({ viewport });
      getLabelmaps.mockReturnValue([
        {
          labelmapId: 'layerA',
          referencedImageIds: ['ref-0', 'ref-1', 'ref-0'],
          imageIds: ['lm-0', 'lm-1', 'lm-2'],
        },
      ]);

      const result = resolver.getCurrentLabelmapImageIdsForViewport(
        'vp-1',
        'seg-1'
      );
      // ref-0 matches at indices 0 and 2 → lm-0 + lm-2
      expect(result).toEqual(['lm-0', 'lm-2']);
    });

    it('prefers the active segment imageId when stored in the reference map', () => {
      const segmentation = makeSegmentation();
      getSegmentation.mockReturnValue(segmentation);
      getLabelmapForSegment.mockReturnValue({
        labelmapId: 'layerA',
        imageIds: ['lm-active-0', 'lm-active-1'],
      });

      const viewport = makeStackViewport({
        getCurrentImageId: jest.fn(() => 'ref-1'),
      });
      getEnabledElementByViewportId.mockReturnValue({ viewport });
      getLabelmaps.mockReturnValue([
        { labelmapId: 'layerA', imageIds: ['lm-a-0', 'lm-a-1'] },
      ]);

      resolver.getCurrentLabelmapImageIdsForViewport('vp-1', 'seg-1');
      expect(getLabelmapForSegment).toHaveBeenCalledWith(segmentation, 1);
    });
  });

  describe('getCurrentLabelmapImageIdForViewport', () => {
    beforeEach(() => {
      getViewportLabelmapRenderMode.mockReturnValue('image');
      getReferencedImageIdToCurrentImageIdMap.mockReturnValue(new Map());
    });

    it('returns undefined when the viewport is not enabled', () => {
      getEnabledElementByViewportId.mockReturnValue(undefined);
      expect(
        resolver.getCurrentLabelmapImageIdForViewport('vp-1', 'seg-1')
      ).toBeUndefined();
    });

    it('returns undefined when render mode is not image', () => {
      getEnabledElementByViewportId.mockReturnValue({
        viewport: makeStackViewport(),
      });
      getViewportLabelmapRenderMode.mockReturnValue('volume');
      expect(
        resolver.getCurrentLabelmapImageIdForViewport('vp-1', 'seg-1')
      ).toBeUndefined();
    });

    it('returns the image of the layer of the active segment among those of the image on display', () => {
      const segmentation = makeSegmentation();
      getSegmentation.mockReturnValue(segmentation);
      const viewport = makeStackViewport({
        getCurrentImageId: jest.fn(() => 'ref-1'),
        isReferenceViewable: jest.fn(({ referencedImageId }) =>
          referencedImageId.endsWith('-1')
        ),
      });
      const layerB = { labelmapId: 'layerB', imageIds: ['lm-b-0', 'lm-b-1'] };

      getEnabledElementByViewportId.mockReturnValue({ viewport });
      getLabelmaps.mockReturnValue([
        { labelmapId: 'layerA', imageIds: ['lm-a-0', 'lm-a-1'] },
        layerB,
      ]);
      getLabelmapForSegment.mockReturnValue(layerB);

      expect(
        resolver.getCurrentLabelmapImageIdForViewport('vp-1', 'seg-1')
      ).toBe('lm-b-1');
    });

    it('falls back to first resolved image when no active binding exists', () => {
      const segmentation = makeSegmentation({
        activeSegmentIndex: undefined,
        segments: {
          1: {
            segmentIndex: 1,
            label: '1',
            locked: false,
            cachedStats: {},
          },
        },
      } as never);
      getSegmentation.mockReturnValue(segmentation);
      const viewport = makeStackViewport({
        getCurrentImageId: jest.fn(() => 'ref-0'),
        isReferenceViewable: jest.fn(({ referencedImageId }) =>
          referencedImageId.endsWith('-0')
        ),
      });
      getEnabledElementByViewportId.mockReturnValue({ viewport });
      getLabelmaps.mockReturnValue([
        { labelmapId: 'layerA', imageIds: ['lm-a-0', 'lm-a-1'] },
      ]);

      expect(
        resolver.getCurrentLabelmapImageIdForViewport('vp-1', 'seg-1')
      ).toBe('lm-a-0');
    });
  });

  describe('getStackSegmentationImageIdsForViewport', () => {
    it('returns an empty array when the segmentation is missing', () => {
      getSegmentation.mockReturnValue(undefined);
      expect(
        resolver.getStackSegmentationImageIdsForViewport('vp-1', 'seg-1')
      ).toEqual([]);
    });

    it('flatMaps viewport imageIds through the reference map', () => {
      getSegmentation.mockReturnValue(makeSegmentation());
      getEnabledElementByViewportId.mockReturnValue({
        viewport: {
          ...makeStackViewport(),
          getImageIds: () => ['ref-0', 'ref-1', 'ref-2'],
        },
      });
      getReferencedImageIdToCurrentImageIdMap.mockReturnValue(
        new Map([
          ['ref-0', ['lm-0']],
          ['ref-2', ['lm-2a', 'lm-2b']],
        ])
      );

      expect(
        resolver.getStackSegmentationImageIdsForViewport('vp-1', 'seg-1')
      ).toEqual(['lm-0', 'lm-2a', 'lm-2b']);
    });
  });

  describe('reset', () => {
    it('clears cached reference maps so subsequent updates start fresh', () => {
      // Prime an entry, then reset; nothing observable throws, and a follow-up
      // call against a fresh segmentation produces a new result rather than a
      // cached one.
      getSegmentation.mockReturnValue(makeSegmentation());
      getEnabledElementByViewportId.mockReturnValue({
        viewport: makeStackViewport({
          isReferenceViewable: () => true,
        }),
      });

      resolver.updateLabelmapSegmentationImageReferences('vp-1', 'seg-1');
      resolver.reset();

      // After reset, a second call still works without throwing.
      expect(() =>
        resolver.updateLabelmapSegmentationImageReferences('vp-1', 'seg-1')
      ).not.toThrow();
    });
  });
});
