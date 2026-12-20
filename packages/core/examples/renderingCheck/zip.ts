/**
 * A zip file written and read in the browser, with no library. Pictures are
 * PNG, which is compressed already, so they are stored as they are. Text is
 * deflated by the browser's own `CompressionStream` where it has the raw
 * format (Chrome 103, Safari 16.4, Firefox 113 and later), and stored where
 * it has not; every zip tool reads both methods. No zip64: up to 65,535
 * files of up to 4 GB each, far more than a report needs.
 */

/** The two methods of the zip format that a report uses. */
const STORED = 0;
const DEFLATED = 8;
/** Bit 11 of the flags: the names are UTF-8. */
const UTF8_NAMES = 0x0800;
/** Version 2.0 of the format, the first with deflate. */
const ZIP_VERSION = 20;
const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_RECORD_SIZE = 22;

export type ZipEntry = {
  /** The path in the zip, with `/` between folders. */
  name: string;
  data: Uint8Array;
  /** Deflate this entry where the browser can. */
  compress?: boolean;
};

let crcTable: Uint32Array | undefined;

/** The CRC-32 that the zip format asks for (the polynomial of IEEE 802.3). */
export function crc32(data: Uint8Array): number {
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

  for (let i = 0; i < data.length; i++) {
    crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

/** Runs bytes through a compression or decompression stream of the browser. */
async function transform(
  data: Uint8Array,
  stream: GenericTransformStream
): Promise<Uint8Array> {
  const source = new Blob([data]).stream();
  const output = new Response(source.pipeThrough(stream));

  return new Uint8Array(await output.arrayBuffer());
}

/** Raw deflate by the browser, or undefined where it has none. */
async function deflate(data: Uint8Array): Promise<Uint8Array | undefined> {
  if (typeof CompressionStream === 'undefined') {
    return undefined;
  }

  try {
    return await transform(data, new CompressionStream('deflate-raw'));
  } catch {
    // An older browser has the stream but not its raw format.
    return undefined;
  }
}

/**
 * A date for the entries of a zip that says nothing of when or where it was
 * made: the zip format keeps local time, which next to a UTC time would give
 * the clock's offset away.
 */
export const FIXED_ZIP_DATE = new Date(1980, 0, 1, 0, 0, 0);

/** The date and the time of an entry as the zip format keeps them. */
function dosDateTime(date: Date): { time: number; day: number } {
  return {
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      (date.getSeconds() >> 1),
    day:
      ((date.getFullYear() - 1980) << 9) |
      ((date.getMonth() + 1) << 5) |
      date.getDate(),
  };
}

/** Writes the entries into one zip file. */
export async function writeZip(
  entries: ZipEntry[],
  modified = new Date()
): Promise<Blob> {
  const encoder = new TextEncoder();
  const { time, day } = dosDateTime(modified);
  const files: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const deflated = entry.compress ? await deflate(entry.data) : undefined;
    // Deflate grows data that does not compress; such an entry is stored.
    const packed =
      deflated && deflated.length < entry.data.length ? deflated : entry.data;
    const method = packed === entry.data ? STORED : DEFLATED;
    const crc = crc32(entry.data);
    // The local header and the central directory share these fields.
    const shared = (view: DataView, at: number) => {
      view.setUint16(at, ZIP_VERSION, true);
      view.setUint16(at + 2, UTF8_NAMES, true);
      view.setUint16(at + 4, method, true);
      view.setUint16(at + 6, time, true);
      view.setUint16(at + 8, day, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, packed.length, true);
      view.setUint32(at + 18, entry.data.length, true);
      view.setUint16(at + 22, name.length, true);
    };
    const local = new DataView(new ArrayBuffer(LOCAL_HEADER_SIZE));
    const central = new DataView(new ArrayBuffer(CENTRAL_HEADER_SIZE));

    local.setUint32(0, LOCAL_SIGNATURE, true);
    shared(local, 4);
    central.setUint32(0, CENTRAL_SIGNATURE, true);
    central.setUint16(4, ZIP_VERSION, true);
    shared(central, 6);
    central.setUint32(42, offset, true);
    files.push(local, name, packed);
    directory.push(central, name);
    offset += LOCAL_HEADER_SIZE + name.length + packed.length;
    directorySize += CENTRAL_HEADER_SIZE + name.length;
  }

  const end = new DataView(new ArrayBuffer(END_RECORD_SIZE));

  end.setUint32(0, END_SIGNATURE, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);

  return new Blob([...files, ...directory, end], { type: 'application/zip' });
}

/** True when the bytes start like a zip file. */
export function isZip(data: Uint8Array): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  return data.length >= 4 && view.getUint32(0, true) === LOCAL_SIGNATURE;
}

/** An entry of a zip as `readZipEntries` finds it. */
export type ReadEntry = {
  name: string;
  method: number;
  crc: number;
  /** The size of the data once unpacked. */
  size: number;
  /** The data as it is in the zip: packed when `method` is not 0. */
  packed: Uint8Array;
};

/**
 * Every entry of a zip in the form `writeZip` writes, for a zip that comes
 * from elsewhere, such as a submission's; undefined for any other. Each
 * bound is checked before what it bounds is read: at most `maxEntries`
 * entries, names of at most `maxNameBytes` bytes, the end record last with
 * no comment and one disk, the directory right before it, each local header
 * the same as its entry in the directory (the name's bytes, flags, method,
 * CRC and sizes) with no extra field, and the entries one after the other
 * from the start of the file, with no gap, overlap or second name. No
 * encryption, data descriptor or zip64. A zip that a user made again from
 * an unzipped download is read by `readZipFile`, which this does not bound.
 */
