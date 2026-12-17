import { getEnabledElementByViewportId } from '@cornerstonejs/core';
import {
  LabelmapBaseTool,
  ToolGroupManager,
  annotation,
  ProbeTool,
  addTool,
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

  /**
   * Checks if the tool should resolve preview requests.
   * This is used to determine if the tool is in a state where it can handle
   * preview requests.
   * @returns True if the tool should resolve preview requests, false otherwise.
   */
  public shouldResolvePreviewRequests() {
    const MARKER_TOOLS = [
      ONNXSegmentationController.MarkerInclude,
      ONNXSegmentationController.MarkerExclude,
      ONNXSegmentationController.BoxPrompt,
    ];
    const toolGroup = this._getToolGroupId();
    if (!toolGroup) {
      cs3dLogger.debug(
        `Tool group not found for tool: ${MarkerLabelmapTool.toolName}`
      );
      return false;
    }

    return (
      this.hasPreviewData() &&
      MARKER_TOOLS.some((markerToolName) => {
        if (toolGroup.hasTool(markerToolName)) {
          const instance = toolGroup.getToolInstance(markerToolName);
          return instance.mode === 'Active' || instance.mode === 'Enabled';
        }
      })
    );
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
      await this.segmentAI.initModel();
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

    // Add marker tools

    addTool(ProbeTool);
    const MarkerIncludeToolName = ONNXSegmentationController.MarkerInclude;
    const MarkerExcludeToolName = ONNXSegmentationController.MarkerExclude;
    const BoxPromptToolName = ONNXSegmentationController.BoxPrompt;

    // MarkerInclude - a probe variant with primary mouse button
    toolGroup.addToolInstance(MarkerIncludeToolName, ProbeTool.toolName, {
      getTextLines: () => null,
    });
    // toolGroup.setToolActive(MarkerIncludeToolName, {
    //   bindings: [
    //     { mouseButton: MouseBindings.Primary },
    //     {
    //       mouseButton: MouseBindings.Primary,
    //       modifierKey: KeyboardBindings.Shift,
    //     },
    //   ],
    // });

    // MarkerExclude - a probe variant with Ctrl+click
    toolGroup.addToolInstance(MarkerExcludeToolName, ProbeTool.toolName, {
      getTextLines: () => null,
    });
    // toolGroup.setToolActive(MarkerExcludeToolName, {
    //   bindings: [
    //     {
    //       mouseButton: MouseBindings.Primary,
    //       modifierKey: KeyboardBindings.Ctrl,
    //     },
    //   ],
    // });

    // Set tool colors for marker tools
    annotation.config.style.setToolGroupToolStyles(toolGroup.id, {
      [MarkerIncludeToolName]: {
        color: 'rgb(0, 255, 0)', // Green
        colorHighlighted: 'rgb(0, 255, 0)',
        colorSelected: 'rgb(0, 255, 0)',
      },
      [MarkerExcludeToolName]: {
        color: 'rgb(255, 0, 0)', // Red
        colorHighlighted: 'rgb(255, 0, 0)',
        colorSelected: 'rgb(255, 0, 0)',
      },
    });

    // BoxPrompt - a rectangle ROI variant
    // toolGroup.addToolInstance(BoxPromptToolName, RectangleROITool.toolName, {
    //   getTextLines: () => null,
    // });
    // toolGroup.setToolActive(BoxPromptToolName, {
    //   bindings: [{ mouseButton: MouseBindings.Primary }],
    // });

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

  interpolateScroll = (): void => {
    // The hotkey can fire before the tool was activated or while it is still
    // initializing; the controller needs the viewport and tool set by _init.
    if (!this._initialized) {
      return;
    }
    this.segmentAI?.interpolateScroll();
  };

  onSetToolDisabled = (): void => {
    this.configuration.enabled = false;
    if (this.segmentAI) {
      this.segmentAI.enabled = false;
    }
    this.rejectPreview();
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

    const { viewportId } = this.configuration;
    const enabledElement = getEnabledElementByViewportId(viewportId);

    if (!enabledElement) {
      return;
    }

    this.segmentAI.removePromptAnnotationsWithCache(enabledElement.viewport);
  };

  /**
   * Accept the current segmentation preview
   */
  acceptPreview = (): void => {
    if (!this.segmentAI) {
      return;
    }

    const { sourceViewportId } = this.configuration;
    const enabledElement = getEnabledElementByViewportId(sourceViewportId);

    if (!enabledElement) {
      return;
    }

    this.segmentAI.acceptPreview(enabledElement.viewport.element);
  };

  /**
   * Reject the current segmentation preview
   */
  rejectPreview = (): void => {
    if (!this.segmentAI) {
      return;
    }

    const { sourceViewportId } = this.configuration;
    const enabledElement = getEnabledElementByViewportId(sourceViewportId);

    if (!enabledElement) {
      return;
    }

    this.segmentAI.rejectPreview(enabledElement.viewport.element);
  };
}

export default MarkerLabelmapTool;
