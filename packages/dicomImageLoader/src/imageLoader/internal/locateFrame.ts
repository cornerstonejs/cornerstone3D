import { Enums } from '@cornerstonejs/core';
import findIndexOfString from '../wadors/findIndexOfString';

const { ImageQualityStatus } = Enums;

/**
 * Finds the frame in a response, or in the part of it that has arrived, and
 * copies nothing.
 *
 * @param contentType - guess of the root content type
 * @param response - the bytes that have arrived
 * @param options - contains already computed values from
 *        earlier calls, allowing additional calls to be made to fetch
 *        additional data.
 * @param searchedLength - the length up to which an earlier call for this
 *        response has searched for the end of the frame. A boundary can lie
 *        across that place, so the search goes back by its length.
 * @returns what `extractMultipart` returns, with the place of the frame instead
 *        of its pixel data: `start` and `end` as `slice` takes them, none when
 *        the response is the frame
 */
export default function locateFrame(
  contentType: string,
  response: Uint8Array,
  options?,
  searchedLength = 0
) {
  options ||= {};
  // request succeeded, Parse the multi-part mime response
  const isPartial = !!options?.isPartial;
  if (contentType.indexOf('multipart') === -1) {
    return {
      contentType,
      imageQualityStatus: isPartial
        ? ImageQualityStatus.SUBRESOLUTION
        : ImageQualityStatus.FULL_RESOLUTION,
      // Nothing in a single part marks its end, so the request has to tell.
      extractDone: !isPartial,
    };
  }

  let { tokenIndex, responseHeaders, boundary, multipartContentType } = options;

  // First look for the multipart mime header
  tokenIndex ||= findIndexOfString(response, '\r\n\r\n');

  if (tokenIndex === -1) {
    throw new Error('invalid response - no multipart mime header');
  }

  if (!boundary) {
    const header = uint8ArrayToString(response, 0, tokenIndex);
    // Now find the boundary  marker
    responseHeaders = header.split('\r\n');
    boundary = findBoundary(responseHeaders);

    if (!boundary) {
      throw new Error('invalid response - no boundary marker');
    }
  }
  const offset = tokenIndex + 4; // skip over the \r\n\r\n

  // find the terminal boundary marker
  const endIndex = findIndexOfString(
    response,
    boundary,
    Math.max(offset, searchedLength - boundary.length)
  );

  if (endIndex === -1 && !isPartial) {
    throw new Error('invalid response - terminating boundary not found');
  }

  multipartContentType ||= findContentType(responseHeaders);

  options.tokenIndex = tokenIndex;
  options.boundary = boundary;
  options.responseHeaders = responseHeaders;
  options.multipartContentType = multipartContentType;
  options.isPartial = endIndex === -1;

  // return the info for this pixel data
  return {
    contentType: multipartContentType,
    // done indicates if the read has finished the entire image, not if
    // the image is completely available
    extractDone: !isPartial || endIndex !== -1,
    tokenIndex,
    responseHeaders,
    boundary,
    multipartContentType,
    start: offset,
    // Exclude the \r\n as well as the boundary
    end: endIndex - 2,
  };
}

export function findBoundary(header: string[]): string {
  for (let i = 0; i < header.length; i++) {
    if (header[i].substr(0, 2) === '--') {
      return header[i];
    }
  }
}

export function findContentType(header: string[]): string {
  for (let i = 0; i < header.length; i++) {
    // Header field names are case-insensitive (RFC 2045, RFC 7230)
    if (header[i].substr(0, 13).toLowerCase() === 'content-type:') {
      return header[i].substr(13).trim();
    }
  }
}

export function uint8ArrayToString(data, offset, length) {
  offset = offset || 0;
  length = length || data.length - offset;
  let str = '';

  for (let i = offset; i < offset + length; i++) {
    str += String.fromCharCode(data[i]);
  }

  return str;
}
