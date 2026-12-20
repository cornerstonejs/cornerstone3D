/**
 * The pictures a run of the device check may save or send: the exact names
 * of its scenes' pictures, and each picture checked whole as a PNG and
 * rebuilt with only its pixels and the chunks that say how to show them.
 *
 * The page strips the PNG files of both its zips, Download images and a
 * submission's (`strippedPng`); the docs site's function decodes each
 * picture of a submission within fixed bounds and encodes its pixels again
 * (`reencodedPng`), so what it stores holds nothing but the pixels, whatever
 * was sent. Neither can say where the pixels came from.
 *
 * DOM-free and imports nothing, so the page and the function share it: the
 * function passes Node's zlib, the page needs none.
 */

/** The scenes as the report's catalog names them, in the check's order. */
export type PictureScenes = ReadonlyArray<{
  id: string;
  panes: ReadonlyArray<{ id: string }>;
  /** The pane the scene turns to oblique planes: it has two pictures more. */
  reformatPane?: string;
}>;

/** The most pictures a submission holds: 64 in a full run on a computer. */
export const MAX_PICTURES = 160;
/** The largest picture a submission holds; a pane's PNG is about 20 KB. */
export const MAX_PICTURE_BYTES = 1_500_000;
/** The long edge of a picture, as the rendering check draws its panes. */
export const MAX_PICTURE_EDGE = 200;

/**
 * The names of the pictures these scenes may have in a zip, exactly: the
 * folder of each scene by its place in the catalog, a drawn and an expected
 * picture of each pane, and of the pane turned to an oblique plane. The same
 * as `renderingCheck/pictures.ts` writes them.
 */
export function pictureNamesOf(
  scenes: PictureScenes,
  sceneIds: readonly string[]
): Set<string> {
  const names = new Set<string>();

  scenes.forEach((scene, index) => {
    if (!sceneIds.includes(scene.id)) {
      return;
    }

    const folder = `pictures/${index + 1}-${scene.id}`;

    for (const pane of scene.panes) {
      const planes = pane.id === scene.reformatPane ? ['', '-oblique'] : [''];

      for (const plane of planes) {
        for (const kind of ['drawn', 'expected']) {
          names.add(`${folder}/${pane.id}${plane}-${kind}.png`);
        }
      }
    }
  });

  return names;
}

let crcTable: Uint32Array | undefined;

/** The CRC-32 of the PNG format over these parts, one after the other. */
function crc32(...parts: Uint8Array[]): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);

    for (let n = 0; n < 256; n++) {
      let value = n;

      for (let bit = 0; bit < 8; bit++) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      }

      crcTable[n] = value >>> 0;
    }
  }

  let crc = 0xffffffff;

  for (const data of parts) {
    for (let i = 0; i < data.length; i++) {
      crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
    }
  }

  return (crc ^ 0xffffffff) >>> 0;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The channels of each colour type, at 8 bits a channel. */
const CHANNELS: Readonly<Record<number, number>> = {
  0: 1, // grey
  2: 3, // RGB
  3: 1, // palette
  4: 2, // grey and alpha
  6: 4, // RGBA
};
/**
 * The chunks a picture keeps besides its pixels, in the order it writes
 * them: how to show the pixels, of fixed sizes and no text. An ICC profile,
 * EXIF, text and times are left out.
 */
const COLOUR_CHUNKS = ['cHRM', 'gAMA', 'sRGB', 'PLTE', 'tRNS'] as const;
/** The most chunks a picture may have: a browser writes a handful. */
const MAX_CHUNKS = 2000;

type ColourChunk = (typeof COLOUR_CHUNKS)[number];

/** A picture checked whole: its header, colour chunks and compressed pixels. */
type Png = {
  width: number;
  height: number;
  colourType: number;
  colour: Map<ColourChunk, Uint8Array>;
  /** The IDAT chunks' data, one after the other: a zlib stream. */
  compressed: Uint8Array;
};

const u32 = (data: Uint8Array, at: number) =>
  ((data[at] << 24) |
    (data[at + 1] << 16) |
    (data[at + 2] << 8) |
    data[at + 3]) >>>
  0;

const typeOf = (data: Uint8Array, at: number) =>
  String.fromCharCode(data[at], data[at + 1], data[at + 2], data[at + 3]);

/** True for a chunk's data of the size its type has, for this colour type. */
function isColourChunk(
  type: ColourChunk,
  data: Uint8Array,
  colourType: number,
  palette?: Uint8Array
): boolean {
  switch (type) {
    case 'cHRM':
      return data.length === 32;
    case 'gAMA':
      return data.length === 4 && u32(data, 0) > 0;
    case 'sRGB':
      return data.length === 1 && data[0] <= 3;
    case 'PLTE':
      // A palette for colour type 3, a suggested one for 2 and 6.
      return (
        [2, 3, 6].includes(colourType) &&
        data.length >= 3 &&
        data.length <= 768 &&
        data.length % 3 === 0
      );
    case 'tRNS':
      return colourType === 0
        ? data.length === 2
        : colourType === 2
          ? data.length === 6
          : colourType === 3 &&
            !!palette &&
            data.length >= 1 &&
            data.length <= palette.length / 3;
  }
}

