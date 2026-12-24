import { ensureNonZeroVOIRange } from '../../utilities/voiRangeGuards';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction';
import type vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import type vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import {
  InterpolationType,
  MetadataModules,
  VOILUTFunctionType,
} from '../../enums';
import * as metaData from '../../metaData';
import type {
  CPUFallbackLUT,
  AppearanceColormap,
  IImage,
  Point3,
  VOILUTState,
  VOIRange,
} from '../../types';
import createLinearRGBTransferFunction from '../../utilities/createLinearRGBTransferFunction';
import createSigmoidRGBTransferFunction from '../../utilities/createSigmoidRGBTransferFunction';
import createVOILUTSequenceTransferFunction, {
  getVOILUTSequenceRange,
  isRenderableVOILUT,
} from '../../utilities/createVOILUTSequenceTransferFunction';
import { getValidVOILUTFunction } from '../../utilities/voiLUTFunction';
import getVOIRangeFromWindowLevel from '../../utilities/getVOIRangeFromWindowLevel';
import isPTPrescaledWithSUV from '../../utilities/isPTPrescaledWithSUV';
import { getImageDataMetadata } from '../../utilities/getImageDataMetadata';
import invertRgbTransferFunction from '../../utilities/invertRgbTransferFunction';
import { resolveColormap } from '../../utilities/colormap';
import {
  getOpacityRampPoints,
  hasOpacityRamp,
} from '../../utilities/opacityRamp';
import { normalizeRGBAImageToRGB } from '../../utilities/normalizeRGBAImageToRGB';
import { updateVTKImageDataWithCornerstoneImage } from '../../utilities/updateVTKImageDataWithCornerstoneImage';

export interface PlanarCameraState {
  focalPoint: Point3;
  parallelScale: number;
  position: Point3;
  viewPlaneNormal: Point3;
  viewUp: Point3;
}

export interface PlanarImageAppearance {
  visible?: boolean;
  opacity?: number;
  interpolationType?: InterpolationType;
  colormap?: AppearanceColormap;
  voiRange?: VOIRange;
  voiLUTFunction?: VOILUTFunctionType;
  useVOILUTSequence?: boolean;
  invert?: boolean;
}

export interface PlanarImageViewState {
  zoom?: number;
  pan?: [number, number];
}

export function createEmptyVTKImageData(args: {
  dimensions: Point3;
  direction: number[] | ArrayLike<number>;
  numberOfComponents: number;
  origin: Point3;
  pixelArray: ArrayLike<number>;
  spacing: Point3;
}): vtkImageData {
  const {
    dimensions,
    direction,
    numberOfComponents,
    origin,
    pixelArray,
    spacing,
  } = args;
  const values =
    ArrayBuffer.isView(pixelArray) && !(pixelArray instanceof DataView)
      ? pixelArray
      : Array.from(pixelArray);
  const dataType =
    ArrayBuffer.isView(values) && !(values instanceof DataView)
      ? vtkDataArray.getDataType(values as never)
      : undefined;
  const scalarArray = vtkDataArray.newInstance({
    ...(dataType ? { dataType } : {}),
    name: 'Pixels',
    numberOfComponents,
    values,
  });
  const imageData = vtkImageData.newInstance();

  imageData.setDimensions(dimensions);
  imageData.setSpacing(spacing);
  imageData.setDirection(new Float32Array(Array.from(direction)));
  imageData.setOrigin(origin);
  imageData.getPointData().setScalars(scalarArray);

  return imageData;
}

export function createVTKImageDataFromImage(image: IImage): vtkImageData {
  // Before anything takes its size from the image.
  normalizeRGBAImageToRGB(image);

  const { dimensions, direction, numberOfComponents, origin, spacing } =
    getImageDataMetadata(image);
  // Own a PRIVATE copy of the scalars rather than wrapping the source image's
  // voxelManager buffer by reference. The reuse-in-place scroll path
  // (updateVTKImageDataWithCornerstoneImage -> scalarData.set) overwrites this
  // actor buffer with the *next* frame's pixels; if it aliased the source
  // image's cached buffer, scrolling to another slice would corrupt the first
  // image's cached pixel data, and scrolling back would then render the wrong
  // (previously displayed) slice. Mirrors legacy StackViewport, whose actor
  // buffer is independent of the image cache.
  const pixelArray = image.voxelManager.getScalarData().slice();
  const imageData = createEmptyVTKImageData({
    dimensions,
    direction: Array.from(direction),
    numberOfComponents,
    origin,
    pixelArray,
    spacing,
  });

  updateVTKImageDataWithCornerstoneImage(imageData, image);

  return imageData;
}

