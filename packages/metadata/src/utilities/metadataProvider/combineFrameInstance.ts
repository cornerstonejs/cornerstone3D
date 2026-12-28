import { frameDataset } from '@dcmjs-org/core';
import { vec3 } from 'gl-matrix';
import { dicomSplit } from './dicomSplit';
import { addTypedProvider, getMetaData } from '../../metaData';
import { MetadataModules } from '../../enums';
import { isEqual } from '../isEqual';
import { asArrayFirst, logging } from '@cornerstonejs/utils';

const log = logging.metadataLog.getLogger(
  'metadataProvider',
  'combineFrameInstance'
);

/** The position of `origin` moved `distance` along the normal of `orientation`. */
function alongNormal(origin, orientation, distance) {
  const row = vec3.fromValues(orientation[0], orientation[1], orientation[2]);
  const col = vec3.fromValues(orientation[3], orientation[4], orientation[5]);
  const normal = vec3.cross(vec3.create(), row, col);
  return Array.from(vec3.scaleAndAdd(vec3.create(), origin, normal, distance));
}

/** RTDOSE: the frame position from GridFrameOffsetVector. */
function rtdosePosition(view, dataset, frameNumber) {
  const origin = view.ImagePositionPatient?.map(Number);
  const orientation = view.ImageOrientationPatient?.map(Number);
  const offsets = dataset.GridFrameOffsetVector;
  const firstOffset = Number(offsets[0]);
  const offset = Number(offsets[frameNumber - 1]);
  if (!origin || !orientation || Number.isNaN(offset)) {
    return;
  }
  const isIdentityAxialOrientation =
    isEqual(orientation[0], 1) &&
    isEqual(orientation[1], 0) &&
    isEqual(orientation[2], 0) &&
    isEqual(orientation[3], 0) &&
    isEqual(orientation[4], 1) &&
    isEqual(orientation[5], 0);
  // RTDOSE GridFrameOffsetVector has two valid encodings:
  // (a) relative offsets where first value is 0
  // (b) absolute patient z positions for axial orientation
  if (isIdentityAxialOrientation && isEqual(firstOffset, origin[2])) {
    return [origin[0], origin[1], offset];
  }
  if (isEqual(firstOffset, 0)) {
    return alongNormal(origin, orientation, offset);
  }
}

/**
 * How many slices a frame of an NM object lies after the first slice. The frames
 * run on over the time slots of a gated object, and its SliceVector starts again
 * in each slot.
 */
function slicesBeforeFrame(
  { NumberOfFrames, SliceVector, TimeSlotVector },
  frameNumber
) {
  const isGated =
    Array.isArray(TimeSlotVector) &&
    Array.isArray(SliceVector) &&
    SliceVector.length === Number(NumberOfFrames);
  const slices = isGated ? SliceVector.map(Number) : [];
  const offset = slices[frameNumber - 1] - Math.min(...slices);

  return Number.isFinite(offset) ? offset : frameNumber - 1;
}

/**
 * The computed attributes of a frame view: the split ImageType, and the
 * position and orientation that a modality keeps outside the functional
 * groups.
 *
 * - Enhanced multi-frame (per-frame and shared functional groups), or NM with
 *   a DetectorInformationSequence and no root position or orientation: the
 *   NM orientation comes from the detector when the frame has none. When the
 *   root has no position, the NM position is the detector position moved
 *   `SpacingBetweenSlices` along the normal for each slice before the frame
 *   (`slicesBeforeFrame`), and it replaces a per-frame position.
 * - Otherwise RTDOSE: the position from GridFrameOffsetVector.
 * - Any frame of a multi-frame image that still has no position gets
 *   `[0, 0, frameNumber]`, so the frames of a US or an XA stay distinct.
 */
