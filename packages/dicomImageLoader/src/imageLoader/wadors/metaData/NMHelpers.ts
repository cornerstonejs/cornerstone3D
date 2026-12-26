import { utilities } from '@cornerstonejs/core';
import getTagValue from '../getTagValue';
import getValue from './getValue';
import isNMReconstructable from '../../isNMReconstructable';
import getNumberValue from './getNumberValue';
import getNumberValues from './getNumberValues';

/**
 * Checks if the modality is Nuclear Medicine (NM)
 * @param metaData The metadata object containing DICOM tags
 * @returns True if the modality includes 'NM', false otherwise
 */
function isNMModality(metaData) {
  const modality = getValue(metaData['00080060']) as string;

  return modality.includes('NM');
}

/**
 * Get a subpart of Image Type dicom tag defined by index
 * @param {*} metaData
 * @param {*} index 0 based index of the subtype
 */
function getImageTypeSubItemFromMetadata(metaData, index) {
  const imageType = getTagValue(metaData['00080008'], false);

  // A server can store ImageType as one backslash-joined value.
  return utilities.asMultiValueArray(imageType)[index];
}
/**
 * Extracts the orientation from NM multiframe metadata, if image type
 * equal to RECON TOMO or RECON GATED TOMO
 * @param {*} metaData
 * @returns
 */
function extractOrientationFromNMMultiframeMetadata(metaData) {
  let imageOrientationPatient;
  const imageSubType = getImageTypeSubItemFromMetadata(metaData, 2);

  if (imageSubType && isNMReconstructable(imageSubType)) {
    const detectorInformationSequence = getTagValue(metaData['00540022']);

    if (detectorInformationSequence) {
      imageOrientationPatient = getNumberValues(
        detectorInformationSequence['00200037'],
        6
      );
    }
  }

  return imageOrientationPatient;
}

/**
 * How many slices a frame lies after the first slice. The Slice Vector
 * (0054,0080) gives the slice of each frame, which starts again in each time
 * slot of a gated tomo. Without it, the frames are the slices in order.
 */
function slicesBeforeFrame(metaData, frameNumber: number): number {
  const slices = getNumberValues(metaData['00540080']);
  const numberOfFrames = getNumberValue(metaData['00280008']);
  const offset =
    slices?.length === numberOfFrames
      ? slices[frameNumber - 1] - Math.min(...slices)
      : NaN;

  return Number.isFinite(offset) ? offset : frameNumber - 1;
}

/**
 * Extracts the position from NM multiframe dataset, if image type
 * equal to RECON TOMO or RECON GATED TOMO
 *
 * The Detector Information Sequence gives the position of the first slice. A
 * later frame lies Spacing Between Slices (0018,0088) further along the normal
 * of the orientation for each slice before it.
 * @param {*} metaData
 * @param frameNumber - The 1-based frame; the first frame when not given.
 * @returns
 */
function extractPositionFromNMMultiframeMetadata(metaData, frameNumber = 1) {
  let imagePositionPatient;
  const imageSubType = getImageTypeSubItemFromMetadata(metaData, 2);

  if (imageSubType && isNMReconstructable(imageSubType)) {
    const detectorInformationSequence = getTagValue(metaData['00540022']);

    if (detectorInformationSequence) {
      imagePositionPatient = getNumberValues(
        detectorInformationSequence['00200032'],
        3
      );

      const orientation =
        getNumberValues(metaData['00200037'], 6) ??
        getNumberValues(detectorInformationSequence['00200037'], 6);
      const spacing = getNumberValue(metaData['00180088']);

      if (
        imagePositionPatient &&
        orientation &&
        spacing &&
        Number.isInteger(frameNumber) &&
        frameNumber > 1
      ) {
        const [rx, ry, rz, cx, cy, cz] = orientation;
        const normal = [
          ry * cz - rz * cy,
          rz * cx - rx * cz,
          rx * cy - ry * cx,
        ];
        const distance = spacing * slicesBeforeFrame(metaData, frameNumber);

        imagePositionPatient = imagePositionPatient.map(
          (value, i) => value + normal[i] * distance
        );
      }
    }
  }

  return imagePositionPatient;
}

export {
  extractOrientationFromNMMultiframeMetadata,
  extractPositionFromNMMultiframeMetadata,
  isNMModality,
  getImageTypeSubItemFromMetadata,
};
