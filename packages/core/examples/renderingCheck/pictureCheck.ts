/**
 * Decides whether a pane shows the right picture, with no reference image
 * and no server: the page computes on the CPU what the pane should show from
 * the voxels it loaded, and compares the canvas with it.
 *
 * - The view transform (`canvasToWorld`) is computed on the CPU and is the
 *   same on every device, so it is used to place the probe points. What the
 *   check tests is the drawing: the GPU textures, the shaders, the copy to
 *   the canvas, or the canvas path of the CPU backend.
 * - The voxel values come from the volume in memory, and the window, the
 *   invert, the colormap and the opacities from the presentation the page
 *   set. None of the library's drawing code is used for the reference.
 * - The comparison is a correlation over probe points inside the data, so a
 *   small difference in interpolation or in the window formula does not
 *   matter, while a blank, flat, garbled, shifted or wrong-slice picture does.
 */
import type { PlanarViewport, Types } from '@cornerstonejs/core';
import vtkColorMaps from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction/ColorMaps';
import type { PictureCheck } from './types';

export type ReferenceLayer = {
  volume: Types.IImageVolume;
  voiRange: { lower: number; upper: number };
  invert?: boolean;
  /** A colour layer drawn over the one below it. */
  colormap?: {
    name: string;
    opacity: Array<{ value: number; opacity: number }>;
  };
};

export type PaneReference = {
  viewport: PlanarViewport;
  layers: ReferenceLayer[];
  /** A maximum intensity projection through a slab of this thickness, in mm. */
  mipSlabThickness?: number;
  labelmap?: Types.IImageVolume;
  /** The background of the pane, each channel from 0 to 1. */
  background: [number, number, number];
};

/** A correlation at or above this is the same picture. */
export const MATCH_CORRELATION = 0.9;
/** A correlation at or above this is a related but different picture. */
export const WEAK_CORRELATION = 0.6;
/** A labelmap overlap below this is a missing or misplaced labelmap. */
const MIN_LABELMAP_DICE = 0.5;
/** A pixel with this much colour (max minus min channel) shows a label. */
const LABEL_CHROMA = 24;
/** The long edge of a pane's pictures in the report, in pixels. */
const THUMBNAIL_EDGE = 200;
/** PNG keeps every grey level that the pane showed. */
const PICTURE_TYPE = 'image/png';
/** The quality of a lossy picture type (JPEG, WebP); PNG ignores it. */
const PICTURE_QUALITY = 0.75;

type Sampler = {
  /** Continuous voxel index of a world point. */
  toIndex: (world: Types.Point3) => Types.Point3;
  inside: (index: Types.Point3) => boolean;
  /** Trilinear value at a continuous index inside the volume. */
  linear: (index: Types.Point3) => number;
  nearest: (index: Types.Point3) => number;
};

function makeSampler(volume: Types.IImageVolume): Sampler {
  const [nx, ny, nz] = volume.dimensions;
  const voxels = volume.voxelManager as Types.IVoxelManager<number>;
  const imageData = volume.imageData;
  const read = (i: number, j: number, k: number) =>
    Number(voxels.getAtIJK(i, j, k) ?? 0) || 0;
  const clampIndex = (value: number, size: number) =>
    Math.min(size - 1, Math.max(0, value));

  return {
    toIndex: (world) =>
      imageData.worldToIndex(world, [0, 0, 0]) as unknown as Types.Point3,
    inside: ([i, j, k]) =>
      i >= -0.5 &&
      j >= -0.5 &&
      k >= -0.5 &&
      i <= nx - 0.5 &&
      j <= ny - 0.5 &&
      k <= nz - 0.5,
    nearest: ([i, j, k]) =>
      read(
        clampIndex(Math.round(i), nx),
        clampIndex(Math.round(j), ny),
        clampIndex(Math.round(k), nz)
      ),
    linear: ([i, j, k]) => {
      const x = clampIndex(i, nx);
      const y = clampIndex(j, ny);
      const z = clampIndex(k, nz);
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const z0 = Math.floor(z);
      const x1 = Math.min(x0 + 1, nx - 1);
      const y1 = Math.min(y0 + 1, ny - 1);
      const z1 = Math.min(z0 + 1, nz - 1);
      const fx = x - x0;
      const fy = y - y0;
      const fz = z - z0;
      const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
      const plane = (zz: number) =>
        lerp(
          lerp(read(x0, y0, zz), read(x1, y0, zz), fx),
          lerp(read(x0, y1, zz), read(x1, y1, zz), fx),
          fy
        );

      return lerp(plane(z0), plane(z1), fz);
    },
  };
}

