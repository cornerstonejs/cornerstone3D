import { normalizers } from '@dcmjs-org/dcmjs';
import { log, DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomMessage } from '@dcmjs-org/legacy';
import { vec3 } from 'gl-matrix';
import checkOrientation from '../helpers/checkOrientation';
import {
  findReferenceSourceImageId,
  getImageIdOfSourceImagebyGeometry,
} from './Segmentation_4X';
import { buildSopUIDImageIdIndexMap } from '../Cornerstone3D/Segmentation/perFrameFunctionalGroups';
import {
  getFramePosition,
  toFiniteVector,
} from '../Cornerstone3D/Segmentation/sourceFrame';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.adaptersLog.getLogger(
  'Cornerstone.ParametricMap'
);

const { Normalizer } = normalizers;

async function generateToolState(
  imageIds,
  arrayBuffer,
  metadataProvider,
  tolerance = 1e-3
) {
  const dicomData = DicomMessage.readFile(arrayBuffer);
  const dataset = DicomMetaDictionary.naturalizeDataset(dicomData.dict);
  dataset._meta = DicomMetaDictionary.namifyDataset(dicomData.meta);
  const multiframe = Normalizer.normalizeToDataset([dataset]);
  const imagePlaneModule = metadataProvider.get(
    'imagePlaneModule',
    imageIds[0]
  );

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

  // It currently supports parametric maps with same orientation
  const validOrientations = [ImageOrientationPatient];
  const pixelData = getPixelData(multiframe);
  const orientation = checkOrientation(
    multiframe,
    validOrientations,
    [imagePlaneModule.rows, imagePlaneModule.columns, imageIds.length],
    tolerance
  );

  // Pre-compute the sop UID to imageId index map so that in the for loop
  // we don't have to call metadataProvider.get() for each imageId over
  // and over again.
  const sopUIDImageIdIndexMap = buildSopUIDImageIdIndexMap(
    imageIds,
    metadataProvider
  );

  if (orientation !== 'Planar') {
    const orientationText = {
      Perpendicular: 'orthogonal',
      Oblique: 'oblique',
    };

    throw new Error(
      `Parametric maps ${orientationText[orientation]} to the acquisition plane of the source data are not yet supported.`
    );
  }

  // Pre-compute the indices and metadata so that we don't have to call
  // a function for each imageId in the for loop.
  const imageIdMaps = imageIds.reduce(
    (acc, curr, index) => {
      acc.indices[curr] = index;
      acc.metadata[curr] = metadataProvider.get('instance', curr);
      return acc;
    },
    { indices: {}, metadata: {} }
  );

  const targetPixelData = insertPixelDataPlanar(
    pixelData,
    multiframe,
    imageIds,
    metadataProvider,
    tolerance,
    sopUIDImageIdIndexMap,
    imageIdMaps,
    ImageOrientationPatient
  );

  return { pixelData: targetPixelData };
}

/**
 * True when a frame starts at least half a pixel away from its source image
 * within the plane, so that a copy at the same index would show each value at
 * the wrong place. False when the positions cannot be compared.
 */
function isShiftedInPlane(
  multiframe,
  frameIndex,
  imagePlaneModule,
  sourceImageMetadata,
  orientation
) {
  const framePosition = getFramePosition(
    multiframe,
    multiframe.PerFrameFunctionalGroupsSequence[frameIndex]
  );
  const sourcePosition = toFiniteVector(
    imagePlaneModule?.imagePositionPatient,
    3
  );

  if (
    !framePosition ||
    !sourcePosition ||
    !multiframe.FrameOfReferenceUID ||
    multiframe.FrameOfReferenceUID !== sourceImageMetadata.FrameOfReferenceUID
  ) {
    return false;
  }

  const offset = vec3.sub(
    vec3.create(),
    framePosition as vec3,
    sourcePosition as vec3
  );
  const columns =
    vec3.dot(offset, orientation.slice(0, 3)) /
    (imagePlaneModule.columnPixelSpacing || 1);
  const rows =
    vec3.dot(offset, orientation.slice(3, 6)) /
    (imagePlaneModule.rowPixelSpacing || 1);

  return Math.abs(columns) >= 0.5 || Math.abs(rows) >= 0.5;
}

