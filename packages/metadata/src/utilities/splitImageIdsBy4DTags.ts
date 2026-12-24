import * as metaData from '../metaData';
import { toFiniteNumber } from './toNumber';
import {
  getPrivateTagValue,
  logging as cornerstoneLogging,
} from '@cornerstonejs/utils';
import { MetadataModules } from '../enums';

const cs3dLogger = cornerstoneLogging.metadataLog.getLogger(
  'utilities.splitImageIdsBy4DTags'
);

// TODO: Test remaining implemented tags
// Supported 4D Tags
//   (0018,1060) Trigger Time                   [OK]
//   (0018,0081) Echo Time                      [OK]
//   (0018,0086) Echo Number                    [OK]
//   (0020,0100) Temporal Position Identifier   [OK]
//   (0054,1300) FrameReferenceTime             [OK]
//   (0018,9087) Diffusion B Value              [OK]
//   (2001,1003) Philips Diffusion B-factor     [OK]
//   (0019,100c) Siemens Diffusion B Value      [Implemented, not tested]
//   (0043,1039) GE Diffusion B Value           [OK]
//
// Multiframe 4D Support (NM Multi-frame Module):
//   (0054,0070) TimeSlotVector                 [OK]
//   (0054,0080) SliceVector                    [Used for ordering within time slots]

interface MappedIPP {
  imageId: string;
  imagePositionPatient;
}

interface MultiframeSplitResult {
  imageIdGroups: string[][];
  splittingTag: string;
  /**
   * The slice number (SliceVector) of each image of `imageIdGroups`. Given only
   * when the time slots do not hold the same slices, because the place of an
   * image in its group then does not say on which slice it lies.
   */
  sliceNumbers?: number[][];
}

/**
 * Generates frame-specific imageIds for a multiframe image.
 * Replaces the frame number in the imageId with the specified frame number (1-based).
 *
 * @param baseImageId - The base imageId.
 *   Supported formats:
 *   - DICOMweb: "wadors:/path/to/image.dcm/frames/1"
 *   - Loader query param: "wadouri:http://example.com/image.dcm?frame=1"
 *   - Loader base image id without a frame suffix: "dicomfile:0"
 *   The frame designator is replaced or appended using the loader's convention.
 * @param frameNumber - The frame number to use (1-based)
 * @returns The imageId with the frame number replaced
 */
function generateFrameImageId(
  baseImageId: string,
  frameNumber: number
): string {
  const framePattern = /\/frames\/\d+/;
  const queryFramePattern = /([?&])frame=\d+/;

  if (framePattern.test(baseImageId)) {
    return baseImageId.replace(framePattern, `/frames/${frameNumber}`);
  }

  if (queryFramePattern.test(baseImageId)) {
    return baseImageId.replace(
      queryFramePattern,
      (_, separator) => `${separator}frame=${frameNumber}`
    );
  }

  const separator = baseImageId.includes('?') ? '&' : '?';

  return `${baseImageId}${separator}frame=${frameNumber}`;
}

/**
 * Handles multiframe 4D splitting using TimeSlotVector (0054,0070).
 * For NM Multi-frame images where frames are indexed by time slot and slice.
 *
 * @param imageIds - Array containing the base imageId (typically just one for multiframe).
 *   The base imageId can be either a DICOMweb frame imageId or a local loader
 *   imageId such as "dicomfile:0".
 * @returns Split result if multiframe 4D is detected, null otherwise
 */