/** Linear interpolation in a list of points `[x, a, b, c, x, a, b, c, ...]`. */
function interpolatePoints(points: number[], x: number): number[] {
  const stride = 4;
  const count = points.length / stride;

  if (x <= points[0]) {
    return points.slice(1, stride);
  }

  for (let index = 1; index < count; index++) {
    const right = points[index * stride];

    if (x <= right) {
      const left = points[(index - 1) * stride];
      const t = right === left ? 0 : (x - left) / (right - left);

      return [1, 2, 3].map(
        (channel) =>
          points[(index - 1) * stride + channel] * (1 - t) +
          points[index * stride + channel] * t
      );
    }
  }

  return points.slice((count - 1) * stride + 1, count * stride);
}

/** The colour of a colour layer for a value, from the vtk.js preset. */
function makeColormap(
  layer: ReferenceLayer
): ((value: number) => { rgb: number[]; alpha: number }) | undefined {
  if (!layer.colormap) {
    return undefined;
  }

  const preset = vtkColorMaps.getPresetByName(layer.colormap.name);
  const points: number[] = preset?.RGBPoints ?? [0, 0, 0, 0, 1, 1, 1, 1];
  const first = points[0];
  const last = points[points.length - 4];
  const opacityPoints = layer.colormap.opacity.flatMap(({ value, opacity }) => [
    value,
    opacity,
    0,
    0,
  ]);
  const { lower, upper } = layer.voiRange;

  return (value) => {
    const t = Math.min(1, Math.max(0, (value - lower) / (upper - lower || 1)));

    return {
      rgb: interpolatePoints(points, first + t * (last - first)),
      alpha: interpolatePoints(opacityPoints, value)[0],
    };
  };
}

/** The grey level of a value under the window of a layer, from 0 to 1. */
function grey(layer: ReferenceLayer, value: number): number {
  const { lower, upper } = layer.voiRange;
  const level = Math.min(
    1,
    Math.max(0, (value - lower) / (upper - lower || 1))
  );

  return layer.invert ? 1 - level : level;
}

type Probe = {
  observed: [number, number, number];
  expected?: [number, number, number];
  label?: boolean;
};

function pearson(a: number[], b: number[]): number | undefined {
  const n = a.length;

  if (n < 16) {
    return undefined;
  }

  let meanA = 0;
  let meanB = 0;

  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }

  meanA /= n;
  meanB /= n;

  let covariance = 0;
  let varianceA = 0;
  let varianceB = 0;

  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    covariance += da * db;
    varianceA += da * da;
    varianceB += db * db;
  }

  // An expected picture with no structure cannot be correlated.
  if (varianceB / n < 1) {
    return undefined;
  }

  return varianceA === 0 ? 0 : covariance / Math.sqrt(varianceA * varianceB);
}

/** Copies a canvas into a 2D canvas, so that both canvas kinds read alike. */
export function readCanvas(canvas: HTMLCanvasElement): {
  copy: HTMLCanvasElement;
  pixels: Uint8ClampedArray;
} {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0);

  return {
    copy,
    pixels: context.getImageData(0, 0, copy.width, copy.height).data,
  };
}

/** A picture of a canvas, at most THUMBNAIL_EDGE pixels on its long edge. */
function thumbnailOf(source: HTMLCanvasElement, smooth = true): string {
  const scale = Math.min(
    1,
    THUMBNAIL_EDGE / Math.max(source.width, source.height, 1)
  );
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const context = canvas.getContext('2d');
  context.imageSmoothingEnabled = smooth;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);

  return canvas.toDataURL(PICTURE_TYPE, PICTURE_QUALITY);
}

