/**
 * Shared fixtures for the real-derivation SEG round-trip tests (plan items
 * 6a/6b): a synthetic referenced CT stack (images + metadata provider), a
 * labelmap3D builder matching the shape produced by the export examples, and a
 * Part 10 writer for the dataset returned by generateSegmentation.
 *
 * Not a test file — jest only collects test/**\/*.jest.js.
 */
const { DicomMetaDictionary } = require('@dcmjs-org/core');
const { DicomDict } = require('@dcmjs-org/legacy');
const { vec3 } = require('gl-matrix');

const CT_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.2';
const LABELMAP_SEG_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.66.7';
const BINARY_SEG_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.66.4';
const RLE_LOSSLESS_TRANSFER_SYNTAX_UID = '1.2.840.10008.1.2.5';

const STUDY_INSTANCE_UID = '1.2.826.0.1.3680043.8.498.1';
const SERIES_INSTANCE_UID = '1.2.826.0.1.3680043.8.498.2';
const FRAME_OF_REFERENCE_UID = '1.2.826.0.1.3680043.8.498.3';

const ROWS = 4;
const COLUMNS = 4;
const PIXELS_PER_SLICE = ROWS * COLUMNS;

function sopInstanceUidForSlice(sliceIndex) {
  return `1.2.826.0.1.3680043.8.498.100.${sliceIndex + 1}`;
}

function imageIdForSlice(sliceIndex) {
  // No "/frames/" or "frame=" patterns so nothing parses a frame number
  // out of these single-frame ids.
  return `ctstack:slice-${sliceIndex}`;
}

/**
 * A stack of single-frame CT images: cornerstone-like image objects (imageId +
 * voxelManager) for the export side and a metadata provider answering every
 * module both the export and the load side consult.
 *
 * `zDirection` sets slice position to `[0, 0, zDirection * sliceIndex]`.
 * dcmjs' ImageNormalizer sorts the virtual multiframe's frames by DESCENDING
 * distance along the scan axis. Both export paths set each frame's plane
 * position and orientation from its own source image, so either direction
 * works.
 *
 * `rows` and `columns` set the image size (default ROWS x COLUMNS).
 * `positionForSlice`, `orientationForSlice`, `pixelSpacingForSlice` and
 * `sliceThicknessForSlice` vary those per slice. A slice without an
 * orientation or a Pixel Spacing gets a default in the image plane module,
 * with `usingDefaultValues`, as the real providers do.
 * `planeOrientationOnly(slice)` keeps the orientation of that slice in the
 * image plane module only, as for a multiframe source.
 */
