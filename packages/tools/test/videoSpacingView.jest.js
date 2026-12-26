import {
  FIRST,
  VIDEO,
  createVideoPane,
} from '../../core/test/utils/videoStandIn';
import PanTool from '../src/tools/PanTool';
import getSubPixelSpacingAndXYDirections from '../src/utilities/math/polyline/getSubPixelSpacingAndXYDirections';

/**
 * A world point of a video is a pixel, whatever size the file gives a pixel.
 * What a tool does on the screen is thus the same for each pixel spacing.
 */
describe.each([
  [1, 1],
  [0.5, 0.5],
  [2, 2],
  [0.5, 1.25],
  [0.01, 0.01],
])('On a video with pixels of %d by %d mm', (sx, sy) => {
  let pane;
  let viewport;

  beforeEach(async () => {
    // jsdom draws no video.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: () => undefined,
      getImageData: () => ({
        data: new Uint8ClampedArray(4 * VIDEO.width * VIDEO.height),
      }),
    });
    pane = createVideoPane({ metadata: { spacing: [sx, sy, 1] } });
    ({ viewport } = pane);
    await pane.setDisplaySets({ displaySetId: FIRST });
  });

  afterEach(() => {
    pane.close();
    jest.restoreAllMocks();
  });

  it.each([0, 90, 30])(
    'a freehand line has a point for each quarter of a pixel, turned by %d degrees',
    (rotation) => {
      viewport.setViewState({ rotation });

      const { spacing } = getSubPixelSpacingAndXYDirections(viewport, 4);

      expect(spacing[0]).toBeCloseTo(0.25, 6);
      expect(spacing[1]).toBeCloseTo(0.25, 6);
    }
  );

  it('a pan with limitToViewport stops where the picture leaves the viewport', () => {
    // The picture of 400 by 200 pixels has 50 pixels above and below it.
    const tool = new PanTool({ configuration: { limitToViewport: true } });
    const isKept = (delta) => tool.isPictureKeptInCanvas(viewport, delta);

    expect(isKept([0, 45])).toBe(true);
    expect(isKept([0, 60])).toBe(false);
    expect(isKept([0, -45])).toBe(true);
    expect(isKept([0, -60])).toBe(false);
    viewport.setZoom(2);
    expect(isKept([150, 0])).toBe(true);
    expect(isKept([250, 0])).toBe(false);
    expect(isKept([-150, 0])).toBe(true);
    expect(isKept([-250, 0])).toBe(false);
  });
});
