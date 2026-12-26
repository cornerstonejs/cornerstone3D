import locateFrame from '../internal/locateFrame';

export {
  findBoundary,
  findContentType,
  uint8ArrayToString,
} from '../internal/locateFrame';

/**
 * Extracts multipart/related data or single part data from a response byte
 * array.
 *
 * @param contentType - guess of the root content type
 * @param imageFrameAsArrayBuffer - array buffer containing the image frame
 * @param options - contains already computed values from
 *        earlier calls, allowing additional calls to be made to fetch
 *        additional data.
 * @param isPartial - indicates the file may end partially
 * @returns a compressed image frame containing the pixel data.
 */
export default function extractMultipart(
  contentType: string,
  imageFrameAsArrayBuffer,
  options?
) {
  const response = new Uint8Array(imageFrameAsArrayBuffer);
  const { start, end, ...extracted } = locateFrame(
    contentType,
    response,
    options
  );

  return {
    ...extracted,
    pixelData:
      start === undefined
        ? response
        : imageFrameAsArrayBuffer.slice(start, end),
  };
}