/**
 * A PNG checked whole, or undefined: the signature, every chunk's length and
 * CRC, a header of at most `MAX_PICTURE_EDGE` pixels a side at 8 bits a
 * channel with no interlace, the colour chunks before the pixels, one run of
 * IDAT chunks, and the end chunk last with nothing after it. A chunk a
 * decoder needs and this does not know (critical) refuses the picture;
 * other chunks are left out.
 */
function pngOf(bytes: Uint8Array): Png | undefined {
  if (
    bytes.length > MAX_PICTURE_BYTES ||
    bytes.length < SIGNATURE.length + 25 + 12 + 12 ||
    SIGNATURE.some((byte, index) => bytes[index] !== byte)
  ) {
    return undefined;
  }

  let at = SIGNATURE.length;
  let png: Png | undefined;
  const idat: Uint8Array[] = [];
  /** Where the IDAT chunks are: before, in, or after them. */
  let stage: 'before' | 'in' | 'after' = 'before';
  let ended = false;
  let chunks = 0;

  while (at < bytes.length) {
    if (++chunks > MAX_CHUNKS || at + 12 > bytes.length) {
      return undefined;
    }

    const length = u32(bytes, at);

    if (length > bytes.length - at - 12) {
      return undefined;
    }

    const type = typeOf(bytes, at + 4);
    const data = bytes.subarray(at + 8, at + 8 + length);

    if (
      !/^[A-Za-z]{4}$/.test(type) ||
      crc32(bytes.subarray(at + 4, at + 8), data) !==
        u32(bytes, at + 8 + length)
    ) {
      return undefined;
    }

    at += 12 + length;

    if (!png) {
      // The header comes first: 8 bits a channel, no interlace.
      if (
        type !== 'IHDR' ||
        length !== 13 ||
        !Object.hasOwn(CHANNELS, data[9]) ||
        data[8] !== 8 ||
        data[10] !== 0 ||
        data[11] !== 0 ||
        data[12] !== 0
      ) {
        return undefined;
      }

      const width = u32(data, 0);
      const height = u32(data, 4);

      if (
        width < 1 ||
        height < 1 ||
        width > MAX_PICTURE_EDGE ||
        height > MAX_PICTURE_EDGE
      ) {
        return undefined;
      }

      png = {
        width,
        height,
        colourType: data[9],
        colour: new Map(),
        compressed: new Uint8Array(),
      };
      continue;
    }

    if (type === 'IEND') {
      if (length || stage === 'before' || at !== bytes.length) {
        return undefined;
      }

      ended = true;
      break;
    }

    if (type === 'IDAT') {
      if (stage === 'after') {
        return undefined;
      }

      stage = 'in';
      idat.push(data);
      continue;
    }

    if (stage === 'in') {
      stage = 'after';
    }

    if ((COLOUR_CHUNKS as readonly string[]).includes(type)) {
      const colour = type as ColourChunk;

      if (
        stage !== 'before' ||
        png.colour.has(colour) ||
        // The palette comes before its transparency.
        (colour === 'PLTE' && png.colour.has('tRNS')) ||
        !isColourChunk(colour, data, png.colourType, png.colour.get('PLTE'))
      ) {
        return undefined;
      }

      png.colour.set(colour, data);
      continue;
    }

    // A critical chunk (upper-case first letter) this does not know.
    if (type.charCodeAt(0) < 0x61) {
      return undefined;
    }
  }

  if (!png || !ended || (png.colourType === 3) !== png.colour.has('PLTE')) {
    return undefined;
  }

  // A suggested palette of a true-colour picture says nothing it needs.
  if (png.colourType !== 3) {
    png.colour.delete('PLTE');
  }

  const compressed = new Uint8Array(
    idat.reduce((sum, part) => sum + part.length, 0)
  );

  idat.reduce((offset, part) => {
    compressed.set(part, offset);
    return offset + part.length;
  }, 0);

  return { ...png, compressed };
}

/** A chunk with its length and CRC. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const name = Uint8Array.from(type, (letter) => letter.charCodeAt(0));
  const view = new DataView(out.buffer);

  view.setUint32(0, data.length);
  out.set(name, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(name, data));

  return out;
}

/** A PNG of these pixels (a zlib stream) and colour chunks, and no other. */
function pngFile(png: Png, compressed: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);

  view.setUint32(0, png.width);
  view.setUint32(4, png.height);
  header[8] = 8;
  header[9] = png.colourType;

  const parts = [
    Uint8Array.from(SIGNATURE),
    chunk('IHDR', header),
    ...COLOUR_CHUNKS.filter((type) => png.colour.has(type)).map((type) =>
      chunk(type, png.colour.get(type) as Uint8Array)
    ),
    chunk('IDAT', compressed),
    chunk('IEND', new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));

  parts.reduce((offset, part) => {
    out.set(part, offset);
    return offset + part.length;
  }, 0);

  return out;
}

