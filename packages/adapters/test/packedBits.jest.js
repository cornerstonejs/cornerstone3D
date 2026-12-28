import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { packFrame, unpackFrame } from '../src/adapters/packedBits';
import {
  encodeFramesToTransferSyntax,
  EXPLICIT_VR_LITTLE_ENDIAN_TRANSFER_SYNTAX_UID,
  getBitmapFramesFromDataset,
} from '../src/adapters/Cornerstone3D/encodePixelData';

jest.mock('../src/adapters/packedBits', () => {
  const actual = jest.requireActual('../src/adapters/packedBits');
  return {
    packFrame: jest.fn(actual.packFrame),
    unpackFrame: jest.fn(actual.unpackFrame),
  };
});

// A bit position in the mask of a large study does not fit into 32 bits. That
// starts with frame 8,193 of 512 x 512 pixels. A number of 32 bits turns
// negative at 2 ** 31, and starts again at 0 at 2 ** 32.

const MARKED = [0, 2, 3, 7, 8, 13, 20];
const NUMBER_OF_PIXELS = 21;
const frame = Uint8Array.from({ length: NUMBER_OF_PIXELS }, (_, pixel) =>
  MARKED.includes(pixel) ? 1 : 0
);

/** Memory for more bits than 2 ** 32. The system only provides what is used. */
const emptyBuffer = () => new Uint8Array(2 ** 29 + 16);

afterEach(() => jest.clearAllMocks());

/** The marked bits near the start of the buffer and near a position. */
function markedBits(packed, position) {
  const nearby = Math.max(16, Math.floor(position / 8) - 8);
  const bytes = [...Array(16).keys()].flatMap((i) => [i, nearby + i]);

  return bytes
    .flatMap((byte) =>
      [0, 1, 2, 3, 4, 5, 6, 7]
        .filter((bit) => Math.floor(packed[byte] / 2 ** bit) % 2)
        .map((bit) => byte * 8 + bit)
    )
    .sort((a, b) => a - b);
}

describe.each([
  ['bit 0', 0],
  ['bit 5, inside of a byte', 5],
  ['the byte before 2 ** 31', 2 ** 31 - 8],
  ['3 bits before 2 ** 31', 2 ** 31 - 3],
  ['2 ** 31', 2 ** 31],
  ['11 bits before 2 ** 32', 2 ** 32 - 11],
  ['2 ** 32', 2 ** 32],
  ['5 bits after 2 ** 32', 2 ** 32 + 5],
])('a packed frame that starts at %s', (_, firstBit) => {
  const expected = MARKED.map((pixel) => firstBit + pixel);

  it('is written to its own bits and to no other', () => {
    const packed = emptyBuffer();
    expect(packFrame(packed, firstBit, frame)).toBe(NUMBER_OF_PIXELS);

    expect(markedBits(packed, firstBit)).toEqual(expected);
  });

  it('is read from its own bits', () => {
    const packed = emptyBuffer();
    for (const bit of expected) {
      packed[Math.floor(bit / 8)] += 2 ** (bit % 8);
    }

    expect(unpackFrame(packed, firstBit, NUMBER_OF_PIXELS)).toEqual(frame);
  });
});

it('leaves the bits of the frames beside it alone', () => {
  const packed = new Uint8Array(3).fill(0b10000001);
  packFrame(packed, 6, [1, 0, 0, 1]);

  expect([...packed]).toEqual([0b11000001, 0b10000011, 0b10000001]);
});

describe('the frames of a SEG with one bit for each pixel', () => {
  const save = (frames) =>
    encodeFramesToTransferSyntax({
      transferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN_TRANSFER_SYNTAX_UID,
      frames,
      bitsAllocated: 1,
    }).pixelData;
  const startsOf = (helper) =>
    helper.mock.calls.map(([, firstBit]) => firstBit);

  it('are saved one after the other, each at the bit after the last', () => {
    expect([
      ...save([
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ]),
    ]).toEqual([17, 1]);
    expect(startsOf(packFrame)).toEqual([0, 3, 6]);
  });

  it('are saved at their place beyond 32 bits', () => {
    // Stands for frames with that many pixels, which would take a while to save.
    packFrame.mockReturnValueOnce(2 ** 31).mockReturnValueOnce(2 ** 31 + 5);
    save([[0], [0], [0]]);

    expect(startsOf(packFrame)).toEqual([0, 2 ** 31, 2 ** 32 + 5]);
  });

  it('are read from their place, also beyond 32 bits', () => {
    const side = 2 ** 15;
    const NumberOfFrames = 5;
    for (let index = 0; index < NumberOfFrames; index++) {
      // Stands for a frame. All of them would take 5 GB.
      unpackFrame.mockReturnValueOnce(new Uint8Array());
    }
    getBitmapFramesFromDataset({
      Rows: side,
      Columns: side,
      NumberOfFrames,
      BitsAllocated: 1,
      PixelData: new Uint8Array((side * side * NumberOfFrames) / 8),
    });

    expect(startsOf(unpackFrame)).toEqual(
      [0, 1, 2, 3, 4].map((index) => index * 2 ** 30)
    );
    expect(unpackFrame.mock.calls[4][2]).toBe(2 ** 30);
  });

  it('follow the pixels that a frame gave, when it changes meanwhile', () => {
    const shrinking = [0];
    Object.defineProperty(shrinking, 0, {
      configurable: true,
      get() {
        shrinking.length = 0;
        return 0;
      },
    });

    expect([...save([shrinking, [1]])]).toEqual([0b10]);
  });
});
