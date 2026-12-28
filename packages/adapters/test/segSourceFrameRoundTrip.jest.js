import { describe, it, expect, jest, afterEach } from '@jest/globals';

// Only the derived-labelmap image factory is stubbed. The writer, the Part 10
// write and read, and the reader run for real.
jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  return {
    ...actual,
    imageLoader: {
      ...actual.imageLoader,
      createAndCacheDerivedLabelmapImage: (referencedImageId) => {
        const pixelData = new Uint16Array(16);
        return {
          referencedImageId,
          getPixelData: () => pixelData,
          voxelManager: {
            setAtIndex: (index, value) => (pixelData[index] = value),
            getAtIndex: (index) => pixelData[index],
            getWritableScalarData: () => pixelData,
          },
        };
      },
    },
  };
});

const { utilities } = require('@cornerstonejs/core');
const {
  generateSegmentation,
} = require('../src/adapters/Cornerstone3D/Segmentation/generateSegmentation');
const {
  createFromDICOMSegBuffer,
} = require('../src/adapters/Cornerstone3D/Segmentation/generateToolState');
const {
  LABELMAP_SEG_SOP_CLASS_UID,
  SERIES_INSTANCE_UID,
  FRAME_OF_REFERENCE_UID,
  makeReferencedSource,
  buildLabelmap3D,
  datasetToPart10Buffer,
  firstItem,
  getFrameSourceReference,
} = require('./helpers/segRoundTrip');

/**
 * The SEG round trip of the source frame of each SEG frame.
 *
 * The writer must save every value that identifies the source frame: the
 * source SOP Instance UID, the ReferencedFrameNumber of a multi-frame source,
 * the plane, the Frame of Reference and the referenced series. The reader must
 * restore each segment onto its source frame from each form of SEG that holds
 * enough of these values. The read forms simulate the files of other writers,
 * and the SEG files of earlier CS3D versions.
 */

const SLICE_COUNT = 12;
// prettier-ignore
const SHAPE_A = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 0, 0,
  0, 0, 0, 0,
];
// prettier-ignore
const SHAPE_B = [
  0, 0, 0, 0,
  0, 0, 2, 0,
  0, 0, 2, 0,
  0, 0, 0, 0,
];
const EMPTY = new Array(16).fill(0);
const DRAWN = { 4: SHAPE_A, 9: SHAPE_B };

const SOURCES = [
  ['single-frame stack', { layout: 'stack' }],
  ['single-frame stack, wadors', { layout: 'stack', scheme: 'wadors' }],
  ['multiframe, wadors', { layout: 'multiframe', scheme: 'wadors' }],
  ['multiframe, wadouri', { layout: 'multiframe', scheme: 'wadouri' }],
  ['multiframe, custom scheme', { layout: 'multiframe', scheme: 'custom' }],
  [
    'multiframe, custom scheme, stack in reverse order',
    { layout: 'multiframe', scheme: 'custom', order: 'reversed' },
  ],
];
const SEG_TYPES = [
  ['BINARY', {}],
  ['LABELMAP', { sopClassUID: LABELMAP_SEG_SOP_CLASS_UID }],
];

const perFrame = (dataset) => dataset.PerFrameFunctionalGroupsSequence;
const sharedGroup = (dataset) =>
  firstItem(dataset.SharedFunctionalGroupsSequence);
const removePlanes = (dataset) => {
  perFrame(dataset).forEach((group) => {
    delete group.PlanePositionSequence;
    delete group.PlaneOrientationSequence;
  });
  delete sharedGroup(dataset).PlaneOrientationSequence;
  delete dataset.FrameOfReferenceUID;
};
const sourceItems = (dataset) =>
  perFrame(dataset).map((group) => ({ ...getFrameSourceReference(group) }));
const removeDerivation = (dataset) =>
  perFrame(dataset).forEach((group) => delete group.DerivationImageSequence);

