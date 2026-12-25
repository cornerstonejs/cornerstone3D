import { describe, it, expect } from '@jest/globals';
import { loadWSIData } from '../src/utilities/WSIUtilities';
import { createMicroscopyViewerModule } from './utils/wsiStandIn';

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
