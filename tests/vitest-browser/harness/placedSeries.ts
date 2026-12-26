// Series of flat images at any place in the patient, for tests that compare a
// picture with what the positions of the images say.

import {
  displaySetRegistry,
  imageLoader,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';

const SCHEME = 'placedSeries';

export type PlacedSeriesOptions = {
  /** The place of the centre of each image along the normal, in mm. */
  places: readonly number[];
  /** The centre of the image at place 0. */
  center?: Types.Point3;
  /** Row and column direction, axial by default. */
  orientation?: number[];
  /** The size of the images in pixels. */
  size?: number;
  /** The size of a pixel in mm. */
  spacing?: number;
  thickness?: number;
  modality?: string;
  /** The time point of each image of a 4D series, from 1. */
  phases?: readonly number[];
  /** The volume that the display set names. */
  volumeId?: string;
  /** The value of a pixel of an image, by the index of the image. */
  value: (index: number, column: number, row: number) => number;
};

type PlacedSeries = Required<Omit<PlacedSeriesOptions, 'volumeId'>> & {
  name: string;
  imageIds: string[];
  positions: Types.Point3[];
};

const seriesByName = new Map<string, PlacedSeries>();

const find = (imageId: unknown) => {
  const [scheme, name, index] = String(imageId).split(':');

  return scheme === SCHEME && seriesByName.has(name)
    ? { series: seriesByName.get(name), index: Number(index) }
    : undefined;
};

function loadImage(imageId: string) {
  const { series, index } = find(imageId);
  const { size, spacing } = series;
  const scalarData = Int16Array.from({ length: size * size }, (_, i) =>
    series.value(index, i % size, Math.floor(i / size))
  );

  return {
    promise: Promise.resolve({
      imageId,
      rows: size,
      columns: size,
      width: size,
      height: size,
      slope: 1,
      intercept: 0,
      windowCenter: 128,
      windowWidth: 256,
      minPixelValue: Math.min(...scalarData),
      maxPixelValue: Math.max(...scalarData),
      numberOfComponents: 1,
      dataType: 'Int16Array',
      color: false,
      rowPixelSpacing: spacing,
      columnPixelSpacing: spacing,
      sizeInBytes: scalarData.byteLength,
      imageFrame: { photometricInterpretation: 'MONOCHROME2' },
      getPixelData: () => scalarData,
      voxelManager: utilities.VoxelManager.createImageVoxelManager({
        width: size,
        height: size,
        numberOfComponents: 1,
        scalarData,
      }),
    } as unknown as Types.IImage),
  };
}

function provider(type: string, imageId: unknown) {
  const found = find(imageId);

  if (!found) {
    return;
  }

  const { series, index } = found;
  const { orientation, size, spacing } = series;

  return {
    imagePlaneModule: {
      frameOfReferenceUID: 'placed-series-frame',
      rows: size,
      columns: size,
      imageOrientationPatient: orientation,
      rowCosines: orientation.slice(0, 3),
      columnCosines: orientation.slice(3),
      imagePositionPatient: series.positions[index],
      pixelSpacing: [spacing, spacing],
      rowPixelSpacing: spacing,
      columnPixelSpacing: spacing,
      sliceThickness: series.thickness,
    },
    imagePixelModule: {
      photometricInterpretation: 'MONOCHROME2',
      samplesPerPixel: 1,
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: 1,
      rows: size,
      columns: size,
    },
    generalSeriesModule: {
      modality: series.modality,
      seriesInstanceUID: series.name,
    },
    TemporalPositionIdentifier: series.phases[index],
  }[type];
}

export const cross = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ] as Types.Point3;

/** An orientation that is turned by some degrees about the x or the y axis. */
export function turned(axis: 'x' | 'y', degrees: number): number[] {
  const angle = (degrees * Math.PI) / 180;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];

  return axis === 'x' ? [1, 0, 0, 0, c, s] : [c, 0, -s, 0, 1, 0];
}

/** Registers a series, and a display set of its images under the same name. */
export function registerPlacedSeries(
  name: string,
  {
    places,
    center = [0, 0, 0],
    orientation = [1, 0, 0, 0, 1, 0],
    size = 64,
    spacing = 8,
    thickness = 1,
    modality = 'CT',
    phases = [],
    volumeId,
    value,
  }: PlacedSeriesOptions
): PlacedSeries {
  const [row, column] = [orientation.slice(0, 3), orientation.slice(3)];
  const normal = cross(row, column);
  const half = ((size - 1) / 2) * spacing;
  const series: PlacedSeries = {
    name,
    places,
    center,
    orientation,
    size,
    spacing,
    thickness,
    modality,
    phases,
    value,
    imageIds: places.map((_, index) => `${SCHEME}:${name}:${index}`),
    positions: places.map(
      (place) =>
        [0, 1, 2].map(
          (i) =>
            center[i] - half * row[i] - half * column[i] + place * normal[i]
        ) as Types.Point3
    ),
  };

  seriesByName.set(name, series);
  imageLoader.registerImageLoader(SCHEME, loadImage as never);
  metaData.removeProvider(provider);
  metaData.addProvider(provider, 20000);
  displaySetRegistry.add(name, {
    imageIds: series.imageIds,
    ...(volumeId && { volumeId }),
  });

  return series;
}

export function removePlacedSeries(): void {
  seriesByName.clear();
  metaData.removeProvider(provider);
}