function frameAttributes(view, { dataset, frameNumber }) {
  const attributes: Record<string, unknown> = {};
  if (view.ImageType !== undefined) {
    attributes.ImageType = dicomSplit(view.ImageType);
  }
  const detector = asArrayFirst(dataset.DetectorInformationSequence);
  const isEnhanced =
    (dataset.PerFrameFunctionalGroupsSequence &&
      dataset.SharedFunctionalGroupsSequence) ||
    (detector &&
      (!dataset.ImagePositionPatient || !dataset.ImageOrientationPatient));

  if (isEnhanced) {
    // Type 2 in the detector item: may be empty, so use them only when complete
    const detectorOrientation =
      detector?.ImageOrientationPatient?.length === 6
        ? detector.ImageOrientationPatient
        : undefined;
    const detectorPosition =
      detector?.ImagePositionPatient?.length === 3
        ? detector.ImagePositionPatient
        : undefined;
    const rootOrientation =
      dataset.ImageOrientationPatient ?? detectorOrientation;
    if (!view.ImageOrientationPatient && detector) {
      attributes.ImageOrientationPatient = rootOrientation;
    }
    const spacing = Number(dataset.SpacingBetweenSlices);
    if (
      !dataset.ImagePositionPatient &&
      detectorPosition &&
      rootOrientation &&
      spacing
    ) {
      attributes.ImagePositionPatient = alongNormal(
        detectorPosition.map(Number),
        rootOrientation.map(Number),
        spacing * slicesBeforeFrame(dataset, frameNumber)
      );
    }
  } else if (dataset.GridFrameOffsetVector) {
    const position = rtdosePosition(view, dataset, frameNumber);
    if (position) {
      attributes.ImagePositionPatient = position;
    }
  }
  if (
    !attributes.ImagePositionPatient &&
    !view.ImagePositionPatient &&
    Number(dataset.NumberOfFrames) >= 2
  ) {
    attributes.ImagePositionPatient = [0, 0, frameNumber];
  }
  return attributes;
}

function frameProperties(_view, { frameNumber }) {
  return { frameNumber };
}

const frameOptions = { frameAttributes, frameProperties, privateMacros: true };

/**
 * The view of one frame of a multi-frame naturalized instance, from
 * `frameDataset` of `@dcmjs-org/core`: per-frame functional groups, then shared
 * functional groups, then the root, plus the modality fallbacks of
 * `frameAttributes`. A private sequence directly in a functional group item
 * (for example Philips `00211001`) is merged too (`privateMacros: true`). The
 * view is cached on the instance, and the instance is not changed.
 * `frameNumber` is a non-enumerable property of the view.
 * An instance with fewer than 2 frames and no per-frame functional groups
 * comes back unchanged; a single-frame enhanced instance gives the view of its
 * frame. An undefined or 0 frame is frame 1. A frame string such as
 * '2,3' gives frame 2. A frame number that is not valid for the instance logs
 * a warning and gives the instance.
 */
export const combineFrameInstance = (frame, instance) => {
  if (
    !(Number(instance.NumberOfFrames) >= 2) &&
    !instance.PerFrameFunctionalGroupsSequence
  ) {
    return instance;
  }
  const frameNumber = Number.parseInt(frame) || 1;
  try {
    return frameDataset(instance, frameNumber, frameOptions);
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }
    log.warn(`Frame ${frame} is not valid: ${error.message}`);
    return instance;
  }
};

export const combineFrameProvider = (next, query, instance, options) => {
  if (!instance) {
    return next(query, instance, options);
  }
  // An instance without frames is its own frame view; only no instance falls through.
  if (!instance.NumberOfFrames) {
    return instance;
  }
  const uriModule = getMetaData(
    MetadataModules.URI_MODULE,
    query,
    options?.frameModule
  );
  const { frameNumber = 1 } = uriModule || {};

  const combined = combineFrameInstance(frameNumber, instance);
  return combined;
};

export function registerCombineFrameProvider() {
  addTypedProvider(MetadataModules.INSTANCE, combineFrameProvider);
}

export default combineFrameInstance;
