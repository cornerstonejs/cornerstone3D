import { annotation } from '@cornerstonejs/tools';
import { getEnabledElementByViewportId, type Types } from '@cornerstonejs/core';
import {
  LabelmapBaseTool,
  ToolGroupManager,
  display,
} from '@cornerstonejs/tools';
import ONNXSegmentationController from './ONNXSegmentationController';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger =
  cornerstoneUtilities.logger.aiLog.getLogger('MarkerLabelmapTool');

/**
 * Represents a tool used for segment selection and AI-assisted segmentation.
 * Integrates with ONNX models for automated segmentation tasks.
 */
class MarkerLabelmapTool extends LabelmapBaseTool {
  static toolName = 'MarkerLabelmap';
  private segmentAI: ONNXSegmentationController;
  private _initialized = false;
  private _modelInitialized = false;
  private _toolsAdded = false;

  constructor(
    toolProps = {},
    defaultToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        sourceViewportId: '',
        modelName: 'sam_b',
        enabled: false,
        models: {
          sam_b: [
            {
              name: 'sam-b-encoder',
              url: 'https://huggingface.co/schmuell/sam-b-fp16/resolve/b64d0347d4d2cafd9a4e43b38853d6b5daa319fb/sam_vit_b_01ec64.encoder-fp16.onnx',
              size: 180,
              key: 'encoder',
            },
            {
              name: 'sam-b-decoder',
              url: 'https://huggingface.co/schmuell/sam-b-fp16/resolve/b64d0347d4d2cafd9a4e43b38853d6b5daa319fb/sam_vit_b_01ec64.decoder.onnx',
              size: 17,
              key: 'decoder',
            },
          ],
        },
        numRandomPoints: 5,
        searchBreadth: 10,
      },
    }
  ) {
    super(toolProps, defaultToolProps);
  }

  _init = async () => {
    const { configuration } = this;

    if (!configuration.enabled || !configuration.sourceViewportId) {
      return;
    }

    // Create the controller only once
    if (!this.segmentAI) {
      this.segmentAI = new ONNXSegmentationController({
        models: configuration.models,
        modelName: configuration.modelName,
      });
    }

    // Set up the tool instances if not already done
    if (!this._toolsAdded) {
      this._addToolInstances();
    }

    // Enable the controller
    this.segmentAI.enabled = true;

    // Initialize model only once
    if (!this._modelInitialized) {
      // Without the model the tool stays as it was, and its next activation
      // tries again.
      if ((await this.segmentAI.initModel()) === false) return;
      this._modelInitialized = true;
    }

    // Set up viewport
    const { sourceViewportId } = this.configuration;
    const enabledElement = getEnabledElementByViewportId(sourceViewportId);

    if (!enabledElement) {
      cs3dLogger.debug(
        'No enabled element found for viewportId:',
        sourceViewportId
      );
      return;
    }

    const { viewport } = enabledElement;
    this.segmentAI.initViewport(viewport);

    this._initialized = true;
  };

  _getToolGroupId = () => {
    return ToolGroupManager.getToolGroupForViewport(
      this.configuration.sourceViewportId
    );
  };

  _addToolInstances = () => {
    // Get tool group
    const toolGroup = this._getToolGroupId();
    if (!toolGroup) {
      cs3dLogger.debug(`Tool group not found`);
      return;
    }

    const MarkerIncludeToolName = ONNXSegmentationController.MarkerInclude;
    const MarkerExcludeToolName = ONNXSegmentationController.MarkerExclude;
    // These probes are prompts, never measurements in a reader's collection.
    for (const name of [MarkerIncludeToolName, MarkerExcludeToolName]) {
      toolGroup.addTool(name, { getTextLines: () => null });
    }

    // Set tool colors for marker tools
    for (const [toolName, color] of [
      [MarkerIncludeToolName, 'rgb(0, 255, 0)'],
      [MarkerExcludeToolName, 'rgb(255, 0, 0)'],
    ]) {
      annotation.setDefaultStyle(toolName, {
        color,
        colorHighlighted: color,
        colorSelected: color,
      });
    }

    this._toolsAdded = true;
  };

  onSetToolConfiguration = (): void => {
    this._init();
  };

  onSetToolEnabled = async (): Promise<void> => {
    this.configuration.enabled = true;
    if (this.segmentAI) {
      this.segmentAI.enabled = true;
    }
    if (!this._initialized) {
      await this._init();
    }
  };

  onSetToolActive = (): void => {
    this.configuration.enabled = true;
    if (this.segmentAI) {
      this.segmentAI.enabled = true;
    }
    if (!this._initialized) {
      this._init();
    }
  };

  interpolateScroll = (viewport?: Types.IViewport, dir = 1) => {
    // The hotkey also works before the tool was active for the first time.
    return this.segmentAI?.interpolateScroll(viewport, dir) ?? false;
  };

  onSetToolDisabled = (): void => {
    this.configuration.enabled = false;
    if (this.segmentAI) {
      this.segmentAI.enabled = false;
    }
  };

  /**
   * Clear all segmentations in the current viewport
   */
  clearMarkers = (): void => {
    if (!this.segmentAI) {
      return;
    }

    const { sourceViewportId } = this.configuration;
    const enabledElement = getEnabledElementByViewportId(sourceViewportId);

    if (!enabledElement) {
      return;
    }

    const { viewport } = enabledElement;
    this.segmentAI.clear(viewport);
    viewport.render();
  };

  /**
   * Remove prompt annotations without clearing segmentations
   */
  removePromptAnnotations = (): void => {
    if (!this.segmentAI) {
      return;
    }

    const { sourceViewportId } = this.configuration;
    const enabledElement = getEnabledElementByViewportId(sourceViewportId);

    if (!enabledElement) {
      return;
    }

    this.segmentAI.removePromptAnnotationsWithCache(enabledElement.viewport);
  };

  acceptPreview = (): boolean => {
    const enabled = getEnabledElementByViewportId(
      this.configuration.sourceViewportId
    );
    return (
      !!enabled && !!this.segmentAI?.acceptPreview(enabled.viewport.element)
    );
  };

  rejectPreview = (): boolean => {
    const enabled = getEnabledElementByViewportId(
      this.configuration.sourceViewportId
    );
    return (
      !!enabled && !!this.segmentAI?.rejectPreview(enabled.viewport.element)
    );
  };
}

export default MarkerLabelmapTool;
