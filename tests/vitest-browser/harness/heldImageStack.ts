// A stack whose images the test holds back, fails or releases, for what a
// viewport shows while the image of a scroll is on its way.

import {
  Enums,
  imageLoader,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';

const SCHEME = 'heldImageLoader';

export interface HeldStackOptions {
  name?: string;
  sliceCount?: number;
  /** Rows and columns. An even number puts the centre between two slices. */
  size?: number;
  modality?: string;
  /** How the pixels are stored: 8 bit unsigned, or 16 bit signed. */
  pixelType?: Uint8ArrayConstructor | Int16ArrayConstructor;
  /** The stored value of a pixel. */
  value?: (slice: number, column: number, row: number) => number;
  /** The one of the lossy first stage of a load in stages, `value` by default. */
  lossyValue?: (slice: number, column: number, row: number) => number;
  frameOfReferenceUID?: string;
  /** The position of an image along z, or undefined for an image without. */
  position?: (slice: number) => number | undefined;
  /**
   * The size of a pixel in millimetres, of a row and a column when they differ,
   * or undefined for a file that states none.
   */
  spacing?: (slice: number) => number | [number, number] | undefined;
  /** The colour of an RGB image, or undefined for a grey one. */
  colour?: (slice: number) => Types.RGB | undefined;
  /** Fields of the image object that a loader fills in in its own way. */
  imageFields?: (slice: number) => Partial<Types.IImage>;
}

export interface HeldImageStack {
  imageIds: string[];
  /** The next load of these images waits until `release`. */
  hold(...slices: number[]): void;
  release(...slices: number[]): void;
  /** Rejects the held load of an image. */
  fail(slice: number): void;
  unregister(): void;
}

/** Registers one stack of images, 1 mm apart unless `position` says otherwise. */
export function registerHeldImageStack({
  name = 'held',
  sliceCount = 10,
  size = 32,
  modality = 'CT',
  pixelType = Uint8Array,
  value = (slice) => 20 * (slice + 1),
  lossyValue = value,
  frameOfReferenceUID = 'held-frame',
  position = (slice) => slice,
  spacing = () => 1,
  colour = () => undefined,
  imageFields = () => ({}),
}: HeldStackOptions = {}): HeldImageStack {
  const imageIds = Array.from(
    { length: sliceCount },
    (_, slice) => `${SCHEME}:${name}:${slice}`
  );
  const bits = 8 * pixelType.BYTES_PER_ELEMENT;
  const spacingOf = (slice: number) => {
    const [row, column] = [spacing(slice)].flat();

    return { rowPixelSpacing: row, columnPixelSpacing: column ?? row };
  };
  const gates = new Map<
    number,
    { promise: Promise<void>; open(): void; fail(): void }
  >();

  const loadImage: LoadImage = (imageId, options) => {
    const slice = imageIds.indexOf(imageId);
    // The first stage of `sequentialRetrieveStages` is lossy and never waits.
    const lossy = options?.retrieveType === 'singleFast';
    const rgb = colour(slice);
    const scalarData = rgb
      ? new Uint8Array(3 * size * size).map((_, index) => rgb[index % 3])
      : new pixelType(size * size).map((_, index) =>
          (lossy ? lossyValue : value)(
            slice,
            index % size,
            Math.floor(index / size)
          )
        );
    const voxelManager = utilities.VoxelManager.createImageVoxelManager({
      height: size,
      width: size,
      numberOfComponents: rgb ? 3 : 1,
      scalarData,
    });
    const image = {
      imageId,
      rows: size,
      columns: size,
      width: size,
      height: size,
      intercept: 0,
      slope: 1,
      voxelManager,
      invert: false,
      windowCenter: 127.5,
      windowWidth: 256,
      minPixelValue: 0,
      maxPixelValue: 255,
      ...spacingOf(slice),
      ...(rgb && {
        color: true,
        rgba: false,
        numberOfComponents: 3,
        photometricInterpretation: 'RGB',
      }),
      getPixelData: () => voxelManager.getScalarData(),
      sizeInBytes: scalarData.byteLength,
      imageFrame: { photometricInterpretation: 'MONOCHROME2' },
      imageQualityStatus: lossy
        ? Enums.ImageQualityStatus.LOSSY
        : Enums.ImageQualityStatus.FULL_RESOLUTION,
      ...imageFields(slice),
    } as unknown as Types.IImage;
    const gate = lossy ? undefined : gates.get(slice)?.promise;

    return { promise: (gate ?? Promise.resolve()).then(() => image) };
  };

  // Several stacks share the scheme, each with its own name.
  stacks.set(name, loadImage);
  imageLoader.registerImageLoader(SCHEME, ((imageId, options) =>
    stacks.get(imageId.split(':')[1])(imageId, options)) as LoadImage);

  const provider = (type: string, imageId: string) => {
    const slice = imageIds.indexOf(imageId);

    if (slice < 0) {
      return;
    }

    const z = position(slice);

    switch (type) {
      case 'imagePixelModule':
        return {
          photometricInterpretation: 'MONOCHROME2',
          rows: size,
          columns: size,
          samplesPerPixel: 1,
          bitsAllocated: bits,
          bitsStored: bits,
          highBit: bits - 1,
          pixelRepresentation: pixelType === Int16Array ? 1 : 0,
          ...(colour(slice) && {
            photometricInterpretation: 'RGB',
            samplesPerPixel: 3,
            bitsAllocated: 8,
            bitsStored: 8,
            highBit: 7,
            pixelRepresentation: 0,
          }),
        };
      case 'generalSeriesModule':
        return { modality, seriesInstanceUID: `series-${name}` };
      case 'imagePlaneModule':
        return {
          rows: size,
          columns: size,
          ...(spacing(slice) === undefined
            ? {}
            : {
                pixelSpacing: Object.values(spacingOf(slice)),
                ...spacingOf(slice),
              }),
          frameOfReferenceUID,
          ...(z === undefined
            ? {}
            : {
                imageOrientationPatient: [1, 0, 0, 0, 1, 0],
                rowCosines: [1, 0, 0],
                columnCosines: [0, 1, 0],
                imagePositionPatient: [0, 0, z],
              }),
        };
    }
  };

  metaData.addProvider(provider, 20000);

  return {
    imageIds,
    hold: (...slices) =>
      slices.forEach((slice) => {
        let open: () => void;
        let reject: (error: Error) => void;
        const promise = new Promise<void>((resolve, fail) => {
          open = resolve;
          reject = fail;
        });

        gates.set(slice, {
          promise,
          open,
          fail: () => reject(new Error('the image is not there')),
        });
      }),
    release: (...slices) =>
      slices.forEach((slice) => {
        gates.get(slice)?.open();
        gates.delete(slice);
      }),
    fail: (slice) => {
      gates.get(slice)?.fail();
      gates.delete(slice);
    },
    unregister: () => {
      gates.forEach((gate) => gate.open());
      gates.clear();
      stacks.delete(name);
      metaData.removeProvider(provider);
    },
  };
}

type LoadImage = (
  imageId: string,
  options?: { retrieveType?: string }
) => { promise: Promise<Types.IImage> };

const stacks = new Map<string, LoadImage>();

/** The grey of the picture of a viewport at a part of its width and height. */
export function greyAt(
  viewport: { getCanvas(): HTMLCanvasElement },
  x = 0.5,
  y = 0.5
): number {
  const canvas = viewport.getCanvas();
  const copy = document.createElement('canvas');

  copy.width = canvas.width;
  copy.height = canvas.height;

  const context = copy.getContext('2d');

  context.drawImage(canvas, 0, 0);

  const [red, , , alpha] = context.getImageData(
    Math.floor(canvas.width * x),
    Math.floor(canvas.height * y),
    1,
    1
  ).data;

  return alpha ? red : -1;
}