function makeReferencedStack(sliceCount, options = {}) {
  const { zDirection = 1, rows = ROWS, columns = COLUMNS } = options;
  const orientationForSlice =
    options.orientationForSlice ?? (() => [1, 0, 0, 0, 1, 0]);
  const pixelSpacingForSlice = options.pixelSpacingForSlice ?? (() => [1, 1]);
  const sliceThicknessForSlice = options.sliceThicknessForSlice ?? (() => 1);
  const planeOrientationOnly = options.planeOrientationOnly ?? (() => false);
  const positionForSlice =
    options.positionForSlice ??
    ((sliceIndex) => [0, 0, zDirection * sliceIndex]);
  const imageIds = [];
  const images = [];

  for (let sliceIndex = 0; sliceIndex < sliceCount; sliceIndex++) {
    const imageId = imageIdForSlice(sliceIndex);
    imageIds.push(imageId);
    images.push({
      imageId,
      voxelManager: {
        getScalarData: () => new Uint16Array(rows * columns),
      },
    });
  }

  const instanceForSlice = (sliceIndex) => ({
    SOPClassUID: CT_SOP_CLASS_UID,
    SOPInstanceUID: sopInstanceUidForSlice(sliceIndex),
    SeriesInstanceUID: SERIES_INSTANCE_UID,
    InstanceNumber: String(sliceIndex + 1),
    FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    Modality: 'CT',
    Rows: rows,
    Columns: columns,
    ImagePositionPatient: positionForSlice(sliceIndex),
    ImageOrientationPatient: planeOrientationOnly(sliceIndex)
      ? undefined
      : orientationForSlice(sliceIndex),
    PixelSpacing: pixelSpacingForSlice(sliceIndex),
    SliceThickness: sliceThicknessForSlice(sliceIndex),
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    BitsAllocated: 16,
    BitsStored: 16,
    HighBit: 15,
    PixelRepresentation: 0,
  });

  const metadataProvider = {
    get(moduleType, imageId) {
      const sliceIndex = imageIds.indexOf(imageId);
      if (sliceIndex === -1) {
        return undefined;
      }

      switch (moduleType) {
        case 'StudyData':
          return {
            StudyInstanceUID: STUDY_INSTANCE_UID,
            StudyDate: '20260101',
            StudyTime: '000000',
            StudyID: '1',
            AccessionNumber: '1',
            PatientName: 'Test^Patient',
            PatientID: 'TEST',
            PatientBirthDate: '',
            PatientSex: 'O',
            ReferringPhysicianName: '',
          };
        case 'SeriesData':
          return {
            StudyInstanceUID: STUDY_INSTANCE_UID,
            SeriesInstanceUID: SERIES_INSTANCE_UID,
            Modality: 'CT',
            SeriesNumber: '1',
            SeriesDate: '20260101',
            SeriesTime: '000000',
          };
        case 'ImageData':
        case 'instance':
          return instanceForSlice(sliceIndex);
        case 'imagePlaneModule': {
          const orientation = orientationForSlice(sliceIndex) ?? [
            1, 0, 0, 0, 1, 0,
          ];
          const [rowPixelSpacing, columnPixelSpacing] = pixelSpacingForSlice(
            sliceIndex
          ) ?? [1, 1];
          const plane = {
            imagePositionPatient: positionForSlice(sliceIndex),
            imageOrientationPatient: orientation,
            rowCosines: orientation.slice(0, 3),
            columnCosines: orientation.slice(3, 6),
            pixelSpacing: [rowPixelSpacing, columnPixelSpacing],
            rowPixelSpacing,
            columnPixelSpacing,
            sliceThickness: sliceThicknessForSlice(sliceIndex),
            rows,
            columns,
            frameOfReferenceUID: FRAME_OF_REFERENCE_UID,
          };
          const defaultOrientation = !orientationForSlice(sliceIndex);
          Object.defineProperties(plane, {
            usingDefaultValues: {
              value: defaultOrientation || !pixelSpacingForSlice(sliceIndex),
            },
            isDefaultValueSetForRowCosine: { value: defaultOrientation },
            isDefaultValueSetForColumnCosine: { value: defaultOrientation },
          });
          return plane;
        }
        case 'generalSeriesModule':
          return {
            seriesInstanceUID: SERIES_INSTANCE_UID,
            studyInstanceUID: STUDY_INSTANCE_UID,
            modality: 'CT',
          };
        case 'generalImageModule':
          return {
            sopInstanceUID: sopInstanceUidForSlice(sliceIndex),
          };
        default:
          return undefined;
      }
    },
  };

  return { imageIds, images, metadataProvider };
}

/**
 * Builds a labelmap3D in the shape the export examples produce, from a map of
 * sliceIndex -> flat pixel values (length ROWS * COLUMNS).
 */
function buildLabelmap3D(sliceCount, pixelValuesBySlice, options = {}) {
  const { SegmentArray = Uint8Array } = options;
  const labelmaps2D = new Array(sliceCount);
  const allSegments = new Set();

  Object.entries(pixelValuesBySlice).forEach(([sliceIndex, pixelValues]) => {
    const segmentsOnLabelmap = Array.from(
      new Set(pixelValues.filter((value) => value !== 0))
    );
    segmentsOnLabelmap.forEach((segment) => allSegments.add(segment));
    labelmaps2D[Number(sliceIndex)] = {
      pixelData: SegmentArray.from(pixelValues),
      rows: ROWS,
      columns: COLUMNS,
      segmentsOnLabelmap,
    };
  });

  const labelmap3D = {
    segmentsOnLabelmap: Array.from(allSegments),
    metadata: [],
    labelmaps2D,
  };

  allSegments.forEach((segmentIndex) => {
    labelmap3D.metadata[segmentIndex] = {
      SegmentNumber: String(segmentIndex),
      SegmentLabel: `Segment ${segmentIndex}`,
      SegmentAlgorithmType: 'MANUAL',
      SegmentAlgorithmName: 'Test',
      SegmentedPropertyCategoryCodeSequence: {
        CodeValue: 'T-D0050',
        CodingSchemeDesignator: 'SRT',
        CodeMeaning: 'Tissue',
      },
      SegmentedPropertyTypeCodeSequence: {
        CodeValue: 'T-D0050',
        CodingSchemeDesignator: 'SRT',
        CodeMeaning: 'Tissue',
      },
    };
  });

  return labelmap3D;
}

