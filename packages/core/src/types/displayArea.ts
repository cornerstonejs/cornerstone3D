import type InterpolationType from '../enums/InterpolationType';

/**
 * The display area type allows specifying or updating the image position and
 * size based on the display area that it is shown in and based on the image
 * size.
 *
 * Two types are currently defined, the default 'FIT', specifies scaling
 * to fit the given image area.  For this type, the area  that is scaled to
 * fit is the imageArea times the image size.  For example, an imageArea of
 * `[0.5,2]` with a 512 square image will try to fit 0.5*512 = 256 pixels width wise,
 * and 2*512 = 1024 height wise.
 *
 * The type 'SCALE' means to use a scale factor, such as 1.0, which means to make
 * every image pixel fit one physical display pixel.
 *
 * Then, the image is positioned such that the image fractional position imagePoint
 * is located at the canvas fractional point canvasPoint.  Using fractional
 * points allows being independent of image size.
 *
 * In a planar viewport the image is the picture as the viewport shows it: an
 * image that is turned by 90 degrees fits by its height as its width, and the
 * imageArea and the imagePoint are fractions of the box around the turned
 * image.
 *
 * Finally, `storeAsInitialCamera` makes the display area the one that
 * `resetViewState()` of a planar viewport shows again. Zoom 1 and pan [0, 0]
 * stay the fit of the image.
 */
interface DisplayArea {
  type?: 'SCALE' | 'FIT';
  scale?: number;
  interpolationType?: InterpolationType;
  imageArea?: [number, number]; // areaX, areaY
  imageCanvasPoint?: {
    /** Use the fractional imagePoint as the target image point to position */
    imagePoint: [number, number]; // imageX, imageY
    /** Pan the image such that the target imagePoint is located at the
     * canvas point fraction of the canvas.
     */
    canvasPoint?: [number, number]; // canvasX, canvasY
  };
  /** Makes this display area the one that `resetViewState()` shows. */
  storeAsInitialCamera?: boolean;
}

export type { DisplayArea as default };
