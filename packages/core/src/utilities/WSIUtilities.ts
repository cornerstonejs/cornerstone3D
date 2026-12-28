import { vec3 } from 'gl-matrix';
import { MetadataModules } from '../enums';
import type { Point3 } from '../types';
import { peerImport } from '../init';
import * as metaData from '../metaData';
import microscopyViewportCss from '../constants/microscopyViewportCss';
import imageIdToURI from './imageIdToURI';
import { asMultiValueArray } from './asArray';

export interface WSIImageMetadataSource {
  NumberOfFrames?: number;
  TotalPixelMatrixColumns: number;
  TotalPixelMatrixRows: number;
  ImageOrientationSlide?: number[];
  ImagedVolumeWidth?: number;
  ImagedVolumeHeight?: number;
  ImagedVolumeDepth?: number;
  TotalPixelMatrixOriginSequence?: Array<{
    XOffsetInSlideCoordinateSystem?: number;
    YOffsetInSlideCoordinateSystem?: number;
    ZOffsetInSlideCoordinateSystem?: number;
  }>;
  ['00080008']?: {
    Value?: string[];
  };
  ['00200052']?: {
    vr?: string;
    Value?: string[];
  };
  isMultiframe?: unknown;
  frameNumber?: unknown;
  [key: string]: unknown;
}

export interface WSIImageVolumeLike extends WSIImageMetadataSource {
  ImageType: string[];
}

export interface WSIClientLike {
  getDICOMwebMetadata(imageId: string): WSIImageMetadataSource;
}

export interface WSIMapViewLike {
  /** Ends the zoom that the wheel or the end of a pinch started. */
  cancelAnimations?(): void;
  /** Shows an extent of the map as large as a size allows. */
  fit?(extent: number[], options?: { size?: number[] }): void;
  getCenter(): [number, number];
  /**
   * The resolution that the view allows nearest to a resolution, as the
   * OpenLayers view gives it: towards a larger resolution for a direction of
   * 1. `View.fit` snaps its resolution with it.
   */
  getConstrainedResolution?(resolution: number, direction?: number): number;
  /** The centre that the view allows nearest to a centre. */
  getConstrainedCenter?(center: [number, number]): [number, number];
  getExtent?(): number[];
  /** Whether the view moves by itself, as after a step of the wheel. */
  getAnimating?(): boolean;
  /** Whether a gesture of the map is under way. */
  getInteracting?(): boolean;
  /** The largest resolution of the view, as the OpenLayers view gives it. */
  getMaxResolution?(): number;
  /** The finest resolution of the view, as the OpenLayers view gives it. */
  getMinResolution?(): number;
  getProjection(): {
    getExtent(): number[];
  };
  getResolution(): number;
  getResolutionForZoom?(zoom: number): number;
  getRotation(): number;
  getZoom(): number;
  /** The zoom level of a resolution. */
  getZoomForResolution?(resolution: number): number;
  /** Sets a property or an option of the view, as every OpenLayers object. */
  set?(key: string, value: unknown): void;
  setCenter(center: [number, number]): void;
  /**
   * Moves the limit of the finest resolution to a zoom level, a whole number of
   * levels from the one of `setMinZoom`.
   */
  setMaxZoom?(zoom: number): void;
  /** Moves the limit of the coarsest resolution to a zoom level. */
  setMinZoom?(zoom: number): void;
  setResolution?(resolution: number): void;
  setRotation(rotation: number): void;
  setZoom(zoom: number): void;
}

/** An event of the map: what OpenLayers gives the listeners of its map. */
export interface WSIMapEventLike {
  originalEvent?: Event;
  /** The pointers that are down, for a press. */
  activePointers?: PointerEvent[];
  /** The frame that the map drew, for an event of its drawing. */
  frameState?: {
    viewState: {
      center: number[];
      resolution: number;
      rotation: number;
    };
  };
}