function handleMultiframe4D(imageIds: string[]): MultiframeSplitResult | null {
  if (!imageIds || imageIds.length === 0) {
    return null;
  }

  const baseImageId = imageIds[0];
  const instance = metaData.get('instance', baseImageId);

  if (!instance) {
    return null;
  }

  const numberOfFrames = instance.NumberOfFrames;
  if (!numberOfFrames || numberOfFrames <= 1) {
    return null;
  }

  const timeSlotVector = instance.TimeSlotVector;
  if (!timeSlotVector || !Array.isArray(timeSlotVector)) {
    return null;
  }

  const sliceVector = instance.SliceVector;
  const numberOfSlices = instance.NumberOfSlices;

  if (timeSlotVector.length !== numberOfFrames) {
    cs3dLogger.warn(
      'TimeSlotVector length does not match NumberOfFrames:',
      timeSlotVector.length,
      'vs',
      numberOfFrames
    );
    return null;
  }

  if (sliceVector) {
    if (!Array.isArray(sliceVector)) {
      cs3dLogger.warn(
        'SliceVector exists but is not an array. Expected length:',
        numberOfFrames
      );
      return null;
    }

    if (
      sliceVector.length !== numberOfFrames ||
      sliceVector.some((val) => val === undefined)
    ) {
      cs3dLogger.warn(
        'SliceVector exists but has invalid length or undefined entries. Expected length:',
        numberOfFrames,
        'Actual length:',
        sliceVector.length
      );
      return null;
    }
  }

  const timeSlotGroups: Map<
    number,
    Array<{ frameIndex: number; sliceIndex: number }>
  > = new Map();

  for (let frameIndex = 0; frameIndex < numberOfFrames; frameIndex++) {
    const timeSlot = timeSlotVector[frameIndex];
    const sliceIndex = sliceVector?.[frameIndex] ?? frameIndex;

    if (!timeSlotGroups.has(timeSlot)) {
      timeSlotGroups.set(timeSlot, []);
    }

    timeSlotGroups.get(timeSlot).push({ frameIndex, sliceIndex });
  }

  const sortedTimeSlots = Array.from(timeSlotGroups.keys()).sort(
    (a, b) => a - b
  );

  const sortedGroups = sortedTimeSlots.map((timeSlot) =>
    timeSlotGroups.get(timeSlot).sort((a, b) => a.sliceIndex - b.sliceIndex)
  );
  const imageIdGroups: string[][] = sortedGroups.map((frames) =>
    frames.map((frame) =>
      generateFrameImageId(baseImageId, frame.frameIndex + 1)
    )
  );
  const sliceNumbers = sliceVector
    ? unevenSliceNumbers(
        sortedGroups.map((frames) => frames.map((frame) => frame.sliceIndex))
      )
    : undefined;

  const expectedSlicesPerTimeSlot = numberOfSlices || imageIdGroups[0]?.length;
  const allGroupsHaveSameLength = imageIdGroups.every(
    (group) => group.length === expectedSlicesPerTimeSlot
  );

  if (!allGroupsHaveSameLength) {
    cs3dLogger.warn(
      'Multiframe 4D split resulted in uneven time slot groups. Expected',
      expectedSlicesPerTimeSlot,
      'slices per time slot.'
    );
  }

  return {
    imageIdGroups,
    splittingTag: 'TimeSlotVector',
    ...(sliceNumbers && { sliceNumbers }),
  };
}

/**
 * The sorted slice numbers of the time slots when the slots hold different
 * slices, else undefined. A number that comes twice in one slot, as with two
 * detectors, does not tell the slices of that slot apart.
 */
function unevenSliceNumbers(groups: number[][]): number[][] | undefined {
  const isEven = groups.every(
    (numbers) =>
      numbers.length === groups[0].length &&
      numbers.every((number, i) => number === groups[0][i])
  );
  const areDistinct = groups.every(
    (numbers) => new Set(numbers).size === numbers.length
  );

  return !isEven && areDistinct ? groups : undefined;
}

