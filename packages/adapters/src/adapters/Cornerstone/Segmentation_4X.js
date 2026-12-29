import {
  data as dcmjsData,
  utilities,
  normalizers,
  derivations,
} from '@dcmjs-org/dcmjs';
import { log, DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage } from '@dcmjs-org/legacy';
import ndarray from 'ndarray';
import { vec3 } from 'gl-matrix';
import getDatasetsFromImages from '../helpers/getDatasetsFromImages';
import { stripPrivateTags } from '../helpers/stripPrivateTags';
import { toArray } from '../helpers/toArray';
import { getWriterHeader } from '../../utilities/getWriterHeader';
import checkOrientation from '../helpers/checkOrientation';
import { utilities as csUtilities } from '@cornerstonejs/core';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import {
  applyPerFrameFunctionalGroups,
  buildSopUIDImageIdIndexMap,
  getReferencedSourceImageSequenceItems,
  setPlaneOrientations,
} from '../Cornerstone3D/Segmentation/perFrameFunctionalGroups';
import { getSourceFrame } from '../Cornerstone3D/Segmentation/sourceFrame';
import {
  encodeFramesToTransferSyntax,
  getBitmapFramesFromDataset,
  RLE_LOSSLESS_TRANSFER_SYNTAX_UID as RLE_TS_UID,
} from '../Cornerstone3D/encodePixelData';

import { Events } from '../enums';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.adaptersLog.getLogger(
  'Cornerstone.Segmentation_4X'
);

const { BitArray } = dcmjsData;

const { Normalizer } = normalizers;
const { Segmentation: SegmentationDerivation } = derivations;
const { encode, decode } = utilities.compression;
const RLE_LOSSLESS_TRANSFER_SYNTAX_UID = '1.2.840.10008.1.2.5';
const EXPLICIT_VR_LITTLE_ENDIAN_TRANSFER_SYNTAX_UID = '1.2.840.10008.1.2.1';

/**
 *
 * @typedef {Object} BrushData
 * @property {Object} toolState - The cornerstoneTools global toolState.
 * @property {Object[]} segments - The cornerstoneTools segment metadata that corresponds to the
 *                                 seriesInstanceUid.
 */
const generateSegmentationDefaultOptions = {
  includeSliceSpacing: true,
  transferSyntaxUid: RLE_LOSSLESS_TRANSFER_SYNTAX_UID,
};

/**
 * generateSegmentation - Generates cornerstoneTools brush data, given a stack of
 * imageIds, images and the cornerstoneTools brushData.
 *
 * @param  {object[]} images An array of cornerstone images that contain the source
 *                           data under `image.data.byteArray.buffer`.
 * @param  {Object|Object[]} inputLabelmaps3D The cornerstone `Labelmap3D` object, or an array of objects.
 * @param  {Object} userOptions Options to pass to the segmentation derivation and `fillSegmentation`.
 * @returns {Blob}
 */
export function generateSegmentation(
  images,
  inputLabelmaps3D,
  userOptions = {}
) {
  const isMultiframe = isMultiframeImage(images[0]);
  const segmentation = _createSegFromImages(images, isMultiframe, userOptions);

  return fillSegmentation(segmentation, inputLabelmaps3D, userOptions);
}

/**
 * Logs one warning for the SEG frames whose source image has no position or
 * no orientation. Such a frame keeps the plane value that dcmjs gave it.
 */
function warnMissingPlanes(frameDescriptors, getSource) {
  const missing = { position: [], orientation: [] };
  frameDescriptors.forEach((desc, frameIndex) => {
    const source = getSource(desc.sourceFrameIndex);
    Object.keys(missing).forEach((key) => {
      if (!source[key]) {
        missing[key].push(frameIndex + 1);
      }
    });
  });

  const details = [
    ['ImagePositionPatient', missing.position],
    ['ImageOrientationPatient', missing.orientation],
  ]
    .filter(([, frames]) => frames.length)
    .map(([name, frames]) => `no ${name} for SEG frames ${frames.join(', ')}`);
  if (details.length) {
    cs3dLogger.warn(
      `The source images have ${details.join('; ')}. These frames keep the ` +
        `values that dcmjs gave them, which can be those of other source images.`
    );
  }
}

/**
 * The segment index of a voxel value of one labelmap3D. A value that is not in
 * `labelmap3D.labelToSegmentIndex` is its own segment index.
 */
export function getSegmentIndexForLabel(labelmap3D, labelValue) {
  return labelmap3D?.labelToSegmentIndex?.[labelValue] ?? labelValue;
}

/**
 * The set of non-zero segment values actually present in a frame's pixel data,
 * collected in a single pass. `segmentsOnLabelmap` can be stale, so presence is
 * verified against the pixels — but once per frame, not with one full-frame
 * scan per listed segment.
 */
function segmentsPresentInFrame(pixelData) {
  const presentSegments = new Set();

  if (!pixelData) {
    return presentSegments;
  }

  for (let i = 0; i < pixelData.length; i++) {
    const value = pixelData[i];

    if (value !== 0) {
      presentSegments.add(value);
    }
  }

  return presentSegments;
}

/**
 * Fills a given segmentation object with data from the input labelmaps3D
 *
 * @param segmentation - The segmentation object to be filled.
 * @param inputLabelmaps3D - An array of 3D labelmaps, or a single 3D labelmap.
 *   The voxels of a labelmap3D hold label values. `labelToSegmentIndex` maps a
 *   label value to its segment index, for a layer that stores a segment under
 *   another label value; a value that is not in the map is its own segment
 *   index. `segmentsOnLabelmap` of each labelmap2D lists label values. Two
 *   label values with the same segment index, in one labelmap3D or in two,
 *   give one SEG segment.
 * @param userOptions - Optional configuration settings. Will override the default options.
 *   - `transferSyntaxUid` — the output transfer syntax. Defaults to RLE Lossless
 *     (`1.2.840.10008.1.2.5`); Explicit VR Little Endian
 *     (`1.2.840.10008.1.2.1`) is also supported. Any other value throws.
 *   - `rleEncode` — **obsolete / ignored.** This option is no longer read. It
 *     never worked correctly in prior versions (the old path did not produce a
 *     valid RLE-encoded SEG), so it has been dropped rather than fixed. RLE
 *     output is now selected via `transferSyntaxUid` (RLE Lossless is the
 *     default), and encoding is handled by `encodeFramesToTransferSyntax`.
 * @param images - The source images, in the order of the derived frames.
 * @param metadata - A metadata provider for the `imageId` of each image.
 *
 * With `images` and `metadata`, each SEG frame gets the source reference, the
 * position, orientation and pixel measures of its own source image. dcmjs
 * gives a frame the position of the referenced multiframe frame with the
 * same index, but sorts that multiframe by position, so for a stack in the
 * other scan direction the frame gets the mirrored slice's position. It also
 * writes one shared orientation, from one source image. A frame without a
 * source SOP Instance UID throws, so that the per-frame groups always match
 * the PixelData frames. Without `images` or `metadata`, as from the legacy
 * `generateSegmentation`, the frames keep the planes of dcmjs.
 *
 * @returns {object} The filled segmentation object.
 */