/**
 * Refreshes an existing vtkImageData's geometry (origin, direction, spacing) to
 * match a new cornerstone image, mirroring what createVTKImageDataFromImage sets
 * on a freshly built one. The reuse-in-place scroll path only rewrites scalars
 * via updateVTKImageDataWithCornerstoneImage, so without this the actor keeps the
 * previous frame's image plane. Multi-frame stacks (e.g. ultrasound cine) place
 * each frame at a distinct world position and the camera follows that plane on
 * scroll, so a stale origin leaves the actor off the focal plane and the viewport
 * renders black from the second frame onward. Dimensions are intentionally left
 * untouched - the reuse path only runs when they already match.
 */
export function updateVTKImageDataGeometryFromImage(
  imageData: vtkImageData,
  image: IImage
): void {
  const { direction, origin, spacing } = getImageDataMetadata(image);
  imageData.setOrigin(origin);
  imageData.setDirection(new Float32Array(Array.from(direction)));
  imageData.setSpacing(spacing);
}

export function getImageVOILUT(image?: IImage): CPUFallbackLUT | undefined {
  return image && !isPTPrescaledWithSUV(image) ? image.voiLUT : undefined;
}

/**
 * The default VOI range of an image. The range of the VOI LUT Sequence applies
 * only when the presentation draws the sequence (resolveVOILUTSequenceToApply),
 * else the window of the file applies, as on StackViewport.
 */
export function getDefaultImageVOIRange(
  image: IImage,
  props?: Pick<PlanarImageAppearance, 'voiLUTFunction' | 'useVOILUTSequence'>
): VOIRange | undefined {
  // Mirror legacy StackViewport._getInitialVOIRange: a prescaled PT (SUV) image
  // defaults to a 0-5 VOI range rather than its raw DICOM window center/width,
  // which is too wide for PET and skews the display. Keyed off the loader-set
  // preScale fields (not image.isPreScaled, which the native path never sets).
  if (isPTPrescaledWithSUV(image)) {
    return { lower: 0, upper: 5 };
  }

  // A VOI LUT Sequence defines the range it is mapped over, and it takes
  // precedence over a window the file may also carry
  const voiLUT = resolveVOILUTSequenceToApply({
    defaultVOILUT: image.voiLUT,
    defaultVOILUTFunction: image.voiLUTFunction,
    // A colormap replaces the curve but still maps the domain of the LUT.
    props: {
      voiLUTFunction: props?.voiLUTFunction,
      useVOILUTSequence: props?.useVOILUTSequence,
    },
  });

  if (isRenderableVOILUT(voiLUT)) {
    return getVOILUTSequenceRange(voiLUT);
  }

  return (
    getVOIRangeFromWindowLevel(
      image.windowWidth,
      image.windowCenter,
      image.voiLUTFunction
    ) ?? getImagePixelValueRange(image)
  );
}

/**
 * The range of the pixel values of a grayscale image, for an image without a
 * window. The legacy stack viewport shows such an image with the range of its
 * pixel data. A colour image gets no range: its colours are drawn as they are.
 */
function getImagePixelValueRange(image: IImage): VOIRange | undefined {
  const { color, minPixelValue, maxPixelValue } = image;

  if (
    color ||
    !Number.isFinite(minPixelValue) ||
    !Number.isFinite(maxPixelValue)
  ) {
    return;
  }

  return { lower: minPixelValue, upper: maxPixelValue };
}

/**
 * Whether an image starts inverted. A MONOCHROME1 image does, as on the
 * legacy stack viewport. The photometric interpretation in the image pixel
 * module decides, as on the GPU path of the legacy stack viewport, its
 * default path. `image.invert`, which the DICOM image loader sets from the
 * same tag and the legacy CPU path reads, decides when the metadata has none.
 */
export function getDefaultImageInvert(image: IImage): boolean {
  const imagePixelModule = metaData.get(
    MetadataModules.IMAGE_PIXEL,
    image.imageId
  ) as { photometricInterpretation?: string } | undefined;
  const photometricInterpretation = imagePixelModule?.photometricInterpretation;

  if (photometricInterpretation) {
    return photometricInterpretation === 'MONOCHROME1';
  }

  return image.invert === true;
}

