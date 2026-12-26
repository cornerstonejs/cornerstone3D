import requestFrame from '../internal/requestFrame';
import streamRequest from '../internal/streamRequest';
import type { CornerstoneWadoRsLoaderOptions } from './loadImage';

function getPixelData(
  uri: string,
  imageId: string,
  mediaType = 'application/octet-stream',
  options?: CornerstoneWadoRsLoaderOptions
) {
  return requestFrame(uri, imageId, mediaType, options, streamRequest);
}

export default getPixelData;
