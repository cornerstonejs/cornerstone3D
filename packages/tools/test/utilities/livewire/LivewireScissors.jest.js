import { LivewireScissors } from '../../../src/utilities/livewire/LivewireScissors';

import { describe, it, expect } from '@jest/globals';

const width = 256;
const height = 256;
const grayscaleGradient = new Uint8Array(width * height);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const index = x + y * width;
    const value = (x + y) % 128;
    grayscaleGradient[index] = value;
  }
}

describe('LivewireScissors:', function () {
  it('Should find a contour path along the contour line', () => {
    const scissors = new LivewireScissors(grayscaleGradient, width, height);
    scissors.startSearch([0, 2]);
    const path = scissors.findPathToPoint([2, 0]);
    expect(path.length).toBe(3);
    expect(path[0]).toEqual([0, 2]);
    expect(path[1]).toEqual([1, 1]);
    expect(path[2]).toEqual([2, 0]);
  });

  it('ignores pixels outside the image and keeps the current search', () => {
    const scissors = new LivewireScissors(grayscaleGradient, width, height);
    scissors.startSearch([0, 2]);
    // A column outside the image can still alias a valid flattened index.
    expect(scissors.findPathToPoint([-1, 3])).toEqual([]);
    expect(scissors.findPathToPoint([width, 0])).toEqual([]);
    expect(scissors.findPathToPoint([2, -10])).toEqual([]);
    expect(scissors.findPathToPoint([0, height])).toEqual([]);
    expect(scissors.findPathToPoint([NaN, 1])).toEqual([]);
    expect(scissors.findPathToPoint([2, 0])).toEqual([
      [0, 2],
      [1, 1],
      [2, 0],
    ]);
  });

  it.each([
    ['fewer', 256 * 20],
    ['more', 256 * 300],
    ['no', 0],
  ])('ends a search over %s pixels than the size says', (_name, length) => {
    const scissors = new LivewireScissors(new Uint8Array(length), 256, 256);

    scissors.startSearch([128, 128]);
    expect(scissors.findPathToPoint([128, 188])).toEqual([]);
    // Inside the pixels that are there, too.
    scissors.startSearch([10, 5]);
    expect(scissors.findPathToPoint([10, 15])).toEqual([]);
    expect(scissors.findMinNearby([128, 188], 1)).toEqual([128, 188]);
  });

  it('takes the range of the pixels without a window', () => {
    const [lower, upper] = [0, 127];
    const paths = [undefined, { lower, upper }].map((voiRange) => {
      const scissors = LivewireScissors.createInstanceFromRawPixelData(
        Float32Array.from(grayscaleGradient),
        width,
        height,
        voiRange
      );

      scissors.startSearch([10, 40]);
      return scissors.findPathToPoint([40, 10]);
    });

    expect(paths[0].length).toBeGreaterThan(2);
    expect(paths[0]).toEqual(paths[1]);
  });

  it('Should find central point for minNearby', () => {
    const scissors = new LivewireScissors(grayscaleGradient, width, height);
    const nearby = scissors.findMinNearby([4, 4], 3);
    expect(nearby).toEqual([4, 4]);
  });
});
