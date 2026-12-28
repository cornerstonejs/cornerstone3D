import {
  cache,
  Enums as CoreEnums,
  eventTarget,
  imageLoader,
  metaData,
} from '@cornerstonejs/core';
import {
  destroy as destroyTools,
  init as initTools,
  segmentation,
  unload,
} from '@cornerstonejs/tools';
import Events from '../src/adapters/enums/Events';
import {
  createFromDicomSegImageId,
  generateToolState,
} from '../src/adapters/Cornerstone3D/Segmentation/generateToolState';
import {
  BINARY_SEG_SOP_CLASS_UID,
  CT_SOP_CLASS_UID,
  FRAME_OF_REFERENCE_UID,
  LABELMAP_SEG_SOP_CLASS_UID,
  SERIES_INSTANCE_UID,
  datasetToPart10Buffer,
  makeReferencedStack,
  sopInstanceUidForSlice,
} from './helpers/segRoundTrip';

// The frames of a SEG are read in ten chunks. Every chunk but the first runs in
// a timer, where an error reached nobody and the import never ended. The image
// cache is the real one: it never evicts a mask image that nobody releases.
const FRAMES = 10;
const PIXELS = 16;
const OUT_OF_PLANE = [1, 0, 0, 0, 0.6, 0.8];

const stack = makeReferencedStack(FRAMES);
const provider = (type, id) => stack.metadataProvider.get(type, id);

/** One frame per slice. `change` can spoil the functional groups of a frame. */
function makeSeg(kind, { change, segmentOf = () => 1, sliceOf = (i) => i }) {
  const labelmap = kind === 'LABELMAP';
  const groups = Array.from({ length: FRAMES }, (_, i) => {
    const group = {
      PlaneOrientationSequence: {
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      },
      PlanePositionSequence: { ImagePositionPatient: [0, 0, sliceOf(i)] },
      SegmentIdentificationSequence: { ReferencedSegmentNumber: segmentOf(i) },
      DerivationImageSequence: {
        SourceImageSequence: {
          ReferencedSOPClassUID: CT_SOP_CLASS_UID,
          ReferencedSOPInstanceUID: sopInstanceUidForSlice(sliceOf(i)),
        },
      },
    };
    change?.(group, i);
    return group;
  });
  // Voxel 5 of every frame.
  const bytes = labelmap
    ? Uint8Array.from({ length: FRAMES * PIXELS }, (_, i) =>
        Number(i % PIXELS === 5)
      )
    : Uint8Array.from({ length: (FRAMES * PIXELS) / 8 }, (_, i) =>
        i % 2 ? 0 : 1 << 5
      );
  return {
    _meta: { TransferSyntaxUID: { Value: ['1.2.840.10008.1.2.1'] } },
    _vrMap: { PixelData: 'OB' },
    SOPClassUID: labelmap
      ? LABELMAP_SEG_SOP_CLASS_UID
      : BINARY_SEG_SOP_CLASS_UID,
    SOPInstanceUID: '1.2.3.4',
    SeriesInstanceUID: '1.2.3',
    StudyInstanceUID: '1.2',
    FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    Modality: 'SEG',
    SegmentationType: kind,
    Rows: 4,
    Columns: 4,
    NumberOfFrames: FRAMES,
    BitsAllocated: labelmap ? 8 : 1,
    BitsStored: labelmap ? 8 : 1,
    HighBit: labelmap ? 7 : 0,
    SamplesPerPixel: 1,
    PixelRepresentation: 0,
    PhotometricInterpretation: 'MONOCHROME2',
    ReferencedSeriesSequence: {
      SeriesInstanceUID: SERIES_INSTANCE_UID,
      ReferencedInstanceSequence: [],
    },
    SegmentSequence: [1, 2].map((SegmentNumber) => ({
      SegmentNumber,
      SegmentLabel: 'Segment ' + SegmentNumber,
    })),
    SharedFunctionalGroupsSequence: {
      PixelMeasuresSequence: {
        PixelSpacing: [1, 1],
        SliceThickness: 1,
        SpacingBetweenSlices: 1,
      },
    },
    PerFrameFunctionalGroupsSequence: groups,
    PixelData: [bytes.buffer],
  };
}