/** Statistics of the whole canvas that need no reference. */
function canvasStatistics(pixels: Uint8ClampedArray) {
  const pixelCount = pixels.length / 4;
  const stride = Math.max(1, Math.floor(pixelCount / 100000));
  const histogram = new Uint32Array(256);
  const colours = new Map<number, number>();
  let samples = 0;
  let sum = 0;
  let sumSquares = 0;

  for (let p = 0; p < pixelCount; p += stride) {
    const r = pixels[p * 4];
    const g = pixels[p * 4 + 1];
    const b = pixels[p * 4 + 2];
    const luma = (r + g + b) / 3;
    const colour = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

    histogram[Math.round(luma)]++;
    colours.set(colour, (colours.get(colour) ?? 0) + 1);
    sum += luma;
    sumSquares += luma * luma;
    samples++;
  }

  const mean = sum / samples;
  const minimumCount = Math.max(2, samples * 0.0005);

  return {
    lumaStd: Math.sqrt(Math.max(0, sumSquares / samples - mean * mean)),
    distinctLevels: histogram.filter((count) => count >= minimumCount).length,
    dominantShare: Math.max(...colours.values()) / samples,
  };
}

const round = (value: number | undefined, digits = 3) =>
  value === undefined ? undefined : Number(value.toFixed(digits));

/**
 * Checks the picture of one pane against the picture computed on the CPU.
 *
 * @param reference - the pane, its layers and their looks
 * @param withThumbnails - adds a picture of the pane and of the reference
 */
