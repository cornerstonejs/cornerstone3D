import type { Types } from '@cornerstonejs/core';
import { xhrRequest } from './index';
import type { streamRequestForDecode } from './streamRequest';
import type { DownloadWatch } from './watchDownload';
import rangeRequest from './rangeRequest';
import extractMultipart from '../wadors/extractMultipart';
import { getImageQualityStatus } from '../wadors/getImageQualityStatus';
import type { CornerstoneWadoRsLoaderOptions } from '../wadors/loadImage';

/**
 * Requests a frame in the way that the retrieve options ask for.
 *
 * @param stream - the request for a frame that is read while it arrives
 */
export default function requestFrame(
  uri: string,
  imageId: string,
  mediaType: string,
  options: CornerstoneWadoRsLoaderOptions | undefined,
  stream: typeof streamRequestForDecode,
  watch?: DownloadWatch
) {
  options ??= {};
  const { streamingData, retrieveOptions = {} as Types.RetrieveOptions } =
    options;
  const headers = {
    Accept: mediaType,
  };

  // Add urlArguments to the url for retrieving - allows accept and other
  // parameters to be added.
  let url = retrieveOptions.urlArguments
    ? `${uri}${uri.indexOf('?') === -1 ? '?' : '&'}${
        retrieveOptions.urlArguments
      }`
    : uri;

  // Replace the /frames/ part of the path with another path to choose
  // a different resource type.
  if (retrieveOptions.framesPath) {
    url = url.replace('/frames/', retrieveOptions.framesPath);
  }

  // Only consecutive ranges for the same resource share a prefix. A full
  // request starts a new representation, even if the URL did not change.
  const isRange =
    (retrieveOptions as Types.RangeRetrieveOptions).rangeIndex !== undefined;
  if (!isRange || streamingData?.url !== url) {
    options.streamingData = { url };
  }

  if (isRange) {
    return rangeRequest(url, imageId, headers, options, watch);
  }

  // Use the streaming parser only when configured to do so
  if ((retrieveOptions as Types.StreamingRetrieveOptions).streaming) {
    return stream(url, imageId, headers, options, watch);
  }

  /**
   * Not progressively rendering, use regular xhr request.
   */
  const loadPromise = xhrRequest(url, imageId, headers, {}, watch);
  const { xhr } = loadPromise;

  return loadPromise.then(function (imageFrameAsArrayBuffer /* , xhr*/) {
    const contentType =
      xhr.getResponseHeader('Content-Type') || 'application/octet-stream';
    const extracted = extractMultipart(
      contentType,
      new Uint8Array(imageFrameAsArrayBuffer)
    );
    extracted.imageQualityStatus = getImageQualityStatus(retrieveOptions, true);
    return extracted;
  });
}