export function fillSegmentation(
  segmentation,
  inputLabelmaps3D,
  userOptions = {},
  images = [],
  metadata = null
) {
  const options = Object.assign(
    {},
    generateSegmentationDefaultOptions,
    userOptions
  );

  // Use another variable so we don't redefine labelmaps3D.
  const labelmaps3D = Array.isArray(inputLabelmaps3D)
    ? inputLabelmaps3D
    : [inputLabelmaps3D];

  const frameDescriptors = [];
  const entriesBySegmentIndex = new Map();

  for (
    let labelmapIndex = 0;
    labelmapIndex < labelmaps3D.length;
    labelmapIndex++
  ) {
    const labelmap3D = labelmaps3D[labelmapIndex];
    const { labelmaps2D, metadata: segmentMetadata } = labelmap3D;

    for (let i = 0; i < labelmaps2D.length; i++) {
      const labelmap2D = labelmaps2D[i];

      if (!labelmap2D) {
        continue;
      }

      const { segmentsOnLabelmap } = labelmap2D;

      segmentsPresentInFrame(labelmap2D.pixelData).forEach((labelValue) => {
        const segmentIndex = getSegmentIndexForLabel(labelmap3D, labelValue);

        if (
          !segmentMetadata[segmentIndex] ||
          !segmentsOnLabelmap.includes(labelValue)
        ) {
          return;
        }

        if (!entriesBySegmentIndex.has(segmentIndex)) {
          entriesBySegmentIndex.set(segmentIndex, {
            segmentIndex,
            metadata: segmentMetadata[segmentIndex],
            sources: [],
            frameIndices: new Set(),
          });
        }
        const entry = entriesBySegmentIndex.get(segmentIndex);
        if (
          !entry.sources.some(
            (source) =>
              source.labelmap3D === labelmap3D &&
              source.labelValue === labelValue
          )
        ) {
          entry.sources.push({ labelmap3D, labelValue });
        }
        entry.frameIndices.add(i);
      });
    }
  }

  // dcmjs numbers the segments in the order they are added.
  const segmentEntries = [...entriesBySegmentIndex.values()].sort(
    (a, b) => a.segmentIndex - b.segmentIndex
  );

  const numberOfFrames = segmentEntries.reduce(
    (total, entry) => total + entry.frameIndices.size,
    0
  );

  if (numberOfFrames === 0) {
    throw new Error('No non-empty segmentation frames found for SEG export');
  }

  segmentation.setNumberOfFrames(numberOfFrames);

  const firstSegmentNumber =
    (segmentation.dataset.SegmentSequence?.length ?? 0) + 1;

  segmentEntries.forEach((entry, entryIndex) => {
    const referencedFrameIndicies = [...entry.frameIndices].sort(
      (a, b) => a - b
    );
    const { labelmaps, labelValue } = _getSegmentLabelmaps(
      entry.sources,
      referencedFrameIndicies
    );

    // Frame numbers start from 1.
    const referencedFrameNumbers = referencedFrameIndicies.map(
      (element) => element + 1
    );

    segmentation.addSegmentFromLabelmap(
      entry.metadata,
      labelmaps,
      labelValue,
      referencedFrameNumbers
    );

    const referencedSegmentNumber = firstSegmentNumber + entryIndex;

    referencedFrameNumbers.forEach((frameNumber) => {
      frameDescriptors.push({
        referencedSegmentNumber,
        sourceFrameIndex: frameNumber - 1,
      });
    });
  });

  if (frameDescriptors.length && images?.length && metadata) {
    const sourceImageSequenceItems = getReferencedSourceImageSequenceItems(
      images,
      metadata
    );
    // dcmjs uses one source's Pixel Spacing and the gap between planes as
    // Slice Thickness. Keep its values only where the source has none.
    const shared = toArray(
      segmentation.dataset.SharedFunctionalGroupsSequence
    )[0];
    const derived = toArray(shared?.PixelMeasuresSequence)[0];
    // Read each source image one time, also when it holds many segments.
    const sources = new Map();
    const getSource = (sourceFrameIndex) => {
      if (!sources.has(sourceFrameIndex)) {
        const frame = getSourceFrame(images[sourceFrameIndex], metadata, true);
        const measures = { ...derived };
        if (frame.pixelSpacing) {
          measures.PixelSpacing = frame.pixelSpacing;
        }
        if (frame.sliceThickness !== undefined) {
          measures.SliceThickness = frame.sliceThickness;
        }
        sources.set(sourceFrameIndex, {
          ...frame,
          pixelMeasuresSequence: Object.keys(measures).length
            ? measures
            : undefined,
          sourceImageSequenceItem: sourceImageSequenceItems[sourceFrameIndex],
        });
      }
      return sources.get(sourceFrameIndex);
    };

    const perFrameInputs = frameDescriptors.map((desc) => {
      const { position, pixelMeasuresSequence, sourceImageSequenceItem } =
        getSource(desc.sourceFrameIndex);

      // Throw, so that the per-frame groups always match the PixelData frames.
      if (!sourceImageSequenceItem?.ReferencedSOPInstanceUID) {
        throw new Error(
          `Cannot resolve a source ReferencedSOPInstanceUID for SEG frame ` +
            `(sourceFrameIndex ${desc.sourceFrameIndex}, segment ` +
            `${desc.referencedSegmentNumber}). Refusing to write a SEG with ` +
            `unreliable source image references.`
        );
      }

      return {
        referencedSegmentNumber: desc.referencedSegmentNumber,
        sourceImageSequenceItem,
        pixelMeasuresSequence,
        planePositionSequence: position
          ? { ImagePositionPatient: position }
          : undefined,
      };
    });

    applyPerFrameFunctionalGroups(segmentation.dataset, perFrameInputs);
    setPlaneOrientations(
      segmentation.dataset,
      frameDescriptors.map(
        (desc) => getSource(desc.sourceFrameIndex).orientation
      )
    );
    warnMissingPlanes(frameDescriptors, getSource);
  }
  const transferSyntaxUid =
    options.transferSyntaxUid ??
    options.transferSyntaxUID ??
    RLE_LOSSLESS_TRANSFER_SYNTAX_UID;

  if (transferSyntaxUid === RLE_LOSSLESS_TRANSFER_SYNTAX_UID) {
    const isBinaryBitmap =
      segmentation.dataset.SegmentationType === 'BINARY' &&
      Number(segmentation.dataset.BitsAllocated) === 1;

    if (isBinaryBitmap) {
      segmentation.bitPackPixelData();
      const { frames, bitsAllocated } = getBitmapFramesFromDataset(
        segmentation.dataset
      );
      const { pixelData, pixelDataVR } = encodeFramesToTransferSyntax({
        transferSyntaxUID: RLE_TS_UID,
        frames,
        bitsAllocated,
        columns: Number(segmentation.dataset.Columns) || undefined,
      });

      segmentation.dataset.PixelData = pixelData;
      segmentation.dataset._vrMap.PixelData = pixelDataVR;
      if (!options.skipTransferSyntaxMeta) {
        segmentation.dataset._meta.TransferSyntaxUID = {
          Value: [RLE_LOSSLESS_TRANSFER_SYNTAX_UID],
          vr: 'UI',
        };
      }
      segmentation.dataset.SpecificCharacterSet = 'ISO_IR 192';
    } else {
      const rleEncodedFrames = encode(
        segmentation.dataset.PixelData,
        numberOfFrames,
        segmentation.dataset.Rows,
        segmentation.dataset.Columns
      );

      // Fractional/8-bit labelmaps: legacy dcmjs row RLE (not valid for 1-bit packed binary).
      segmentation.assignToDataset({
        BitsAllocated: '8',
        BitsStored: '8',
        HighBit: '7',
        SegmentationType: 'FRACTIONAL',
        SegmentationFractionalType: 'PROBABILITY',
        MaximumFractionalValue: '255',
      });

      if (!options.skipTransferSyntaxMeta) {
        segmentation.dataset._meta.TransferSyntaxUID = {
          Value: [RLE_LOSSLESS_TRANSFER_SYNTAX_UID],
          vr: 'UI',
        };
      }
      segmentation.dataset.SpecificCharacterSet = 'ISO_IR 192';
      segmentation.dataset._vrMap.PixelData = 'OB';
      segmentation.dataset.PixelData = rleEncodedFrames;
    }
  } else if (
    transferSyntaxUid === EXPLICIT_VR_LITTLE_ENDIAN_TRANSFER_SYNTAX_UID
  ) {
    // For explicit VR little endian, at least bitpack the data.
    segmentation.bitPackPixelData();
    if (!options.skipTransferSyntaxMeta) {
      segmentation.dataset._meta.TransferSyntaxUID = {
        Value: [EXPLICIT_VR_LITTLE_ENDIAN_TRANSFER_SYNTAX_UID],
        vr: 'UI',
      };
    }
  } else {
    throw new Error(
      `Unsupported SEG transfer syntax: ${transferSyntaxUid}. ` +
        `Supported: ${RLE_LOSSLESS_TRANSFER_SYNTAX_UID}, ${EXPLICIT_VR_LITTLE_ENDIAN_TRANSFER_SYNTAX_UID}`
    );
  }

  return segmentation;
}

/**
 * The frames of one SEG segment and the value that marks the segment in them.
 * A segment with one source uses the frames of its labelmap3D. A segment with
 * more sources gets new binary frames, with 1 where any source has its label
 * value.
 */
function _getSegmentLabelmaps(sources, referencedFrameIndicies) {
  if (sources.length === 1) {
    const [{ labelmap3D, labelValue }] = sources;
    return {
      labelmaps: _getLabelmapsFromReferencedFrameIndicies(
        labelmap3D,
        referencedFrameIndicies
      ),
      labelValue,
    };
  }

  const labelmaps = referencedFrameIndicies.map((frameIndex) => {
    let merged;
    sources.forEach(({ labelmap3D, labelValue }) => {
      const pixelData = labelmap3D.labelmaps2D[frameIndex]?.pixelData;
      if (!pixelData) {
        return;
      }
      merged ||= new Uint8Array(pixelData.length);
      for (let i = 0; i < pixelData.length; i++) {
        if (pixelData[i] === labelValue) {
          merged[i] = 1;
        }
      }
    });
    return merged;
  });

  return { labelmaps, labelValue: 1 };
}

export function _getLabelmapsFromReferencedFrameIndicies(
  labelmap3D,
  referencedFrameIndicies
) {
  const { labelmaps2D } = labelmap3D;

  const labelmaps = [];

  for (let i = 0; i < referencedFrameIndicies.length; i++) {
    const frame = referencedFrameIndicies[i];

    labelmaps.push(labelmaps2D[frame].pixelData);
  }

  return labelmaps;
}

/**
 * _createSegFromImages - description
 *
 * @param  {Object[]} images    An array of the cornerstone image objects.
 * @param  {Boolean} isMultiframe Whether the images are multiframe.
 * @returns {Object}              The Seg derived dataSet.
 */
export function _createSegFromImages(
  images,
  isMultiframe,
  options = { includeSliceSpacing: true }
) {
  const multiframe = getDatasetsFromImages(images, isMultiframe);

  const seg = new SegmentationDerivation([multiframe], {
    ...options,
    ...getWriterHeader(options),
  });
  // The derivation copies the source shared group; vendor private data can hold PHI.
  stripPrivateTags(seg.dataset.SharedFunctionalGroupsSequence);
  return seg;
}

/**
 * generateToolState - Given a set of cornerstoneTools imageIds and a Segmentation buffer,
 * derive cornerstoneTools toolState and brush metadata.
 *
 * @param  {string[]} referencedImageIds - An array for referenced image imageIds.
 * @param  {ArrayBuffer} arrayBuffer - The SEG arrayBuffer.
 * @param  {*} metadataProvider.
 * @param  {Object} options - Options object.
 *
 * @return {[]ArrayBuffer}a list of array buffer for each labelMap
 * @return {Object} an object from which the segment metadata can be derived
 * @return {[][][]} 2D list containing the track of segments per frame
 * @return {[][][]} 3D list containing the track of segments per frame for each labelMap
 *                  (available only for the overlapping case).
 */
