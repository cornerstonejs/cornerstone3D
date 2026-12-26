import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { FIRST, SECOND, VIDEO, createVideoPane } from './utils/videoStandIn';

const PIXELS = VIDEO.width * VIDEO.height;

describe('The pixels of the frame on display', () => {
  let pane;
  let viewport;
  let reads;

  /** The colour that the stand-in shows: one for each video and each frame. */
  const colorOf = (displaySetId, frameNumber) => [
    displaySetId === FIRST ? 10 : 200,
    frameNumber,
    90,
  ];
  const colorAt = (index = 0) =>
    Array.from(viewport.getImageData().voxelManager.getAtIndex(index));

  beforeEach(async () => {
    reads = 0;
    // A canvas gets the colour of what is drawn on it, when it is drawn.
    jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function () {
        this.context ??= {
          canvas: this,
          drawImage: (video) => {
            this.color = colorOf(
              video === pane.videoOf(FIRST) ? FIRST : SECOND,
              1 + Math.floor(video.currentTime * VIDEO.fps)
            );
          },
          getImageData: (_x, _y, width, height) => {
            const data = new Uint8ClampedArray(width * height * 4);

            reads++;
            for (let index = 0; index < data.length; index += 4) {
              data.set([...this.color, 255], index);
            }

            return { data };
          },
        };

        return this.context;
      });
    pane = createVideoPane();
    ({ viewport } = pane);
    await pane.setDisplaySets({ displaySetId: FIRST });
  });

  afterEach(() => {
    pane.close();
    jest.restoreAllMocks();
  });

  it('come with the size, the spacing and the name of the video', () => {
    const image = viewport.getImageData();

    expect(image).toMatchObject({
      dimensions: [VIDEO.width, VIDEO.height, 1],
      spacing: [0.5, 0.5, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      hasPixelSpacing: true,
      metadata: {
        Modality: 'XC',
        FrameOfReferenceUID: viewport.getFrameOfReferenceUID(),
      },
      preScale: { scaled: false },
    });
    expect(image.imageData.getDimensions()).toEqual(image.dimensions);
    // The grid in the world, where a point of a video is its pixel.
    expect(image.imageData.getSpacing()).toEqual([1, 1, 1]);
    expect(image.imageData.getDirection()).toEqual(image.direction);
    expect(image.imageData.getRange()).toEqual([0, 255]);
    expect(image.imageData.worldToIndex([12, 34, 5])).toEqual([12, 34, 0]);
    expect(image.imageData.indexToWorld([12, 34, 0])).toEqual([12, 34, 0]);
  });

  it('are one red, green and blue for each pixel of the video', () => {
    const { scalarData, voxelManager, imageData } = viewport.getImageData();

    expect(scalarData).toHaveLength(PIXELS * 4);
    expect(scalarData.getRange()).toEqual([0, 255]);
    expect(imageData.getScalarData()).toBe(scalarData);
    expect(voxelManager.dimensions).toEqual([VIDEO.width, VIDEO.height, 1]);
    expect(Array.from(voxelManager.getAtIndex(PIXELS - 1))).toEqual(
      colorOf(FIRST, 1)
    );
  });

  it('are read once for a frame, and again for another one', async () => {
    expect(colorAt()).toEqual(colorOf(FIRST, 1));
    expect(colorAt()).toEqual(colorOf(FIRST, 1));
    expect(reads).toBe(1);

    await viewport.setFrameNumber(8);
    expect(colorAt()).toEqual(colorOf(FIRST, 8));

    await viewport.setFrameNumber(1);
    expect(colorAt()).toEqual(colorOf(FIRST, 1));
    expect(reads).toBe(3);
  });

  it('are those of the frame before while another one loads, when they were read, and else none', async () => {
    const { standIn } = pane.videoOf();

    await viewport.setFrameNumber(5);
    standIn.holdSeeks = true;

    const unread = viewport.setFrameNumber(30);

    expect(viewport.getImageData().scalarData).toHaveLength(0);
    expect(viewport.getImageData().voxelManager).toBeUndefined();
    expect(reads).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    standIn.landSeek();
    await unread;
    expect(colorAt()).toEqual(colorOf(FIRST, 30));

    void viewport.setFrameNumber(31);
    expect(colorAt()).toEqual(colorOf(FIRST, 30));
  });

  it('are never those of an earlier frame while the video plays', async () => {
    const { standIn } = pane.videoOf();

    await viewport.setFrameNumber(5);
    expect(colorAt()).toEqual(colorOf(FIRST, 5));
    await viewport.play();
    await standIn.playTo(6);

    // This browser does not say which frame it drew, so there are none.
    expect(viewport.getFrameNumber()).toBe(6);
    expect(viewport.getImageData().scalarData).toHaveLength(0);
    expect(viewport.getImageData().voxelManager).toBeUndefined();
  });

  it('are those of the video on display after another one opens on the same frame', async () => {
    expect(colorAt()).toEqual(colorOf(FIRST, 1));
    await pane.setDisplaySets({ displaySetId: SECOND });
    expect(colorAt()).toEqual(colorOf(SECOND, 1));
  });

  it('are those of the source when a second video lies over it, and of the second one when the source goes', async () => {
    await pane.addDisplaySet(SECOND);
    expect(colorAt()).toEqual(colorOf(FIRST, 1));

    viewport.removeDisplaySet(FIRST);
    expect(colorAt()).toEqual(colorOf(SECOND, 1));
  });
});

it('A viewport without a video has no pixels', () => {
  const pane = createVideoPane();

  expect(pane.viewport.getImageData()).toBeUndefined();
  pane.close();
});
