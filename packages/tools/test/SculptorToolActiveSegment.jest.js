import { getEnabledElement } from '@cornerstonejs/core';
import SculptorTool from '../src/tools/SculptorTool';
import { getActiveSegmentation } from '../src/stateManagement/segmentation/getActiveSegmentation';
import { getActiveSegmentIndex } from '../src/stateManagement/segmentation/getActiveSegmentIndex';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));
jest.mock('../src/stateManagement/segmentation/getActiveSegmentation');
jest.mock('../src/stateManagement/segmentation/getActiveSegmentIndex');

const createContour = (annotationUID, x, segmentation) => ({
  annotationUID,
  isLocked: false,
  isVisible: true,
  metadata: { toolName: 'PlanarFreehandContourSegmentationTool' },
  data: {
    contour: { closed: true, polyline: [[x, 0, 0]] },
    ...(segmentation && { segmentation }),
  },
});

describe('SculptorTool contour selection', () => {
  const element = document.createElement('div');

  const selectAtOrigin = (annotations) => {
    const tool = new SculptorTool();
    tool.filterSculptableAnnotationsForElement = () => annotations;
    return tool.getClosestFreehandToolOnElement({
      element,
      currentPoints: { canvas: [0, 0] },
    });
  };

  beforeEach(() => {
    getEnabledElement.mockReturnValue({
      viewport: { id: 'viewport', worldToCanvas: ([x, y]) => [x, y] },
    });
    getActiveSegmentation.mockReturnValue({ segmentationId: 'seg' });
    getActiveSegmentIndex.mockReturnValue(2);
  });

  it('picks the active segment when an inactive one overlaps it', () => {
    const inactive = createContour('inactive', 0, {
      segmentationId: 'seg',
      segmentIndex: 1,
    });
    const active = createContour('active', 0, {
      segmentationId: 'seg',
      segmentIndex: 2,
    });

    expect(selectAtOrigin([inactive, active])).toBe('active');
    expect(selectAtOrigin([active, inactive])).toBe('active');
  });

  it('ignores the same segment index in another segmentation', () => {
    const other = createContour('other', 0, {
      segmentationId: 'otherSeg',
      segmentIndex: 2,
    });

    expect(selectAtOrigin([other])).toBeUndefined();
  });

  it('still picks contours that are not part of a segmentation', () => {
    expect(selectAtOrigin([createContour('roi', 5)])).toBe('roi');
  });
});
