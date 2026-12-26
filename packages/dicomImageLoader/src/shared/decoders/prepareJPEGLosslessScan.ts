import type { ByteArray } from 'dicom-parser';

const START_OF_IMAGE = 0xd8;
const LOSSLESS_FRAME = 0xc3;
const HUFFMAN_TABLES = 0xc4;
const START_OF_SCAN = 0xda;

interface PreparedScan {
  codestream: ByteArray;
  /** The number of bits to shift the decoded samples to the left. */
  pointTransform: number;
}

/** The Huffman tables of a segment without the AC tables. */
function removeACTables(tables: ByteArray): number[] {
  const kept: number[] = [];

  for (let start = 0; start + 17 <= tables.length; ) {
    const counts = tables.subarray(start + 1, start + 17);
    const end = start + 17 + counts.reduce((sum, count) => sum + count, 0);

    if (tables[start] >> 4 === 0) {
      kept.push(...tables.subarray(start, end));
    }

    start = end;
  }

  return kept;
}

/**
 * Rewrites the header of a JPEG Lossless frame (ITU-T T.81 annex H) where the
 * decoder does not follow it:
 *
 * - The decoder ignores the point transform, the number of low bits that the
 *   encoder dropped. Such a scan is the scan of a frame whose samples have that
 *   many bits less, so the header says that instead, and the caller shifts the
 *   decoded samples back.
 * - The decoder reads AC coefficients for a color scan when the frame has an AC
 *   table. A lossless scan has no coefficients, so the AC tables are left out.
 *
 * The codestream comes back as it is, and is never written to, when neither
 * applies or when its header is not one of a lossless frame.
 */
export default function prepareJPEGLosslessScan(
  codestream: ByteArray
): PreparedScan {
  const unchanged = { codestream, pointTransform: 0 };
  const header: number[] = [0xff, START_OF_IMAGE];
  let precisionIndex: number;
  let droppedACTables = false;
  let position = 2;

  if (codestream[0] !== 0xff || codestream[1] !== START_OF_IMAGE) {
    return unchanged;
  }

  while (position + 4 <= codestream.length) {
    const code = codestream[position + 1];
    const length = (codestream[position + 2] << 8) | codestream[position + 3];
    const end = position + 2 + length;

    // Any number of fill bytes may precede a marker.
    if (codestream[position] === 0xff && code === 0xff) {
      position++;
      continue;
    }

    if (codestream[position] !== 0xff || length < 2) {
      return unchanged;
    }

    const payload = codestream.subarray(position + 4, end);

    if (code === START_OF_SCAN) {
      const numComponents = payload[0];
      const pointTransform = payload[payload.length - 1] & 0x0f;
      const precision = header[precisionIndex];

      if (
        !(pointTransform < precision) ||
        (!pointTransform && !(droppedACTables && numComponents > 1))
      ) {
        return unchanged;
      }

      header[precisionIndex] = precision - pointTransform;
      header.push(...codestream.subarray(position, end));
      header[header.length - 1] &= 0xf0;

      const prepared = new Uint8Array(header.length + codestream.length - end);
      prepared.set(header);
      prepared.set(codestream.subarray(end), header.length);

      return { codestream: prepared, pointTransform };
    }

    if (code === HUFFMAN_TABLES) {
      const tables = removeACTables(payload);
      const newLength = tables.length + 2;

      droppedACTables ||= newLength !== length;

      if (tables.length) {
        header.push(0xff, code, newLength >> 8, newLength & 0xff, ...tables);
      }
    } else {
      if (code === LOSSLESS_FRAME) {
        precisionIndex = header.length + 4;
      }

      for (let i = position; i < end; i++) {
        header.push(codestream[i]);
      }
    }

    position = end;
  }

  return unchanged;
}
