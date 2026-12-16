import { cache } from '@cornerstonejs/core';
import { getViewportVoiMappingForVolume } from '../../../src/utilities/segmentation/growCut/getViewportVoiMappingForVolume';

const voiLUT = { firstValueMapped: 0, numBitsPerEntry: 8, lut: [0, 64, 255] };
const voiRange = { lower: 0, upper: 2 };

describe('getViewportVoiMappingForVolume', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uses the referenced image whenever the display set has an applied sequence', () => {
    const read = jest.spyOn(cache, 'getImage').mockReturnValue({ voiLUT });
    const viewport = {
      setDisplaySets() {},
      setViewState() {},
      setDisplaySetAppearance() {},
      getDefaultVOIRange: () => voiRange,
      getEffectiveDisplaySetAppearance: () => ({ voiRange }),
      getSourceDisplaySetId: () => 'ct',

      getCurrentImageId: () => 'image',
      getVOILUTState: jest.fn(() => ({
        VOILUTFunction: 'LINEAR',
        voiLUTSequenceApplied: true,
      })),
    };
    const mapping = () => getViewportVoiMappingForVolume(viewport);
    expect(mapping().voiLUT).toBe(voiLUT);
    expect(viewport.getVOILUTState).toHaveBeenCalledWith('ct');
    expect(read).toHaveBeenCalledWith('image');
    viewport.getCurrentImageId = () => undefined;
    expect(mapping().voiLUT).toBeUndefined();
    viewport.getCurrentImageId = () => 'image';
    viewport.getVOILUTState.mockReturnValue({
      VOILUTFunction: 'SIGMOID',
      voiLUTSequenceApplied: false,
    });
    expect(mapping()).toEqual({
      voiRange,
      VOILUTFunction: 'SIGMOID',
      invert: false,
    });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
