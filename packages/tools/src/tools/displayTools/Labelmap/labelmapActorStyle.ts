import palette from '../../../constants/COLOR_LUT';
import { previewColors } from '../../../display/previewColors';
import { segmentColor } from '../../../display/colors';
import { styleFor, renderInactive } from '../../../display/settings';
import { getEntry, segmentationEntry } from '../../../stateManagement/records';
import { uniqueViewport } from '../../../display/mounted';
import { utilities, type Types } from '@cornerstonejs/core';
import vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import type vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import type vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import SegmentationRepresentations from '../../../enums/SegmentationRepresentations';
import { getActiveSegmentation } from '../../../stateManagement/segmentation/getActiveSegmentation';
import { getActiveSegmentIndex } from '../../../stateManagement/segmentation/getActiveSegmentIndex';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import { internalGetHiddenSegmentIndices } from '../../../stateManagement/segmentation/helpers/internalGetHiddenSegmentIndices';
import { getSegmentBinding } from '../../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import type { LabelmapStyle } from '../../../types/LabelmapTypes';
import type { LabelmapRepresentation } from '../../../types/SegmentationStateTypes';
import { getLabelmapForActorReference } from './volumeLabelmapImageMapper';

type LabelmapTransferFunctions = {
  cfun: vtkColorTransferFunction;
  ofun: vtkPiecewiseFunction;
};

// Each labelmap actor needs its own cfun/ofun because overlap mode can produce
// multiple actors per representation (one per labelmap layer), and each layer
// has its own labelValue -> segmentIndex mapping. Sharing a single pair via
// representation.config caused the second actor's rebuild to overwrite the
// first actor's color table, since both actors held the same reference. We
// still mutate in place to avoid resetting cached vtkVolumeProperty state.
const actorTransferFunctions = new WeakMap<
  vtkVolume | vtkImageSlice,
  LabelmapTransferFunctions
>();

// Signature of the last style applied to each actor. setLabelmapColorAndOpacity
// runs on every segmentation render (e.g. every scroll), but the labelmap
// transfer functions only change when colors, per-segment style, segment
// visibility, outline config, or active/visibility state change. Caching the
// applied signature lets us skip the expensive vtk transfer-function rebuild
// and actor/mapper invalidation when nothing relevant changed.
const lastAppliedLabelmapStyle = new WeakMap<
  vtkVolume | vtkImageSlice,
  string
>();

const MAX_NUMBER_COLORS = 255;

