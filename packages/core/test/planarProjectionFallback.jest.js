import { describe, expect, it } from '@jest/globals';
import {
  getPlanarProjectionFallbackCanvasToWorld as canvasToWorld,
  getPlanarProjectionFallbackPan as panOf,
  getPlanarProjectionFallbackViewStateWithPan as withPan,
  getPlanarProjectionFallbackWorldToCanvas as worldToCanvas,
} from '../src/RenderingEngine/Viewports/Planar/planarProjectionFallback';

const WIDTH = 200;
const HEIGHT = 100;

describe('The view of a planar viewport that shows nothing', () => {
  const viewState = {
    anchorCanvas: [0.25, 0.75],
    anchorWorld: [10, 20, 30],
    scale: [2, 4],
  };

  it('puts the anchor of the world on the anchor of the canvas', () => {
    expect(worldToCanvas(viewState, [10, 20, 30], WIDTH, HEIGHT)).toEqual([
      50, 75,
    ]);
    expect(canvasToWorld(viewState, [50, 75], WIDTH, HEIGHT)).toEqual([
      10, 20, 30,
    ]);
  });

  it('gives a canvas point back after a trip through the world', () => {
    const world = canvasToWorld(viewState, [13, 81], WIDTH, HEIGHT);

    expect(world).toEqual([10 - 37 / 2, 20 + 6 / 4, 30]);
    expect(worldToCanvas(viewState, world, WIDTH, HEIGHT)).toEqual([13, 81]);
  });

  it('opens in the centre at scale 1 without an anchor and a scale', () => {
    expect(worldToCanvas({}, [0, 0, 0], WIDTH, HEIGHT)).toEqual([100, 50]);
    expect(canvasToWorld({}, [101, 48], WIDTH, HEIGHT)).toEqual([1, -2, 0]);
  });

  it('moves a point by the change of the pan', () => {
    const [panX, panY] = panOf(viewState, WIDTH, HEIGHT);
    const moved = withPan(viewState, [panX + 7, panY - 3], WIDTH, HEIGHT);
    const [x, y] = worldToCanvas(moved, [10, 20, 30], WIDTH, HEIGHT);

    expect(x).toBeCloseTo(57);
    expect(y).toBeCloseTo(72);
  });
});