/** Each read form changes the written dataset into the SEG of another writer. */
const READ_FORMS = [
  ['as written', () => {}],
  [
    'no ReferencedFrameNumber (earlier CS3D export)',
    (dataset) =>
      perFrame(dataset).forEach(
        (group) => delete getFrameSourceReference(group).ReferencedFrameNumber
      ),
  ],
  ['plane positions only', removeDerivation],
  ['source references only, no plane, no Frame of Reference', removePlanes],
  [
    'one shared source reference with no frame number',
    (dataset) => {
      const [item] = sourceItems(dataset);
      delete item.ReferencedFrameNumber;
      removeDerivation(dataset);
      sharedGroup(dataset).DerivationImageSequence = [
        { SourceImageSequence: [item] },
      ];
    },
  ],
  [
    'shared source references, one for each frame, no plane',
    (dataset) => {
      const items = sourceItems(dataset);
      removeDerivation(dataset);
      removePlanes(dataset);
      sharedGroup(dataset).DerivationImageSequence = [
        { SourceImageSequence: items },
      ];
    },
  ],
  [
    'top-level SourceImageSequence',
    (dataset) => {
      dataset.SourceImageSequence = sourceItems(dataset);
      removeDerivation(dataset);
    },
  ],
  [
    'one top-level SourceImageSequence item with no frame number',
    (dataset) => {
      const [item] = sourceItems(dataset);
      delete item.ReferencedFrameNumber;
      dataset.SourceImageSequence = [item];
      removeDerivation(dataset);
    },
  ],
];

function write(source, options) {
  return generateSegmentation(
    source.sliceImages,
    buildLabelmap3D(SLICE_COUNT, DRAWN),
    source.metadataProvider,
    options
  ).dataset;
}

async function readSlices(source, dataset) {
  const result = await createFromDICOMSegBuffer(
    source.imageIds,
    datasetToPart10Buffer(dataset),
    { metadataProvider: source.metadataProvider }
  );
  const pixelsBySlice = new Map();
  result.labelMapImages.flat().forEach((image) => {
    const slice = source.sliceIds.indexOf(image.referencedImageId);
    const pixels = Array.from(image.getPixelData());
    const merged = pixelsBySlice.get(slice) ?? EMPTY;
    pixelsBySlice.set(
      slice,
      pixels.map((value, index) => value || merged[index])
    );
  });
  return (slice) => pixelsBySlice.get(slice) ?? EMPTY;
}

async function expectReadForm(sourceOptions, segOptions, change) {
  const source = makeReferencedSource(SLICE_COUNT, sourceOptions);
  const dataset = write(source, segOptions);
  change(dataset);
  expectDrawnSlices(await readSlices(source, dataset));
}

function expectDrawnSlices(pixelsForSlice) {
  expect(pixelsForSlice(4)).toEqual(SHAPE_A);
  expect(pixelsForSlice(9)).toEqual(SHAPE_B);
  expect(pixelsForSlice(0)).toEqual(EMPTY);
}