export function checkPicture(
  reference: PaneReference,
  withThumbnails = true
): PictureCheck {
  const started = performance.now();
  const { viewport, layers, labelmap, background } = reference;
  const canvas = viewport.getCanvas();
  const cssWidth = canvas?.clientWidth || viewport.element.clientWidth;
  const cssHeight = canvas?.clientHeight || viewport.element.clientHeight;

  if (!canvas || !canvas.width || !canvas.height || !cssWidth || !cssHeight) {
    return {
      width: canvas?.width ?? 0,
      height: canvas?.height ?? 0,
      cssWidth,
      cssHeight,
      blank: true,
      flat: true,
      lumaStd: 0,
      distinctLevels: 0,
      coverage: 0,
      verdict: 'noCanvas',
      ms: performance.now() - started,
    };
  }

  const { copy, pixels } = readCanvas(canvas);
  const statistics = canvasStatistics(pixels);
  const blank = statistics.dominantShare > 0.995;
  const flat = statistics.lumaStd < 2;

  // The view of a planar pane is a parallel projection, so the map from the
  // canvas to the world is affine: three points give all of it.
  const origin = viewport.canvasToWorld([0, 0]);
  const right = viewport.canvasToWorld([cssWidth, 0]);
  const down = viewport.canvasToWorld([0, cssHeight]);
  const across = right.map((value, axis) => value - origin[axis]);
  const downward = down.map((value, axis) => value - origin[axis]);
  const normal = [
    across[1] * downward[2] - across[2] * downward[1],
    across[2] * downward[0] - across[0] * downward[2],
    across[0] * downward[1] - across[1] * downward[0],
  ];
  const normalLength = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const unitNormal = normal.map((value) => value / normalLength);

  const columns = reference.mipSlabThickness ? 48 : 64;
  const rows = Math.min(
    128,
    Math.max(16, Math.round((columns * cssHeight) / cssWidth))
  );
  const scaleX = canvas.width / cssWidth;
  const scaleY = canvas.height / cssHeight;
  const samplers = layers.map((layer) => makeSampler(layer.volume));
  const colormaps = layers.map(makeColormap);
  const labelSampler = labelmap ? makeSampler(labelmap) : undefined;
  const probes: Probe[] = [];

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = ((column + 0.5) * cssWidth) / columns;
      const y = ((row + 0.5) * cssHeight) / rows;
      const px = Math.min(canvas.width - 1, Math.floor(x * scaleX));
      const py = Math.min(canvas.height - 1, Math.floor(y * scaleY));
      const offset = (py * canvas.width + px) * 4;
      const world = origin.map(
        (value, axis) =>
          value +
          (across[axis] * x) / cssWidth +
          (downward[axis] * y) / cssHeight
      ) as Types.Point3;
      const probe: Probe = {
        observed: [pixels[offset], pixels[offset + 1], pixels[offset + 2]],
      };
      const baseIndex = samplers[0].toIndex(world);

      if (reference.mipSlabThickness) {
        const value = maximumAlongRay(
          samplers[0],
          world,
          unitNormal as Types.Point3,
          reference.mipSlabThickness,
          Math.min(...layers[0].volume.spacing)
        );

        if (value !== undefined) {
          const level = grey(layers[0], value) * 255;
          probe.expected = [level, level, level];
        }

        if (labelSampler) {
          probe.label = anyLabelAlongRay(
            labelSampler,
            world,
            unitNormal as Types.Point3,
            reference.mipSlabThickness,
            Math.min(...labelmap.spacing)
          );
        }
      } else if (samplers[0].inside(baseIndex)) {
        const base = grey(layers[0], samplers[0].linear(baseIndex));
        let rgb = [base, base, base];

        layers.slice(1).forEach((layer, index) => {
          const sampler = samplers[index + 1];
          const overIndex = sampler.toIndex(world);
          const colormap = colormaps[index + 1];

          if (!colormap || !sampler.inside(overIndex)) {
            return;
          }

          const { rgb: colour, alpha } = colormap(sampler.linear(overIndex));
          rgb = rgb.map(
            (value, channel) => value * (1 - alpha) + colour[channel] * alpha
          );
        });

        probe.expected = rgb.map((value) => value * 255) as [
          number,
          number,
          number,
        ];

        if (labelSampler) {
          const labelIndex = labelSampler.toIndex(world);
          probe.label =
            labelSampler.inside(labelIndex) &&
            labelSampler.nearest(labelIndex) > 0;
        }
      }

      probes.push(probe);
    }
  }

  const inside = probes.filter((probe) => probe.expected);
  const outside = probes.filter((probe) => !probe.expected);
  const coloured = layers.length > 1;
  const observedValues: number[] = [];
  const expectedValues: number[] = [];
  let errorSum = 0;
  // A label tints its pixels on purpose: the picture is compared where no
  // label is, and the labels are checked by their overlap below.
  const unlabelled = inside.filter((probe) => !probe.label);

  unlabelled.forEach(({ observed, expected }) => {
    if (coloured) {
      for (let channel = 0; channel < 3; channel++) {
        observedValues.push(observed[channel]);
        expectedValues.push(expected[channel]);
        errorSum += Math.abs(observed[channel] - expected[channel]) / 3;
      }
    } else {
      const observedLuma = (observed[0] + observed[1] + observed[2]) / 3;
      observedValues.push(observedLuma);
      expectedValues.push(expected[0]);
      errorSum += Math.abs(observedLuma - expected[0]);
    }
  });

  const correlation = pearson(observedValues, expectedValues);
  const backgroundLevels = background.map((value) => value * 255);
  const backgroundMatch = outside.length
    ? outside.filter(({ observed }) =>
        observed.every(
          (value, channel) => Math.abs(value - backgroundLevels[channel]) <= 12
        )
      ).length / outside.length
    : undefined;

  let labelmapDice: number | undefined;

  if (labelSampler && !coloured) {
    const labelled = probes.filter((probe) => probe.label).length;
    const painted = probes.filter(
      ({ observed }) =>
        Math.max(...observed) - Math.min(...observed) > LABEL_CHROMA
    ).length;
    const both = probes.filter(
      (probe) =>
        probe.label &&
        Math.max(...probe.observed) - Math.min(...probe.observed) > LABEL_CHROMA
    ).length;

    // Too few labelled probes in view say nothing about the labelmap.
    labelmapDice =
      labelled >= 12 ? (2 * both) / (labelled + painted || 1) : undefined;
  }

  let verdict: PictureCheck['verdict'];

  if (blank) {
    verdict = 'blank';
  } else if (flat) {
    verdict = 'flat';
  } else if (correlation === undefined) {
    verdict = 'weak';
  } else if (correlation >= MATCH_CORRELATION) {
    verdict = 'match';
  } else if (correlation >= WEAK_CORRELATION) {
    verdict = 'weak';
  } else {
    verdict = 'mismatch';
  }

  if (labelmapDice !== undefined && verdict === 'match') {
    if (labelmapDice < MIN_LABELMAP_DICE) {
      verdict = 'mismatch';
    } else if (labelmapDice < 0.75) {
      verdict = 'weak';
    }
  }

  const check: PictureCheck = {
    width: canvas.width,
    height: canvas.height,
    cssWidth,
    cssHeight,
    blank,
    flat,
    lumaStd: round(statistics.lumaStd, 2),
    distinctLevels: statistics.distinctLevels,
    coverage: round(inside.length / probes.length),
    correlation: round(correlation),
    meanError: unlabelled.length
      ? round(errorSum / unlabelled.length, 1)
      : undefined,
    labelmapDice: round(labelmapDice),
    backgroundMatch: round(backgroundMatch),
    verdict,
    ms: 0,
  };

  if (withThumbnails) {
    check.thumbnail = thumbnailOf(copy);
    check.expected = expectedThumbnail(
      probes,
      columns,
      rows,
      backgroundLevels,
      copy
    );
  }

  check.ms = round(performance.now() - started, 1);

  return check;
}

