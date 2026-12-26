import { cache, metaData } from '@cornerstonejs/core';
import {
  registerDefaultProviders,
  utilities as metadataUtilities,
} from '@cornerstonejs/metadata';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage } from '@dcmjs-org/legacy';
// The entry point adds the provider of the study, series and image data.
import '../src';
import { generateSegmentation } from '../src/adapters/Cornerstone3D/Segmentation/generateSegmentation';
import { createFromDICOMSegBuffer } from '../src/adapters/Cornerstone3D/Segmentation/generateToolState';
import {
  BINARY_SEG_SOP_CLASS_UID,
  LABELMAP_SEG_SOP_CLASS_UID,
  buildLabelmap3D,
  datasetToPart10Buffer,
  getFrameSourceReference,
} from './helpers/segRoundTrip';

// A SEG of a multi-frame file, written and read with the default metadata
// providers. The bytes of the file and of the SEG are real, because stubs
// answered what these providers did not: the frame number of a `?frame=N`
// imageId, and the SOP Instance UID in the general image module.
const PIXELS = 16;
const FRAMES = 6;
const ROOT = '1.2.826.0.1.3680043.8.498.60';

const planes = (positions) => ({
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.2.1',
  Modality: 'CT',
  FrameOfReferenceUID: `${ROOT}.4`,
  SharedFunctionalGroupsSequence: [
    {
      PlaneOrientationSequence: [
        { ImageOrientationPatient: [1, 0, 0, 0, 1, 0] },
      ],
      PixelMeasuresSequence: [{ SliceThickness: 3, PixelSpacing: [1, 1] }],
    },
  ],
  PerFrameFunctionalGroupsSequence: positions.map((z) => ({
    PlanePositionSequence: [{ ImagePositionPatient: [-10, -20, z] }],
  })),
});
const SOURCES = {
  'a CT with 6 positions': planes([30, 33, 36, 39, 42, 45]),
  'a CT with 3 positions at 2 times': planes([30, 33, 36, 30, 33, 36]),
  'a cine without a plane': {
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.3.1',
    Modality: 'US',
  },
};
const SCHEMES = {
  '?frame=N': (n) => [`dicomfile:${n}`, (id, frame) => `${id}?frame=${frame}`],
  '&frame=N': (n) => [
    `wadouri:https://x/file?id=${n}`,
    (id, frame) => `${id}&frame=${frame}`,
  ],
  '/frames/N': (n) => [
    `wadors:https://x/studies/1/series/2/instances/${ROOT}.5.${n}`,
    (id, frame) => `${id}/frames/${frame}`,
  ],
};
const KINDS = [
  ['BINARY', BINARY_SEG_SOP_CLASS_UID],
  ['LABELMAP', LABELMAP_SEG_SOP_CLASS_UID],
];

let files = 0;

/** Adds a file with the given attributes. */
async function addFile(imageId, attributes, frames = 1) {
  const uid = `${ROOT}.5.${++files}`;
  const dataset = {
    _meta: { TransferSyntaxUID: { Value: ['1.2.840.10008.1.2.1'] } },
    _vrMap: { PixelData: 'OW' },
    SOPInstanceUID: uid,
    StudyInstanceUID: `${ROOT}.2`,
    SeriesInstanceUID: `${ROOT}.3`,
    Rows: 4,
    Columns: 4,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    BitsAllocated: 16,
    BitsStored: 16,
    HighBit: 15,
    PixelRepresentation: 0,
    ...(frames > 1 && { NumberOfFrames: frames }),
    ...attributes,
    PixelData: [new Uint16Array(PIXELS * frames).buffer],
  };
  await metadataUtilities.addDicomPart10Instance(
    imageId,
    datasetToPart10Buffer(dataset)
  );
  return uid;
}

/** `marks` gives the voxel that segment 1 holds, by image index. */
function write(imageIds, marks, sopClassUID) {
  const images = imageIds.map((imageId) => ({
    imageId,
    voxelManager: { getScalarData: () => new Uint16Array(PIXELS) },
  }));
  const slices = Object.fromEntries(
    Object.entries(marks).map(([index, voxel]) => [
      index,
      Array.from({ length: PIXELS }, (_, i) => Number(i === voxel)),
    ])
  );
  const { dataset } = generateSegmentation(
    images,
    buildLabelmap3D(imageIds.length, slices),
    metaData,
    { sopClassUID }
  );
  return datasetToPart10Buffer(dataset);
}

/** The source reference of each SEG frame, from the bytes of the file. */
const references = (bytes) =>
  []
    .concat(
      DicomMetaDictionary.naturalizeDataset(DicomMessage.readFile(bytes).dict)
        .PerFrameFunctionalGroupsSequence
    )
    .map(getFrameSourceReference);

/** The voxels that a SEG marks, as `{ image index: voxel }`. */
async function read(imageIds, bytes) {
  const { labelMapImages } = await createFromDICOMSegBuffer(imageIds, bytes, {
    metadataProvider: metaData,
  });
  const marks = {};
  labelMapImages.flat().forEach(({ referencedImageId, voxelManager }) => {
    for (let voxel = 0; voxel < PIXELS; voxel++) {
      if (voxelManager.getAtIndex(voxel)) {
        (marks[imageIds.indexOf(referencedImageId)] ??= []).push(voxel);
      }
    }
  });
  return marks;
}

beforeAll(() => registerDefaultProviders());
afterEach(() => cache.purgeCache());

describe.each(KINDS)('a %s SEG of a multi-frame file', (_kind, sopClassUID) => {
  describe.each(Object.keys(SCHEMES))(
    'with imageIds of the form %s',
    (form) => {
      it.each(Object.keys(SOURCES))(
        'comes back on its frames: %s',
        async (name) => {
          const [base, frameId] = SCHEMES[form](files + 1);
          const uid = await addFile(base, SOURCES[name], FRAMES);
          const imageIds = Array.from({ length: FRAMES }, (_, i) =>
            frameId(base, i + 1)
          );

          // Frames 2 and 5, on different voxels.
          const bytes = write(imageIds, { 1: 6, 4: 9 }, sopClassUID);

          expect(
            references(bytes).map((item) => [
              item.ReferencedSOPInstanceUID,
              Number(item.ReferencedFrameNumber),
            ])
          ).toEqual([
            [uid, 2],
            [uid, 5],
          ]);
          expect(await read(imageIds, bytes)).toEqual({ 1: [6], 4: [9] });
        }
      );
    }
  );

  it('comes back on the time point it was drawn on, for single-frame files', async () => {
    const imageIds = [];
    // Three positions at two times, one file for each image.
    for (const z of [30, 33, 36, 30, 33, 36]) {
      const imageId = `dicomfile:${files + 1}`;
      await addFile(imageId, {
        SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
        Modality: 'CT',
        FrameOfReferenceUID: `${ROOT}.4`,
        ImagePositionPatient: [-10, -20, z],
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
        PixelSpacing: [1, 1],
        SliceThickness: 3,
      });
      imageIds.push(imageId);
    }

    const bytes = write(imageIds, { 1: 6, 4: 9 }, sopClassUID);

    expect(await read(imageIds, bytes)).toEqual({ 1: [6], 4: [9] });
  });

  it('names no frame of a file that has one frame', async () => {
    const base = `dicomfile:${files + 1}`;
    await addFile(base, SOURCES['a cine without a plane']);

    const bytes = write([`${base}?frame=1`], { 0: 6 }, sopClassUID);

    expect(references(bytes)).toHaveLength(1);
    expect(references(bytes)[0].ReferencedFrameNumber).toBeUndefined();
  });
});
