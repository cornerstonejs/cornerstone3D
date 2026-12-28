import {
  cache,
  utilities as csUtils,
  getEnabledElement,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { EventTypes, PublicToolProps, ToolProps } from '../../types';

import { growCut } from '../../utilities/segmentation';
import GrowCutBaseTool from '../base/GrowCutBaseTool';
import type {
  GrowCutToolData,
  RemoveIslandData,
} from '../base/GrowCutBaseTool';
import { calculateGrowCutSeeds } from '../../utilities/segmentation/growCut/runOneClickGrowCut';
import { MIN_SEEDS } from '../../utilities/segmentation/growCut/constants';
import { check } from '../../display/evaluation';
import { ToolModes } from '../../enums';

type RegionSegmentPlusToolData = GrowCutToolData & {
  worldPoint: Types.Point3;
};

class RegionSegmentPlusTool extends GrowCutBaseTool {
  static toolName = 'RegionSegmentPlus';
  protected growCutData: RegionSegmentPlusToolData | null;
  private mouseTimer: number | null = null;
  private hover?: Pick<GrowCutToolData, 'viewport' | 'current' | 'options'> & {
    world: Types.Point3;
  };
  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        positiveSeedVariance: 0.4,
        negativeSeedVariance: 0.9,
        subVolumePaddingPercentage: 0.1,
        islandRemoval: {
          /**
           * Enable/disable island removal
           */
          enabled: false,
        },
      },
    }
  ) {
    super(toolProps, defaultToolProps);
  }

  mouseMoveCallback(evt: EventTypes.MouseMoveEventType) {
    if (this.mode !== ToolModes.Active) {
      return;
    }
    const eventData = evt.detail;
    const { currentPoints, element } = eventData;
    const { world: worldPoint } = currentPoints;

    this.hover = undefined;
    element.style.cursor = 'default';

    // Reset timer on mouse move
    if (this.mouseTimer !== null) {
      window.clearTimeout(this.mouseTimer);
      this.mouseTimer = null;
    }

    this.mouseTimer = window.setTimeout(() => {
      this.onMouseStable(worldPoint, element);
    }, this.configuration.mouseStabilityDelay || 500);
  }

  private onMouseStable(worldPoint: Types.Point3, element: HTMLDivElement) {
    const viewport = getEnabledElement(element)?.viewport;
    if (!viewport || this.mode !== ToolModes.Active) return;
    const segmentation = this.getLabelmapSegmentationData(viewport);
    if (
      !segmentation ||
      !check(viewport, 'paint', {
        segmentationId: segmentation.segmentationId,
        segmentIndex: segmentation.segmentIndex,
      }).allowed
    )
      return;
    const release = this.holdReferenceVolume(segmentation);
    let seeds: ReturnType<typeof calculateGrowCutSeeds>;
    try {
      const source = csUtils.getViewportVolume(
        viewport,
        cache.getVolume(segmentation.referencedVolumeId)
      );
      seeds = calculateGrowCutSeeds(source, worldPoint, {});
    } finally {
      release();
    }
    if (
      !seeds ||
      seeds.positiveSeedIndices.size < MIN_SEEDS ||
      seeds.negativeSeedIndices.size < 30 ||
      seeds.positiveSeedIndices.size > 20 * seeds.negativeSeedIndices.size
    ) {
      element.style.cursor = 'not-allowed';
      return;
    }
    this.hover = {
      viewport,
      world: [...worldPoint],
      options: { seeds },
      current: this.captureTarget(viewport, segmentation),
    };
    element.style.cursor = 'copy';
  }

  async preMouseDownCallback(
    evt: EventTypes.MouseDownActivateEventType
  ): Promise<boolean> {
    const {
      element,
      currentPoints: { world },
    } = evt.detail;
    const hover = this.hover;
    if (
      !hover ||
      hover.viewport !== getEnabledElement(element)?.viewport ||
      !hover.current() ||
      !csUtils.isEqual(hover.world, world)
    )
      return false;
    if (!(await super.preMouseDownCallback(evt))) return false;
    element.style.cursor = 'wait';
    try {
      this.growCutData.worldPoint = world;
      this.growCutData.options = hover.options;
      await this.runGrowCut();
      return true;
    } finally {
      if (element.style.cursor === 'wait') element.style.cursor = 'default';
    }
  }

  protected getRemoveIslandData(
    growCutData: RegionSegmentPlusToolData
  ): RemoveIslandData {
    const { worldPoint } = growCutData;

    return {
      worldIslandPoints: [worldPoint],
    };
  }

  protected async getGrowCutLabelmap(growCutData): Promise<Types.IImageVolume> {
    const {
      segmentation: { referencedVolumeId },
      worldPoint,
      options,
    } = growCutData;

    const { subVolumePaddingPercentage } = this.configuration;
    const mergedOptions = {
      ...options,
      subVolumePaddingPercentage,
    };

    return growCut.runOneClickGrowCut({
      referencedVolumeId,
      worldPosition: worldPoint,
      options: mergedOptions,
    });
  }
}

export default RegionSegmentPlusTool;