/**
 * Serializes the dataset returned by generateSegmentation to a Part 10 buffer,
 * exactly as a store/download flow would.
 */
function datasetToPart10Buffer(dataset) {
  const meta = {
    MediaStorageSOPClassUID: dataset.SOPClassUID,
    MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
    TransferSyntaxUID: dataset._meta.TransferSyntaxUID.Value[0],
    ImplementationClassUID: '1.2.3.4',
  };

  const dicomDict = new DicomDict(
    DicomMetaDictionary.denaturalizeDataset(meta)
  );
  dicomDict.dict = DicomMetaDictionary.denaturalizeDataset(dataset);
  return dicomDict.write();
}

const ROW_COSINES = [1, 0, 0];
const COLUMN_COSINES = [0, 1, 0];
const negate = (v) => vec3.negate([0, 0, 0], v);

/**
 * Every way a SEG frame can share the plane and pixel grid of an axial source
 * with IOP (ROW_COSINES, COLUMN_COSINES), as [name, segRow, segColumn].
 * See https://github.com/cornerstonejs/cornerstone3D/issues/2959
 */
const IN_PLANE_ORIENTATIONS = [
  ['identity', ROW_COSINES, COLUMN_COSINES],
  ['flipped rows', ROW_COSINES, negate(COLUMN_COSINES)],
  ['flipped columns', negate(ROW_COSINES), COLUMN_COSINES],
  ['rotated 90 degrees', COLUMN_COSINES, negate(ROW_COSINES)],
  ['transposed', COLUMN_COSINES, ROW_COSINES],
  ['anti-transposed', negate(COLUMN_COSINES), negate(ROW_COSINES)],
  ['rotated 180 degrees', negate(ROW_COSINES), negate(COLUMN_COSINES)],
  ['rotated 270 degrees', negate(COLUMN_COSINES), ROW_COSINES],
];

/**
 * Samples a source slice onto a SEG frame with the given row and column
 * cosines, as an encoder that writes that orientation would. Source pixel
 * (row i, column j) is at world (j, i, 0), with unit spacing.
 *
 * @returns `{ rows, columns, values, origin }`: the SEG frame size, its pixel
 *   values in row-major order, and its in-plane ImagePositionPatient.
 */
function sampleSegFrame(
  sourceRows,
  sourceColumns,
  sourceValue,
  segRow,
  segColumn
) {
  const extent = [sourceColumns - 1, sourceRows - 1, 0];
  const corners = [[0, 0, 0], [extent[0], 0, 0], [0, extent[1], 0], extent];
  const columns = Math.abs(vec3.dot(segRow, extent)) + 1;
  const rows = Math.abs(vec3.dot(segColumn, extent)) + 1;
  // The SEG origin is the corner that comes first along both SEG axes.
  const rowStart = Math.min(...corners.map((p) => vec3.dot(p, segRow)));
  const columnStart = Math.min(...corners.map((p) => vec3.dot(p, segColumn)));

  const values = [];
  const world = [0, 0, 0];
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < columns; j++) {
      vec3.scale(world, segRow, rowStart + j);
      vec3.scaleAndAdd(world, world, segColumn, columnStart + i);
      values.push(sourceValue(world[1], world[0]));
    }
  }

  const origin = vec3.scale([0, 0, 0], segRow, rowStart);
  vec3.scaleAndAdd(origin, origin, segColumn, columnStart);

  return { rows, columns, values, origin };
}

const MULTIFRAME_SOP_INSTANCE_UID = '1.2.826.0.1.3680043.8.498.200';
const ENHANCED_CT_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.2.1';
const SECONDARY_CAPTURE_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.7';

const MULTIFRAME_IMAGE_IDS = {
  wadors: (frame) =>
    `wadors:https://x/studies/1/series/2/instances/${MULTIFRAME_SOP_INSTANCE_UID}/frames/${frame}`,
  wadouri: (frame) => `wadouri:https://x/mf.dcm?frame=${frame}`,
  custom: (frame) => `custom:mf-${frame}`,
};

