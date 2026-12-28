import { expose } from 'comlink';
import { Image, ImageType, IntTypes, PixelTypes } from 'itk-wasm';
import {
  getPipelinesBaseUrl,
  setPipelinesBaseUrl,
  morphologicalContourInterpolation,
} from '@itk-wasm/morphological-contour-interpolation';

const defaultBaseUrl = getPipelinesBaseUrl();

expose({
  async interpolateLabelmap({ mask, geometry, configuration = {} }) {
    const { dimensions, origin, spacing, direction } = geometry;
    const image = new Image(
      new ImageType(3, IntTypes.UInt8, PixelTypes.Scalar, 1)
    );
    image.name = 'interpolation';
    image.origin = origin;
    image.spacing = spacing;
    image.direction = new Float64Array(direction);
    image.size = dimensions;
    image.data = mask;

    const { pipelinesBaseUrl, ...options } = configuration;
    setPipelinesBaseUrl(pipelinesBaseUrl ?? defaultBaseUrl);
    const { outputImage } = await morphologicalContourInterpolation(image, {
      ...options,
      label: 1,
      webWorker: false,
    });
    return outputImage.data;
  },
});