export async function generateToolState(
  referencedImageIds,
  arrayBuffer,
  metadataProvider,
  options
) {
  const {
    skipOverlapping = false,
    tolerance = 1e-3,
    TypedArrayConstructor = Uint8Array,
    maxBytesPerChunk = 199000000,
    eventTarget = null,
    triggerEvent = null,
  } = options;
  const dicomData = DicomMessage.readFile(arrayBuffer);
  const dataset = DicomMetaDictionary.naturalizeDataset(dicomData.dict);
  dataset._meta = DicomMetaDictionary.namifyDataset(dicomData.meta);
  const multiframe = Normalizer.normalizeToDataset([dataset]);

  const imagePlaneModule = metadataProvider.get(
    'imagePlaneModule',
    referencedImageIds[0]
  );

  const generalSeriesModule = metadataProvider.get(
    'generalSeriesModule',
    referencedImageIds[0]
  );

  const SeriesInstanceUID = generalSeriesModule.seriesInstanceUID;

  if (!imagePlaneModule) {
    cs3dLogger.warn('Insufficient metadata, imagePlaneModule missing.');
  }

  const ImageOrientationPatient = Array.isArray(imagePlaneModule.rowCosines)
    ? [...imagePlaneModule.rowCosines, ...imagePlaneModule.columnCosines]
    : [
        imagePlaneModule.rowCosines.x,
        imagePlaneModule.rowCosines.y,
        imagePlaneModule.rowCosines.z,
        imagePlaneModule.columnCosines.x,
        imagePlaneModule.columnCosines.y,
        imagePlaneModule.columnCosines.z,
      ];

  // Get IOP from ref series, compute supported orientations:
  const validOrientations = getValidOrientations(ImageOrientationPatient);

  const sliceLength = multiframe.Columns * multiframe.Rows;
  const segMetadata = getSegmentMetadata(multiframe, SeriesInstanceUID);

  const TransferSyntaxUID = multiframe._meta.TransferSyntaxUID.Value[0];

  let pixelData;
  let pixelDataChunks;

  if (TransferSyntaxUID === '1.2.840.10008.1.2.5') {
    const rleEncodedFrames = Array.isArray(multiframe.PixelData)
      ? multiframe.PixelData
      : [multiframe.PixelData];

    pixelData = decode(rleEncodedFrames, multiframe.Rows, multiframe.Columns);

    if (multiframe.BitsStored === 1) {
      cs3dLogger.warn('No implementation for rle + bitbacking.');

      return;
    }

    // Todo: need to test this with rle data
    pixelDataChunks = [pixelData];
  } else {
    pixelDataChunks = unpackPixelData(multiframe, { maxBytesPerChunk });

    if (!pixelDataChunks) {
      throw new Error('Fractional segmentations are not yet supported');
    }
  }

  const orientation = checkOrientation(
    multiframe,
    validOrientations,
    [
      imagePlaneModule.rows,
      imagePlaneModule.columns,
      referencedImageIds.length,
    ],
    tolerance
  );

  const sopUIDImageIdIndexMap = buildSopUIDImageIdIndexMap(
    referencedImageIds,
    metadataProvider
  );

  let overlapping = false;
  if (!skipOverlapping) {
    overlapping = checkSEGsOverlapping(
      pixelDataChunks,
      multiframe,
      referencedImageIds,
      validOrientations,
      metadataProvider,
      tolerance,
      TypedArrayConstructor,
      sopUIDImageIdIndexMap
    );
  }

  let insertFunction;

  switch (orientation) {
    case 'Planar':
      if (overlapping) {
        insertFunction = insertOverlappingPixelDataPlanar;
      } else {
        insertFunction = insertPixelDataPlanar;
      }
      break;
    case 'Perpendicular':
      //insertFunction = insertPixelDataPerpendicular;
      throw new Error(
        'Segmentations orthogonal to the acquisition plane of the source data are not yet supported.'
      );
    case 'Oblique':
      throw new Error(
        'Segmentations oblique to the acquisition plane of the source data are not yet supported.'
      );
  }

  /* if SEGs are overlapping:
    1) the labelmapBuffer will contain M volumes which have non-overlapping segments;
    2) segmentsOnFrame will have M * numberOfFrames values to track in which labelMap are the segments;
    3) insertFunction will return the number of LabelMaps
    4) generateToolState return is an array*/

  const segmentsOnFrameArray = [];
  segmentsOnFrameArray[0] = [];
  const segmentsOnFrame = [];

  const arrayBufferLength =
    sliceLength *
    referencedImageIds.length *
    TypedArrayConstructor.BYTES_PER_ELEMENT;
  const labelmapBufferArray = [];
  labelmapBufferArray[0] = new ArrayBuffer(arrayBufferLength);

  // Pre-compute the indices and metadata so that we don't have to call
  // a function for each imageId in the for loop.
  const imageIdMaps = referencedImageIds.reduce(
    (acc, curr, index) => {
      acc.indices[curr] = index;
      acc.metadata[curr] = metadataProvider.get('instance', curr);
      return acc;
    },
    { indices: {}, metadata: {} }
  );

  // This is the centroid calculation for each segment Index, the data structure
  // is a Map with key = segmentIndex and value = {imageIdIndex: centroid, ...}
  // later on we will use this data structure to calculate the centroid of the
  // segment in the labelmapBuffer
  const segmentsPixelIndices = new Map();

  const overlappingSegments = await insertFunction(
    segmentsOnFrame,
    segmentsOnFrameArray,
    labelmapBufferArray,
    pixelDataChunks,
    multiframe,
    referencedImageIds,
    validOrientations,
    metadataProvider,
    tolerance,
    TypedArrayConstructor,
    segmentsPixelIndices,
    sopUIDImageIdIndexMap,
    imageIdMaps,
    eventTarget,
    triggerEvent
  );

  // calculate the centroid of each segment
  const centroidXYZ = new Map();

  segmentsPixelIndices.forEach((imageIdIndexBufferIndex, segmentIndex) => {
    const centroids = calculateCentroid(
      imageIdIndexBufferIndex,
      multiframe,
      metadataProvider,
      referencedImageIds
    );

    centroidXYZ.set(segmentIndex, centroids);
  });

  return {
    labelmapBufferArray,
    segMetadata,
    segmentsOnFrame,
    segmentsOnFrameArray,
    centroids: centroidXYZ,
    overlappingSegments,
  };
}

// function insertPixelDataPerpendicular(
//     segmentsOnFrame,
//     labelmapBuffer,
//     pixelData,
//     multiframe,
//     imageIds,
//     validOrientations,
//     metadataProvider
// ) {
//     const {
//         SharedFunctionalGroupsSequence,
//         PerFrameFunctionalGroupsSequence,
//         Rows,
//         Columns
//     } = multiframe;

//     const firstImagePlaneModule = metadataProvider.get(
//         "imagePlaneModule",
//         imageIds[0]
//     );

//     const lastImagePlaneModule = metadataProvider.get(
//         "imagePlaneModule",
//         imageIds[imageIds.length - 1]
//     );

//     const corners = [
//         ...getCorners(firstImagePlaneModule),
//         ...getCorners(lastImagePlaneModule)
//     ];

//     const indexToWorld = mat4.create();

//     const ippFirstFrame = firstImagePlaneModule.imagePositionPatient;
//     const rowCosines = Array.isArray(firstImagePlaneModule.rowCosines)
//         ? [...firstImagePlaneModule.rowCosines]
//         : [
//               firstImagePlaneModule.rowCosines.x,
//               firstImagePlaneModule.rowCosines.y,
//               firstImagePlaneModule.rowCosines.z
//           ];

//     const columnCosines = Array.isArray(firstImagePlaneModule.columnCosines)
//         ? [...firstImagePlaneModule.columnCosines]
//         : [
//               firstImagePlaneModule.columnCosines.x,
//               firstImagePlaneModule.columnCosines.y,
//               firstImagePlaneModule.columnCosines.z
//           ];

//     const { pixelSpacing } = firstImagePlaneModule;

//     mat4.set(
//         indexToWorld,
//         // Column 1
//         0,
//         0,
//         0,
//         ippFirstFrame[0],
//         // Column 2
//         0,
//         0,
//         0,
//         ippFirstFrame[1],
//         // Column 3
//         0,
//         0,
//         0,
//         ippFirstFrame[2],
//         // Column 4
//         0,
//         0,
//         0,
//         1
//     );

//     // TODO -> Get origin and (x,y,z) increments to build a translation matrix:
//     // TODO -> Equation C.7.6.2.1-1

//     // | cx*di rx* Xx 0 |  |x|
//     // | cy*di ry Xy 0 |  |y|
//     // | cz*di rz Xz 0 |  |z|
//     // | tx ty tz 1 |  |1|

//     // const [
//     //     0, 0 , 0 , 0,
//     //     0, 0 , 0 , 0,
//     //     0, 0 , 0 , 0,
//     //     ipp[0], ipp[1] , ipp[2] , 1,
//     // ]

//     // Each frame:

//     // Find which corner the first voxel lines up with (one of 8 corners.)

//     // Find how i,j,k orient with respect to source volume.
//     // Go through each frame, find location in source to start, and whether to increment +/ix,+/-y,+/-z
//     //   through each voxel.

//     // [1,0,0,0,1,0]

//     // const [

//     // ]

//     // Invert transformation matrix to get worldToIndex

//     // Apply world to index on each point to fill up the matrix.

