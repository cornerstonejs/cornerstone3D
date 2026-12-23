/**
 * The files of the application, by the number in their image id.
 *
 * An id names one file for good. The metadata, the calibration, the cached image
 * and the annotations of a file are all kept by its id, and they outlive the
 * file here. So a number is never used again, also not after `purge`: another
 * file would show the picture and the pixel size of the earlier one.
 *
 * `remove` and `purge` let go of the files only, because an image can still be
 * open. The metadata of an image hold the pixels of its file: the application
 * clears them, with `utilities.clearTypedCacheData` of `@cornerstonejs/metadata`,
 * when it closes the image.
 */
const files = new Map<number, Blob>();
let nextIndex = 0;

function add(file: Blob): string {
  const fileIndex = nextIndex++;

  files.set(fileIndex, file);

  return `dicomfile:${fileIndex}`;
}

function get(index: number): Blob {
  return files.get(index);
}

function remove(index: number): void {
  files.delete(index);
}

function purge(): void {
  files.clear();
}

export default {
  add,
  get,
  remove,
  purge,
};
