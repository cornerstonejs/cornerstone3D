/**
 * Cornerstone Nifti volume loader events
 */
enum Events {
  /**
   * Event fired when the voxels of a Nifti file are downloaded, unpacked and
   * scaled. It comes once for each download of a file, before the slices that
   * wait for the voxels become images. The promise of
   * `createNiftiImageIdsAndCacheMetadata` tells when the header is read, and
   * `volume.load(callback)` when every slice of a volume is there.
   */
  NIFTI_VOLUME_LOADED = 'CORNERSTONE_NIFTI_VOLUME_LOADED',
  /**
   * Event fired when a Nifti volume has some progress in loading
   */
  NIFTI_VOLUME_PROGRESS = 'CORNERSTONE_NIFTI_VOLUME_PROGRESS',
}

export default Events;
