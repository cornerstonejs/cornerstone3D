import * as eventListener from './eventListener';
import csUtils from './invertRgbTransferFunction';
import createSigmoidRGBTransferFunction from './createSigmoidRGBTransferFunction';
import createVOILUTSequenceTransferFunction from './createVOILUTSequenceTransferFunction';
import getVoiFromSigmoidRGBTransferFunction from './getVoiFromSigmoidRGBTransferFunction';
import createLinearRGBTransferFunction from './createLinearRGBTransferFunction';
import scaleRgbTransferFunction from './scaleRgbTransferFunction';
import triggerEvent from './triggerEvent';
import uuidv4 from './uuidv4';
import getMinMax from './getMinMax';
import clonePoint3 from './clonePoint3';
import hasOwn from './hasOwn';
import getRuntimeId from './getRuntimeId';
import getVOIRangeFromWindowLevel from './getVOIRangeFromWindowLevel';
import imageIdToURI from './imageIdToURI';
import getImagesFrameOfReferenceUID from './getImagesFrameOfReferenceUID';
import calibratedPixelSpacingMetadataProvider from './calibratedPixelSpacingMetadataProvider';
import clamp from './clamp';
import {
  beginVolume3DInteraction,
  endVolume3DInteraction,
} from '../RenderingEngine/helpers/volume3DTargetFps';
import isOpposite from './isOpposite';
import getClosestImageId from './getClosestImageId';
import getSpacingInNormalDirection from './getSpacingInNormalDirection';
import getEffectiveSpacingAlongDirection from './getEffectiveSpacingAlongDirection';
import sampleVolumeGrid from './sampleVolumeGrid';
import getVolumeSliceGeometry, {
  getExactSliceAxis,
} from './volumeSliceGeometry';
import sampleVolumeSlice from './sampleVolumeSlice';
import getViewSlabDepth from './getViewSlabDepth';
import getTargetVolumeAndSpacingInNormalDir from './getTargetVolumeAndSpacingInNormalDir';
import getVolumeActorCorners from './getVolumeActorCorners';
import indexWithinDimensions from './indexWithinDimensions';
import indexAlmostWithinDimensions from './indexAlmostWithinDimensions';
import getViewportsWithSameVolumes from './getViewportsWithSameVolumes';
import getVolumeViewportsContainingSameVolumes from './getVolumeViewportsContainingSameVolumes';
import getViewportsWithVolumeId from './getViewportsWithVolumeId';
import transformWorldToIndex, {
  transformWorldToIndexContinuous,
} from './transformWorldToIndex';
import transformIndexToWorld from './transformIndexToWorld';
import loadImageToCanvas from './loadImageToCanvas';
import * as HistoryMemo from './historyMemo';
import renderToCanvasCPU from './renderToCanvasCPU';
import renderToImageDataCPU from './renderToImageDataCPU';
import renderToCanvasGPU from './renderToCanvasGPU';
import worldToImageCoords from './worldToImageCoords';
import imageToWorldCoords from './imageToWorldCoords';
import getSliceRange from './getSliceRange';
import snapFocalPointToSlice from './snapFocalPointToSlice';
import { isImageActor, actorIsA } from './actorCheck';
import getViewportsWithImageURI from './getViewportsWithImageURI';
import getClosestStackImageIndexForPoint from './getClosestStackImageIndexForPoint';
import getCurrentSliceData from './getCurrentSliceData';
import getCurrentVolumeViewportSlice from './getCurrentVolumeViewportSlice';
import calculateViewportsSpatialRegistration from './calculateViewportsSpatialRegistration';
import spatialRegistrationMetadataProvider from './spatialRegistrationMetadataProvider';
import getViewportImageCornersInWorld from './getViewportImageCornersInWorld';
import hasNaNValues from './hasNaNValues';
import applyPreset from './applyPreset';
import PointsManager from './PointsManager';
import deepMerge from './deepMerge';
import getScalingParameters from './getScalingParameters';
import isPTPrescaledWithSUV from './isPTPrescaledWithSUV';
import sortImageIdsAndGetSpacing from './sortImageIdsAndGetSpacing';
import makeVolumeMetadata from './makeVolumeMetadata';
import genericMetadataProvider from './genericMetadataProvider';
import { isValidVolume, isRegularVolumeGrid } from './isValidVolume';
import { updateVTKImageDataWithCornerstoneImage } from './updateVTKImageDataWithCornerstoneImage';
import ProgressiveIterator from './ProgressiveIterator';
import decimate from './decimate';
import imageRetrieveMetadataProvider from './imageRetrieveMetadataProvider';
import isVideoTransferSyntax from './isVideoTransferSyntax';
import { getBufferConfiguration } from './getBufferConfiguration';
import { generateVolumePropsFromImageIds } from './generateVolumePropsFromImageIds';
import VoxelManager from './VoxelManager';
import CompositeVoxelManager from './CompositeVoxelManager';
import RLEVoxelMap from './RLEVoxelMap';
import roundNumber, { roundNumberTrim, roundToPrecision } from './roundNumber';
import convertToGrayscale from './convertToGrayscale';
import { convertColorArrayToRgbString } from './convertColorArrayToRgbString';
import getViewportImageIds from './getViewportImageIds';
import { getRandomSampleFromArray } from './getRandomSampleFromArray';
import { getVolumeId } from './getVolumeId';
import { hasFloatScalingParameters } from './hasFloatScalingParameters';
import { getScalingMode } from './getScalingMode';
import { pointInShapeCallback } from './pointInShapeCallback';
import * as ECGUtilitiesModule from './ECGUtilities';
import * as VideoUtilities from './VideoUtilities';
import * as WSIUtilities from './WSIUtilities';
import * as voxelGrid from './voxelGrid';

