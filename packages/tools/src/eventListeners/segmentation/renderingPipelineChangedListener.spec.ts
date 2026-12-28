jest.mock('@cornerstonejs/core', () => ({ getEnabledElementByIds: jest.fn() }));
jest.mock(
  '../../stateManagement/segmentation/SegmentationRenderingEngine',
  () => ({ segmentationRenderingEngine: { renderNow: jest.fn() } })
);
jest.mock(
  '../../stateManagement/segmentation/getSegmentationRepresentation',
  () => ({ getSegmentationRepresentations: jest.fn() })
);

import { getEnabledElementByIds } from '@cornerstonejs/core';
import { segmentationRenderingEngine } from '../../stateManagement/segmentation/SegmentationRenderingEngine';
import { getSegmentationRepresentations } from '../../stateManagement/segmentation/getSegmentationRepresentation';
import renderingPipelineChangedListener from './renderingPipelineChangedListener';

const renderNow = segmentationRenderingEngine.renderNow as jest.Mock;
const detail = { viewportId: 'pane', renderingEngineId: 'engine' };
const fire = () =>
  renderingPipelineChangedListener({ detail } as unknown as CustomEvent);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('renderingPipelineChangedListener', () => {
  const release = jest.fn();
  const viewport = { id: 'pane', holdDraws: jest.fn(() => release) };

  beforeEach(() => {
    jest.clearAllMocks();
    (getEnabledElementByIds as jest.Mock).mockReturnValue({ viewport });
    (getSegmentationRepresentations as jest.Mock).mockReturnValue([{}]);
  });

  it('holds the draws of the pane until its new actors have their style', async () => {
    let styled: () => void;

    renderNow.mockReturnValue(
      new Promise<void>((resolve) => (styled = resolve))
    );
    fire();
    expect(getEnabledElementByIds).toHaveBeenCalledWith('pane', 'engine');
    expect(renderNow).toHaveBeenCalledWith(viewport);
    await tick();
    expect(release).not.toHaveBeenCalled();
    styled();
    await tick();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('leaves a pane without a segmentation alone, and one that is gone', () => {
    (getSegmentationRepresentations as jest.Mock).mockReturnValue([]);
    fire();
    (getEnabledElementByIds as jest.Mock).mockReturnValue(undefined);
    fire();
    expect(viewport.holdDraws).not.toHaveBeenCalled();
    expect(renderNow).not.toHaveBeenCalled();
  });
});
