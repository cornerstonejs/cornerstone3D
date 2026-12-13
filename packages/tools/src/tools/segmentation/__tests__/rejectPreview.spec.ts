jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  return {
    ...actual,
    getEnabledElement: jest.fn(() => ({ viewport: { id: 'viewport' } })),
  };
});

jest.mock('../utils/shouldUseLazyLabelmapEditing', () => ({
  shouldUseLazyLabelmapEditing: jest.fn(() => true),
}));

jest.mock('../../../cursors/elementCursor', () => ({
  resetElementCursor: jest.fn(),
  hideElementCursor: jest.fn(),
}));

jest.mock('../../../utilities/triggerAnnotationRender', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import BrushTool from '../BrushTool';
import LabelmapBaseTool from '../LabelmapBaseTool';
import StrategyCallbacks from '../../../enums/StrategyCallbacks';

type MockedTool = {
  _previewData: { element?: HTMLDivElement; isDrag: boolean; preview: unknown };
  doneEditMemo: jest.Mock;
  getOperationData: jest.Mock;
  applyActiveStrategyCallback: jest.Mock;
  _setPreview: (results: unknown) => void;
  rejectPreview: (element?: HTMLDivElement) => void;
};

const buildTool = <T>(ToolClass: new (...args: never[]) => T) => {
  const tool = Object.create(ToolClass.prototype) as T & MockedTool;

  tool.doneEditMemo = jest.fn();
  tool.getOperationData = jest.fn(() => ({ segmentationId: 'segmentation' }));
  tool.applyActiveStrategyCallback = jest.fn();

  return tool;
};

const rejectCallbackCalls = (tool: {
  applyActiveStrategyCallback: jest.Mock;
}) =>
  tool.applyActiveStrategyCallback.mock.calls.filter(
    ([, , callback]) => callback === StrategyCallbacks.RejectPreview
  );

describe.each([
  ['BrushTool', BrushTool],
  ['LabelmapBaseTool', LabelmapBaseTool],
])('%s.rejectPreview', (_name, ToolClass) => {
  const element = document.createElement('div');

  it('leaves history and the strategy alone when no draft exists', () => {
    const tool = buildTool(ToolClass);

    // What painting with the circular brush leaves behind: an element, no preview.
    tool._previewData.element = element;

    tool.rejectPreview();

    expect(rejectCallbackCalls(tool)).toHaveLength(0);
    expect(tool.doneEditMemo).not.toHaveBeenCalled();
  });

  it('does not run a strategy against a stale cursor from another tool', () => {
    const tool = buildTool(ToolClass);

    tool._previewData.element = element;
    tool._previewData.preview = { modified: true };

    tool.rejectPreview();

    expect(rejectCallbackCalls(tool)).toHaveLength(0);
    expect(tool._previewData.preview).toBeNull();
  });

  it('does nothing at all when no tool has drawn', () => {
    const tool = buildTool(ToolClass);

    tool.rejectPreview();

    expect(tool.doneEditMemo).not.toHaveBeenCalled();
    expect(tool.applyActiveStrategyCallback).not.toHaveBeenCalled();
  });
});

describe.each([
  ['BrushTool', BrushTool],
  ['LabelmapBaseTool', LabelmapBaseTool],
])('%s._setPreview', (_name, ToolClass) => {
  it('keeps a result that set a preview up', () => {
    const tool = buildTool(ToolClass);
    const results = { modified: true };

    tool._setPreview(results);

    expect(tool._previewData.preview).toBe(results);
  });

  it('drops a result from a stroke that previewed nothing', () => {
    const tool = buildTool(ToolClass);

    // `BrushStrategy.fill` returns its initialized data for every stroke. With
    // previews disabled the `preview` composition leaves `modified` false, and the
    // stroke painted the real segment index, so there is nothing to reject.
    tool._setPreview({ modified: false });

    expect(tool._previewData.preview).toBeNull();
  });

  it('clears a stale preview when a later stroke previews nothing', () => {
    const tool = buildTool(ToolClass);

    tool._previewData.preview = { modified: true };

    tool._setPreview({ modified: false });

    expect(tool._previewData.preview).toBeNull();
  });
});

describe('BrushTool lazy stroke', () => {
  const element = document.createElement('div');

  /**
   * The lazy stroke paints the whole path in one call, in `_endCallback`. The drag
   * itself writes no voxels, so `_dragCallback` correctly leaves `preview` null.
   * `_endCallback` has to store the result of the paint, or the reject at the end of
   * the stroke finds no preview and leaves the stroke on the labelmap.
   */
  it('stores the lazy stroke result and clears the pointer without a strategy undo', () => {
    const tool = new BrushTool({
      configuration: { preview: { enabled: true } },
    }) as BrushTool & MockedTool;

    tool.applyActiveStrategyCallback = jest.fn();
    tool.doneEditMemo = jest.fn();

    Object.assign(tool, {
      getOperationData: jest.fn(() => ({ segmentationId: 'segmentation' })),
      applyActiveStrategy: jest.fn(() => ({ modified: true })),
      _hoverData: { viewport: {}, viewportsToRender: [{ id: 'viewport' }] },
      _lazyEdit: { getStrokePointsWorld: () => [] },
      _deactivateDraw: jest.fn(),
      _scheduleLazyPreviewCleanup: jest.fn(),
      _isTouchInteraction: jest.fn(() => false),
    });

    // The drag set `isDrag`, and the lazy branch of `_dragCallback` left `preview`
    // null because nothing was painted yet.
    tool._previewData.element = element;
    tool._previewData.isDrag = true;
    tool._previewData.preview = null;

    (tool as unknown as { _endCallback: (evt: unknown) => void })._endCallback({
      detail: {
        element,
        eventName: 'CORNERSTONE_TOOLS_MOUSE_UP',
        currentPoints: { canvas: [0, 0] },
      },
    });

    expect(tool._previewData.preview).toEqual({ modified: true });

    tool.rejectPreview(element);
    expect(tool._previewData.preview).toBeNull();

    expect(rejectCallbackCalls(tool)).toHaveLength(0);
  });
});
