// A series acquired in any plane, with images that need not be square, in grey
// or in colour, for what a pane shows and a tool reads in every view of it.

import {
  displaySetRegistry,
  imageLoader,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';

export interface OrientedSeriesOptions {
  /** The id of the display set and the scheme of the image ids. */
  name: string;
  /** Columns, rows and images. */
  dimensions: Types.Point3;
  /** The size of a voxel in mm along a row, along a column and across. */
  spacing?: Types.Point3;
  origin?: Types.Point3;
  rowCosines?: Types.Point3;
  columnCosines?: Types.Point3;
  modality?: string;
  /** 1 for grey, 3 for RGB, 4 for RGBA. */
  components?: number;
  /** The value of a voxel, or its values when it has more components. */
  value: (column: number, row: number, image: number) => number | number[];
  /** The window that an image states. */
  window?: (image: number) => { center: number; width: number };
}

export interface OrientedSeries {
  imageIds: string[];
  worldOf(index: Types.Point3): Types.Point3;
  /** The index of a world point, with fractions. */
  indexOf(world: Types.Point3): Types.Point3;
  unregister(): void;
}

/** Registers a series, its metadata and its display set. */
export function registerOrientedSeries({
  name,
  dimensions,
  spacing = [1, 1, 1],
  origin = [0, 0, 0],
  rowCosines = [1, 0, 0],
  columnCosines = [0, 1, 0],
  modality = 'CT',
  components = 1,
  value,
  window,
}: OrientedSeriesOptions): OrientedSeries {
  const [columns, rows, count] = dimensions;
  const [r, c] = [rowCosines, columnCosines];
  const normal = [
    r[1] * c[2] - r[2] * c[1],
    r[2] * c[0] - r[0] * c[2],
    r[0] * c[1] - r[1] * c[0],
  ];
  const worldOf = ([i, j, k]: Types.Point3) =>
    origin.map(
      (start, axis) =>
        start +
        i * spacing[0] * r[axis] +
        j * spacing[1] * c[axis] +
        k * spacing[2] * normal[axis]
    ) as Types.Point3;
  const imageIds = Array.from({ length: count }, (_, k) => `${name}:${k}`);
  const isColor = components > 1;
  const stored = isColor ? Uint8Array : Int16Array;
  const bits = 8 * stored.BYTES_PER_ELEMENT;
  const provider = (type: string, imageId: string) => {
    const k = imageIds.indexOf(imageId);

    if (k < 0) {
      return;
    }

    const stated = window?.(k);

    return {
      imagePlaneModule: {
        frameOfReferenceUID: `frame-${name}`,
        rows,
        columns,
        imageOrientationPatient: [...r, ...c],
        rowCosines: r,
        columnCosines: c,
        imagePositionPatient: worldOf([0, 0, k]),
        pixelSpacing: [spacing[1], spacing[0]],
        rowPixelSpacing: spacing[1],
        columnPixelSpacing: spacing[0],
        sliceThickness: spacing[2],
      },
      imagePixelModule: {
        rows,
        columns,
        bitsAllocated: bits,
        bitsStored: bits,
        highBit: bits - 1,
        samplesPerPixel: isColor ? 3 : 1,
        pixelRepresentation: isColor ? 0 : 1,
        photometricInterpretation: isColor ? 'RGB' : 'MONOCHROME2',
      },
      generalSeriesModule: { modality, seriesInstanceUID: name },
      voiLutModule: stated && {
        windowCenter: [stated.center],
        windowWidth: [stated.width],
      },
    }[type];
  };

  metaData.addProvider(provider, 30000);
  imageLoader.registerImageLoader(name, (imageId) => {
    const k = imageIds.indexOf(imageId);
    const pixels = new stored(columns * rows * components).fill(255);

    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        pixels.set([value(i, j, k)].flat(), (j * columns + i) * components);
      }
    }

    const { min, max } = utilities.getMinMax(pixels);
    const image = {
      imageId,
      rows,
      columns,
      height: rows,
      width: columns,
      color: isColor,
      rgba: components === 4,
      slope: 1,
      intercept: 0,
      windowCenter: window?.(k).center,
      windowWidth: window?.(k).width,
      invert: false,
      sizeInBytes: pixels.byteLength,
      numberOfComponents: components,
      columnPixelSpacing: spacing[0],
      rowPixelSpacing: spacing[1],
      minPixelValue: min,
      maxPixelValue: max,
      photometricInterpretation: isColor ? 'RGB' : 'MONOCHROME2',
      getPixelData: () => pixels,
      voxelManager: utilities.VoxelManager.createImageVoxelManager({
        width: columns,
        height: rows,
        scalarData: pixels,
        numberOfComponents: components,
      }),
    };

    return { promise: Promise.resolve(image as unknown as Types.IImage) };
  });
  displaySetRegistry.add(name, { imageIds });

  return {
    imageIds,
    worldOf,
    indexOf: (world) =>
      [r, c, normal].map(
        (cosines, axis) =>
          cosines.reduce(
            (sum, cosine, n) => sum + cosine * (world[n] - origin[n]),
            0
          ) / spacing[axis]
      ) as Types.Point3,
    unregister: () => metaData.removeProvider(provider),
  };
}
