import {
  createPlanarRGBTransferFunction,
  readVOILUTState,
  resolveVOILUTSequenceToApply,
} from '../../helpers/planarImageRendering';
import { ensureNonZeroVOIRange } from '../../../utilities/voiRangeGuards';
import type { BlendMode } from '@kitware/vtk.js/Rendering/Core/VolumeMapper/Constants';
import { VIEWPORT_PRESETS } from '../../../constants';
import { BlendModes, VOILUTFunctionType } from '../../../enums';
import type { ViewportPreset, VOILUTState, VolumeActor } from '../../../types';
import applyPreset from '../../../utilities/applyPreset';
import {
  updateOpacity,
  updateOpacityMapping,
  updateThreshold,
} from '../../../utilities/colormap';
import invertRgbTransferFunction from '../../../utilities/invertRgbTransferFunction';
import {
  clearIdleSampleDistanceMultiplier,
  idleSampleDistanceMultiplierOf,
  sampleDistanceOf,
  setIdleSampleDistanceMultiplier,
} from '../../helpers/createVolumeMapper';
import { isInvalidNumber } from '../../helpers/isInvalidNumber';
import type {
  Volume3DDisplaySetAppearance,
  Volume3DVolumeRendering,
} from './VolumeViewport3DTypes';

/**
 * The lighting and the interpolation of a volume property, which a preset
 * sets. A reset of the appearance puts back the values that the actor had at
 * its mount.
 */
interface Volume3DLook {
  ambient: number;
  diffuse: number;
  interpolationType: ReturnType<
    ReturnType<VolumeActor['getProperty']>['getInterpolationType']
  >;
  shade: boolean;
  specular: number;
  specularPower: number;
  useGradientOpacity: boolean;
}

const mountedLooks = new WeakMap<VolumeActor, Volume3DLook>();

/**
 * Apply the complete colour transform whenever the selected curve changes.
 * Rescale existing linear ramps in place so presets installed directly on
 * the actor also survive a window adjustment. Opacity is independent.
 */
export function applyVolume3DAppearance(
  rendering: Volume3DVolumeRendering,
  props: Volume3DDisplaySetAppearance = {}
): void {
  const { actor, mapper } = rendering;
  const property = actor.getProperty();
  const previous = rendering.appliedAppearance;

  actor.setVisibility(props.visible !== false);

  if (previous) {
    applyAppearanceChanges(rendering, props, previous);
  } else {
    buildTransferFunctions(rendering, props);
  }

  if (props.interpolationType !== undefined) {
    property.setInterpolationType(
      props.interpolationType as Parameters<
        typeof property.setInterpolationType
      >[0]
    );
  }

  applySampleDistanceMultiplier(rendering, props.sampleDistanceMultiplier);

  if (!previous || previous.blendMode !== props.blendMode) {
    mapper.setBlendMode(
      (props.blendMode ?? BlendModes.COMPOSITE) as unknown as BlendMode
    );
  }

  rendering.appliedAppearance = { ...props };
}

/**
 * Forgets the appearance that a volume shows, so that the next one builds its
 * transfer functions anew from the defaults and does not only change what
 * differs. The overrides that went leave no trace then.
 */
export function forgetVolume3DAppearance(
  rendering: Volume3DVolumeRendering
): void {
  rendering.appliedAppearance = undefined;
}

/**
 * The VOI LUT function and whether the VOI LUT sequence of the file is
 * applied, as a volume shows them. The colours of a preset replace the
 * sequence.
 */
export function readVolume3DVOILUTState(
  rendering: Volume3DVolumeRendering,
  props?: Volume3DDisplaySetAppearance
): VOILUTState {
  const state = readVOILUTState(rendering, props);

  return props?.preset ? { ...state, voiLUTSequenceApplied: false } : state;
}

/**
 * The preset of a name or of a preset object; undefined for an unknown name.
 */
export function resolveVolume3DPreset(
  preset: string | ViewportPreset | undefined
): ViewportPreset | undefined {
  if (typeof preset !== 'string') {
    return preset;
  }

  return VIEWPORT_PRESETS.find((entry) => entry.name === preset);
}

/**
 * The first appearance: transfer functions built from the appearance
 * alone, with the lighting and the interpolation of the mount.
 */
function buildTransferFunctions(
  rendering: Volume3DVolumeRendering,
  props: Volume3DDisplaySetAppearance
): void {
  const { actor } = rendering;
  const property = actor.getProperty();
  const mountedLook = mountedLooks.get(actor);

  if (mountedLook) {
    property.setAmbient(mountedLook.ambient);
    property.setDiffuse(mountedLook.diffuse);
    property.setInterpolationType(mountedLook.interpolationType);
    property.setShade(mountedLook.shade);
    property.setSpecular(mountedLook.specular);
    property.setSpecularPower(mountedLook.specularPower);
    property.setUseGradientOpacity(0, mountedLook.useGradientOpacity);
  } else {
    mountedLooks.set(actor, {
      ambient: property.getAmbient(),
      diffuse: property.getDiffuse(),
      interpolationType: property.getInterpolationType(),
      shade: property.getShade(),
      specular: property.getSpecular(),
      specularPower: property.getSpecularPower(),
      useGradientOpacity: property.getUseGradientOpacity(0),
    });
  }

  updateOpacityMapping(actor, undefined, props.opacity ?? 1);
  updateThreshold(actor, null);
  applyAppearanceChanges(rendering, props);
}