function setLabelmapColorAndOpacity(
  pane: string | Types.IViewport,
  labelmapActorEntry: Types.ActorEntry,
  segmentationRepresentation: LabelmapRepresentation
): void {
  const viewport = typeof pane === 'string' ? uniqueViewport(pane) : pane;
  const { segmentationId } = segmentationRepresentation;
  const activeSegmentation = getActiveSegmentation(pane);

  const isActiveLabelmap =
    activeSegmentation?.segmentationId === segmentationId;

  const labelmapStyle = styleFor(
    viewport,
    segmentationEntry(segmentationId),
    'Labelmap'
  );
  const renderInactiveSegmentations = renderInactive(viewport);

  const segmentation = getSegmentation(segmentationId);
  const layer = getLabelmapForActorReference(
    segmentation,
    labelmapActorEntry.referencedId
  );
  const layerBindings = Object.keys(segmentation.segments)
    .map(Number)
    .map((segmentIndex) => ({
      segmentIndex,
      binding: getSegmentBinding(segmentation, segmentIndex),
    }))
    .filter(
      (entry) => !layer || entry.binding?.labelmapId === layer.labelmapId
    );
  const colors = previewColors(layer);
  const maxLabelValue = Math.max(
    ...(colors?.keys() ?? []),
    1,
    ...layerBindings.map(
      (entry) => entry.binding?.labelValue ?? entry.segmentIndex
    )
  );
  const numColors = Math.max(palette.length, maxLabelValue + 1);
  const labelValueEntries = Array.from(
    { length: numColors - 1 },
    (_, index) => {
      const labelValue = index + 1;
      const preview =
        layer?.labelToSegmentIndex?.[labelValue] == null
          ? colors?.get(labelValue)
          : undefined;
      const segmentIndex =
        layer?.labelToSegmentIndex?.[labelValue] ??
        preview?.segmentIndex ??
        labelValue;

      return {
        labelValue,
        segmentIndex,
        previewColor:
          preview?.segmentIndex === segmentIndex ? preview.color : undefined,
      };
    }
  );

  const { outlineOpacity } = getLabelmapConfig(
    labelmapStyle as LabelmapStyle,
    isActiveLabelmap
  );
  const activeSegmentIndex = getActiveSegmentIndex(segmentationId);
  const outlineWidths = new Array(numColors - 1).fill(0);
  let renderOutline = false;

  const segmentsHidden = internalGetHiddenSegmentIndices(pane, {
    segmentationId,
    type: SegmentationRepresentations.Labelmap,
  });

  const labelmapActor = labelmapActorEntry.actor as vtkVolume | vtkImageSlice;

  // sharpness=1.0 gives sharp/step-like transitions between adjacent label
  // values; sharpness=0 would interpolate opacities between labels, which for
  // a discrete labelmap means the volume raycaster gets reduced effective
  // opacity at sub-voxel sample positions (visible as faint segmentations).
  const colorNodes = [
    { x: 0, r: 0, g: 0, b: 0, midpoint: 0.5, sharpness: 1.0 },
  ];
  const opacityNodes = [{ x: 0, y: 0, midpoint: 0.5, sharpness: 1.0 }];

  labelValueEntries.forEach(({ labelValue, segmentIndex, previewColor }) => {
    // The palette also contains unassigned slots. Resolving those as
    // independent defaults can switch an entire fill-only mask to outlines.
    const entry = getEntry({ segmentationId, segmentIndex });
    const perSegmentStyle = entry
      ? styleFor(viewport, entry, 'Labelmap')
      : labelmapStyle;

    const color =
      previewColor ??
      segmentColor(
        viewport,
        segmentationId,
        segmentIndex,
        palette[segmentIndex],
        perSegmentStyle
      );
    if (!color) {
      return;
    }

    const {
      fillAlpha,
      renderFill,
      renderOutline: outlined,
      outlineWidth,
      activeSegmentOutlineWidthDelta,
    } = getLabelmapConfig(
      labelmapStyle as LabelmapStyle,
      isActiveLabelmap,
      perSegmentStyle
    );

    if (outlined && !segmentsHidden.has(segmentIndex)) {
      renderOutline = true;
      outlineWidths[labelValue - 1] =
        outlineWidth +
        (segmentIndex === activeSegmentIndex
          ? activeSegmentOutlineWidthDelta
          : 0);
    }

    colorNodes.push({
      x: labelValue,
      r: color[0] / MAX_NUMBER_COLORS,
      g: color[1] / MAX_NUMBER_COLORS,
      b: color[2] / MAX_NUMBER_COLORS,
      midpoint: 0.5,
      sharpness: 1.0,
    });

    if (renderFill) {
      const segmentOpacity = segmentsHidden.has(segmentIndex)
        ? 0
        : (color[3] / 255) * fillAlpha;

      opacityNodes.push({
        x: labelValue,
        y: segmentOpacity,
        midpoint: 0.5,
        sharpness: 1.0,
      });
    } else {
      opacityNodes.push({
        x: labelValue,
        y: segmentsHidden.has(segmentIndex) ? 0 : 0.01,
        midpoint: 0.5,
        sharpness: 1.0,
      });
    }
  });

  // The application can hide the display set of the mask on its own.
  const visible =
    segmentationRepresentation.visible !== false &&
    (isActiveLabelmap || renderInactiveSegmentations) &&
    !isHiddenByAppearance(viewport, labelmapActorEntry);

  const useImageSliceProperties = labelmapActor.isA('vtkImageSlice');

  // @ts-ignore - fix type in vtk
  const { preLoad } = labelmapActor.get?.('preLoad') || { preLoad: null };

  // The signature captures everything that is applied to the actor below, so an
  // identical signature means re-applying would be a no-op. preLoad consumers
  // run a custom apply path with effects we cannot observe here, so they always
  // rebuild.
  const labelmapMapper = labelmapActor.getMapper();
  // The 2D smoothing pass cannot reconstruct a 3D texture, even for one
  // slice. Enabling it would add outlines to a fill-only mask.
  const smoothEdges =
    !!labelmapStyle.smoothEdges &&
    !labelmapMapper?.isA?.('vtkImageResliceMapper');
  const styleSignature = JSON.stringify({
    smoothEdges,
    colorNodes,
    opacityNodes,
    renderOutline,
    outlineOpacity,
    outlineWidths,
    visible,
    useImageSliceProperties,
  });
  const canUseStyleCache = !preLoad;

  if (
    canUseStyleCache &&
    lastAppliedLabelmapStyle.get(labelmapActor) === styleSignature
  ) {
    return;
  }

  const { cfun, ofun } = getOrCreateTransferFunctions(labelmapActor);
  cfun.removeAllPoints();
  ofun.removeAllPoints();

  cfun.setNodes(colorNodes);
  ofun.setNodes(opacityNodes);

  ofun.setClamping(false);
  if (preLoad) {
    preLoad({ cfun, ofun, actor: labelmapActor });
  } else {
    labelmapActor.getProperty().setRGBTransferFunction(0, cfun);
    labelmapActor.getProperty().setScalarOpacity(0, ofun);
    labelmapActor.getProperty().setInterpolationTypeToNearest();
  }

  if (useImageSliceProperties) {
    const imageSlice = labelmapActor as vtkImageSlice;

    imageSlice.setForceTranslucent(true);
    imageSlice.setForceOpaque(false);
    imageSlice.getProperty().setUseLookupTableScalarRange(true);
  }

  // Smooth fills and outlines share a single reconstructed label. Only
  // the slice mapper opts into this path. A 3D volume remains discrete.
  const property = labelmapActor.getProperty() as ReturnType<
    vtkImageSlice['getProperty']
  > & {
    setSmoothLabelmapEdges?: (enabled: boolean) => void;
  };
  property.setSmoothLabelmapEdges?.(smoothEdges);
  if (useImageSliceProperties) {
    const mapper = labelmapMapper as typeof labelmapMapper & {
      set?: (fields: Record<string, unknown>, quiet: boolean) => boolean;
    };
    mapper?.set?.({ smoothLabelmapEdges: smoothEdges }, true);
  }
  const outlinePass = renderOutline || (smoothEdges && useImageSliceProperties);
  if (
    useImageSliceProperties ||
    renderOutline ||
    property.setSmoothLabelmapEdges
  )
    property.setUseLabelOutline(outlinePass);
  if (renderOutline) {
    // @ts-ignore - fix type in vtk
    labelmapActor.getProperty().setLabelOutlineOpacity(outlineOpacity);
    labelmapActor.getProperty().setLabelOutlineThickness(outlineWidths);
    labelmapActor.modified();
    labelmapActor.getProperty().modified();
    labelmapMapper?.modified?.();
  } else {
    labelmapActor.getProperty().setLabelOutlineThickness(outlineWidths);
  }

  labelmapActor.setVisibility(visible);
  labelmapActor.modified();
  labelmapActor.getProperty().modified();
  labelmapMapper?.modified?.();

  if (canUseStyleCache) {
    lastAppliedLabelmapStyle.set(labelmapActor, styleSignature);
  } else {
    lastAppliedLabelmapStyle.delete(labelmapActor);
  }
}