//     // const sharedImageOrientationPatient = SharedFunctionalGroupsSequence.PlaneOrientationSequence
//     //     ? SharedFunctionalGroupsSequence.PlaneOrientationSequence
//     //           .ImageOrientationPatient
//     //     : undefined;
//     // const sliceLength = Columns * Rows;
// }

// function getCorners(imagePlaneModule) {

//     const {
//         rows,
//         columns,
//         rowCosines,
//         columnCosines,
//         imagePositionPatient: ipp,
//         rowPixelSpacing,
//         columnPixelSpacing
//     } = imagePlaneModule;

//     const rowLength = columns * columnPixelSpacing;
//     const columnLength = rows * rowPixelSpacing;

//     const entireRowVector = [
//         rowLength * columnCosines[0],
//         rowLength * columnCosines[1],
//         rowLength * columnCosines[2]
//     ];

//     const entireColumnVector = [
//         columnLength * rowCosines[0],
//         columnLength * rowCosines[1],
//         columnLength * rowCosines[2]
//     ];

//     const topLeft = [ipp[0], ipp[1], ipp[2]];
//     const topRight = [
//         topLeft[0] + entireRowVector[0],
//         topLeft[1] + entireRowVector[1],
//         topLeft[2] + entireRowVector[2]
//     ];
//     const bottomLeft = [
//         topLeft[0] + entireColumnVector[0],
//         topLeft[1] + entireColumnVector[1],
//         topLeft[2] + entireColumnVector[2]
//     ];

//     const bottomRight = [
//         bottomLeft[0] + entireRowVector[0],
//         bottomLeft[1] + entireRowVector[1],
//         bottomLeft[2] + entireRowVector[2]
//     ];

//     return [topLeft, topRight, bottomLeft, bottomRight];
// }

/**
 * Returns the first `SourceImageSequence` item of the first
 * `DerivationImageSequence` item of a functional group. Accepts the array and
 * the naturalized single-item forms of both sequences.
 */
function getSourceImageSequenceItem(functionalGroup) {
  return csUtilities.asArrayFirst(
    csUtilities.asArrayFirst(functionalGroup?.DerivationImageSequence)
      ?.SourceImageSequence
  );
}

/**
 * Returns the item of one SEG frame from the `SourceImageSequence` of the
 * shared functional group. A shared
 * functional group applies to every frame (PS3.3 C.7.6.16), so a single item
 * is the source of every frame. Several items map to the frames by position
 * only when the item count equals `NumberOfFrames`, as older dcmjs readers did.
 * Other counts give undefined, so that the geometry match can run.
 */
function getSourceImageSequenceItemByPosition(
  items,
  multiframe,
  frameSegment,
  sequenceName
) {
  if (!Array.isArray(items) || items.length === 1) {
    return csUtilities.asArrayFirst(items);
  }

  if (items.length !== Number(multiframe.NumberOfFrames)) {
    return undefined;
  }

  warnOnce(
    multiframe,
    `Mapping ${sequenceName} items to SEG frames by position.`
  );
  return items[frameSegment];
}

function getSharedSourceImageSequenceItem(multiframe, frameSegment) {
  return getSourceImageSequenceItemByPosition(
    csUtilities.asArrayFirst(
      getSharedFunctionalGroupsSequence(multiframe)?.DerivationImageSequence
    )?.SourceImageSequence,
    multiframe,
    frameSegment,
    'shared SourceImageSequence'
  );
}

/**
 * Rewrites the frame number of an imageId whose scheme holds the frame number
 * (`/frames/N`, `frame=N`, `wadouri:`, `dicomfile:`, `wadors:`). Returns
 * undefined for a scheme that does not hold the frame number.
 */
function rewriteFrameNumber(imageId, frameNumber) {
  if (imageId.includes('frames/')) {
    return imageId.replace(/frames\/\d+/, `frames/${frameNumber}`);
  }
  // dicomfile, wadouri and OHIF local imageIds use a 1-based ?frame= / &frame=.
  if (
    imageId.includes('dicomfile:') ||
    imageId.includes('frame=') ||
    imageId.includes('wadouri:')
  ) {
    return imageId.replace(/frame=\d+/, `frame=${frameNumber}`);
  }
  if (imageId.includes('wadors:')) {
    return `${imageId}/frames/${frameNumber}`;
  }
  return undefined;
}

const warnedMessages = new WeakMap();

/** Logs a warning one time for each SEG dataset. */
function warnOnce(multiframe, message) {
  const warned = warnedMessages.get(multiframe) ?? new Set();
  warnedMessages.set(multiframe, warned);
  if (!warned.has(message)) {
    warned.add(message);
    cs3dLogger.warn(message);
  }
}

/**
 * True when a source reference does not identify one source frame:
 * - it names an instance with more than one imageId in the map, but no frame
 *   (a multi-frame instance). DICOM reads such
 *   a reference as "all frames of the instance" (Image SOP Instance Reference
 *   macro);
 * - or the frame numbers of that instance are not reliable
 *   (`framesUnreliable`, see `buildSopUIDImageIdIndexMap`), and the imageIds do
 *   not hold the frame number, so the reference cannot be rewritten to a frame.
 */
function isFrameUnidentified(item, sopUIDImageIdIndexMap) {
  const mapped = sopUIDImageIdIndexMap?.[item?.ReferencedSOPInstanceUID];
  if (!Array.isArray(mapped)) {
    return false;
  }
  const frameNumber = csUtilities.asArrayFirst(item.ReferencedFrameNumber);
  if (frameNumber === undefined || frameNumber === null) {
    return mapped.filter(Boolean).length > 1;
  }
  return (
    !!mapped.framesUnreliable &&
    rewriteFrameNumber(mapped.find(Boolean) ?? '', frameNumber) === undefined
  );
}

/**
 * Find the reference frame of the segmentation frame in the source data.
 *
 * A reference that does not identify one source frame (see
 * `isFrameUnidentified`) is skipped. The function uses it (the first frame of
 * the instance) only when no rule finds the frame, with one warning for each
 * SEG dataset.
 *
 * The order of the rules:
 *   1. The per-frame `DerivationImageSequence` reference.
 *   2. The top-level `SourceImageSequence`, only when the per-frame group has
 *      no `DerivationImageSequence`, and only when the item count equals
 *      `NumberOfFrames` (one item for each frame, by position).
 *   3. The geometry match (`ReferencedSeriesSequence` and the per-frame
 *      `PlanePositionSequence`).
 *   4. A reference that applies to every frame: the shared
 *      `DerivationImageSequence` reference (see
 *      `getSourceImageSequenceItemByPosition`), or one top-level
 *      `SourceImageSequence` item. It comes after the geometry match, because
 *      such a reference to a multi-frame source with no `ReferencedFrameNumber`
 *      cannot identify the frame. Other top-level item counts give no item.
 *
 * @param  {Object}      multiframe        dicom metadata
 * @param  {number}      frameSegment      frame dicom index
 * @param  {String[]}    imageIds          A list of imageIds.
 * @param  {Object}      metadataProvider  The metadata provider, for the geometry match
 * @param  {number}      tolerance         The tolerance parameter
 * @param  {Object}      sopUIDImageIdIndexMap  A map of SOPInstanceUID to the
 *                                         list of imageIds of that instance
 *                                         (see buildSopUIDImageIdIndexMap)
 * @param  {Object}      [options]
 * @param  {Boolean}     [options.useUnidentifiedFrame=true]  When false, a
 *                                         reference that does not identify one
 *                                         source frame gives undefined if no
 *                                         rule finds the frame.
 *
 * @returns {String}     Returns the imageId
 */
export function findReferenceSourceImageId(
  multiframe,
  frameSegment,
  imageIds,
  metadataProvider,
  tolerance,
  sopUIDImageIdIndexMap,
  { useUnidentifiedFrame = true } = {}
) {
  let imageId = undefined;

  if (!multiframe) {
    return imageId;
  }

  const {
    FrameOfReferenceUID,
    PerFrameFunctionalGroupsSequence,
    SourceImageSequence,
    ReferencedSeriesSequence,
  } = multiframe;

  const PerFrameFunctionalGroup =
    PerFrameFunctionalGroupsSequence?.[frameSegment];

  let frameSourceImageSequence = getSourceImageSequenceItem(
    PerFrameFunctionalGroup
  );

  // A per-frame DerivationImageSequence, even an empty one, skips the
  // top-level SourceImageSequence.
  const topLevelItems =
    !frameSourceImageSequence &&
    !PerFrameFunctionalGroup?.DerivationImageSequence &&
    SourceImageSequence?.length
      ? SourceImageSequence
      : undefined;
  const warnTopLevel = () =>
    warnOnce(
      multiframe,
      'DerivationImageSequence not present, using top-level SourceImageSequence assuming SEG has the same geometry as the source image.'
    );

  if (topLevelItems?.length === Number(multiframe.NumberOfFrames)) {
    warnTopLevel();
    frameSourceImageSequence = topLevelItems[frameSegment];
  }

  let unidentifiedItem;
  if (isFrameUnidentified(frameSourceImageSequence, sopUIDImageIdIndexMap)) {
    unidentifiedItem = frameSourceImageSequence;
  } else if (frameSourceImageSequence) {
    imageId = getImageIdOfSourceImageBySourceImageSequence(
      frameSourceImageSequence,
      sopUIDImageIdIndexMap
    );
  }

  if (
    imageId === undefined &&
    ReferencedSeriesSequence &&
    PerFrameFunctionalGroup
  ) {
    const referencedSeriesSequence = Array.isArray(ReferencedSeriesSequence)
      ? ReferencedSeriesSequence[0]
      : ReferencedSeriesSequence;
    const ReferencedSeriesInstanceUID =
      referencedSeriesSequence.SeriesInstanceUID;

    imageId = getImageIdOfSourceImagebyGeometry(
      ReferencedSeriesInstanceUID,
      FrameOfReferenceUID,
      PerFrameFunctionalGroup,
      imageIds,
      metadataProvider,
      tolerance
    );
  }

  if (imageId === undefined) {
    let sharedItem = getSharedSourceImageSequenceItem(multiframe, frameSegment);
    // One top-level item for several frames applies to every frame, as a
    // shared item does, so it also comes after the geometry match.
    if (!sharedItem && topLevelItems?.length === 1) {
      warnTopLevel();
      sharedItem = topLevelItems[0];
    }
    if (isFrameUnidentified(sharedItem, sopUIDImageIdIndexMap)) {
      unidentifiedItem ||= sharedItem;
    } else if (sharedItem) {
      imageId = getImageIdOfSourceImageBySourceImageSequence(
        sharedItem,
        sopUIDImageIdIndexMap
      );
    }
  }

  if (imageId === undefined && unidentifiedItem && useUnidentifiedFrame) {
    warnOnce(
      multiframe,
      'SEG frames reference a multi-frame source with no ReferencedFrameNumber, or with ' +
        'unreliable source frame numbers, and the geometry match found no frame. ' +
        'These SEG frames show on one image of the instance: frame 1, or the ' +
        'first image of the stack when the frame numbers are unreliable.'
    );
    imageId = getImageIdOfSourceImageBySourceImageSequence(
      { ...unidentifiedItem, ReferencedFrameNumber: undefined },
      sopUIDImageIdIndexMap
    );
  }

  return imageId;
}

