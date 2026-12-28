import splitImageIdsBy4DTags from './splitImageIdsBy4DTags';

/**
 * Get some info about 4D image sets. The dimension groups (groups of
 * imageIds) are returned when the imageIds represents a 4D volume.
 * @param imageIds - Array of Cornerstone Image Object's imageIds
 * @returns 4D series infos
 */
function getDynamicVolumeInfo(imageIds) {
  const { imageIdGroups: dimensionGroups, splittingTag } =
    splitImageIdsBy4DTags(imageIds);
  const isDynamicVolume = dimensionGroups.length > 1;

  return { isDynamicVolume, dimensionGroups, splittingTag };
}

export default getDynamicVolumeInfo;