export interface WSIMapLike {
  /** The element of the controls, as the OpenLayers map gives it. */
  getOverlayContainerStopEvent?(): HTMLElement;
  /** The size of the map in CSS pixels, undefined before it has one. */
  getSize?(): number[] | undefined;
  getView(): WSIMapViewLike;
  getViewport(): HTMLElement;
  /** A handler that gives false keeps the event from the map interactions. */
  on(
    eventName: string,
    handler: (event?: WSIMapEventLike) => void | boolean
  ): void;
  render(): void;
  un(
    eventName: string,
    handler: (event?: WSIMapEventLike) => void | boolean
  ): void;
  updateSize?(): void;
}

export interface WSIViewerLike {
  cleanup?(): void;
  deactivateDragPanInteraction(): void;
  getAffine(): unknown;
  getMap(): WSIMapLike;
  render(args: { container: HTMLElement }): void;
  /** Fits the map and its overview to the size of the container. */
  resize?(): void;
}

export interface WSITransformUtilitiesLike {
  applyInverseTransform(args: {
    coordinate: [number, number];
    affine: unknown;
  }): [number, number];
  applyTransform(args: {
    coordinate: [number, number];
    affine: unknown;
  }): [number, number];
}

export interface DicomMicroscopyViewerLike {
  metadata: {
    VLWholeSlideMicroscopyImage: new (args: {
      metadata: WSIImageMetadataSource;
    }) => WSIImageVolumeLike;
  };
  utils?: WSITransformUtilitiesLike;
  viewer: {
    VolumeImageViewer: new (args: {
      client: unknown;
      metadata: WSIImageVolumeLike[];
      controls: string[];
      retrieveRendered: boolean;
      useTileGridResolutions?: boolean;
      bindings: Record<string, unknown>;
    }) => WSIViewerLike;
  };
}

export interface WSIImageDataMetadata {
  bitsAllocated: number;
  numberOfComponents: number;
  origin: Point3;
  direction: number[];
  dimensions: [number, number, number];
  spacing: [number, number, number];
  hasPixelSpacing: boolean;
  numVoxels: number;
  imagePlaneModule: Record<string, unknown>;
}

export interface LoadedWSIData {
  volumeImages: WSIImageVolumeLike[];
  metadataDicomweb: WSIImageMetadataSource[];
  metadata: WSIImageDataMetadata;
  frameOfReferenceUID: string | null;
  imageURISet: Set<string>;
}

const overlayCssId = 'wsiViewportOverlayCss';

export async function getDicomMicroscopyViewer(): Promise<DicomMicroscopyViewerLike> {
  return peerImport(
    'dicom-microscopy-viewer'
  ) as Promise<DicomMicroscopyViewerLike>;
}

export function addWSIMiniNavigationOverlayCss() {
  if (document.getElementById(overlayCssId)) {
    return;
  }

  const overlayCss = document.createElement('style');
  overlayCss.innerText = microscopyViewportCss;
  overlayCss.setAttribute('id', overlayCssId);
  document.getElementsByTagName('head')[0].append(overlayCss);
}