/**
 * Checks if there is any overlapping segmentations.
 *  @returns {boolean} Returns a flag if segmentations overlapping
 */

export function checkSEGsOverlapping(
  pixelData,
  multiframe,
  imageIds,
  validOrientations,
  metadataProvider,
  tolerance,
  TypedArrayConstructor,
  sopUIDImageIdIndexMap
) {
  const {
    SharedFunctionalGroupsSequence,
    PerFrameFunctionalGroupsSequence,
    SegmentSequence,
    Rows,
    Columns,
  } = multiframe;

  let numberOfSegs = toArray(SegmentSequence).length;
  if (numberOfSegs < 2) {
    return false;
  }

  const sharedImageOrientationPatient =
    SharedFunctionalGroupsSequence.PlaneOrientationSequence
      ? SharedFunctionalGroupsSequence.PlaneOrientationSequence
          .ImageOrientationPatient
      : undefined;
  const sliceLength = Columns * Rows;
  const groupsLen = PerFrameFunctionalGroupsSequence.length;

  /** sort groupsLen to have all the segments for each frame in an array
   * frame 2 : 1, 2
   * frame 4 : 1, 3
   * frame 5 : 4
   */

  let frameSegmentsMapping = new Map();
  for (let frameSegment = 0; frameSegment < groupsLen; ++frameSegment) {
    const segmentIndex = getSegmentIndex(multiframe, frameSegment);
    if (segmentIndex === undefined) {
      cs3dLogger.warn(
        'Could not retrieve the segment index for frame segment ' +
          frameSegment +
          ', skipping this frame.'
      );
      continue;
    }

    const imageId = findReferenceSourceImageId(
      multiframe,
      frameSegment,
      imageIds,
      metadataProvider,
      tolerance,
      sopUIDImageIdIndexMap
    );

    if (!imageId) {
      cs3dLogger.warn(
        "Image not present in stack, can't import frame : " + frameSegment + '.'
      );
      continue;
    }

    const imageIdIndex = imageIds.findIndex((element) => element === imageId);

    if (frameSegmentsMapping.has(imageIdIndex)) {
      let segmentArray = frameSegmentsMapping.get(imageIdIndex);
      if (!segmentArray.includes(frameSegment)) {
        segmentArray.push(frameSegment);
        frameSegmentsMapping.set(imageIdIndex, segmentArray);
      }
    } else {
      frameSegmentsMapping.set(imageIdIndex, [frameSegment]);
    }
  }

  for (let [, role] of frameSegmentsMapping.entries()) {
    let temp2DArray = new TypedArrayConstructor(sliceLength).fill(0);

    for (let i = 0; i < role.length; ++i) {
      const frameSegment = role[i];

      const PerFrameFunctionalGroups =
        PerFrameFunctionalGroupsSequence[frameSegment];

      const ImageOrientationPatientI =
        sharedImageOrientationPatient ||
        PerFrameFunctionalGroups.PlaneOrientationSequence
          .ImageOrientationPatient;

      const view = readFromUnpackedChunks(
        pixelData,
        frameSegment * sliceLength,
        sliceLength
      );

      const pixelDataI2D = ndarray(view, [Rows, Columns]);

      const alignedPixelDataI = alignPixelDataWithSourceData(
        pixelDataI2D,
        ImageOrientationPatientI,
        validOrientations,
        tolerance
      );

      if (!alignedPixelDataI) {
        cs3dLogger.warn(
          'Individual SEG frames are out of plane with respect to the first SEG frame, this is not yet supported, skipping this frame.'
        );
        continue;
      }

      const data = alignedPixelDataI.data;
      for (let j = 0, len = data.length; j < len; ++j) {
        if (data[j] !== 0) {
          temp2DArray[j]++;
          if (temp2DArray[j] > 1) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

export function insertOverlappingPixelDataPlanar(
  segmentsOnFrame,
  segmentsOnFrameArray,
  labelmapBufferArray,
  pixelData,
  multiframe,
  imageIds,
  validOrientations,
  metadataProvider,
  tolerance,
  TypedArrayConstructor,
  segmentsPixelIndices,
  sopUIDImageIdIndexMap
) {
  const {
    SharedFunctionalGroupsSequence,
    PerFrameFunctionalGroupsSequence,
    Rows,
    Columns,
  } = multiframe;

  const sharedImageOrientationPatient =
    SharedFunctionalGroupsSequence.PlaneOrientationSequence
      ? SharedFunctionalGroupsSequence.PlaneOrientationSequence
          .ImageOrientationPatient
      : undefined;
  const sliceLength = Columns * Rows;
  const arrayBufferLength =
    sliceLength * imageIds.length * TypedArrayConstructor.BYTES_PER_ELEMENT;
  // indicate the number of labelMaps
  let M = 1;

  // indicate the current labelMap array index;
  let m = 0;

  // temp array for checking overlaps
  let tempBuffer = labelmapBufferArray[m].slice(0);

  // temp list for checking overlaps
  let tempSegmentsOnFrame = structuredClone(segmentsOnFrameArray[m]);

  /** split overlapping SEGs algorithm for each segment:
   *  A) copy the labelmapBuffer in the array with index 0
   *  B) add the segment pixel per pixel on the copied buffer from (A)
   *  C) if no overlap, copy the results back on the orignal array from (A)
   *  D) if overlap, repeat increasing the index m up to M (if out of memory, add new buffer in the array and M++);
   */

  let numberOfSegs = toArray(multiframe.SegmentSequence).length;
  for (
    let segmentIndexToProcess = 1;
    segmentIndexToProcess <= numberOfSegs;
    ++segmentIndexToProcess
  ) {
    for (
      let i = 0, groupsLen = PerFrameFunctionalGroupsSequence.length;
      i < groupsLen;
      ++i
    ) {
      const PerFrameFunctionalGroups = PerFrameFunctionalGroupsSequence[i];

      const segmentIndex = getSegmentIndex(multiframe, i);
      if (segmentIndex === undefined) {
        throw new Error(
          'Could not retrieve the segment index. Aborting segmentation loading.'
        );
      }

      if (segmentIndex !== segmentIndexToProcess) {
        continue;
      }

      const ImageOrientationPatientI =
        sharedImageOrientationPatient ||
        PerFrameFunctionalGroups.PlaneOrientationSequence
          .ImageOrientationPatient;

      // Since we moved to the chunks approach, we need to read the data
      // and handle scenarios where the portion of data is in one chunk
      // and the other portion is in another chunk
      const view = readFromUnpackedChunks(
        pixelData,
        i * sliceLength,
        sliceLength
      );

      const pixelDataI2D = ndarray(view, [Rows, Columns]);

      const alignedPixelDataI = alignPixelDataWithSourceData(
        pixelDataI2D,
        ImageOrientationPatientI,
        validOrientations,
        tolerance
      );

      if (!alignedPixelDataI) {
        throw new Error(
          'Individual SEG frames are out of plane with respect to the first SEG frame. ' +
            'This is not yet supported. Aborting segmentation loading.'
        );
      }

      const imageId = findReferenceSourceImageId(
        multiframe,
        i,
        imageIds,
        metadataProvider,
        tolerance,
        sopUIDImageIdIndexMap
      );

      if (!imageId) {
        cs3dLogger.warn(
          "Image not present in stack, can't import frame : " + i + '.'
        );
        continue;
      }

      const sourceImageMetadata = metadataProvider.get('instance', imageId);
      // Compare the aligned frame: a frame rotated by 90 degrees in-plane has
      // its Rows and Columns swapped relative to the source image.
      if (
        alignedPixelDataI.shape[0] !== sourceImageMetadata.Rows ||
        alignedPixelDataI.shape[1] !== sourceImageMetadata.Columns
      ) {
        throw new Error(
          'Individual SEG frames have different geometry dimensions (Rows and Columns) ' +
            'respect to the source image reference frame. This is not yet supported. ' +
            'Aborting segmentation loading. '
        );
      }

      const imageIdIndex = imageIds.findIndex((element) => element === imageId);
      const byteOffset =
        sliceLength * imageIdIndex * TypedArrayConstructor.BYTES_PER_ELEMENT;

      const labelmap2DView = new TypedArrayConstructor(
        tempBuffer,
        byteOffset,
        sliceLength
      );

      const data = alignedPixelDataI.data;

      let segmentOnFrame = false;
      for (let j = 0, len = alignedPixelDataI.data.length; j < len; ++j) {
        if (data[j]) {
          if (labelmap2DView[j] !== 0) {
            m++;
            if (m >= M) {
              labelmapBufferArray[m] = new ArrayBuffer(arrayBufferLength);
              segmentsOnFrameArray[m] = [];
              M++;
            }
            tempBuffer = labelmapBufferArray[m].slice(0);
            tempSegmentsOnFrame = structuredClone(segmentsOnFrameArray[m]);

            i = 0;
            break;
          } else {
            labelmap2DView[j] = segmentIndex;
            segmentOnFrame = true;
          }
        }
      }

      if (segmentOnFrame) {
        if (!tempSegmentsOnFrame[imageIdIndex]) {
          tempSegmentsOnFrame[imageIdIndex] = [];
        }

        tempSegmentsOnFrame[imageIdIndex].push(segmentIndex);

        if (!segmentsOnFrame[imageIdIndex]) {
          segmentsOnFrame[imageIdIndex] = [];
        }

        segmentsOnFrame[imageIdIndex].push(segmentIndex);
      }
    }

    labelmapBufferArray[m] = tempBuffer.slice(0);
    segmentsOnFrameArray[m] = structuredClone(tempSegmentsOnFrame);

    // reset temp variables/buffers for new segment
    m = 0;
    tempBuffer = labelmapBufferArray[m].slice(0);
    tempSegmentsOnFrame = structuredClone(segmentsOnFrameArray[m]);
  }
}

function getReferencedSegmentNumberFromIdentificationSequence(
  segmentIdentificationSequence
) {
  if (!segmentIdentificationSequence) {
    return undefined;
  }

  const normalized = Array.isArray(segmentIdentificationSequence)
    ? segmentIdentificationSequence[0]
    : segmentIdentificationSequence;

  // VM 1-n: dcmjs 1.0 naturalizes it as a list, also for one value.
  return csUtilities.asArrayFirst(normalized?.ReferencedSegmentNumber);
}

function getSharedFunctionalGroupsSequence(multiframe) {
  const shared = multiframe?.SharedFunctionalGroupsSequence;

  if (Array.isArray(shared)) {
    return shared.length > 0 ? shared[0] : undefined;
  }

  return shared;
}

export const getSegmentIndex = (multiframe, frame) => {
  const { PerFrameFunctionalGroupsSequence } = multiframe;
  const PerFrameFunctionalGroups = PerFrameFunctionalGroupsSequence?.[frame];
  const fromPerFrame = getReferencedSegmentNumberFromIdentificationSequence(
    PerFrameFunctionalGroups?.SegmentIdentificationSequence
  );

  if (fromPerFrame !== undefined) {
    return fromPerFrame;
  }

  const shared = getSharedFunctionalGroupsSequence(multiframe);

  return getReferencedSegmentNumberFromIdentificationSequence(
    shared?.SegmentIdentificationSequence
  );
};

export function insertPixelDataPlanar(
  segmentsOnFrame,
  segmentsOnFrameArray,
  labelmapBufferArray,
  pixelData,
  multiframe,
  imageIds,
  validOrientations,
  metadataProvider,
  tolerance,
  TypedArrayConstructor,
  segmentsPixelIndices,
  sopUIDImageIdIndexMap,
  imageIdMaps,
  eventTarget,
  triggerEvent
) {
  const {
    SharedFunctionalGroupsSequence,
    PerFrameFunctionalGroupsSequence,
    Rows,
    Columns,
  } = multiframe;

  const sharedImageOrientationPatient =
    SharedFunctionalGroupsSequence.PlaneOrientationSequence
      ? SharedFunctionalGroupsSequence.PlaneOrientationSequence
          .ImageOrientationPatient
      : undefined;
  const sliceLength = Columns * Rows;

  let i = 0;
  const groupsLen = PerFrameFunctionalGroupsSequence.length;
  const chunkSize = Math.ceil(groupsLen / 10); // 10% of total length

  const shouldTriggerEvent = triggerEvent && eventTarget;

  let overlapping = false;
  // Below, we chunk the processing of the frames to avoid blocking the main thread
  // if the segmentation is large. We also use a promise to allow the caller to
  // wait for the processing to finish.
  return new Promise((resolve, reject) => {
    function processInChunks() {
      // process one chunk
      for (let end = Math.min(i + chunkSize, groupsLen); i < end; ++i) {
        const PerFrameFunctionalGroups = PerFrameFunctionalGroupsSequence[i];

        const ImageOrientationPatientI =
          sharedImageOrientationPatient ||
          PerFrameFunctionalGroups.PlaneOrientationSequence
            .ImageOrientationPatient;

        const view = readFromUnpackedChunks(
          pixelData,
          i * sliceLength,
          sliceLength
        );

        const pixelDataI2D = ndarray(view, [Rows, Columns]);

        const alignedPixelDataI = alignPixelDataWithSourceData(
          pixelDataI2D,
          ImageOrientationPatientI,
          validOrientations,
          tolerance
        );

        if (!alignedPixelDataI) {
          throw new Error(
            'Individual SEG frames are out of plane with respect to the first SEG frame. ' +
              'This is not yet supported. Aborting segmentation loading.'
          );
        }

        const segmentIndex = getSegmentIndex(multiframe, i);

        if (segmentIndex === undefined) {
          throw new Error(
            'Could not retrieve the segment index. Aborting segmentation loading.'
          );
        }

        if (!segmentsPixelIndices.has(segmentIndex)) {
          segmentsPixelIndices.set(segmentIndex, {});
        }

        const imageId = findReferenceSourceImageId(
          multiframe,
          i,
          imageIds,
          metadataProvider,
          tolerance,
          sopUIDImageIdIndexMap
        );

        if (!imageId) {
          cs3dLogger.warn(
            "Image not present in stack, can't import frame : " + i + '.'
          );
          continue;
        }

        const sourceImageMetadata = imageIdMaps.metadata[imageId];
        if (
          alignedPixelDataI.shape[0] !== sourceImageMetadata.Rows ||
          alignedPixelDataI.shape[1] !== sourceImageMetadata.Columns
        ) {
          throw new Error(
            'Individual SEG frames have different geometry dimensions (Rows and Columns) ' +
              'respect to the source image reference frame. This is not yet supported. ' +
              'Aborting segmentation loading. '
          );
        }

        const imageIdIndex = imageIdMaps.indices[imageId];

        const byteOffset =
          sliceLength * imageIdIndex * TypedArrayConstructor.BYTES_PER_ELEMENT;

        const labelmap2DView = new TypedArrayConstructor(
          labelmapBufferArray[0],
          byteOffset,
          sliceLength
        );

        const data = alignedPixelDataI.data;

        const indexCache = [];
        for (let j = 0, len = alignedPixelDataI.data.length; j < len; ++j) {
          if (data[j]) {
            for (let x = j; x < len; ++x) {
              if (data[x]) {
                if (!overlapping && labelmap2DView[x] !== 0) {
                  overlapping = true;
                }
                labelmap2DView[x] = segmentIndex;
                indexCache.push(x);
              }
            }

            if (!segmentsOnFrame[imageIdIndex]) {
              segmentsOnFrame[imageIdIndex] = [];
            }

            segmentsOnFrame[imageIdIndex].push(segmentIndex);

            break;
          }
        }

        const segmentIndexObject = segmentsPixelIndices.get(segmentIndex);
        segmentIndexObject[imageIdIndex] = indexCache;
        segmentsPixelIndices.set(segmentIndex, segmentIndexObject);
      }

      // trigger an event after each chunk
      if (shouldTriggerEvent) {
        const percentComplete = Math.round((i / groupsLen) * 100);
        triggerEvent(eventTarget, Events.SEGMENTATION_LOAD_PROGRESS, {
          percentComplete,
        });
      }

      // schedule next chunk
      if (i < groupsLen) {
        setTimeout(() => {
          // Nobody else sees an error that is thrown in a timer.
          try {
            processInChunks();
          } catch (error) {
            reject(error);
          }
        }, 0);
      } else {
        // resolve the Promise when all chunks have been processed
        resolve(overlapping);
      }
    }

    processInChunks();
  });
}

/**
 * unpackPixelData - Unpacks bit packed pixelData if the Segmentation is BINARY.
 *
 * @param  {Object} multiframe The multiframe dataset.
 * @param  {Object} options    Options for the unpacking.
 * @return {Uint8Array}      The unpacked pixelData.
 */
export function unpackPixelData(multiframe, options) {
  const segType = multiframe.SegmentationType;

  let data;
  if (Array.isArray(multiframe.PixelData)) {
    data = multiframe.PixelData[0];
  } else {
    data = multiframe.PixelData;
  }

  if (data === undefined) {
    log.error('This segmentation pixelData is undefined.');
  }

  if (segType === 'BINARY') {
    // For extreme big data, we can't unpack the data at once and we need to
    // chunk it and unpack each chunk separately.
    // MAX 2GB is the limit right now to allocate a buffer
    return getUnpackedChunks(data, options.maxBytesPerChunk);
  }
  if (segType === 'LABELMAP') {
    // For LABELMAP, we can return the data as is, since it is already in a
    // format that Cornerstone can handle. Also here we are returning the
    // whole data at once, since the storage is more efficent than BINARY mode
    if (multiframe.BitsStored === 8) {
      return new Uint8Array(data);
    } else if (multiframe.BitsStored === 16) {
      return new Uint16Array(data);
    } else {
      return new Uint8Array(data);
    }
  }

  const pixelData = new Uint8Array(data);

  const max = multiframe.MaximumFractionalValue;
  const onlyMaxAndZero =
    pixelData.find((element) => element !== 0 && element !== max) === undefined;

  if (!onlyMaxAndZero) {
    // This is a fractional segmentation, which is not currently supported.
    return;
  }

  log.warn(
    'This segmentation object is actually binary... processing as such.'
  );

  return pixelData;
}

export function getUnpackedChunks(data, maxBytesPerChunk) {
  var bitArray = new Uint8Array(data);
  var chunks = [];

  var maxBitsPerChunk = maxBytesPerChunk * 8;
  var numberOfChunks = Math.ceil((bitArray.length * 8) / maxBitsPerChunk);

  for (var i = 0; i < numberOfChunks; i++) {
    var startBit = i * maxBitsPerChunk;
    var endBit = Math.min(startBit + maxBitsPerChunk, bitArray.length * 8);

    var startByte = Math.floor(startBit / 8);
    var endByte = Math.ceil(endBit / 8);

    var chunk = bitArray.slice(startByte, endByte);
    var unpackedChunk = BitArray.unpack(chunk);

    chunks.push(unpackedChunk);
  }

  return chunks;
}

/**
 * getImageIdOfSourceImageBySourceImageSequence - Returns the Cornerstone imageId of the source image.
 *
 * @param  {Object}   SourceImageSequence  Sequence describing the source image.
 * @param  {Object}   sopUIDImageIdIndexMap A map of SOPInstanceUIDs to the list
 *                                         of imageIds of that instance, at index
 *                                         frameNumber - 1 when the frame is known.
 * @return {String}                        The corresponding imageId.
 */
export function getImageIdOfSourceImageBySourceImageSequence(
  SourceImageSequence,
  sopUIDImageIdIndexMap
) {
  const { ReferencedSOPInstanceUID } = SourceImageSequence;
  const ReferencedFrameNumber = csUtilities.asArrayFirst(
    SourceImageSequence.ReferencedFrameNumber
  );

  const mapped = sopUIDImageIdIndexMap[ReferencedSOPInstanceUID];
  // Accept a single imageId too, for callers still building a string-valued map.
  const baseImageIds = Array.isArray(mapped) ? mapped : mapped ? [mapped] : [];
  // The list is indexed by frame number, so it can have holes.
  const baseImageId = baseImageIds.find(Boolean);

  if (!baseImageId) {
    cs3dLogger.warn(
      `No imageId found for SOPInstanceUID: ${ReferencedSOPInstanceUID}`
    );
    return undefined;
  }

  // An empty value ([] from DICOMweb JSON, or null) adds no frame suffix.
  if (ReferencedFrameNumber === undefined || ReferencedFrameNumber === null) {
    return baseImageId;
  }

  const rewritten = rewriteFrameNumber(baseImageId, ReferencedFrameNumber);
  if (rewritten !== undefined) {
    return rewritten;
  }

  if (!Array.isArray(mapped)) {
    return `${baseImageId}?frame=${ReferencedFrameNumber}`;
  }

  // The list index is the frame number, unless the frame numbers are not
  // reliable. A frame that is not in the stack gives undefined, so that the
  // caller can use the geometry match.
  return mapped.framesUnreliable
    ? undefined
    : mapped[ReferencedFrameNumber - 1];
}

/**
 * Determines if an image is a multiframe image based on its metadata.
 *
 * @param {Object} imageMetadata - The metadata object for the image
 * @param {number} [imageMetadata.NumberOfFrames] - The number of frames in the image
 * @returns {boolean} True if the image is a multiframe image (NumberOfFrames > 1)
 */
function isMultiframeImage(imageMetadata) {
  return imageMetadata && imageMetadata.NumberOfFrames > 1;
}

/**
 * getImageIdOfSourceImagebyGeometry - Returns the Cornerstone imageId of the source image.
 *
 * The lookup first matches the SEG frame position exactly with the source
 * image position. If no image matches, the lookup selects the source image
 * whose plane holds the SEG frame position. A SEG frame that is flipped or
 * rotated in-plane has its origin at a different corner of the source slice,
 * so only the plane match finds that frame.
 *
 * @param  {String}    ReferencedSeriesInstanceUID    Referenced series of the source image.
 * @param  {String}    FrameOfReferenceUID            Frame of reference.
 * @param  {Object}    PerFrameFunctionalGroup        Sequence describing segmentation reference attributes per frame.
 * @param  {String[]}  imageIds                       A list of imageIds.
 * @param  {Object}    sopUIDImageIdIndexMap          A map of SOPInstanceUIDs to imageIds.
 * @param  {number}    tolerance                      The tolerance parameter
 *
 * @return {String}                                   The corresponding imageId.
 */
export function getImageIdOfSourceImagebyGeometry(
  ReferencedSeriesInstanceUID,
  FrameOfReferenceUID,
  PerFrameFunctionalGroup,
  imageIds,
  metadataProvider,
  tolerance
) {
  if (
    !ReferencedSeriesInstanceUID ||
    !PerFrameFunctionalGroup.PlanePositionSequence?.[0]?.ImagePositionPatient
  ) {
    return undefined;
  }

  const segFramePosition = metadataUtilities.toNumber(
    PerFrameFunctionalGroup.PlanePositionSequence[0].ImagePositionPatient
  );
  const candidates = [];

  for (let imageId of imageIds) {
    const sourceImageMetadata = metadataProvider.get('instance', imageId);

    if (!sourceImageMetadata) {
      continue;
    }

    if (
      sourceImageMetadata.FrameOfReferenceUID !== FrameOfReferenceUID ||
      sourceImageMetadata.SeriesInstanceUID !== ReferencedSeriesInstanceUID
    ) {
      continue;
    }

    const imagePlane = metadataProvider.get('imagePlaneModule', imageId);
    // For multiframe images, check each frame's position
    const position = metadataUtilities.toNumber(
      isMultiframeImage(sourceImageMetadata)
        ? imagePlane?.imagePositionPatient
        : sourceImageMetadata.ImagePositionPatient
    );

    if (!position) {
      continue;
    }
    if (csUtilities.isEqual(segFramePosition, position, tolerance)) {
      return imageId;
    }
    candidates.push({ imageId, position, imagePlane });
  }

  for (const { imageId, position, imagePlane } of candidates) {
    const rowCosines = metadataUtilities.toNumber(imagePlane?.rowCosines);
    const columnCosines = metadataUtilities.toNumber(imagePlane?.columnCosines);
    if (!rowCosines || !columnCosines) {
      continue;
    }

    const normal = vec3.cross([0, 0, 0], rowCosines, columnCosines);
    const distance = csUtilities.voxelSlab.signedDistanceToPlane(
      segFramePosition,
      position,
      normal
    );
    if (Math.abs(distance) < tolerance) {
      return imageId;
    }
  }

  return undefined;
}

/**
 * getValidOrientations - returns the 8 in-plane orientations of a source
 * image, as the row (r) and column (c) cosines of a SEG frame in that plane.
 *
 * | Index | SEG IOP    | SEG frame relative to the source |
 * | ----- | ---------- | -------------------------------- |
 * | 0     | (r, c)     | identity                         |
 * | 1     | (r, -c)    | flipped vertically               |
 * | 2     | (-r, c)    | flipped horizontally             |
 * | 3     | (c, -r)    | rotated 90 degrees               |
 * | 4     | (c, r)     | transposed                       |
 * | 5     | (-c, -r)   | anti-transposed                  |
 * | 6     | (-r, -c)   | rotated 180 degrees              |
 * | 7     | (-c, r)    | rotated 270 degrees              |
 *
 * The list is built from the cosines directly: dcmjs
 * rotateDirectionCosinesInPlane negates its result, so it never yields the
 * 180 degree orientation. See
 * https://github.com/cornerstonejs/cornerstone3D/issues/2959
 *
 * @param  {Number[6]|String[6]} iop The row (0..2) and column (3..5) direction
 *   cosines. DS strings are converted to numbers.
 * @return {Number[8][6]} The valid orientations, in the order of the table.
 */
export function getValidOrientations(iop) {
  const numericIop = metadataUtilities.toNumber(iop);
  const r = numericIop.slice(0, 3);
  const c = numericIop.slice(3, 6);
  const negR = vec3.negate([0, 0, 0], r);
  const negC = vec3.negate([0, 0, 0], c);

  return [
    [...r, ...c],
    [...r, ...negC],
    [...negR, ...c],
    [...c, ...negR],
    [...c, ...r],
    [...negC, ...negR],
    [...negR, ...negC],
    [...negC, ...r],
  ];
}

/**
 * The pixel operation that aligns a SEG frame with its source image, per entry
 * of getValidOrientations. The aligned pixel (a, b) reads the SEG pixel (i, j),
 * where (i, j) is (a, b), or (b, a) when `transpose` is set, and then
 * `flipRows` and `flipColumns` mirror i and j.
 */
const ORIENTATION_ALIGNMENTS = [
  { transpose: false, flipRows: false, flipColumns: false },
  { transpose: false, flipRows: true, flipColumns: false },
  { transpose: false, flipRows: false, flipColumns: true },
  { transpose: true, flipRows: true, flipColumns: false },
  { transpose: true, flipRows: false, flipColumns: false },
  { transpose: true, flipRows: true, flipColumns: true },
  { transpose: false, flipRows: true, flipColumns: true },
  { transpose: true, flipRows: false, flipColumns: true },
];

/**
 * alignPixelDataWithSourceData - finds the orientation of a SEG frame in the
 * list from getValidOrientations, and returns the frame in the pixel order of
 * the source image.
 *
 * The result keeps the typed array type of the input, so 16-bit LABELMAP
 * values are not truncated. A frame that is not aligned already is copied in
 * one pass.
 *
 * @param {Object} pixelData2D - The SEG frame, with shape [Rows, Columns].
 * @param {Number[6]|String[6]} iop - The orientation of the SEG frame. DS
 *   strings are converted to numbers.
 * @param {Number[8][6]} orientations - The result of getValidOrientations.
 * @param {Number} tolerance - The tolerance of the IOP comparison.
 * @return {Object|undefined} The aligned frame, with shape
 *   [source Rows, source Columns], or undefined when the frame is not in-plane.
 */
export function alignPixelDataWithSourceData(
  pixelData2D,
  iop,
  orientations,
  tolerance
) {
  const numericIop = metadataUtilities.toNumber(iop);
  const index = orientations.findIndex((orientation) =>
    csUtilities.isEqual(numericIop, orientation, tolerance)
  );

  if (index === -1) {
    return undefined;
  }
  if (index === 0) {
    return pixelData2D;
  }

  const { transpose, flipRows, flipColumns } = ORIENTATION_ALIGNMENTS[index];
  const [rows, columns] = pixelData2D.shape;
  const alignedRows = transpose ? columns : rows;
  const alignedColumns = transpose ? rows : columns;
  const TypedArrayConstructor = pixelData2D.data.constructor;
  const aligned = ndarray(new TypedArrayConstructor(rows * columns), [
    alignedRows,
    alignedColumns,
  ]);

  for (let a = 0; a < alignedRows; a++) {
    for (let b = 0; b < alignedColumns; b++) {
      let i = transpose ? b : a;
      let j = transpose ? a : b;
      if (flipRows) {
        i = rows - 1 - i;
      }
      if (flipColumns) {
        j = columns - 1 - j;
      }
      aligned.set(a, b, pixelData2D.get(i, j));
    }
  }

  return aligned;
}

export function getSegmentMetadata(multiframe, seriesInstanceUid) {
  const segmentSequence = multiframe.SegmentSequence;
  const data = [];

  /**
   * Index segments by their SegmentNumber rather than array position.
   * This is required for LABELMAP segmentations where SegmentNumber may
   * start at 0 (for background) or have gaps. The DICOM standard only
   * requires SegmentNumber >= 1 for BINARY/FRACTIONAL types, but LABELMAP
   * allows more flexibility (see DICOM Part 3, Section C.8.20.2.4).
   */
  for (const segment of csUtilities.asArray(segmentSequence)) {
    if (segment?.SegmentNumber >= 0) {
      data[segment.SegmentNumber] = segment;
    }
  }

  return {
    seriesInstanceUid,
    data,
  };
}

/**
 * Reads a range of SAMPLES (typed-array elements, not bytes) from an array of
 * typed-array chunks and aggregates them into a new typed array of the same
 * element type. Chunks may be Uint8Array (8-bit / packed binary) or
 * Uint16Array (16-bit labelmaps); offsets and lengths are in elements so the
 * same sample-indexed math works for both widths.
 *
 * @param {Uint8Array[]|Uint16Array[]} chunks - Typed-array chunks (all the same type).
 * @param {number} offset - The offset of the first sample to read.
 * @param {number} length - The number of samples to read.
 * @returns {Uint8Array|Uint16Array} A view/copy containing the requested samples.
 */
export function readFromUnpackedChunks(chunks, offset, length) {
  const mapping = getUnpackedOffsetAndLength(chunks, offset, length);
  const TypedArray = chunks[0]?.constructor ?? Uint8Array;
  const bytesPerElement = TypedArray.BYTES_PER_ELEMENT ?? 1;

  // Chunks are typically subarray views that share one backing ArrayBuffer, so
  // `chunk.buffer` is the whole buffer (byte 0 = chunk 0) while the computed
  // offsets are chunk-relative. Add each chunk's own byteOffset so a view into
  // chunk N reads chunk N's bytes and not chunk 0's; element offsets are scaled
  // by the chunk's element width so 16-bit chunks are not read as bytes.
  // If all the data is in one chunk, we can just slice that chunk
  if (mapping.start.chunkIndex === mapping.end.chunkIndex) {
    const chunk = chunks[mapping.start.chunkIndex];
    return new TypedArray(
      chunk.buffer,
      chunk.byteOffset + mapping.start.offset * bytesPerElement,
      length
    );
  } else {
    // If the data spans multiple chunks, we need to create a new typed array and copy the data from each chunk
    let result = new TypedArray(length);
    let resultOffset = 0;

    for (let i = mapping.start.chunkIndex; i <= mapping.end.chunkIndex; i++) {
      let start = i === mapping.start.chunkIndex ? mapping.start.offset : 0;
      let end =
        i === mapping.end.chunkIndex ? mapping.end.offset : chunks[i].length;

      result.set(
        new TypedArray(
          chunks[i].buffer,
          chunks[i].byteOffset + start * bytesPerElement,
          end - start
        ),
        resultOffset
      );
      resultOffset += end - start;
    }

    return result;
  }
}

export function getUnpackedOffsetAndLength(chunks, offset, length) {
  var totalBytes = chunks.reduce((total, chunk) => total + chunk.length, 0);

  if (offset < 0 || offset + length > totalBytes) {
    throw new Error('Offset and length out of bounds');
  }

  var startChunkIndex = 0;
  var startOffsetInChunk = offset;

  while (startOffsetInChunk >= chunks[startChunkIndex].length) {
    startOffsetInChunk -= chunks[startChunkIndex].length;
    startChunkIndex++;
  }

  var endChunkIndex = startChunkIndex;
  var endOffsetInChunk = startOffsetInChunk + length;

  while (endOffsetInChunk > chunks[endChunkIndex].length) {
    endOffsetInChunk -= chunks[endChunkIndex].length;
    endChunkIndex++;
  }

  return {
    start: { chunkIndex: startChunkIndex, offset: startOffsetInChunk },
    end: { chunkIndex: endChunkIndex, offset: endOffsetInChunk },
  };
}

export function calculateCentroid(
  imageIdIndexBufferIndex,
  multiframe,
  metadataProvider,
  imageIds
) {
  let xAcc = 0;
  let yAcc = 0;
  let zAcc = 0;
  let worldXAcc = 0;
  let worldYAcc = 0;
  let worldZAcc = 0;
  let count = 0;

  for (const [imageIdIndex, bufferIndices] of Object.entries(
    imageIdIndexBufferIndex
  )) {
    const z = Number(imageIdIndex);

    if (!bufferIndices || bufferIndices.length === 0) {
      continue;
    }

    // Get metadata for this slice
    const imageId = imageIds[z];
    const imagePlaneModule = metadataProvider.get('imagePlaneModule', imageId);

    if (!imagePlaneModule) {
      cs3dLogger.debug(
        'Missing imagePlaneModule metadata for centroid calculation'
      );
      continue;
    }

    const { rowPixelSpacing, columnPixelSpacing } = imagePlaneModule;
    // An image without a plane (an ultrasound image, a photograph): a provider
    // can give null here. These are the values an image without a plane is
    // shown with.
    const imagePositionPatient = imagePlaneModule.imagePositionPatient ?? [
      0, 0, 0,
    ];
    const rowCosines = imagePlaneModule.rowCosines ?? [1, 0, 0];
    const columnCosines = imagePlaneModule.columnCosines ?? [0, 1, 0];

    // The buffer indices address the source image grid (the SEG frame is
    // aligned to it before insertion), so the row length is the source
    // Columns. For a SEG whose frame is transposed by the alignment this
    // differs from multiframe.Columns.
    const rowLength = imagePlaneModule.columns || multiframe.Columns;

    for (const bufferIndex of bufferIndices) {
      const y = Math.floor(bufferIndex / rowLength);
      const x = bufferIndex % rowLength;

      // Image coordinates
      xAcc += x;
      yAcc += y;
      zAcc += z;

      // Calculate world coordinates
      // P(world) = P(image) * IOP * spacing + IPP
      const worldX =
        imagePositionPatient[0] +
        x * rowCosines[0] * columnPixelSpacing +
        y * columnCosines[0] * rowPixelSpacing;

      const worldY =
        imagePositionPatient[1] +
        x * rowCosines[1] * columnPixelSpacing +
        y * columnCosines[1] * rowPixelSpacing;

      const worldZ =
        imagePositionPatient[2] +
        x * rowCosines[2] * columnPixelSpacing +
        y * columnCosines[2] * rowPixelSpacing;

      worldXAcc += worldX;
      worldYAcc += worldY;
      worldZAcc += worldZ;

      count++;
    }
  }

  return {
    image: {
      x: Math.floor(xAcc / count),
      y: Math.floor(yAcc / count),
      z: Math.floor(zAcc / count),
    },
    world: {
      x: worldXAcc / count,
      y: worldYAcc / count,
      z: worldZAcc / count,
    },
    count,
  };
}

const Segmentation = {
  generateSegmentation,
  generateToolState,
  fillSegmentation,
};

export default Segmentation;
