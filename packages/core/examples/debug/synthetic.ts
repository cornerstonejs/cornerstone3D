/**
 * Synthetic series for the draws of the debug page: a CT-like phantom and a
 * colour overlay on the same grid, made by an image loader and a metadata
 * provider of their own. They go through Cornerstone's usual path (images,
 * then a streaming volume), need no download, and every voxel is known, so
 * the picture check can compute what a pane must show.
 */
import { imageLoader, metaData, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { CheckError } from './util';

export const SYNTHETIC_SCHEME = 'cs3dDebugSynthetic';
const FRAME_OF_REFERENCE = '1.2.826.0.1.3680043.8.498.99001';

type SeriesKind = 'ct' | 'overlay';

type SeriesSpec = {
  kind: SeriesKind;
  modality: string;
  columns: number;
  rows: number;
  slices: number;
  /** Millimetres between columns, rows and slices. */
  spacing: [number, number, number];
  signed: boolean;
};

/** Both cover 192 x 192 x 160 mm from the same origin. */
export const SYNTHETIC: Record<SeriesKind, SeriesSpec> = {
  ct: {
    kind: 'ct',
    modality: 'CT',
    columns: 128,
    rows: 128,
    slices: 64,
    spacing: [1.5, 1.5, 2.5],
    signed: true,
  },
  overlay: {
    kind: 'overlay',
    modality: 'MR',
    columns: 64,
    rows: 64,
    slices: 32,
    spacing: [3, 3, 5],
    signed: false,
  },
};

const ORIGIN: Types.Point3 = [-96, -96, -80];

/**
 * The phantom in millimetres from the centre of the grid: air, a body with
 * soft tissue that varies slowly, two lungs, a spine, ribs that change from
 * slice to slice and a dense sphere off centre, so a plane, an oblique plane
 * and a projection each show a different picture.
 */
function ctValue(x: number, y: number, z: number): number {
  const body = (x / 80) ** 2 + (y / 66) ** 2;

  if (body > 1) {
    return -1000;
  }

  const sphere = Math.hypot(x - 28, y + 18, z - 22);

  if (sphere < 14) {
    return 900 - sphere * 20;
  }

  if ((x / 12) ** 2 + ((y - 44) / 10) ** 2 < 1) {
    return 700;
  }

  const lung = Math.min(
    ((x - 38) / 26) ** 2 + ((y + 4) / 34) ** 2,
    ((x + 38) / 26) ** 2 + ((y + 4) / 34) ** 2
  );

  if (lung < 1 && Math.abs(z) < 64) {
    return -820 + 40 * Math.sin(z / 9);
  }

  const rim = Math.sqrt(body);

  if (rim > 0.9 && Math.sin(z / 6 + Math.atan2(y, x) * 3) > 0.55) {
    return 520;
  }

  return 40 + 30 * Math.sin(x / 11) * Math.cos(y / 13) + z * 0.8;
}

/** Two warm spots and a gradient, zero outside them. */
function overlayValue(x: number, y: number, z: number): number {
  const spot = (cx: number, cy: number, cz: number, r: number, peak: number) =>
    peak *
    Math.exp(-((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) / (2 * r * r));
  const value = spot(28, -18, 22, 10, 900) + spot(-30, 20, -30, 16, 500);

  return value < 30 ? 0 : Math.round(value);
}

type ImageInfo = { kind: SeriesKind; slice: number };

export function syntheticImageIds(kind: SeriesKind): string[] {
  return Array.from(
    { length: SYNTHETIC[kind].slices },
    (_, slice) => `${SYNTHETIC_SCHEME}:${kind}:${slice}`
  );
}

function infoOf(imageId: string): ImageInfo | undefined {
  const [scheme, kind, slice] = imageId.split(':');

  if (scheme !== SYNTHETIC_SCHEME || !(kind in SYNTHETIC)) {
    return undefined;
  }

  return { kind: kind as SeriesKind, slice: Number(slice) };
}

/** The world position of the centre of a voxel. */
export function voxelCentre(
  spec: SeriesSpec,
  column: number,
  row: number,
  slice: number
): Types.Point3 {
  return [
    ORIGIN[0] + column * spec.spacing[0],
    ORIGIN[1] + row * spec.spacing[1],
    ORIGIN[2] + slice * spec.spacing[2],
  ];
}

function slicePixels(info: ImageInfo): Int16Array | Uint16Array {
  const spec = SYNTHETIC[info.kind];
  const pixels = spec.signed
    ? new Int16Array(spec.columns * spec.rows)
    : new Uint16Array(spec.columns * spec.rows);
  const centre = voxelCentre(
    spec,
    (spec.columns - 1) / 2,
    (spec.rows - 1) / 2,
    (spec.slices - 1) / 2
  );

  for (let row = 0; row < spec.rows; row++) {
    for (let column = 0; column < spec.columns; column++) {
      const [x, y, z] = voxelCentre(spec, column, row, info.slice);
      const value = (info.kind === 'ct' ? ctValue : overlayValue)(
        x - centre[0],
        y - centre[1],
        z - centre[2]
      );
      pixels[row * spec.columns + column] = Math.round(value);
    }
  }

  return pixels;
}

function loadSyntheticImage(imageId: string) {
  const info = infoOf(imageId);

  if (!info) {
    // The image's ID is not kept: the words say only what went wrong.
    throw new CheckError('not a synthetic image');
  }

  const spec = SYNTHETIC[info.kind];
  const pixels = slicePixels(info);
  let minimum = Infinity;
  let maximum = -Infinity;

  for (const value of pixels) {
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
  }

  const voxelManager = utilities.VoxelManager.createImageVoxelManager({
    width: spec.columns,
    height: spec.rows,
    numberOfComponents: 1,
    scalarData: pixels,
  }) as Types.IVoxelManager<number>;
  const image = {
    imageId,
    rows: spec.rows,
    columns: spec.columns,
    width: spec.columns,
    height: spec.rows,
    intercept: 0,
    slope: 1,
    invert: false,
    color: false,
    numberOfComponents: 1,
    windowCenter: info.kind === 'ct' ? 40 : 500,
    windowWidth: info.kind === 'ct' ? 400 : 1000,
    minPixelValue: minimum,
    maxPixelValue: maximum,
    rowPixelSpacing: spec.spacing[1],
    columnPixelSpacing: spec.spacing[0],
    sizeInBytes: pixels.byteLength,
    dataType: pixels.constructor.name,
    voxelManager,
    getPixelData: () => voxelManager.getScalarData(),
    FrameOfReferenceUID: FRAME_OF_REFERENCE,
    imageFrame: { photometricInterpretation: 'MONOCHROME2' },
  } as unknown as Types.IImage;

  return { promise: Promise.resolve(image) };
}

function syntheticMetadata(type: string, imageId: string) {
  const info = infoOf(imageId);

  if (!info) {
    return undefined;
  }

  const spec = SYNTHETIC[info.kind];

  switch (type) {
    case 'imagePixelModule':
      return {
        photometricInterpretation: 'MONOCHROME2',
        rows: spec.rows,
        columns: spec.columns,
        samplesPerPixel: 1,
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        pixelRepresentation: spec.signed ? 1 : 0,
      };
    case 'generalSeriesModule':
      return {
        modality: spec.modality,
        seriesInstanceUID: `1.2.826.0.1.3680043.8.498.99002.${info.kind === 'ct' ? 1 : 2}`,
      };
    case 'generalImageModule':
      return { instanceNumber: info.slice + 1 };
    case 'imagePlaneModule':
      return {
        rows: spec.rows,
        columns: spec.columns,
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: voxelCentre(spec, 0, 0, info.slice),
        pixelSpacing: [spec.spacing[1], spec.spacing[0]],
        rowPixelSpacing: spec.spacing[1],
        columnPixelSpacing: spec.spacing[0],
        sliceThickness: spec.spacing[2],
        frameOfReferenceUID: FRAME_OF_REFERENCE,
      };
    case 'voiLutModule':
      return info.kind === 'ct'
        ? { windowCenter: [40], windowWidth: [400] }
        : { windowCenter: [500], windowWidth: [1000] };
    case 'modalityLutModule':
      return { rescaleSlope: 1, rescaleIntercept: 0 };
    default:
      return undefined;
  }
}

let registered = false;

/** Registers the loader and the metadata once per page. */
export function registerSyntheticSeries(): void {
  if (registered) {
    return;
  }

  imageLoader.registerImageLoader(
    SYNTHETIC_SCHEME,
    loadSyntheticImage as unknown as Parameters<
      typeof imageLoader.registerImageLoader
    >[1]
  );
  metaData.addProvider(syntheticMetadata, 10000);
  registered = true;
}
