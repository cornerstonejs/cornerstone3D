import type { WADORSMetaData } from '../../types';
import imageIdToURI from '../imageIdToURI';
import { combineFrameInstance } from './combineFrameInstance';

let metadataByImageURI = [];
let multiframeMetadataByImageURI = {};
/** The last id that was read, and its URI. */
let lastImageId = '';
let lastImageURI = '';

import getValue from './metaData/getValue';

// get metadata information for the first frame
function _retrieveMultiframeMetadataImageURI(imageURI) {
  const lastSlashIdx = imageURI.indexOf('/frames/') + 8;
  const frameNumber = imageURI.slice(lastSlashIdx);
  // calculating frame number
  const frame = parseInt(frameNumber, 10);
  // The frame 1 contains the multiframe information. Its URI is the one that was
  // asked for in most reads: to look up a copy of it takes far longer, because
  // the text has to be put together and hashed again.
  const firstFrameURI =
    frameNumber === '1' ? imageURI : `${imageURI.slice(0, lastSlashIdx)}1`;

  const metadata = metadataByImageURI[firstFrameURI];

  return {
    metadata,
    frame,
  };
}

function retrieveMultiframeMetadataImageId(imageId) {
  const imageURI = imageIdToURI(imageId);

  return _retrieveMultiframeMetadataImageURI(imageURI);
}

function isMultiframe(metadata) {
  // test for presence of Shared Functional Groups Sequence or Per-Frame Functional Groups Sequence
  if (
    metadata['52009230'] !== undefined ||
    metadata['52009229'] !== undefined
  ) {
    return true;
  }
  // Checks if dicomTag NumberOf Frames exists and it is greater than one
  const numberOfFrames = getValue<number>(metadata['00280008']);

  return numberOfFrames && numberOfFrames > 1;
}

function add(imageId: string, metadata: WADORSMetaData) {
  const imageURI = imageIdToURI(imageId);

  Object.defineProperty(metadata, 'isMultiframe', {
    value: isMultiframe(metadata),
    enumerable: false,
  });

  metadataByImageURI[imageURI] = metadata;
}

/**
 * An image is asked for many of its values in a row. A URI that is cut from the
 * id each time is a new text, which the lookups have to hash again.
 */
function uriToRead(imageId: string): string {
  if (imageId === lastImageId) {
    return lastImageURI;
  }
  const imageURI = imageIdToURI(imageId);

  if (typeof imageId === 'string') {
    lastImageId = imageId;
    lastImageURI = imageURI;
  }
  return imageURI;
}

// multiframes images will have only one imageId returned by the dicomweb
// client and registered in metadataByImageURI for all the n frames. If an
// imageId does not have metadata, or it does not have at all, or the imageID
// belongs to a frame, not registered in metadataByImageURI
function get(imageId: string): WADORSMetaData {
  const imageURI = uriToRead(imageId);

  // Check if the metadata is already available
  const metadata = metadataByImageURI[imageURI];

  if (metadata && !metadata?.isMultiframe) {
    // Return the metadata for single-frame images
    return metadata;
  }

  const cachedMetadata = multiframeMetadataByImageURI[imageURI];

  if (cachedMetadata) {
    return cachedMetadata;
  }

  // Try to get the metadata for a specific frame of a multiframe image
  const retrievedMetadata = _retrieveMultiframeMetadataImageURI(imageURI);

  if (!retrievedMetadata || !retrievedMetadata.metadata) {
    return;
  }

  const { metadata: firstFrameMetadata, frame } = retrievedMetadata;

  if (firstFrameMetadata) {
    // Combine the metadata from the first frame with the metadata from the specified frame
    const combined = combineFrameInstance(frame, firstFrameMetadata);

    multiframeMetadataByImageURI[imageURI] = combined;

    return combined;
  }
}

function remove(imageId) {
  const imageURI = imageIdToURI(imageId);

  metadataByImageURI[imageURI] = undefined;

  multiframeMetadataByImageURI[imageURI] = undefined;
}

function purge() {
  metadataByImageURI = [];
  multiframeMetadataByImageURI = {};
}

export { metadataByImageURI, isMultiframe, retrieveMultiframeMetadataImageId };

export default {
  add,
  get,
  remove,
  purge,
};
