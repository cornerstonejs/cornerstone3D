/**
 * The pictures a run of the device check may save or send: the exact names
 * of its scenes' pictures, and each picture checked whole as a PNG, its
 * pixels decoded within fixed bounds, and rebuilt with only its header, its
 * pixels, its end and that it is sRGB, nothing else.
 *
 * Both decode a picture the same way (`decodedPng`, with this file's own
 * zlib inflate): the page keeps in both its zips, Download images and a
 * submission's, only the pictures that decode whole, with nothing after the
 * pixels' stream, and strips them (`strippedPng`); the docs site's function
 * decodes each picture of a submission and encodes its pixels again
 * (`reencodedPng`), so what it stores holds nothing but the pixels, whatever
 * was sent. A picture of a palette or a transparency key is of neither: a
 * browser draws its canvases in full colour. Neither can say where the
 * pixels came from.
 *
 * DOM-free and imports nothing, so the page and the function share it: the
 * function passes Node's deflate to encode, the page needs none.
 */

/** The scenes as the report's catalog names them, in the check's order. */
export type PictureScenes = ReadonlyArray<{
  id: string;
  panes: ReadonlyArray<{ id: string; label?: string }>;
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

/** The verdicts of a pane's picture check that a drawn picture goes with. */
const DRAWN = ['match', 'weak', 'mismatch', 'blank', 'flat'];

/**
 * The names of the pictures these scenes drew, as their results in the
 * report say: a drawn and an expected picture of each pane whose check has
 * the verdict of a drawn picture (its `Pane <label>` row), and of the pane
 * the scene turns to an oblique plane when its oblique check has one. None
 * of a scene that failed before it drew, or whose result names no pane. A
 * zip of these scenes holds these pictures and no other, and counts each
 * of them it lacks once.
 */
export function drawnPictureNamesOf(
  scenes: PictureScenes,
  results: Readonly<
    Record<
      string,
      { rows?: ReadonlyArray<{ name: string; value?: unknown }> } | undefined
    >
  >,
  sceneIds: readonly string[]
): Set<string> {
  const names = new Set<string>();
  const drew = (words: string | undefined) =>
    !!words && DRAWN.includes(words.split(' ')[0]);

  scenes.forEach((scene, index) => {
    if (!sceneIds.includes(scene.id)) {
      return;
    }

    const folder = `pictures/${index + 1}-${scene.id}`;
    const rows =
      (Object.hasOwn(results, `cs.scenario.${scene.id}`)
        ? results[`cs.scenario.${scene.id}`]?.rows
        : undefined) ?? [];

    for (const pane of scene.panes) {
      const value = rows.find(
        (row) => row.name === `Pane ${pane.label}`
      )?.value;

      if (typeof value !== 'string') {
        continue;
      }

      const [plane, oblique] = value.split('; oblique ');

      for (const [kind, words] of [
        ['', plane],
        ['-oblique', pane.id === scene.reformatPane ? oblique : undefined],
      ] as const) {
        if (drew(words)) {
          names.add(`${folder}/${pane.id}${kind}-drawn.png`);
          names.add(`${folder}/${pane.id}${kind}-expected.png`);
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
/**
 * The channels of each colour type a picture may have, at 8 bits a
 * channel: no palette, whose entries a pixel need not use.
 */
const CHANNELS: Readonly<Record<number, number>> = {
  0: 1, // grey
  2: 3, // RGB
  4: 2, // grey and alpha
  6: 4, // RGBA
};
/**
 * The one chunk a picture keeps besides its header, pixels and end: that
 * its pixels are sRGB, with one of the four rendering intents, as a browser
 * writes it. Every other ancillary chunk is left out, whatever it holds:
 * chromaticities and gamma (any bytes of their sizes), a palette a
 * full-colour picture suggests, an ICC profile, EXIF, text and times. A
 * transparency key, of a colour a pixel need not have, refuses the picture.
 */
const COLOUR_CHUNKS = ['sRGB'] as const;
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

/** True for an sRGB chunk of one byte, a rendering intent from 0 to 3. */
function isColourChunk(type: ColourChunk, data: Uint8Array): boolean {
  return type === 'sRGB' && data.length === 1 && data[0] <= 3;
}

/**
 * A PNG checked whole, or undefined: the signature, every chunk's length and
 * CRC, a header of at most `MAX_PICTURE_EDGE` pixels a side at 8 bits a
 * channel, in full colour or grey with no interlace, an sRGB chunk at most
 * once before the pixels, one run of IDAT chunks, and the end chunk last
 * with nothing after it. A chunk a decoder needs and this does not know
 * (critical), a palette for its pixels or a transparency key refuses the
 * picture; a palette it only suggests and every other chunk are left out.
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
        !isColourChunk(colour, data)
      ) {
        return undefined;
      }

      png.colour.set(colour, data);
      continue;
    }

    // A palette a full-colour picture suggests says nothing it needs.
    if (type === 'PLTE') {
      if (stage !== 'before' || ![2, 6].includes(png.colourType)) {
        return undefined;
      }

      continue;
    }

    // A transparency key, or a critical chunk (upper-case first letter)
    // this does not know.
    if (type === 'tRNS' || type.charCodeAt(0) < 0x61) {
      return undefined;
    }
  }

  if (!png || !ended) {
    return undefined;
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

// ---------------------------------------------------------------------------
// The zlib stream of a picture's pixels (RFC 1950 and 1951), read as zlib
// reads it: what it refuses is refused here, and a stream must decode to
// exactly the size of the picture and end where its data ends.

/** The base and extra bits of each length and distance code. */
const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
  83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5,
  5, 5, 0,
];
const DISTANCE_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769,
  1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DISTANCE_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11,
  11, 12, 12, 13, 13,
];
/** The order of the lengths of the code-length code. */
const CODE_ORDER = [
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

/** A canonical Huffman code: how many codes of each length, and the symbols. */
type Code = { counts: Uint16Array; symbols: Uint16Array };

/** What stops a read: a stream of another form, or one cut short. */
class NotZlib extends Error {}

/**
 * A code from the lengths of its symbols, as zlib builds one: a set that
 * gives more codes than its lengths hold is refused, and one that leaves
 * codes over is refused unless it is a single code of one bit of a
 * literal or distance code (`complete` false), as zlib takes it. A code of
 * no symbol is built, and refuses any symbol read with it.
 */
function codeOf(lengths: ArrayLike<number>, complete: boolean): Code {
  const counts = new Uint16Array(16);

  for (let i = 0; i < lengths.length; i++) {
    counts[lengths[i]]++;
  }

  counts[0] = 0;

  let longest = 15;

  while (longest > 0 && !counts[longest]) {
    longest--;
  }

  let left = 1;

  for (let length = 1; length <= 15; length++) {
    left = left * 2 - counts[length];

    if (left < 0) {
      throw new NotZlib();
    }
  }

  if (longest && left > 0 && (complete || longest !== 1)) {
    throw new NotZlib();
  }

  const offsets = new Uint16Array(16);

  for (let length = 1; length < 15; length++) {
    offsets[length + 1] = offsets[length] + counts[length];
  }

  const symbols = new Uint16Array(lengths.length);

  for (let symbol = 0; symbol < lengths.length; symbol++) {
    if (lengths[symbol]) {
      symbols[offsets[lengths[symbol]]++] = symbol;
    }
  }

  return { counts, symbols };
}

/** The codes of a block of fixed codes. */
const FIXED = (() => {
  const literals = new Uint8Array(288);

  literals.fill(8, 0, 144);
  literals.fill(9, 144, 256);
  literals.fill(7, 256, 280);
  literals.fill(8, 280, 288);

  return {
    literals: codeOf(literals, true),
    // Thirty-two codes of five bits; the last two are no distance.
    distances: codeOf(new Uint8Array(32).fill(5), true),
  };
})();

/** The Adler-32 checksum of the zlib format. */
function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;

  for (let at = 0; at < data.length; ) {
    const end = Math.min(data.length, at + 5552);

    for (; at < end; at++) {
      a += data[at];
      b += a;
    }

    a %= 65521;
    b %= 65521;
  }

  return (b * 65536 + a) >>> 0;
}

/**
 * The bytes of a zlib stream of exactly `size` bytes, or undefined: a
 * header of a deflate stream with no preset dictionary, blocks that zlib
 * decodes, no byte beyond `size`, the checksum of the bytes at the end, and
 * nothing after it.
 */
export function inflateExact(
  data: Uint8Array,
  size: number
): Uint8Array | undefined {
  const out = new Uint8Array(Math.max(0, size));
  let written = 0;
  let at = 2;
  let held = 0;
  let count = 0;

  /** The next `n` bits of the stream, least significant first. */
  const bits = (n: number): number => {
    while (count < n) {
      if (at >= data.length) {
        throw new NotZlib();
      }

      held |= data[at++] << count;
      count += 8;
    }

    const value = held & ((1 << n) - 1);

    held >>>= n;
    count -= n;

    return value;
  };
  /** The next symbol of a code, bit by bit from the shortest codes. */
  const symbolOf = ({ counts, symbols }: Code): number => {
    let code = 0;
    let first = 0;
    let index = 0;

    for (let length = 1; length <= 15; length++) {
      code |= bits(1);

      const many = counts[length];

      if (code - first < many) {
        return symbols[index + code - first];
      }

      index += many;
      first = (first + many) * 2;
      code *= 2;
    }

    throw new NotZlib();
  };
  /** The symbols of a block of codes, to its end. */
  const block = (literals: Code, distances: Code) => {
    for (;;) {
      const symbol = symbolOf(literals);

      if (symbol < 256) {
        if (written >= size) {
          throw new NotZlib();
        }

        out[written++] = symbol;
      } else if (symbol === 256) {
        return;
      } else {
        const lengthCode = symbol - 257;

        if (lengthCode >= 29) {
          throw new NotZlib();
        }

        const length = LENGTH_BASE[lengthCode] + bits(LENGTH_EXTRA[lengthCode]);
        const distanceCode = symbolOf(distances);

        if (distanceCode >= 30) {
          throw new NotZlib();
        }

        const distance =
          DISTANCE_BASE[distanceCode] + bits(DISTANCE_EXTRA[distanceCode]);

        if (distance > written || written + length > size) {
          throw new NotZlib();
        }

        for (let i = 0; i < length; i++, written++) {
          out[written] = out[written - distance];
        }
      }
    }
  };

  try {
    const method = data[0];

    if (
      data.length < 6 ||
      (method & 15) !== 8 ||
      method >> 4 > 7 ||
      (method * 256 + data[1]) % 31 !== 0 ||
      data[1] & 32
    ) {
      return undefined;
    }

    let last = 0;

    while (!last) {
      last = bits(1);

      const type = bits(2);

      if (type === 0) {
        // Stored: from the next byte, its length and the length's complement.
        held = 0;
        count = 0;

        if (at + 4 > data.length) {
          throw new NotZlib();
        }

        const length = data[at] | (data[at + 1] << 8);
        const complement = data[at + 2] | (data[at + 3] << 8);

        at += 4;

        if (
          length !== (~complement & 0xffff) ||
          at + length > data.length ||
          written + length > size
        ) {
          throw new NotZlib();
        }

        out.set(data.subarray(at, at + length), written);
        at += length;
        written += length;
      } else if (type === 1) {
        block(FIXED.literals, FIXED.distances);
      } else if (type === 2) {
        const literalCount = bits(5) + 257;
        const distanceCount = bits(5) + 1;
        const codeCount = bits(4) + 4;

        if (literalCount > 286 || distanceCount > 30) {
          throw new NotZlib();
        }

        const codeLengths = new Uint8Array(19);

        for (let i = 0; i < codeCount; i++) {
          codeLengths[CODE_ORDER[i]] = bits(3);
        }

        const lengthCode = codeOf(codeLengths, true);
        const lengths = new Uint8Array(literalCount + distanceCount);

        for (let index = 0; index < lengths.length; ) {
          const symbol = symbolOf(lengthCode);

          if (symbol < 16) {
            lengths[index++] = symbol;
            continue;
          }

          if (symbol === 16 && !index) {
            throw new NotZlib();
          }

          const repeated = symbol === 16 ? lengths[index - 1] : 0;
          const times =
            symbol === 16
              ? 3 + bits(2)
              : symbol === 17
                ? 3 + bits(3)
                : 11 + bits(7);

          if (index + times > lengths.length) {
            throw new NotZlib();
          }

          lengths.fill(repeated, index, index + times);
          index += times;
        }

        // A block of codes ends with its end-of-block code.
        if (!lengths[256]) {
          throw new NotZlib();
        }

        block(
          codeOf(lengths.subarray(0, literalCount), false),
          codeOf(lengths.subarray(literalCount), false)
        );
      } else {
        throw new NotZlib();
      }
    }

    // The checksum, from the next byte, and the stream's end.
    if (
      written !== size ||
      at + 4 !== data.length ||
      ((data[at] << 24) |
        (data[at + 1] << 16) |
        (data[at + 2] << 8) |
        data[at + 3]) >>>
        0 !==
        adler32(out)
    ) {
      return undefined;
    }

    return out;
  } catch (error) {
    if (error instanceof NotZlib) {
      return undefined;
    }

    throw error;
  }
}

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
 * A picture checked whole (`pngOf`) with its pixels decoded: a zlib stream
 * of exactly the size of the header's picture with nothing after it
 * (`inflateExact`), and every row of a filter of a known type. Undefined
 * for any other.
 */
function decodedPng(
  bytes: Uint8Array
): { png: Png; pixels: Uint8Array; rowBytes: number; bpp: number } | undefined {
  const png = pngOf(bytes);

  if (!png) {
    return undefined;
  }

  const bpp = CHANNELS[png.colourType];
  const rowBytes = png.width * bpp;
  const raw = inflateExact(png.compressed, (rowBytes + 1) * png.height);
  const pixels = raw && unfiltered(raw, rowBytes, png.height, bpp);

  return pixels && { png, pixels, rowBytes, bpp };
}

/**
 * The picture with only its header, colour chunks and pixels as the browser
 * compressed them, in one IDAT chunk, once they decode whole
 * (`decodedPng`); undefined for any other bytes, which the page leaves out.
 * What the page zips.
 */
export function strippedPng(bytes: Uint8Array): Uint8Array | undefined {
  const decoded = decodedPng(bytes);

  return decoded && pngFile(decoded.png, decoded.png.compressed);
}

/** The zlib that `reencodedPng` encodes with: Node's in the function. */
export type Zlib = {
  deflate(data: Uint8Array): Uint8Array;
};

/**
 * The picture decoded within fixed bounds (`decodedPng`) and encoded again:
 * the same pixels, its colour chunks, nothing else. Undefined for bytes that
 * do not decode whole, which the page leaves out too.
 */
export function reencodedPng(
  bytes: Uint8Array,
  zlib: Zlib
): Uint8Array | undefined {
  const decoded = decodedPng(bytes);

  if (!decoded) {
    return undefined;
  }

  const { png, pixels, rowBytes, bpp } = decoded;
  const file = pngFile(
    png,
    zlib.deflate(filtered(pixels, rowBytes, png.height, bpp))
  );

  return file.length <= MAX_PICTURE_BYTES ? file : undefined;
}