export function getPlanarCameraState(renderer: vtkRenderer): PlanarCameraState {
  const camera = renderer.getActiveCamera();

  return {
    focalPoint: [...camera.getFocalPoint()] as Point3,
    parallelScale: camera.getParallelScale(),
    position: [...camera.getPosition()] as Point3,
    viewPlaneNormal: [...camera.getViewPlaneNormal()] as Point3,
    viewUp: [...camera.getViewUp()] as Point3,
  };
}

// vtk.js builds a texture for each new transfer function. Reuse a grey
// ramp when a slice or an unrelated appearance property changes. An
// application may also replace the curve or modify its points directly.
const greyRamps = new WeakMap<
  vtkImageSlice,
  {
    lower: number;
    upper: number;
    invert: boolean;
    kind: VOILUTFunctionType;
    lut?: CPUFallbackLUT;
    curve: vtkColorTransferFunction;
    modified: number;
  }
>();

export function applyPlanarImageAppearance(args: {
  actor: vtkImageSlice;
  defaultVOIRange?: VOIRange;
  defaultVOILUTFunction?: VOILUTFunctionType;
  defaultInvert?: boolean;
  defaultVOILUT?: CPUFallbackLUT;
  props?: PlanarImageAppearance & { voiLUT?: CPUFallbackLUT };
}): void {
  const {
    actor,
    defaultVOIRange,
    defaultVOILUTFunction,
    defaultInvert,
    props,
  } = args;
  const property = actor.getProperty();
  const voiRange = props?.voiRange ?? defaultVOIRange;

  if (props?.visible !== undefined) {
    actor.setVisibility(props.visible);
  }

  property.setOpacity(props?.opacity ?? 1);

  if (props?.interpolationType !== undefined) {
    property.setInterpolationType(
      props.interpolationType as Parameters<
        typeof property.setInterpolationType
      >[0]
    );
  }

  if (voiRange) {
    const { lower, upper } = voiRange;
    const invert = props?.invert ?? defaultInvert ?? false;
    const kind = getValidVOILUTFunction(
      props?.voiLUTFunction ?? defaultVOILUTFunction
    );
    // An acquired frame uses the volume's resolved LUT even when the
    // corresponding image stores its own curve.
    const lut =
      props && 'voiLUT' in props
        ? props.voiLUT
        : resolveVOILUTSequenceToApply(args);
    const previous = greyRamps.get(actor);
    property.setUseLookupTableScalarRange(true);
    if (
      props?.colormap?.name !== undefined ||
      !previous ||
      previous.lower !== lower ||
      previous.upper !== upper ||
      previous.invert !== invert ||
      previous.kind !== kind ||
      previous.lut !== lut ||
      previous.curve !== property.getRGBTransferFunction(0) ||
      previous.modified !== previous.curve.getMTime()
    ) {
      const curve = createPlanarRGBTransferFunction({
        actor,
        colormap: props?.colormap,
        invert,
        voiRange,
        voiLUTFunction: kind,
        voiLUT: lut,
      });
      property.setRGBTransferFunction(0, curve);
      if (props?.colormap?.name !== undefined) greyRamps.delete(actor);
      else
        greyRamps.set(actor, {
          lower,
          upper,
          invert,
          kind,
          lut,
          curve,
          modified: curve.getMTime(),
        });
    }
    applyPlanarOpacityRamp(actor, props?.colormap);
  } else {
    // An image without a window, as a colour image of a custom loader, is
    // drawn as it is. The actor of a stack stays from image to image, so what
    // the image before was drawn with goes.
    property.setUseLookupTableScalarRange(false);
    property.setRGBTransferFunction(0, null);
    applyPlanarOpacityRamp(actor, undefined);
  }

  ensureFullOpacityFunction(actor);
}

/** The opacity function of 1 of each actor (`ensureFullOpacityFunction`). */
const fullOpacityFunctions = new WeakMap<vtkImageSlice, vtkPiecewiseFunction>();

/**
 * An opacity function of 1 for every value. vtk.js keeps one opacity
 * texture per opacity function and makes a new one at every build of a
 * property that has none, so each new image or slice of a layer with no
 * opacity ramp made a texture. The table of this function is 1 everywhere,
 * as the texture that vtk.js makes for no function is, so the pixels are the
 * same.
 */
function createFullOpacityFunction(): vtkPiecewiseFunction {
  const opacityFunction = vtkPiecewiseFunction.newInstance();

  opacityFunction.addPoint(0, 1);
  opacityFunction.addPoint(1, 1);

  return opacityFunction;
}

/**
 * Gives an actor whose property has no opacity function the opacity function
 * of 1 of that actor (`createFullOpacityFunction`), made once per actor, so
 * that vtk.js keeps one opacity texture for the actor and does not make one
 * at each new image or slice. An opacity function that the property has, the
 * ramp of a colormap or the style of a labelmap, stays.
 */