function isHiddenByAppearance(
  viewport: Types.IViewport,
  { displaySetId, representationUID }: Types.ActorEntry
): boolean {
  const id = displaySetId ?? representationUID;

  if (!id || !utilities.viewportSupportsDisplaySetAppearance(viewport)) {
    return false;
  }

  const appearance = viewport.getEffectiveDisplaySetAppearance(id) as
    | { visible?: boolean }
    | undefined;

  return appearance?.visible === false;
}

function getOrCreateTransferFunctions(
  actor: vtkVolume | vtkImageSlice
): LabelmapTransferFunctions {
  const existing = actorTransferFunctions.get(actor);
  if (existing) {
    return existing;
  }

  const cfun = vtkColorTransferFunction.newInstance();
  const ofun = vtkPiecewiseFunction.newInstance();
  ofun.addPoint(0, 0);
  const created = { cfun, ofun };

  actorTransferFunctions.set(actor, created);
  return created;
}

function getLabelmapConfig(
  labelmapConfig: LabelmapStyle,
  isActiveLabelmap: boolean,
  segmentsLabelmapConfig?: LabelmapStyle
) {
  const segmentLabelmapConfig = segmentsLabelmapConfig || {};

  const configToUse = {
    ...labelmapConfig,
    ...segmentLabelmapConfig,
  };

  return {
    fillAlpha: isActiveLabelmap
      ? configToUse.fillAlpha
      : configToUse.fillAlphaInactive,
    outlineWidth: isActiveLabelmap
      ? configToUse.outlineWidth
      : configToUse.outlineWidthInactive,
    renderFill: isActiveLabelmap
      ? configToUse.renderFill
      : configToUse.renderFillInactive,
    renderOutline: isActiveLabelmap
      ? configToUse.renderOutline
      : configToUse.renderOutlineInactive,
    outlineOpacity: isActiveLabelmap
      ? configToUse.outlineOpacity
      : configToUse.outlineOpacityInactive,
    activeSegmentOutlineWidthDelta: configToUse.activeSegmentOutlineWidthDelta,
  };
}

export { MAX_NUMBER_COLORS, setLabelmapColorAndOpacity };