/**
 * The picture with only its header, colour chunks and pixels as the browser
 * compressed them, in one IDAT chunk; undefined for bytes that are not a
 * whole PNG of the check's size (`pngOf`). What the page zips.
 */
export function strippedPng(bytes: Uint8Array): Uint8Array | undefined {
  const png = pngOf(bytes);

  return png && pngFile(png, png.compressed);
}

/** The zlib that `reencodedPng` uses: Node's in the function. */
export type Zlib = {
  /**
   * The bytes of one whole zlib stream with nothing after it, or undefined
   * for any other data or for more than `limit` bytes.
   */
  inflate(data: Uint8Array, limit: number): Uint8Array | undefined;
  deflate(data: Uint8Array): Uint8Array;
};

/** The Paeth predictor of the PNG format. */
function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);

  return toLeft <= toUp && toLeft <= toUpLeft
    ? left
    : toUp <= toUpLeft
      ? up
      : upLeft;
}

/**
 * The pixels of the picture, row by row with no filter byte, from its
 * filtered rows; undefined for a filter of no known type.
 */
function unfiltered(
  raw: Uint8Array,
  rowBytes: number,
  height: number,
  bpp: number
): Uint8Array | undefined {
  const pixels = new Uint8Array(rowBytes * height);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const row = raw.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
    const out = y * rowBytes;

    if (filter > 4) {
      return undefined;
    }

    for (let x = 0; x < rowBytes; x++) {
      const left = x >= bpp ? pixels[out + x - bpp] : 0;
      const up = y ? pixels[out - rowBytes + x] : 0;
      const upLeft = y && x >= bpp ? pixels[out - rowBytes + x - bpp] : 0;
      const predicted =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? up
              : filter === 3
                ? (left + up) >> 1
                : paeth(left, up, upLeft);

      pixels[out + x] = (row[x] + predicted) & 0xff;
    }
  }

  return pixels;
}

/**
 * The pixels filtered again, each row with the filter of the least sum of
 * its bytes as signed values: chosen from the pixels alone, so the result
 * says nothing the pixels do not.
 */
function filtered(
  pixels: Uint8Array,
  rowBytes: number,
  height: number,
  bpp: number
): Uint8Array {
  const out = new Uint8Array((rowBytes + 1) * height);
  const candidate = new Uint8Array(rowBytes);
  const best = new Uint8Array(rowBytes);

  for (let y = 0; y < height; y++) {
    const at = y * rowBytes;
    let bestFilter = 0;
    let bestSum = Infinity;

    for (let filter = 0; filter <= 4; filter++) {
      let sum = 0;

      for (let x = 0; x < rowBytes; x++) {
        const left = x >= bpp ? pixels[at + x - bpp] : 0;
        const up = y ? pixels[at - rowBytes + x] : 0;
        const upLeft = y && x >= bpp ? pixels[at - rowBytes + x - bpp] : 0;
        const predicted =
          filter === 0
            ? 0
            : filter === 1
              ? left
              : filter === 2
                ? up
                : filter === 3
                  ? (left + up) >> 1
                  : paeth(left, up, upLeft);
        const value = (pixels[at + x] - predicted) & 0xff;

        candidate[x] = value;
        sum += value < 128 ? value : 256 - value;
      }

      if (sum < bestSum) {
        bestSum = sum;
        bestFilter = filter;
        best.set(candidate);
      }
    }

    out[y * (rowBytes + 1)] = bestFilter;
    out.set(best, y * (rowBytes + 1) + 1);
  }

  return out;
}

/**
 * The picture decoded within fixed bounds and encoded again: the same
 * pixels, its colour chunks, nothing else. Undefined for bytes that are not
 * a whole PNG of the check's size (`pngOf`), pixels that do not inflate to
 * exactly the size of the header's picture, a row filter of no known type,
 * or a palette index outside the palette.
 */
export function reencodedPng(
  bytes: Uint8Array,
  zlib: Zlib
): Uint8Array | undefined {
  const png = pngOf(bytes);

  if (!png) {
    return undefined;
  }

  const bpp = CHANNELS[png.colourType];
  const rowBytes = png.width * bpp;
  const size = (rowBytes + 1) * png.height;
  let raw: Uint8Array | undefined;

  try {
    raw = zlib.inflate(png.compressed, size);
  } catch {
    return undefined;
  }

  if (!raw || raw.length !== size) {
    return undefined;
  }

  const pixels = unfiltered(raw, rowBytes, png.height, bpp);
  const palette = png.colour.get('PLTE');

  if (
    !pixels ||
    (palette && pixels.some((index) => index >= palette.length / 3))
  ) {
    return undefined;
  }

  const file = pngFile(
    png,
    zlib.deflate(filtered(pixels, rowBytes, png.height, bpp))
  );

  return file.length <= MAX_PICTURE_BYTES ? file : undefined;
}