export function ensureFullOpacityFunction(actor: vtkImageSlice): void {
  const property = actor.getProperty();

  if (property.getScalarOpacity(0)) {
    return;
  }

  let opacityFunction = fullOpacityFunctions.get(actor);

  if (!opacityFunction) {
    opacityFunction = createFullOpacityFunction();
    fullOpacityFunctions.set(actor, opacityFunction);
  }

  property.setScalarOpacity(0, opacityFunction);
}

/** The actors whose opacity function `applyPlanarOpacityRamp` set. */
const actorsWithOpacityRamp = new WeakSet<vtkImageSlice>();

/**
 * Sets the opacity function of a planar slice actor to the ramp of a
 * colormap: its `opacityMapping` and its `threshold`, by the rule of every
 * render path (`getOpacityRampPoints`), with an opacity of 1. The opacity of
 * the appearance stays on the property, which the vtk.js mappers multiply
 * with the function for a slice of one value per pixel. Without a mapping and
 * a threshold the function that this set is removed, which the mappers read
 * as 1; a function that another owner set, as the style of a labelmap, stays.
 * A threshold without a mapping spans the range of the data of the actor.
 */
export function applyPlanarOpacityRamp(
  actor: vtkImageSlice,
  colormap: AppearanceColormap | undefined
): void {
  const property = actor.getProperty();

  if (!hasOpacityRamp(colormap)) {
    if (actorsWithOpacityRamp.delete(actor)) {
      property.setScalarOpacity(0, null);
    }
    return;
  }

  const range = colormap.opacityMapping?.length
    ? undefined
    : getActorScalarRange(actor);
  const opacityFunction = vtkPiecewiseFunction.newInstance();
  const points = getOpacityRampPoints(
    {
      opacityMapping: colormap.opacityMapping,
      threshold: colormap.threshold,
    },
    range ? [range.lower, range.upper] : undefined
  );

  points.forEach(([value, opacity]) => {
    opacityFunction.addPoint(value, opacity);
  });
  property.setScalarOpacity(0, opacityFunction);
  actorsWithOpacityRamp.add(actor);
}

/**
 * The range of the data behind an actor: the range of the voxel manager of
 * a volume, else the range of the scalars of its image data.
 */
export function getActorScalarRange(
  actor: vtkImageSlice
): VOIRange | undefined {
  const mapperInputData = actor.getMapper()?.getInputData?.();
  const voxelManager = (
    mapperInputData?.get?.('voxelManager') as
      | { voxelManager?: { getRange?: () => [number, number] } }
      | undefined
  )?.voxelManager;
  const ranges = [
    voxelManager?.getRange?.(),
    mapperInputData?.getPointData?.()?.getScalars?.()?.getRange?.(),
  ];
  const range = ranges.find(
    (candidate) =>
      candidate &&
      Number.isFinite(candidate[0]) &&
      Number.isFinite(candidate[1]) &&
      candidate[1] > candidate[0]
  );

  return range ? { lower: range[0], upper: range[1] } : undefined;
}

export type VOILUTDefaults = {
  defaultVOILUT?: CPUFallbackLUT;
  defaultVOILUTFunction?: VOILUTFunctionType;
};

type VOILUTOptions = Pick<
  PlanarImageAppearance,
  'voiLUTFunction' | 'useVOILUTSequence' | 'colormap'
>;

// A consumer can replace the RGB transfer function on a VTK actor.
// Keep the identity of the sequence curve we installed on that actor. As in
// 5.x, changing individual nodes in place does not constitute a replacement.
// CPU renderings without an actor use the resolved appearance directly.
type ImageActor = vtkImageSlice | vtkVolume;
const sequenceCurves = new WeakMap<ImageActor, vtkColorTransferFunction>();

/** The renderer and callers must agree about which transfer function is active. */
export function readVOILUTState(
  defaults: VOILUTDefaults & { actor?: ImageActor },
  props?: VOILUTOptions
): VOILUTState {
  const { defaultVOILUT, defaultVOILUTFunction, actor } = defaults;
  const sequence = actor && sequenceCurves.get(actor);
  const replaced =
    sequence && sequence !== actor.getProperty().getRGBTransferFunction(0);
  return {
    VOILUTFunction: getValidVOILUTFunction(
      props?.voiLUTFunction ?? defaultVOILUTFunction
    ),
    voiLUTSequenceApplied:
      !replaced &&
      !!resolveVOILUTSequenceToApply({
        defaultVOILUT,
        defaultVOILUTFunction,
        props,
      }),
  };
}