/**
 * A source for the SEG round trip, built on {@link makeReferencedStack}.
 *
 * - `layout`: `'stack'` (one single-frame instance per slice) or `'multiframe'`
 *   (one instance; slice i is frame i + 1).
 * - `scheme`: for a multiframe, `'wadors'` (the default, `/frames/N`),
 *   `'wadouri'` (`?frame=N`) or `'custom'` (the frame number only in the frame
 *   module). For a stack, `'wadors'` gives `…/frames/1` imageIds; the default
 *   is `ctstack:` imageIds with no frame number.
 * - `order`: `'frame'`, or `'reversed'` for a stack in reverse frame order.
 * - `plane`: `false` gives a secondary capture with no plane and no Frame of
 *   Reference.
 * - `frameModuleFrame(slice)`: overrides the frame module frame number, for a
 *   data source that does not give the true frame.
 *
 * `sliceIds[i]` is the imageId of slice i; `imageIds` is in stack order.
 */
function makeReferencedSource(sliceCount, options = {}) {
  const {
    layout = 'stack',
    scheme,
    order = 'frame',
    plane = true,
    frameModuleFrame = (slice) => slice + 1,
  } = options;
  const base = makeReferencedStack(sliceCount, options);
  const multiframe = layout === 'multiframe';
  const sliceIds = base.imageIds.map((imageId, slice) => {
    if (multiframe) {
      return MULTIFRAME_IMAGE_IDS[scheme ?? 'wadors'](slice + 1);
    }
    return scheme === 'wadors'
      ? `wadors:https://x/studies/1/series/2/instances/${sopInstanceUidForSlice(slice)}/frames/1`
      : imageId;
  });

  const metadataProvider = {
    get(type, imageId) {
      const slice = sliceIds.indexOf(imageId);
      if (slice === -1) {
        return undefined;
      }
      const value = base.metadataProvider.get(type, base.imageIds[slice]);
      if (!plane) {
        if (type === 'imagePlaneModule') {
          return undefined;
        }
        if (type === 'instance' || type === 'ImageData') {
          const {
            ImagePositionPatient,
            ImageOrientationPatient,
            FrameOfReferenceUID,
            PixelSpacing,
            SliceThickness,
            ...rest
          } = value;
          return {
            ...rest,
            SOPClassUID: SECONDARY_CAPTURE_SOP_CLASS_UID,
            Modality: 'OT',
          };
        }
      }
      if (!multiframe) {
        return value;
      }
      if (type === 'generalImageModule') {
        return { sopInstanceUID: MULTIFRAME_SOP_INSTANCE_UID };
      }
      if (type === 'instance' || type === 'ImageData') {
        return {
          ...value,
          SOPInstanceUID: MULTIFRAME_SOP_INSTANCE_UID,
          SOPClassUID: plane
            ? ENHANCED_CT_SOP_CLASS_UID
            : SECONDARY_CAPTURE_SOP_CLASS_UID,
          NumberOfFrames: sliceCount,
        };
      }
      if (type === 'frameModule') {
        return {
          frameNumber: frameModuleFrame(slice),
          numberOfFrames: sliceCount,
        };
      }
      return value;
    },
  };

  const imageIds = order === 'reversed' ? [...sliceIds].reverse() : sliceIds;
  const toImage = (imageId) => ({
    imageId,
    voxelManager: {
      getScalarData: () => new Uint16Array(PIXELS_PER_SLICE),
    },
  });

  return {
    sliceIds,
    imageIds,
    sliceImages: sliceIds.map(toImage),
    metadataProvider,
    sopInstanceUid: (slice) =>
      multiframe ? MULTIFRAME_SOP_INSTANCE_UID : sopInstanceUidForSlice(slice),
  };
}

/** First item whether the attribute is a single item or an item array. */
function firstItem(sequence) {
  return Array.isArray(sequence) ? sequence[0] : sequence;
}

/** The frame's DerivationImageSequence source reference. */
function getFrameSourceReference(perFrameGroup) {
  const derivation = firstItem(perFrameGroup?.DerivationImageSequence);
  return firstItem(derivation?.SourceImageSequence);
}

module.exports = {
  ROWS,
  COLUMNS,
  PIXELS_PER_SLICE,
  CT_SOP_CLASS_UID,
  LABELMAP_SEG_SOP_CLASS_UID,
  BINARY_SEG_SOP_CLASS_UID,
  RLE_LOSSLESS_TRANSFER_SYNTAX_UID,
  SERIES_INSTANCE_UID,
  FRAME_OF_REFERENCE_UID,
  IN_PLANE_ORIENTATIONS,
  sampleSegFrame,
  sopInstanceUidForSlice,
  imageIdForSlice,
  makeReferencedStack,
  makeReferencedSource,
  buildLabelmap3D,
  datasetToPart10Buffer,
  firstItem,
  getFrameSourceReference,
};