describe('SEG source frame round trip', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(SEG_TYPES)(
    'keeps the acquired planes and references of tilted CT in %s SEG',
    async (_type, options) => {
      const angle = Math.PI / 12;
      const orientation = [1, 0, 0, 0, Math.cos(angle), -Math.sin(angle)];
      const source = makeReferencedSource(SLICE_COUNT, {
        orientationForSlice: () => orientation,
        positionForSlice: (k) => [0, 0, 2.5 * k],
        pixelSpacingForSlice: () => [0.7, 0.7],
      });
      const dataset = write(source, options);
      for (const group of perFrame(dataset)) {
        const position = firstItem(
          group.PlanePositionSequence
        ).ImagePositionPatient.map(Number);
        const slice = position[2] / 2.5;
        expect([4, 9]).toContain(slice);
        expect(position.slice(0, 2)).toEqual([0, 0]);
        expect(getFrameSourceReference(group).ReferencedSOPInstanceUID).toBe(
          source.sopInstanceUid(slice)
        );
        const plane = firstItem(
          group.PlaneOrientationSequence ??
            sharedGroup(dataset).PlaneOrientationSequence
        );
        plane.ImageOrientationPatient.forEach((value, i) =>
          expect(Number(value)).toBeCloseTo(orientation[i], 5)
        );
      }
      expectDrawnSlices(await readSlices(source, dataset));
      removeDerivation(dataset);
      expectDrawnSlices(await readSlices(source, dataset));
    }
  );

  describe.each(SOURCES)('%s', (_, sourceOptions) => {
    describe.each(SEG_TYPES)('%s SEG', (_type, segOptions) => {
      it('saves every value that identifies the source frame', () => {
        const source = makeReferencedSource(SLICE_COUNT, sourceOptions);
        const dataset = write(source, segOptions);
        const multiframe = sourceOptions.layout === 'multiframe';

        expect(dataset.FrameOfReferenceUID).toBe(FRAME_OF_REFERENCE_UID);
        expect(
          firstItem(dataset.ReferencedSeriesSequence).SeriesInstanceUID
        ).toBe(SERIES_INSTANCE_UID);
        const written = perFrame(dataset).map((group) => {
          const z = Number(
            firstItem(group.PlanePositionSequence).ImagePositionPatient[2]
          );
          const reference = getFrameSourceReference(group);
          return [
            z,
            reference.ReferencedSOPInstanceUID,
            reference.ReferencedFrameNumber,
          ];
        });
        // A wadors stack gives frame 1 of each single-frame instance, as on main.
        const stackFrame = sourceOptions.scheme === 'wadors' ? 1 : undefined;
        const expected = [4, 9].map((slice) => [
          slice,
          source.sopInstanceUid(slice),
          multiframe ? slice + 1 : stackFrame,
        ]);
        expect(written.sort((a, b) => a[0] - b[0])).toEqual(expected);
      });

      // A stack writes no frame number, so only a multiframe tests that form.
      it.each(
        READ_FORMS.slice(0, sourceOptions.layout === 'multiframe' ? 2 : 1)
      )('restores each segment onto its source frame: %s', (_form, change) =>
        expectReadForm(sourceOptions, segOptions, change)
      );
    });
  });

  // The other read forms do not depend on the SEG type or on the scheme after
  // the writer runs, so one shape and one SEG type test them.
  describe('multiframe, custom scheme, stack in reverse order, LABELMAP SEG', () => {
    const [, sourceOptions] = SOURCES[SOURCES.length - 1];
    const [, segOptions] = SEG_TYPES[1];

    it.each(READ_FORMS.slice(2))(
      'restores each segment onto its source frame: %s',
      (_form, change) => expectReadForm(sourceOptions, segOptions, change)
    );

    it('restores a SEG with no plane onto a source with no plane', async () => {
      const source = makeReferencedSource(SLICE_COUNT, sourceOptions);
      const dataset = write(source, segOptions);
      removePlanes(dataset);
      const sourceWithNoPlane = makeReferencedSource(SLICE_COUNT, {
        ...sourceOptions,
        plane: false,
      });
      expectDrawnSlices(await readSlices(sourceWithNoPlane, dataset));
    });
  });

  it.each(SEG_TYPES)(
    'writes no frame number in a %s SEG when the data source gives the same frame for each imageId',
    async (_type, segOptions) => {
      const perFrameLogger = utilities.logger.adaptersLog.getLogger(
        'Cornerstone3D.perFrameFunctionalGroups'
      );
      const warn = jest
        .spyOn(perFrameLogger, 'warn')
        .mockImplementation(() => {});
      const source = makeReferencedSource(SLICE_COUNT, {
        layout: 'multiframe',
        scheme: 'custom',
        frameModuleFrame: () => 1,
      });
      // One drawn slice: only the full stack shows the collision.
      const dataset = generateSegmentation(
        source.sliceImages,
        buildLabelmap3D(SLICE_COUNT, { 4: SHAPE_A }),
        source.metadataProvider,
        segOptions
      ).dataset;

      perFrame(dataset).forEach((group) =>
        expect(
          getFrameSourceReference(group).ReferencedFrameNumber
        ).toBeUndefined()
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('give the same frame number')
      );
      expect((await readSlices(source, dataset))(4)).toEqual(SHAPE_A);
    }
  );

  it('warns, and uses the first frame, when nothing identifies the frame', async () => {
    const segLogger = utilities.logger.adaptersLog.getLogger(
      'Cornerstone.Segmentation_4X'
    );
    const warn = jest.spyOn(segLogger, 'warn').mockImplementation(() => {});
    const source = makeReferencedSource(SLICE_COUNT, {
      layout: 'multiframe',
      scheme: 'custom',
    });
    const dataset = write(source, {});
    perFrame(dataset).forEach(
      (group) => delete getFrameSourceReference(group).ReferencedFrameNumber
    );
    removePlanes(dataset);

    const pixelsForSlice = await readSlices(source, dataset);
    expect(pixelsForSlice(0)).not.toEqual(EMPTY);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('no ReferencedFrameNumber')
    );
  });

  it.each([
    ['gives the same frame for each imageId', () => 1],
    ['gives no frame number', () => undefined],
  ])(
    'uses the plane positions when the data source %s',
    async (_, frameModuleFrame) => {
      // Another writer gave correct frame numbers. The data source of the reader
      // does not give the true frame, and the stack is in reverse order.
      const writer = makeReferencedSource(SLICE_COUNT, {
        layout: 'multiframe',
        scheme: 'custom',
      });
      const dataset = write(writer, {});
      const reader = makeReferencedSource(SLICE_COUNT, {
        layout: 'multiframe',
        scheme: 'custom',
        order: 'reversed',
        frameModuleFrame,
      });

      expectDrawnSlices(await readSlices(reader, dataset));
    }
  );

  it.each([
    ['as written', () => {}],
    ['plane positions only', removeDerivation],
    [
      'no ReferencedFrameNumber',
      (dataset) =>
        perFrame(dataset).forEach(
          (group) => delete getFrameSourceReference(group).ReferencedFrameNumber
        ),
    ],
  ])(
    'restores overlapping segments onto their source frame: %s',
    async (_form, change) => {
      const source = makeReferencedSource(SLICE_COUNT, {
        layout: 'multiframe',
        scheme: 'custom',
      });
      const layerA = buildLabelmap3D(SLICE_COUNT, { 4: SHAPE_A });
      // Segment 2 overlaps segment 1 at pixel 0 of slice 4.
      const layerB = buildLabelmap3D(SLICE_COUNT, {
        4: SHAPE_B.map((value, index) => (index === 0 ? 2 : value)),
      });
      const dataset = generateSegmentation(
        source.sliceImages,
        [layerA, layerB],
        source.metadataProvider,
        {}
      ).dataset;
      change(dataset);

      const result = await createFromDICOMSegBuffer(
        source.imageIds,
        datasetToPart10Buffer(dataset),
        { metadataProvider: source.metadataProvider }
      );
      expect(result.overlappingSegments).toBe(true);
      const drawnSlices = result.labelMapImages
        .flat()
        .filter((image) => Array.from(image.getPixelData()).some(Boolean))
        .map((image) => source.sliceIds.indexOf(image.referencedImageId));
      expect(drawnSlices.length).toBeGreaterThanOrEqual(2);
      drawnSlices.forEach((slice) => expect(slice).toBe(4));
    }
  );

  it('uses the plane positions before one top-level item of a single-frame stack', () =>
    // The one item names slice 4. The plane positions place the other frame.
    expectReadForm({ layout: 'stack' }, {}, (dataset) => {
      dataset.SourceImageSequence = [sourceItems(dataset)[0]];
      removeDerivation(dataset);
    }));

  it.todo('writes a SEG for a source with no plane (secondary capture)');
});
