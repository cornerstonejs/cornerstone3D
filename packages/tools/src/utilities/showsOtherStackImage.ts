import type { Types } from '@cornerstonejs/core';

/**
 * Whether NEW_IMAGE says that a viewport draws another image of a stack. The
 * camera of a stack moves to the plane of an image when that image is there,
 * after the CAMERA_MODIFIED of the scroll, so what follows the plane follows
 * it here. A volume moves its camera at once and fires CAMERA_MODIFIED for it,
 * and a better stage of the image on display moves nothing.
 */
export default function showsOtherStackImage({
  cause,
  image,
}: Types.EventTypes.NewImageEventDetail): boolean {
  return cause !== 'betterStage' && image !== undefined;
}
