import { describe, it, expect } from '@jest/globals';
import { displaySetRegistry } from '@cornerstonejs/metadata';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import { loadWSIData } from '../src/utilities/WSIUtilities';
import {
  createClient,
  createMicroscopyViewerModule,
  IMAGE_ID,
  mountNext,
  remountNext,
  unmount,
} from './utils/wsiStandIn';

describe('A series that has no picture of the slide itself', () => {
  it('is refused with the images that it has', async () => {
    const flavors = { a: 'LABEL', b: 'OVERVIEW' };

    await expect(
      loadWSIData({
        imageIds: Object.keys(flavors),
        client: {
          getDICOMwebMetadata: (imageId) => ({
            '00080008': {
              Value: ['ORIGINAL', 'PRIMARY', flavors[imageId], 'NONE'],
            },
          }),
        },
        dicomMicroscopyViewer: createMicroscopyViewerModule(0, []),
      })
    ).rejects.toThrow(
      'The slide of a has no VOLUME or THUMBNAIL image to show, only LABEL, OVERVIEW'
    );
  });
});

describe('A slide without a frame of reference', () => {
  it('has its places and measurements as another slide', async () => {
    const made = await mountNext(WSIViewport);
    const { viewport } = made;
    const { getDICOMwebMetadata } = createClient();
    const corner = [1000, 1000, 0];
    const expected = viewport.worldToCanvas(corner);

    displaySetRegistry.add(IMAGE_ID, {
      imageIds: [IMAGE_ID],
      options: {
        miniNavigationOverlay: false,
        webClient: {
          getDICOMwebMetadata: () => {
            const { '00200052': _none, ...metadata } = getDICOMwebMetadata();

            return metadata;
          },
        },
      },
    });
    await remountNext(viewport);

    expect(viewport.worldToCanvas(corner)).toEqual(expected);
    expect(viewport.getImageData().spacing[0]).toBeGreaterThan(0);
    expect(viewport.getFrameOfReferenceUID()).toMatch(/-viewport-/);

    viewport.setViewFraming({ zoom: 8 });
    expect(viewport.getViewFraming().zoom).toBeCloseTo(8, 6);
    unmount(made);
  });
});