/**
 * @deprecated Kept for 5.x compatibility. Use the ECG functions of
 * `Viewports/ECG`, for example `getECGTraceLayout`. 6.x still
 * exports it.
 */
const ECGUtilities = ECGUtilitiesModule;
// name spaces
export * as planar from './planar';
import * as windowLevel from './windowLevel';
import * as colormap from './colormap';
import * as transferFunctionUtils from './transferFunctionUtils';
import * as color from './color';
import { deepEqual } from './deepEqual';
import type { IViewport } from '../types/IViewport';
import FrameRange from './FrameRange';
import fnv1aHash from './fnv1aHash';
import { getImageDataMetadata } from './getImageDataMetadata';
import { buildMetadata } from './buildMetadata';
import getCalibratedPixelSize from './pixelSize';

// solving the circular dependency issue
import { _getViewportModality } from './getViewportModality';
import { _getScalingDescriptor } from './getScalingDescriptor';
import { resolveViewportVolumeId } from './resolveViewportVolumeId';
import { getDefaultVolumeId } from './getDefaultVolumeId';
import cache from '../cache/cache';
import getDynamicVolumeInfo from './getDynamicVolumeInfo';
import autoLoad from './autoLoad';
import scaleArray from './scaleArray';
import splitImageIdsBy4DTags, {
  handleMultiframe4D,
  generateFrameImageId,
} from './splitImageIdsBy4DTags';
import { deepClone } from './deepClone';
import { jumpToSlice } from './jumpToSlice';
import scroll from './scroll';
import clip from './clip';
import createSubVolume from './createSubVolume';
import getAcquisitionPlaneOrientation from './getAcquisitionPlaneOrientation';
import getVolumeDirectionVectors from './getVolumeDirectionVectors';
import getVolumeViewReferenceId from './getVolumeViewReferenceId';
export { getTargetDimensionGroup } from './getVolumeViewReferenceId';
import calculateSpacingBetweenImageIds from './calculateSpacingBetweenImageIds';
export * as logger from './logger';
import { calculateNeighborhoodStats } from './calculateNeighborhoodStats';
import {
  mapScalarToViewportVoiIntensity,
  mapViewportVoiIntensityToScalar,
  mapMappedBandToRawRange,
} from './viewportVoiIntensityMapping';
export type { ViewportVoiMappingProps } from './viewportVoiIntensityMapping';
export type {
  VolumeSliceCamera,
  VolumeSliceGeometry,
  VolumeSliceGeometryOptions,
} from './volumeSliceGeometry';
export type {
  SampleVolumeSliceOptions,
  SampledVolumeSlice,
  VolumeSliceSlab,
} from './sampleVolumeSlice';
export {
  isRenderableVOILUT,
  getVOILUTSequenceRange,
  getVOILUTOutputScale,
  sampleVOILUT,
  createVOILUTSampler,
  invertVOILUTSample,
} from './createVOILUTSequenceTransferFunction';
export type { RenderableVOILUT } from './createVOILUTSequenceTransferFunction';
export type {
  RenderToImageDataCPUOptions,
  RenderToImageDataCPUResult,
} from './renderToImageDataCPU';
export {
  normalizeVOILUTFunction,
  getValidVOILUTFunction,
} from './voiLUTFunction';
export {
  default as normalizeVOILUTSequence,
  getVOILUTBytesPerEntry,
} from './normalizeVOILUTSequence';
export * from './getPixelSpacingInformation';
export * from './getPlaneCubeIntersectionDimensions';
export * from './rotateToViewCoordinates';
export * as voxelSlab from './voxelSlab';
import {
  asArray,
  asArrayFirst,
  asMultiValueArray,
  asSingleOrArray,
} from './asArray';
import { findPrivateTag, getPrivateTagValue } from './privateTag';
import {
  viewportSupportsImageSlices,
  viewportSupportsStackCalibration,
  viewportSupportsVolumeActors,
  viewportSupportsVolumeId,
  viewportSupportsVolumeURI,
  viewportSupportsDisplaySetAppearance,
} from './viewportCapabilities';
import getVtkDisplayCoords from './getVtkDisplayCoords';
import { getNormalizedAspectRatio } from './getNormalizedAspectRatio';
import {
  getWasmBasePath,
  resolveWasmBasePath,
  setWasmBasePath,
} from './wasmBasePath';
import resolveApplicationUrl, { getPublicUrl } from './resolveApplicationUrl';
export { updatePlaneRestriction } from './updatePlaneRestriction';
export { isAcquisitionPlaneNormal } from './isAcquisitionPlaneNormal';
export { isInAcquisitionPlane } from './isInAcquisitionPlane';
export { getSlicesClippingPlanes } from './getSlicesClippingPlanes';
export { default as getVolumeSliceGrid } from './getVolumeSliceGrid';
export type {
  VolumeSliceGridInfo,
  VolumeSliceGridOptions,
  VolumeSliceGridOrientation,
} from './getVolumeSliceGrid';
export { runDrawSelfTest } from './drawSelfTest';
export type {
  DrawSelfTestCase,
  DrawSelfTestDataType,
  DrawSelfTestDraw,
  DrawSelfTestFilter,
  DrawSelfTestOptions,
  DrawSelfTestResult,
} from './drawSelfTest';
export type {
  ProbedTextureFormat,
  TextureProbeReport,
  TextureProbeResult,
} from './textureSupport';
const getViewportModality = (viewport: IViewport, volumeId?: string) =>
  _getViewportModality(viewport, volumeId, cache.getVolume);