function handleCardiac4D(imageIds: string[]): MultiframeSplitResult | null {
  if (!imageIds || imageIds.length === 0) {
    return null;
  }

  const cardiacNumberOfImages = getFiniteValue(
    imageIds[0],
    'CardiacNumberOfImages'
  );

  // Check if CardiacNumberOfImages exists as a detection flag for cardiac 4D data
  if (cardiacNumberOfImages === undefined) {
    return null;
  }

  const stacks: Map<
    string,
    Map<number, Array<{ imageId: string; triggerTime: number }>>
  > = new Map();

  for (const imageId of imageIds) {
    const stackId = getRawTagValue(imageId, 'StackID');
    const inStackPositionNumber = getFiniteValue(
      imageId,
      'InStackPositionNumber'
    );
    const triggerTime = getFiniteValue(imageId, 'TriggerTime');

    if (
      stackId === undefined ||
      inStackPositionNumber === undefined ||
      triggerTime === undefined
    ) {
      return null;
    }

    const stackKey = String(stackId);
    if (!stacks.has(stackKey)) {
      stacks.set(stackKey, new Map());
    }

    const positions = stacks.get(stackKey);
    if (!positions.has(inStackPositionNumber)) {
      positions.set(inStackPositionNumber, []);
    }

    positions.get(inStackPositionNumber).push({ imageId, triggerTime });
  }

  const sortedStackIds = Array.from(stacks.keys()).sort(
    (a, b) => Number(a) - Number(b)
  );
  if (sortedStackIds.length === 0) {
    return null;
  }

  const preparedStacks: Array<{
    stackId: string;
    positions: number[];
    framesByPosition: Map<
      number,
      Array<{ imageId: string; triggerTime: number }>
    >;
  }> = [];

  let timeCount: number | undefined;

  for (const stackId of sortedStackIds) {
    const positions = stacks.get(stackId);
    const sortedPositions = Array.from(positions.keys()).sort((a, b) => a - b);

    for (const position of sortedPositions) {
      const frames = positions.get(position);
      frames.sort((a, b) => a.triggerTime - b.triggerTime);

      // Scanners write the cardiac attributes on ordinary series too. One
      // trigger time for all images of a slice tells no phases apart.
      if (frames[0].triggerTime === frames[frames.length - 1].triggerTime) {
        return null;
      }

      if (timeCount === undefined) {
        timeCount = frames.length;
      } else if (frames.length !== timeCount) {
        return null;
      }
    }

    preparedStacks.push({
      stackId,
      positions: sortedPositions,
      framesByPosition: positions,
    });
  }

  if (!timeCount) {
    return null;
  }

  const imageIdGroups: string[][] = [];
  for (let timeIndex = 0; timeIndex < timeCount; timeIndex++) {
    const group: string[] = [];
    for (const stack of preparedStacks) {
      for (const position of stack.positions) {
        const frames = stack.framesByPosition.get(position);
        group.push(frames[timeIndex].imageId);
      }
    }
    imageIdGroups.push(group);
  }

  return {
    imageIdGroups,
    splittingTag: 'CardiacTriggerTime',
  };
}

const groupBy = (array, key) => {
  return array.reduce((rv, x) => {
    (rv[x[key]] = rv[x[key]] || []).push(x);
    return rv;
  }, {});
};

function getIPPGroups(imageIds: string[]): { [id: string]: Array<MappedIPP> } {
  const ippMetadata: Array<MappedIPP> = imageIds.map((imageId) => {
    const { imagePositionPatient } =
      metaData.get('imagePlaneModule', imageId) || {};
    return { imageId, imagePositionPatient };
  });

  if (!ippMetadata.every((item) => item.imagePositionPatient)) {
    // Fail if any instances don't provide a position
    return null;
  }

  const positionGroups = groupBy(ippMetadata, 'imagePositionPatient');
  const positions = Object.keys(positionGroups);
  const frame_count = positionGroups[positions[0]].length;
  if (frame_count === 1) {
    // Single frame indicates 3D volume
    return null;
  }
  const frame_count_equal = positions.every(
    (k) => positionGroups[k].length === frame_count
  );
  if (!frame_count_equal) {
    // Differences in number of frames per position group --> not a valid MV
    return null;
  }
  return positionGroups;
}