/** The largest value along the ray through a point, within the slab. */
function maximumAlongRay(
  sampler: Sampler,
  world: Types.Point3,
  normal: Types.Point3,
  slabThickness: number,
  step: number
): number | undefined {
  const half = slabThickness / 2;
  let maximum: number | undefined;

  for (let t = -half; t <= half; t += step) {
    const index = sampler.toIndex([
      world[0] + normal[0] * t,
      world[1] + normal[1] * t,
      world[2] + normal[2] * t,
    ]);

    if (sampler.inside(index)) {
      const value = sampler.nearest(index);
      maximum = maximum === undefined ? value : Math.max(maximum, value);
    }
  }

  return maximum;
}

function anyLabelAlongRay(
  sampler: Sampler,
  world: Types.Point3,
  normal: Types.Point3,
  slabThickness: number,
  step: number
): boolean {
  const half = slabThickness / 2;

  for (let t = -half; t <= half; t += step) {
    const index = sampler.toIndex([
      world[0] + normal[0] * t,
      world[1] + normal[1] * t,
      world[2] + normal[2] * t,
    ]);

    if (sampler.inside(index) && sampler.nearest(index) > 0) {
      return true;
    }
  }

  return false;
}

/** The expected picture at the size of the pane's thumbnail. */
function expectedThumbnail(
  probes: Probe[],
  columns: number,
  rows: number,
  backgroundLevels: number[],
  pane: HTMLCanvasElement
): string {
  const grid = document.createElement('canvas');
  grid.width = columns;
  grid.height = rows;
  const context = grid.getContext('2d');
  const image = context.createImageData(columns, rows);

  probes.forEach((probe, index) => {
    const colour = probe.expected ?? backgroundLevels;
    const tinted = probe.label
      ? colour.map(
          (value, channel) => value * 0.5 + [230, 60, 60][channel] * 0.5
        )
      : colour;

    image.data.set([...tinted.map(Math.round), 255], index * 4);
  });
  context.putImageData(image, 0, 0);

  const sized = document.createElement('canvas');
  sized.width = pane.width;
  sized.height = pane.height;
  const sizedContext = sized.getContext('2d');
  sizedContext.imageSmoothingEnabled = false;
  sizedContext.drawImage(grid, 0, 0, sized.width, sized.height);

  return thumbnailOf(sized, false);
}