function insertPixelDataPlanar(
  sourcePixelData,
  multiframe,
  imageIds,
  metadataProvider,
  tolerance,
  sopUIDImageIdIndexMap,
  imageIdMaps,
  orientation
) {
  const { PerFrameFunctionalGroupsSequence, Rows, Columns } = multiframe;
  const sliceLength = Columns * Rows;
  const numSlices = PerFrameFunctionalGroupsSequence.length;
  // One slice for each source image. A frame goes to the slice of its source
  // image, and the map can have fewer frames than the stack has images.
  const targetPixelData = new sourcePixelData.constructor(
    sliceLength * imageIds.length
  );
  const filledSlices = new Set<number>();

  for (let i = 0; i < numSlices; i++) {
    const sourceSliceDataView = sourcePixelData.subarray(
      i * sliceLength,
      (i + 1) * sliceLength
    );

    // A frame is copied to one slice, so a reference that does not identify
    // one source frame is not used when no image is at the position of the
    // frame.
    let imageId = findReferenceSourceImageId(
      multiframe,
      i,
      imageIds,
      metadataProvider,
      tolerance,
      sopUIDImageIdIndexMap,
      { useUnidentifiedFrame: false }
    );

    // A reference can name an image that is not in the stack. An image of the
    // stack can still be at the position of the frame.
    if (imageId !== undefined && imageIdMaps.indices[imageId] === undefined) {
      imageId = getImageIdOfSourceImagebyGeometry(
        cornerstoneUtilities.asArrayFirst(multiframe.ReferencedSeriesSequence)
          ?.SeriesInstanceUID,
        multiframe.FrameOfReferenceUID,
        PerFrameFunctionalGroupsSequence[i],
        imageIds,
        metadataProvider,
        tolerance,
        multiframe
      );
    }

    if (imageIdMaps.indices[imageId] === undefined) {
      cs3dLogger.warn(
        "Image not present in stack, can't import frame : " + i + '.'
      );
      continue;
    }

    const sourceImageMetadata = imageIdMaps.metadata[imageId];
    if (
      Rows !== sourceImageMetadata.Rows ||
      Columns !== sourceImageMetadata.Columns
    ) {
      throw new Error(
        'Parametric map have different geometry dimensions (Rows and Columns) ' +
          'respect to the source image reference frame. This is not yet supported.'
      );
    }

    if (
      isShiftedInPlane(
        multiframe,
        i,
        metadataProvider.get('imagePlaneModule', imageId),
        sourceImageMetadata,
        orientation
      )
    ) {
      cs3dLogger.warn(
        `Parametric map frame ${i} is shifted within the plane of its source image. This is not yet supported, so the frame is left out.`
      );
      continue;
    }

    const imageIdIndex = imageIdMaps.indices[imageId];
    if (filledSlices.has(imageIdIndex)) {
      cs3dLogger.warn(
        `Parametric map frame ${i} has the same source image as an earlier frame, so it is left out.`
      );
      continue;
    }
    filledSlices.add(imageIdIndex);

    const byteOffset =
      sliceLength * imageIdIndex * targetPixelData.BYTES_PER_ELEMENT;
    const targetSliceDataView = new targetPixelData.constructor(
      targetPixelData.buffer,
      byteOffset,
      sliceLength
    );

    // Copy from source to target which works for parametric maps with same orientation.
    // TODO: Find a dataset with parametric map in a different orientation and add finish this implementation
    targetSliceDataView.set(sourceSliceDataView);
  }

  return targetPixelData;
}

function getPixelData(multiframe) {
  let TypedArrayClass;
  let data;

  if (multiframe.PixelData) {
    const validTypedArrays =
      multiframe.BitsAllocated === 16
        ? [Uint16Array, Int16Array]
        : [Uint32Array, Int32Array];

    TypedArrayClass = validTypedArrays[multiframe.PixelRepresentation ?? 0];
    data = multiframe.PixelData;
  } else if (multiframe.FloatPixelData) {
    TypedArrayClass = Float32Array;
    data = multiframe.FloatPixelData;
  } else if (multiframe.DoubleFloatPixelData) {
    TypedArrayClass = Float64Array;
    data = multiframe.DoubleFloatPixelData;
  }

  if (data === undefined) {
    log.error('This parametric map pixel data is undefined.');
  }

  if (Array.isArray(data)) {
    data = data[0];
  }

  return new TypedArrayClass(data);
}

const ParametricMapObj = {
  generateToolState,
};

export { ParametricMapObj as default, ParametricMapObj as ParametricMap };