function test4DTag(
  IPPGroups: { [id: string]: Array<MappedIPP> },
  value_getter: (imageId: string) => number
) {
  const frame_groups = {};
  let first_frame_value_set: number[] = [];

  const positions = Object.keys(IPPGroups);
  for (let i = 0; i < positions.length; i++) {
    const frame_value_set: Set<number> = new Set<number>();
    const frames = IPPGroups[positions[i]];

    for (let j = 0; j < frames.length; j++) {
      const frame_value = value_getter(frames[j].imageId) || 0;

      frame_groups[frame_value] = frame_groups[frame_value] || [];
      frame_groups[frame_value].push({ imageId: frames[j].imageId });

      frame_value_set.add(frame_value);
      if (frame_value_set.size - 1 < j) {
        return undefined;
      }
    }

    if (i == 0) {
      first_frame_value_set = Array.from(frame_value_set);
    } else if (!setEquals(first_frame_value_set, frame_value_set)) {
      return undefined;
    }
  }
  return frame_groups;
}

/**
 * The value of the attribute `tag` (a keyword, for example `'TriggerTime'`) of
 * `imageId`: from a provider that answers the keyword, else from the instance
 * metadata, since the default providers do not answer a keyword.
 */
function getRawTagValue(imageId: string, tag: string) {
  return (
    metaData.get(tag, imageId) ??
    metaData.get(MetadataModules.INSTANCE, imageId)?.[tag]
  );
}

function getTagValue(imageId: string, tag: string): number | undefined {
  const value = getRawTagValue(imageId, tag);
  try {
    return parseFloat(value);
  } catch {
    return undefined;
  }
}

/** (0018,0086) has the keyword EchoNumbers; a provider can answer EchoNumber. */
function getEchoNumber(imageId: string): number | undefined {
  const value = getTagValue(imageId, 'EchoNumber');

  return Number.isNaN(value) ? getTagValue(imageId, 'EchoNumbers') : value;
}

function getFiniteValue(imageId: string, tag: string): number | undefined {
  return toFiniteNumber(getTagValue(imageId, tag));
}

/**
 * A private element of the instance of `imageId`, read with
 * `getPrivateTagValue` (block form and hex-key form) from the INSTANCE
 * metadata, then from the NATURALIZED metadata. The last source is a provider
 * that answers the 8-digit hex tag query, with the creator in block 0x10.
 *
 * @param group - 4 hex digits, for example `'0043'`
 * @param element - 2 hex digits, for example `'39'`
 */
function getPrivateValue(
  imageId: string,
  group: string,
  creator: string,
  element: string
) {
  const creatorKey = new RegExp(`^${group}(:|00[1-9A-F][0-9A-F]$)`, 'i');
  let hasCreators = false;
  for (const type of [MetadataModules.INSTANCE, MetadataModules.NATURALIZED]) {
    const instance = metaData.get(type, imageId);
    const value = getPrivateTagValue(instance, group, creator, element);
    if (value !== undefined) {
      return value;
    }
    hasCreators ||=
      !!instance && Object.keys(instance).some((key) => creatorKey.test(key));
  }
  // The creators of the group are known, so a hex tag can be another creator's.
  if (hasCreators) {
    return undefined;
  }
  const hexTag = `${group}10${element}`.toUpperCase();
  return (
    metaData.get(hexTag, imageId) ?? metaData.get(hexTag.toLowerCase(), imageId)
  );
}

function getPhilipsPrivateBValue(imageId: string) {
  // Philips Private Diffusion B-factor tag (2001, 1003)
  // Private creator: Philips Imaging DD 001, VR=FL, VM=1
  const value = getPrivateValue(
    imageId,
    '2001',
    'Philips Imaging DD 001',
    '03'
  );
  try {
    const { InlineBinary } = value;
    if (InlineBinary) {
      const value_bytes = atob(InlineBinary);
      const ary_buf = new ArrayBuffer(value_bytes.length);
      const dv = new DataView(ary_buf);
      for (let i = 0; i < value_bytes.length; i++) {
        dv.setUint8(i, value_bytes.charCodeAt(i));
      }
      return new Float32Array(ary_buf)[0];
    }

    return parseFloat(value);
  } catch {
    return undefined;
  }
}