export function getWSIImageDataMetadata(args: {
  metadataDicomweb: WSIImageMetadataSource[];
  imageIds: string[];
  imageIndex?: number;
}): WSIImageDataMetadata {
  const { metadataDicomweb, imageIds, imageIndex = 0 } = args;
  const maxImage = metadataDicomweb.reduce((currentMax, image) => {
    return currentMax?.NumberOfFrames < image.NumberOfFrames
      ? image
      : currentMax;
  });
  const {
    TotalPixelMatrixColumns: columns,
    TotalPixelMatrixRows: rows,
    ImageOrientationSlide,
    ImagedVolumeWidth: width,
    ImagedVolumeHeight: height,
    ImagedVolumeDepth: depth,
  } = maxImage;
  const imagePlaneModule = metaData.get(
    MetadataModules.IMAGE_PLANE,
    imageIds[imageIndex]
  );

  let rowCosines = ImageOrientationSlide.slice(0, 3);
  let columnCosines = ImageOrientationSlide.slice(3, 6);

  if (rowCosines == null || columnCosines == null) {
    rowCosines = [1, 0, 0] as Point3;
    columnCosines = [0, 1, 0] as Point3;
  }

  const rowCosineVec = vec3.fromValues(
    rowCosines[0],
    rowCosines[1],
    rowCosines[2]
  );
  const colCosineVec = vec3.fromValues(
    columnCosines[0],
    columnCosines[1],
    columnCosines[2]
  );
  const scanAxisNormal = vec3.create();

  vec3.cross(scanAxisNormal, rowCosineVec, colCosineVec);

  const {
    XOffsetInSlideCoordinateSystem = 0,
    YOffsetInSlideCoordinateSystem = 0,
    ZOffsetInSlideCoordinateSystem = 0,
  } = maxImage.TotalPixelMatrixOriginSequence?.[0] || {};
  const origin = [
    XOffsetInSlideCoordinateSystem,
    YOffsetInSlideCoordinateSystem,
    ZOffsetInSlideCoordinateSystem,
  ] as Point3;
  const xSpacing = width / columns;
  const ySpacing = height / rows;
  // A single-plane slide may omit depth or report zero. Its coordinate
  // transform still needs an invertible third axis for panning and drawing.
  const zSpacing = depth || 1;
  const xVoxels = columns;
  const yVoxels = rows;
  const zVoxels = 1;

  return {
    bitsAllocated: 8,
    numberOfComponents: 3,
    origin,
    direction: [...rowCosineVec, ...colCosineVec, ...scanAxisNormal],
    dimensions: [xVoxels, yVoxels, zVoxels],
    spacing: [xSpacing, ySpacing, zSpacing],
    hasPixelSpacing: !!(width && height),
    numVoxels: xVoxels * yVoxels * zVoxels,
    imagePlaneModule,
  };
}

export async function loadWSIData(args: {
  imageIds: string[];
  client: WSIClientLike;
  dicomMicroscopyViewer?: DicomMicroscopyViewerLike;
}): Promise<LoadedWSIData> {
  const { imageIds, client, dicomMicroscopyViewer } = args;
  const DicomMicroscopyViewer =
    dicomMicroscopyViewer || (await getDicomMicroscopyViewer());
  let frameOfReferenceUID: string | null = null;
  const metadataDicomweb = imageIds.map((imageId) => {
    const imageMetadata = client.getDICOMwebMetadata(imageId);

    Object.defineProperty(imageMetadata, 'isMultiframe', {
      value: imageMetadata.isMultiframe,
      enumerable: false,
    });
    Object.defineProperty(imageMetadata, 'frameNumber', {
      value: undefined,
      enumerable: false,
    });
    const imageType = imageMetadata['00080008']?.Value;

    if (imageType) {
      imageMetadata['00080008'].Value = asMultiValueArray(imageType);
    }

    const imageFrameOfReference = imageMetadata['00200052']?.Value?.[0];

    if (!frameOfReferenceUID) {
      frameOfReferenceUID = imageFrameOfReference ?? null;
    } else if (imageFrameOfReference !== frameOfReferenceUID) {
      imageMetadata['00200052'] = {
        vr: 'UI',
        Value: [frameOfReferenceUID],
      };
    }

    return imageMetadata;
  });
  const volumeImages: WSIImageVolumeLike[] = [];

  metadataDicomweb.forEach((metadata) => {
    const image =
      new DicomMicroscopyViewer.metadata.VLWholeSlideMicroscopyImage({
        metadata,
      });
    const imageFlavor = image.ImageType[2];

    if (imageFlavor === 'VOLUME' || imageFlavor === 'THUMBNAIL') {
      volumeImages.push(image);
    }
  });

  if (!volumeImages.length) {
    throw new Error(
      `The slide of ${imageIds[0]} has no VOLUME or THUMBNAIL image to show, only ${metadataDicomweb
        .map((metadata) => metadata['00080008']?.Value?.[2] ?? 'unnamed')
        .join(', ')}`
    );
  }

  return {
    volumeImages,
    metadataDicomweb,
    metadata: getWSIImageDataMetadata({
      metadataDicomweb: volumeImages,
      imageIds,
    }),
    frameOfReferenceUID,
    imageURISet: new Set(imageIds.map((imageId) => imageIdToURI(imageId))),
  };
}