function applyAppearanceChanges(
  rendering: Volume3DVolumeRendering,
  props: Volume3DDisplaySetAppearance,
  previous?: Volume3DDisplaySetAppearance
): void {
  const { actor, defaultVOIRange, defaultVOILUTFunction, defaultVOILUT } =
    rendering;
  const property = actor.getProperty();
  const colormap = props.colormap;
  const presetChanged = props.preset !== previous?.preset;
  const voiRange = props.voiRange ?? defaultVOIRange;
  const voiLUTFunction = props.voiLUTFunction ?? defaultVOILUTFunction;
  const rangeChanged =
    props.voiRange?.lower !== previous?.voiRange?.lower ||
    props.voiRange?.upper !== previous?.voiRange?.upper;
  const curveChanged =
    !previous ||
    presetChanged ||
    props.voiLUTFunction !== previous.voiLUTFunction ||
    props.useVOILUTSequence !== previous.useVOILUTSequence ||
    colormap?.name !== previous.colormap?.name;

  if (presetChanged) {
    applyPresetOf(actor, props.preset);
  }
  if (curveChanged || rangeChanged) {
    const preset = resolveVolume3DPreset(props.preset);
    const rebuild =
      !preset &&
      (curveChanged ||
        defaultVOILUT ||
        colormap?.name ||
        voiLUTFunction === VOILUTFunctionType.SAMPLED_SIGMOID);
    const range = preset ? props.voiRange : voiRange;
    if (rebuild && (range || colormap?.name)) {
      const [lower, upper] = property.getRGBTransferFunction(0).getRange();
      const transferFunction = createPlanarRGBTransferFunction({
        actor,
        colormap,
        voiRange: range ?? { lower, upper },
        voiLUTFunction,
        voiLUT: resolveVOILUTSequenceToApply({
          defaultVOILUT,
          defaultVOILUTFunction,
          props,
        }),
        invert: props.invert,
      });
      property.setRGBTransferFunction(0, transferFunction);
    } else {
      if (range && ![range.lower, range.upper].some(isInvalidNumber)) {
        const { lower, upper } = ensureNonZeroVOIRange(range);
        property.getRGBTransferFunction(0).setMappingRange(lower, upper);
      }
      if (
        Boolean(props.invert) !== Boolean(!presetChanged && previous?.invert)
      ) {
        invertRgbTransferFunction(property.getRGBTransferFunction(0));
      }
    }
  } else if (Boolean(props.invert) !== Boolean(previous?.invert)) {
    invertRgbTransferFunction(property.getRGBTransferFunction(0));
  }

  if (colormap?.opacityMapping !== previous?.colormap?.opacityMapping) {
    updateOpacityMapping(actor, colormap?.opacityMapping);
  }
  if (colormap?.threshold !== previous?.colormap?.threshold) {
    updateThreshold(actor, colormap?.threshold ?? null);
  }
  if (previous && props.opacity !== previous.opacity) {
    updateOpacity(actor, props.opacity ?? 1);
  }
}

/**
 * Applies a preset with `utilities.applyPreset`, as the legacy viewport, and
 * keeps the opacity of the preset as the opacity mapping of the actor, so
 * that a later opacity scales it and does not flatten it.
 */
function applyPresetOf(
  actor: VolumeActor,
  presetNameOrObject: string | ViewportPreset | undefined
): void {
  const preset = resolveVolume3DPreset(presetNameOrObject);

  if (!preset) {
    return;
  }

  applyPreset(actor, preset);

  const points = actor.getProperty().getScalarOpacity(0).getDataPointer();
  const mapping = [];

  for (let index = 0; index < points.length; index += 2) {
    mapping.push({ value: points[index], opacity: points[index + 1] });
  }

  updateOpacityMapping(actor, mapping);
}

/**
 * Samples with a multiplier of the appearance, and without one again with the
 * one of the configuration. A distance that the application gave the mapper
 * itself stays while no appearance names a multiplier.
 */
function applySampleDistanceMultiplier(
  rendering: Volume3DVolumeRendering,
  multiplier: number | undefined
): void {
  const { mapper } = rendering;
  const imageData = mapper.getInputData?.();

  if (!imageData) {
    return;
  }

  if (multiplier !== undefined) {
    setIdleSampleDistanceMultiplier(mapper, multiplier);
  } else if (!clearIdleSampleDistanceMultiplier(mapper)) {
    return;
  }

  const texture = (
    mapper as unknown as { getScalarTexture?: () => unknown }
  ).getScalarTexture?.();

  mapper.setSampleDistance(
    sampleDistanceOf(imageData, texture, idleSampleDistanceMultiplierOf(mapper))
  );
}