function getSiemensPrivateBValue(imageId: string) {
  // Siemens Private Diffusion B-factor tag (0019, 100c)
  // Private creator: SIEMENS MR HEADER, VR=IS, VM=1
  let value = getPrivateValue(imageId, '0019', 'SIEMENS MR HEADER', '0C');

  try {
    const { InlineBinary } = value;
    if (InlineBinary) {
      value = atob(InlineBinary);
    }
    return parseFloat(value);
  } catch {
    return undefined;
  }
}

function getGEPrivateBValue(imageId: string) {
  // GE Private Diffusion B-factor tag (0043, 1039)
  // Private creator: GEMS_PARM_01, VR=IS, VM=4
  let value = getPrivateValue(imageId, '0043', 'GEMS_PARM_01', '39');

  try {
    const { InlineBinary } = value;
    if (InlineBinary) {
      value = atob(InlineBinary).split('//');
    }
    return parseFloat(value[0]) % 100000;
  } catch {
    return undefined;
  }
}

function setEquals(set_a: number[], set_b: Set<number>): boolean {
  if (set_a.length != set_b.size) {
    return false;
  }
  for (let i = 0; i < set_a.length; i++) {
    if (!set_b.has(set_a[i])) {
      return false;
    }
  }
  return true;
}

function getPetFrameReferenceTime(imageId) {
  const moduleInfo = metaData.get('petImageModule', imageId);
  return moduleInfo ? moduleInfo['frameReferenceTime'] : 0;
}

/**
 * Split the imageIds array by 4D tags into groups. Each group must have the
 * same number of imageIds or the same imageIds array passed in is returned. Only
 * the time slots of one multiframe object can be uneven. `sliceNumbers` then
 * tells on which slice each image lies, when the object says so (SliceVector).
 *
 * For multiframe images (NumberOfFrames > 1), this function checks for
 * TimeSlotVector (0054,0070) which is common in NM (Nuclear Medicine) gated
 * SPECT/PET images. The TimeSlotVector indicates which time slot each frame
 * belongs to, and SliceVector (0054,0080) indicates the slice position.
 *
 * @param imageIds - array of imageIds
 * @returns imageIds grouped by 4D tags
 */
function splitImageIdsBy4DTags(imageIds: string[]): {
  imageIdGroups: string[][];
  splittingTag: string | null;
  sliceNumbers?: number[][];
} {
  const multiframeResult = handleMultiframe4D(imageIds);
  if (multiframeResult) {
    return multiframeResult;
  }

  const cardiacResult = handleCardiac4D(imageIds);
  if (cardiacResult) {
    return cardiacResult;
  }

  const positionGroups = getIPPGroups(imageIds);
  if (!positionGroups) {
    return { imageIdGroups: [imageIds], splittingTag: null };
  }

  const tags = [
    'TemporalPositionIdentifier',
    'DiffusionBValue',
    'TriggerTime',
    'EchoTime',
    'EchoNumber',
    'PhilipsPrivateBValue',
    'SiemensPrivateBValue',
    'GEPrivateBValue',
    'PetFrameReferenceTime',
  ];

  const fncList2 = [
    (imageId) => getTagValue(imageId, tags[0]),
    (imageId) => getTagValue(imageId, tags[1]),
    (imageId) => getTagValue(imageId, tags[2]),
    (imageId) => getTagValue(imageId, tags[3]),
    getEchoNumber,
    getPhilipsPrivateBValue,
    getSiemensPrivateBValue,
    getGEPrivateBValue,
    getPetFrameReferenceTime,
  ];

  for (let i = 0; i < fncList2.length; i++) {
    const frame_groups = test4DTag(positionGroups, fncList2[i]);
    if (frame_groups) {
      const sortedKeys = Object.keys(frame_groups)
        .map(Number.parseFloat)
        .sort((a, b) => a - b);

      const imageIdGroups = sortedKeys.map((key) =>
        frame_groups[key].map((item) => item.imageId)
      );
      return { imageIdGroups, splittingTag: tags[i] };
    }
  }

  // Return the same imagesIds for non-4D volumes and indicate no tag was used
  return { imageIdGroups: [imageIds], splittingTag: null };
}

export default splitImageIdsBy4DTags;
export { handleMultiframe4D, generateFrameImageId };