export function readZipEntries(
  data: Uint8Array,
  { maxEntries, maxNameBytes }: { maxEntries: number; maxNameBytes: number }
): ReadEntry[] | undefined {
  if (data.length < END_RECORD_SIZE) {
    return undefined;
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const end = data.length - END_RECORD_SIZE;
  const count = view.getUint16(end + 10, true);
  const directoryAt = view.getUint32(end + 16, true);

  if (
    view.getUint32(end, true) !== END_SIGNATURE ||
    // One disk, and the entries of this disk are all the entries.
    view.getUint16(end + 4, true) !== 0 ||
    view.getUint16(end + 6, true) !== 0 ||
    view.getUint16(end + 8, true) !== count ||
    // No comment after the end record.
    view.getUint16(end + 20, true) !== 0 ||
    count > maxEntries ||
    directoryAt + view.getUint32(end + 12, true) !== end
  ) {
    return undefined;
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: ReadEntry[] = [];
  const names = new Set<string>();
  let at = directoryAt;
  // Where the next entry's local header must start.
  let next = 0;

  try {
    for (let index = 0; index < count; index++) {
      if (
        at + CENTRAL_HEADER_SIZE > end ||
        view.getUint32(at, true) !== CENTRAL_SIGNATURE
      ) {
        return undefined;
      }

      const needs = view.getUint16(at + 6, true);
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const crc = view.getUint32(at + 16, true);
      const packedSize = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const nameAt = at + CENTRAL_HEADER_SIZE;
      const localAt = view.getUint32(at + 42, true);
      const start = localAt + LOCAL_HEADER_SIZE + nameLength;

      if (
        needs > ZIP_VERSION ||
        // Only the flag of UTF-8 names: no encryption, no data descriptor.
        (flags & ~UTF8_NAMES) !== 0 ||
        (method !== STORED && method !== DEFLATED) ||
        (method === STORED && packedSize !== size) ||
        nameLength < 1 ||
        nameLength > maxNameBytes ||
        // No extra field, comment or other disk.
        view.getUint16(at + 30, true) !== 0 ||
        view.getUint16(at + 32, true) !== 0 ||
        view.getUint16(at + 34, true) !== 0 ||
        nameAt + nameLength > end ||
        localAt !== next ||
        start + packedSize > directoryAt
      ) {
        return undefined;
      }

      if (
        view.getUint32(localAt, true) !== LOCAL_SIGNATURE ||
        view.getUint16(localAt + 4, true) > ZIP_VERSION ||
        view.getUint16(localAt + 6, true) !== flags ||
        view.getUint16(localAt + 8, true) !== method ||
        view.getUint32(localAt + 14, true) !== crc ||
        view.getUint32(localAt + 18, true) !== packedSize ||
        view.getUint32(localAt + 22, true) !== size ||
        view.getUint16(localAt + 26, true) !== nameLength ||
        view.getUint16(localAt + 28, true) !== 0
      ) {
        return undefined;
      }

      const nameBytes = data.subarray(nameAt, nameAt + nameLength);
      const localName = data.subarray(localAt + LOCAL_HEADER_SIZE, start);

      if (nameBytes.some((byte, place) => byte !== localName[place])) {
        return undefined;
      }

      const name = decoder.decode(nameBytes);

      if (names.has(name)) {
        return undefined;
      }

      names.add(name);
      entries.push({
        name,
        method,
        crc,
        size,
        packed: data.subarray(start, start + packedSize),
      });
      next = start + packedSize;
      at = nameAt + nameLength;
    }
  } catch {
    // A name that is not UTF-8.
    return undefined;
  }

  // The entries fill the file up to the directory, which ends at the end record.
  return next === directoryAt && at === end ? entries : undefined;
}

/**
 * Reads one file of a zip: the first named `name` or ending in `/name`, so a
 * zip that a user made again from the unzipped folder reads too. Undefined
 * when there is none, or when it is compressed in a way this browser cannot
 * undo.
 */
export async function readZipFile(
  data: Uint8Array,
  name: string
): Promise<Uint8Array | undefined> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decoder = new TextDecoder();
  // The end record closes the file, unless a comment follows it.
  let end = data.length - END_RECORD_SIZE;

  while (end >= 0 && view.getUint32(end, true) !== END_SIGNATURE) {
    end--;
  }

  if (end < 0) {
    return undefined;
  }

  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);

  for (let index = 0; index < count; index++) {
    if (view.getUint32(at, true) !== CENTRAL_SIGNATURE) {
      return undefined;
    }

    const method = view.getUint16(at + 10, true);
    const packedSize = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    const nameStart = at + CENTRAL_HEADER_SIZE;
    const entryName = decoder.decode(
      data.subarray(nameStart, nameStart + nameLength)
    );

    if (entryName === name || entryName.endsWith(`/${name}`)) {
      if (view.getUint32(localAt, true) !== LOCAL_SIGNATURE) {
        return undefined;
      }

      const start =
        localAt +
        LOCAL_HEADER_SIZE +
        view.getUint16(localAt + 26, true) +
        view.getUint16(localAt + 28, true);
      const packed = data.subarray(start, start + packedSize);

      if (method === STORED) {
        return packed;
      }

      if (method !== DEFLATED || typeof DecompressionStream === 'undefined') {
        return undefined;
      }

      return transform(packed, new DecompressionStream('deflate-raw'));
    }

    at = nameStart + nameLength + extraLength + commentLength;
  }

  return undefined;
}
