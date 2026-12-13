import type { InitializedOperationData } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import { previewFor } from '../../../../display/interactions';

/** Hover follows the ordinary brush path with a draft as its only writer. */
export default {
  [StrategyCallbacks.Preview]: function (data: InitializedOperationData) {
    if (!data.previewEnabled || !data.configuration) return;
    this.onInteractionStart?.(data.enabledElement, data);
    const result = this.fill(data.enabledElement, data);
    if (result) this.onInteractionEnd?.(data.enabledElement, data);
    return result;
  },
  [StrategyCallbacks.Initialize]: (data: InitializedOperationData) => {
    data.modified = !!data.draft;
  },
  [StrategyCallbacks.AcceptPreview]: (data: InitializedOperationData) =>
    data && previewFor(data.viewport).accept(),
  [StrategyCallbacks.RejectPreview]: (data: InitializedOperationData) =>
    data && previewFor(data.viewport).reject(),
};
