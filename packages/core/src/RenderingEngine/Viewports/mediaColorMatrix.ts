import type { RGB, VOIRange } from '../../types';

/**
 * The narrowest window: one grey level, which makes each value black or white.
 * The filter of Firefox overflows with a steeper one.
 */
const MIN_WINDOW_WIDTH = 1;

/**
 * The window and the white balance of a picture that the browser draws itself,
 * a slide or a video, as the matrix of an SVG `feColorMatrix`: four rows of
 * the factors of red, green, blue and alpha, and an offset, all for values
 * from 0 to 1.
 *
 * The average white is balanced first, to equal red, green and blue. The window
 * then maps `lower` to black and `upper` to white, on the values of the file,
 * as on the other viewports. An average white that has no positive number in
 * each channel, as that of a black frame, cannot be balanced and does nothing.
 *
 * @returns undefined when the picture stays as it is.
 */
export default function getMediaColorMatrix(
  voiRange?: VOIRange,
  averageWhite?: RGB
): number[] | undefined {
  const { lower = 0, upper = 255 } = voiRange ?? {};
  const width = Math.max(upper - lower, MIN_WINDOW_WIDTH);
  const white = averageWhite?.every((value) => value > 0 && value < Infinity)
    ? averageWhite
    : [255, 255, 255];
  const maxWhite = Math.max(...white);
  const [red, green, blue] = white.map(
    (value) => ((maxWhite / value) * 255) / width
  );
  const offset = lower === 0 ? 0 : -lower / width;

  if (red === 1 && green === 1 && blue === 1 && offset === 0) {
    return;
  }

  return [
    ...[red, 0, 0, 0, offset],
    ...[0, green, 0, 0, offset],
    ...[0, 0, blue, 0, offset],
    ...[0, 0, 0, 1, 0],
  ];
}