export function resolveVOILUTSequenceToApply(
  args: VOILUTDefaults & {
    props?: VOILUTOptions;
  }
): CPUFallbackLUT | undefined {
  const { defaultVOILUT, defaultVOILUTFunction, props } = args;

  if (
    props?.colormap?.name ||
    props?.useVOILUTSequence === false ||
    !isRenderableVOILUT(defaultVOILUT)
  ) {
    return undefined;
  }

  const functionIsDifferent =
    props?.voiLUTFunction !== undefined &&
    getValidVOILUTFunction(props.voiLUTFunction) !==
      getValidVOILUTFunction(defaultVOILUTFunction);

  if (props?.useVOILUTSequence !== true && functionIsDifferent) {
    return undefined;
  }

  return defaultVOILUT;
}

export function createPlanarRGBTransferFunction(args: {
  actor: ImageActor;
  colormap?: AppearanceColormap;
  invert?: boolean;
  voiRange: VOIRange;
  voiLUTFunction?: VOILUTFunctionType;
  /**
   * VOI LUT Sequence (0028,3010). When present it defines the whole VOI
   * transformation and takes precedence over the window and the VOI LUT
   * Function (C.11.2.1) - a colormap still wins, since that is an explicit
   * display choice rather than file metadata.
   */
  voiLUT?: CPUFallbackLUT;
}): vtkColorTransferFunction {
  const { actor, colormap, invert, voiRange, voiLUTFunction, voiLUT } = args;
  const transferFunction = createVOITransferFunction({
    colormap,
    voiRange,
    voiLUTFunction,
    voiLUT,
  });

  if (voiLUT && !colormap?.name) sequenceCurves.set(actor, transferFunction);
  else sequenceCurves.delete(actor);
  if (invert) {
    invertRgbTransferFunction(transferFunction);
  }

  return transferFunction;
}

function createVOITransferFunction(args: {
  colormap?: AppearanceColormap;
  voiRange: VOIRange;
  voiLUTFunction?: VOILUTFunctionType;
  voiLUT?: CPUFallbackLUT;
}): vtkColorTransferFunction {
  const { colormap, voiRange, voiLUTFunction, voiLUT } = args;

  if (colormap?.name !== undefined) {
    return createColormapTransferFunction(colormap, voiRange);
  }

  if (voiLUT) {
    // Stretched over voiRange so window level reshapes the file's curve rather
    // than replacing it
    const voiLUTSequenceTransferFunction = createVOILUTSequenceTransferFunction(
      voiLUT,
      { voiRange }
    );

    if (voiLUTSequenceTransferFunction) {
      return voiLUTSequenceTransferFunction;
    }
  }

  if (voiLUTFunction === VOILUTFunctionType.SAMPLED_SIGMOID) {
    return createSigmoidRGBTransferFunction(voiRange);
  }

  return createLinearRGBTransferFunction(voiRange);
}

function createColormapTransferFunction(
  colormap: AppearanceColormap,
  voiRange: VOIRange
): vtkColorTransferFunction {
  const colormapName = colormap.name;
  const colormapDefinition = colormapName
    ? resolveColormap(colormapName)
    : undefined;

  if (!colormapDefinition) {
    throw new Error(`Colormap ${colormapName} not found`);
  }

  const transferFunction = vtkColorTransferFunction.newInstance();

  transferFunction.applyColorMap(colormapDefinition);
  const { lower, upper } = ensureNonZeroVOIRange(voiRange);
  transferFunction.setMappingRange(lower, upper);

  return transferFunction;
}

export function applyPlanarCameraViewState(args: {
  initialCamera: PlanarCameraState;
  renderer: vtkRenderer;
  viewState?: PlanarImageViewState;
}): void {
  const { initialCamera, renderer, viewState } = args;
  const camera = renderer.getActiveCamera();
  const zoom = Math.max(viewState?.zoom ?? 1, 0.001);
  const [panX, panY] = viewState?.pan ?? [0, 0];

  camera.setParallelProjection(true);
  camera.setParallelScale(initialCamera.parallelScale / zoom);
  camera.setFocalPoint(
    initialCamera.focalPoint[0] + panX,
    initialCamera.focalPoint[1] + panY,
    initialCamera.focalPoint[2]
  );
  camera.setPosition(
    initialCamera.position[0] + panX,
    initialCamera.position[1] + panY,
    initialCamera.position[2]
  );
}
