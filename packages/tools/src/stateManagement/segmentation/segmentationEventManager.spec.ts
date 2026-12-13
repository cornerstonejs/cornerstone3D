import { eventTarget, triggerEvent } from '@cornerstonejs/core';
import { Events } from '../../enums';
import {
  addSegmentationListener,
  removeAllSegmentationListeners,
  removeSegmentationListener,
} from './segmentationEventManager';

jest.mock('./getSegmentation', () => ({
  getSegmentation: () => ({ representationData: { Surface: {} } }),
}));
jest.mock('./triggerSegmentationEvents', () => ({
  triggerSegmentationModified: jest.fn(),
}));

describe('shared surface updates', () => {
  const a = { id: 'axial', renderingEngineId: 'A' } as never;
  const b = { id: 'axial', renderingEngineId: 'B' } as never;
  const change = (segmentationId = 'liver') =>
    triggerEvent(eventTarget, Events.SEGMENTATION_DATA_MODIFIED, {
      segmentationId,
    });
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    removeAllSegmentationListeners('liver');
    jest.useRealTimers();
  });

  it('coalesces edits and uses a surviving viewer even when both panes have the same id', async () => {
    const first = jest.fn(),
      second = jest.fn();
    addSegmentationListener('liver', 'Surface', first, a);
    addSegmentationListener('liver', 'Surface', second, b);
    change();
    change();
    removeSegmentationListener('liver', 'Surface', a);
    jest.advanceTimersByTime(200);
    change('another');
    await jest.advanceTimersByTimeAsync(100);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith('liver');

    change();
    removeSegmentationListener('liver', 'Surface', b);
    await jest.advanceTimersByTimeAsync(300);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