/** The Part 10 file of the SEG, or the images of its frames. */
const importers = {
  file: (seg) =>
    generateToolState(
      stack.imageIds,
      datasetToPart10Buffer(seg),
      stack.metadataProvider
    ),
  frames: (seg) =>
    createFromDicomSegImageId(stack.imageIds, 'seg:0', {
      metadataProvider: {
        get: (type, id) =>
          id === 'seg:0' && type === 'instance' ? seg : provider(type, id),
      },
      frameImageIds: Array.from({ length: FRAMES }, (_, i) => 'seg:' + i),
      decodeImageData: async () =>
        Uint8Array.from({ length: PIXELS }, (_, i) => Number(i === 5)),
    }),
};
// Frames 5 to 9 are segment 2 on the slices of segment 1.
const overlap = {
  segmentOf: (i) => (i < 5 ? 1 : 2),
  sliceOf: (i) => i % 5,
};
const tilt = (frame) => (group, i) => {
  if (i === frame)
    group.PlaneOrientationSequence.ImageOrientationPatient = OUT_OF_PLANE;
};

const resample = (frame) => (group, i) => {
  if (i === frame)
    group.PixelMeasuresSequence = { PixelSpacing: [1, 2], SliceThickness: 1 };
};

const added = [];
const onAdded = ({ detail }) => added.push(detail.image.imageId);
const cached = () => added.filter((id) => cache.getImage(id));
const uncaught = jest.fn();

beforeAll(() => initTools());
afterAll(() => destroyTools());
beforeEach(() => {
  metaData.addProvider(provider, 1e5);
  eventTarget.addEventListener(
    CoreEnums.Events.IMAGE_CACHE_IMAGE_ADDED,
    onAdded
  );
  process.on('uncaughtException', uncaught);
  window.addEventListener('error', uncaught);
});
afterEach(() => {
  process.off('uncaughtException', uncaught);
  window.removeEventListener('error', uncaught);
  eventTarget.removeEventListener(
    CoreEnums.Events.IMAGE_CACHE_IMAGE_ADDED,
    onAdded
  );
  metaData.removeProvider(provider);
  unload({ segmentationId: 'registered' });
  cache.purgeCache();
  added.length = 0;
  uncaught.mockClear();
});

