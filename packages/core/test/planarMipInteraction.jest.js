import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import BlendModes from '../src/enums/BlendModes';
import { createMipInteraction } from '../src/RenderingEngine/Viewports/Planar/planarMipInteraction';

const { MAXIMUM_INTENSITY_BLEND: max, AVERAGE_INTENSITY_BLEND: mean } =
  BlendModes;

function mount() {
  const plane = { getNormal: () => [1, 1, 0] };
  const mapper = {
    getSlicePlane: () => plane,
    set: jest.fn(),
  };
  const rendering = {
    imageVolume: {
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      spacing: [1, 1, 1],
    },
    mapper,
    appearance: { blendMode: max, slabThickness: 300 },
    sampleDistanceLod: 1,
  };
  const draw = jest.fn(() => rendering.sampleDistanceLod);
  const motion = createMipInteraction(rendering, draw);
  return { motion, draw, rendering, mapper, plane };
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

it('leaves a single step at full quality and refines a rotation once, after its last step', () => {
  const { motion, draw, rendering, mapper } = mount();
  motion.request();
  jest.advanceTimersByTime(500);
  motion.request();
  expect(mapper.set).not.toHaveBeenCalled();

  motion.request();
  expect(mapper.set).toHaveBeenCalledWith({ interactiveMIP: true }, true);
  expect(rendering.sampleDistanceLod).toBeGreaterThan(1);
  jest.advanceTimersByTime(100);
  motion.request();
  jest.advanceTimersByTime(100);
  expect(draw).not.toHaveBeenCalled();
  jest.runOnlyPendingTimers();

  expect(draw).toHaveBeenCalledTimes(1);
  expect(draw).toHaveReturnedWith(1);
  expect(mapper.set).toHaveBeenLastCalledWith({ interactiveMIP: false }, true);
  expect(rendering.appearance).toEqual({ blendMode: max, slabThickness: 300 });
  motion.request();
  expect(rendering.sampleDistanceLod).toBe(1);
});

it('returns to one sample per voxel at an axis without a redundant draw', () => {
  const { motion, draw, rendering, plane } = mount();
  motion.request();
  motion.request();
  expect(rendering.sampleDistanceLod).toBeGreaterThan(1);
  plane.getNormal = () => [0, -1, 0];
  motion.request();
  expect(rendering.sampleDistanceLod).toBe(1);
  jest.runOnlyPendingTimers();
  expect(draw).not.toHaveBeenCalled();
});

it.each([
  ['removing the volume', (motion) => motion.cancel()],
  [
    'clearing the slab',
    (motion) => motion.onAppearanceChange({ blendMode: max }),
  ],
  [
    'switching projection',
    (motion) =>
      motion.onAppearanceChange({ blendMode: mean, slabThickness: 300 }),
  ],
])('cancels the pending draw when %s', (_, stop) => {
  const { motion, draw, rendering } = mount();
  motion.request();
  motion.request();
  expect(rendering.sampleDistanceLod).toBeGreaterThan(1);
  stop(motion);
  jest.runOnlyPendingTimers();
  expect(rendering.sampleDistanceLod).toBe(1);
  expect(draw).not.toHaveBeenCalled();
});

it.each([
  ['a segmentation', { isSegmentationOverlay: true }],
  ['a single slice', { appearance: { blendMode: max, slabThickness: 1 } }],
  ['an average', { appearance: { blendMode: mean, slabThickness: 300 } }],
])('never previews %s', (_, props) => {
  const { motion, draw, rendering, mapper } = mount();
  Object.assign(rendering, props);
  motion.request();
  motion.request();
  jest.runOnlyPendingTimers();
  expect(mapper.set).not.toHaveBeenCalled();
  expect(draw).not.toHaveBeenCalled();
});