const getScalingDescriptor = (viewport: IViewport, targetId?: string) =>
  _getScalingDescriptor(viewport, targetId, cache.getVolume);

export * from './isEqual';

export {
  FrameRange,
  eventListener,
  csUtils as invertRgbTransferFunction,
  createSigmoidRGBTransferFunction,
  createVOILUTSequenceTransferFunction,
  getVoiFromSigmoidRGBTransferFunction,
  createLinearRGBTransferFunction,
  scaleRgbTransferFunction,
  triggerEvent,
  imageIdToURI,
  getImagesFrameOfReferenceUID,
  fnv1aHash,
  calibratedPixelSpacingMetadataProvider,
  clamp,
  beginVolume3DInteraction,
  endVolume3DInteraction,
  uuidv4,
  getMinMax,
  clonePoint3,
  hasOwn,
  getRuntimeId,
  getVOIRangeFromWindowLevel,
  isOpposite,
  getViewportModality,
  getScalingDescriptor,
  resolveViewportVolumeId,
  getDefaultVolumeId,
  windowLevel,
  convertToGrayscale,
  convertColorArrayToRgbString,
  getClosestImageId,
  getSpacingInNormalDirection,
  getEffectiveSpacingAlongDirection,
  sampleVolumeGrid,
  getVolumeSliceGeometry,
  getExactSliceAxis,
  sampleVolumeSlice,
  getViewSlabDepth,
  getTargetVolumeAndSpacingInNormalDir,
  getVolumeActorCorners,
  indexWithinDimensions,
  indexAlmostWithinDimensions,
  getViewportsWithSameVolumes,
  getVolumeViewportsContainingSameVolumes,
  getViewportsWithVolumeId,
  transformWorldToIndex,
  transformIndexToWorld,
  loadImageToCanvas,
  renderToCanvasCPU,
  renderToImageDataCPU,
  renderToCanvasGPU,
  worldToImageCoords,
  imageToWorldCoords,
  getSliceRange,
  snapFocalPointToSlice,
  isImageActor,
  isPTPrescaledWithSUV,
  actorIsA,
  getViewportsWithImageURI,
  getClosestStackImageIndexForPoint,
  getCurrentSliceData,
  getCurrentVolumeViewportSlice,
  calculateViewportsSpatialRegistration,
  spatialRegistrationMetadataProvider,
  getViewportImageCornersInWorld,
  hasNaNValues,
  applyPreset,
  deepMerge,
  PointsManager,
  getScalingParameters,
  colormap,
  ProgressiveIterator,
  decimate,
  imageRetrieveMetadataProvider,
  transferFunctionUtils,
  updateVTKImageDataWithCornerstoneImage,
  sortImageIdsAndGetSpacing,
  makeVolumeMetadata,
  isValidVolume,
  isRegularVolumeGrid,
  genericMetadataProvider,
  isVideoTransferSyntax,
  HistoryMemo,
  generateVolumePropsFromImageIds,
  getBufferConfiguration,
  VoxelManager,
  CompositeVoxelManager,
  RLEVoxelMap,
  roundNumber,
  roundNumberTrim,
  roundToPrecision,
  getViewportImageIds,
  getRandomSampleFromArray,
  getVolumeId,
  color,
  hasFloatScalingParameters,
  getScalingMode,
  getDynamicVolumeInfo,
  autoLoad,
  scaleArray,
  deepClone,
  splitImageIdsBy4DTags,
  handleMultiframe4D,
  generateFrameImageId,
  pointInShapeCallback,
  ECGUtilities,
  VideoUtilities,
  WSIUtilities,
  voxelGrid,
  deepEqual,
  jumpToSlice,
  scroll,
  clip,
  transformWorldToIndexContinuous,
  createSubVolume,
  getAcquisitionPlaneOrientation,
  getVolumeDirectionVectors,
  getVolumeViewReferenceId,
  calculateSpacingBetweenImageIds,
  getImageDataMetadata,
  buildMetadata,
  getCalibratedPixelSize,
  calculateNeighborhoodStats,
  mapScalarToViewportVoiIntensity,
  mapViewportVoiIntensityToScalar,
  mapMappedBandToRawRange,
  asArray,
  asArrayFirst,
  asMultiValueArray,
  asSingleOrArray,
  findPrivateTag,
  getPrivateTagValue,
  viewportSupportsImageSlices,
  viewportSupportsStackCalibration,
  viewportSupportsVolumeActors,
  viewportSupportsVolumeId,
  viewportSupportsVolumeURI,
  viewportSupportsDisplaySetAppearance,
  getVtkDisplayCoords,
  getNormalizedAspectRatio,
  getWasmBasePath,
  setWasmBasePath,
  resolveWasmBasePath,
  resolveApplicationUrl,
  getPublicUrl,
};
export {
  areDimensionGroupsKnown,
  getImageDimensionGroup,
  getViewportDimensionGroup,
  getViewportVolume,
} from './getViewportDimensionGroup';