describe.each(Object.keys(importers))('a SEG read from its %s', (source) => {
  const load = importers[source];

  describe.each(['BINARY', 'LABELMAP'])('%s', (kind) => {
    it.each([1, 5, FRAMES - 1])(
      'is refused when frame %i is out of plane, and leaves no image',
      async (frame) => {
        await expect(
          load(makeSeg(kind, { change: tilt(frame) }))
        ).rejects.toThrow('out of plane');
        expect(added).toHaveLength(FRAMES);
        expect(cached()).toEqual([]);
        // The other chunks do not run on in the background.
        const progress = jest.fn();
        eventTarget.addEventListener(
          Events.SEGMENTATION_LOAD_PROGRESS,
          progress
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        eventTarget.removeEventListener(
          Events.SEGMENTATION_LOAD_PROGRESS,
          progress
        );
        expect(progress).not.toHaveBeenCalled();
        expect(uncaught).not.toHaveBeenCalled();
      }
    );

    it('is refused when a later frame has another Pixel Spacing, and leaves no image', async () => {
      await expect(
        load(makeSeg(kind, { change: resample(7) }))
      ).rejects.toThrow('Pixel Spacing');
      expect(added).toHaveLength(FRAMES);
      expect(cached()).toEqual([]);
      expect(uncaught).not.toHaveBeenCalled();
    });

    it('keeps the images of a good import', async () => {
      const { labelMapImages } = await load(makeSeg(kind, {}));
      const images = labelMapImages.flat();
      expect(images).toHaveLength(FRAMES);
      expect(cached().sort()).toEqual(images.map((i) => i.imageId).sort());
      for (const { imageId, voxelManager } of images) {
        expect(voxelManager.getAtIndex(5)).toBe(1);
        expect(cache.isImageEvictable(imageId)).toBe(false);
      }
    });
  });

  it('is refused when a frame has no segment number', async () => {
    const change = (group, i) => {
      if (i === 6) group.SegmentIdentificationSequence = {};
    };
    await expect(load(makeSeg('BINARY', { change }))).rejects.toThrow();
    expect(cached()).toEqual([]);
  });

  it('is refused when an overlapping segment has a bad frame', async () => {
    await expect(
      load(makeSeg('BINARY', { ...overlap, change: tilt(8) }))
    ).rejects.toThrow('out of plane');
    expect(cached()).toEqual([]);
  });

  it('is refused when an overlapping segment has another Pixel Spacing', async () => {
    await expect(
      load(makeSeg('BINARY', { ...overlap, change: resample(8) }))
    ).rejects.toThrow('Pixel Spacing');
    expect(cached()).toEqual([]);
  });

  it('keeps only the images that it returns for overlapping segments', async () => {
    const result = await load(makeSeg('BINARY', overlap));
    expect(result.overlappingSegments).toBe(true);
    expect(result.labelMapImages).toHaveLength(2);
    const images = result.labelMapImages.flat();
    expect(added.length).toBeGreaterThan(images.length);
    expect(cached().sort()).toEqual(images.map((i) => i.imageId).sort());
  });
});

it('never removes an image that somebody else owns or uses', async () => {
  const source = imageLoader.createAndCacheLocalImage('ctstack:source', {
    dimensions: [4, 4],
    spacing: [1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    scalarData: new Uint8Array(PIXELS),
  });
  const own = imageLoader.createAndCacheDerivedLabelmapImage(stack.imageIds[5]);
  added.length = 0;
  // Between two chunks, one image goes into a volume and two into a mask.
  let inVolume, registered;
  function use() {
    eventTarget.removeEventListener(Events.SEGMENTATION_LOAD_PROGRESS, use);
    [inVolume, ...registered] = added.slice(0, 3);
    cache.setImageSharedCacheKey(inVolume, 'a volume');
    segmentation.addSegmentations([
      {
        segmentationId: 'registered',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: registered,
            referencedImageIds: stack.imageIds.slice(1, 3),
          },
        },
      },
    ]);
  }
  eventTarget.addEventListener(Events.SEGMENTATION_LOAD_PROGRESS, use);
  await expect(
    importers.file(makeSeg('BINARY', { change: tilt(7) }))
  ).rejects.toThrow('out of plane');
  expect(cached().sort()).toEqual([inVolume, ...registered].sort());
  expect(cache.getImage(source.imageId)).toBe(source);
  expect(cache.getImage(own.imageId)).toBe(own);
  for (const id of [own.imageId, inVolume, ...registered])
    expect(cache.isImageEvictable(id)).toBe(false);
});

// Overlapping segments get a second set of images.
it.each([
  [4, {}],
  [FRAMES + 4, overlap],
])('removes the %i images made before the cache was full', async (n, seg) => {
  const before = cache.getMaxCacheSize();
  cache.setMaxCacheSize(cache.getCacheSize() + n * PIXELS);
  try {
    await expect(importers.file(makeSeg('BINARY', seg))).rejects.toThrow();
  } finally {
    cache.setMaxCacheSize(before);
  }
  expect(added).toHaveLength(n);
  expect(cached()).toEqual([]);
});

it('refuses a bad frame in the format of cornerstoneTools 4 too', async () => {
  const { generateToolState: legacy } = await import(
    '../src/adapters/Cornerstone/Segmentation'
  );
  await expect(
    legacy(
      stack.imageIds,
      datasetToPart10Buffer(makeSeg('BINARY', { change: tilt(5) })),
      stack.metadataProvider,
      true
    )
  ).rejects.toThrow('out of plane');
  expect(uncaught).not.toHaveBeenCalled();
});
