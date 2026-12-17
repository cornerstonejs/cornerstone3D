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
  getCenter(): [number, number];
  getExtent?(): number[];
  getProjection(): {
    getExtent(): number[];
  };
  getResolution(): number;
  getResolutionForZoom?(zoom: number): number;
  getRotation(): number;
  getZoom(): number;
  setCenter(center: [number, number]): void;
  setResolution?(resolution: number): void;
  setRotation(rotation: number): void;
  setZoom(zoom: number): void;
}

interface WSIOverviewViewOptions {
  projection: ReturnType<WSIMapViewLike['getProjection']>;
  rotation: number;
  center: [number, number];
  resolution: number;
  minResolution: number;
  maxResolution: number;
  extent: number[];
  constrainOnlyCenter: boolean;
  showFullExtent: boolean;
}

interface WSIOverviewViewLike {
  constructor: new (options: WSIOverviewViewOptions) => WSIOverviewViewLike;
  getProjection(): ReturnType<WSIMapViewLike['getProjection']>;
  getRotation(): number;
  getMinResolution(): number;
  getMaxResolution(): number;
  on(eventName: 'change:rotation', handler: () => void): void;
  un(eventName: 'change:rotation', handler: () => void): void;
}

export interface WSIOverviewMapLike {
  getEventCoordinate(event: Event): [number, number];
  getSize(): number[] | undefined;
  getView(): WSIOverviewViewLike;
  setView(view: WSIOverviewViewLike): void;
  on(eventName: 'change:size' | 'change:view', handler: () => void): void;
  un(eventName: 'change:size' | 'change:view', handler: () => void): void;
}

export interface WSIMapControlLike {
  element?: HTMLElement;
  getCollapsed?(): boolean;
  getOverviewMap?(): WSIOverviewMapLike;
  setCollapsed?(collapsed: boolean): void;
}

export interface WSIMapLike {
  getControls?(): {
    getArray(): WSIMapControlLike[];
  };
  getOverlayContainerStopEvent?(): HTMLElement;
  getOwnerDocument?(): Document;
  getView(): WSIMapViewLike;
  getViewport(): HTMLElement;
  on(eventName: string, handler: () => void): void;
  render(): void;
  setTarget?(target: HTMLElement | null): void;
  un(eventName: string, handler: () => void): void;
  updateSize?(): void;
}

export interface WSIOverviewMapInteraction {
  cleanup(): void;
  getCollapsed(): boolean | undefined;
}

export interface WSIViewerLike {
  cleanup?(): void;
  deactivateDragPanInteraction(): void;
  getAffine(): unknown;
  getMap(): WSIMapLike;
  render(args: { container: HTMLElement }): void;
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

/**
 * Restores overview-map state, isolates its events from viewport tools, and
 * fits the full slide to its rendered size. Owns listeners without importing
 * OpenLayers types from the peer viewer.
 */
export function configureWSIOverviewMap(
  map: WSIMapLike,
  collapsed?: boolean
): WSIOverviewMapInteraction {
  const controlContainer = map.getOverlayContainerStopEvent?.();
  const blockedEventTypes = [
    'pointerdown',
    'pointermove',
    'pointerup',
    'pointercancel',
    'mousedown',
    'dblclick',
    'wheel',
  ];
  const stopPropagation = (event: Event) => event.stopPropagation();

  blockedEventTypes.forEach((eventType) => {
    controlContainer?.addEventListener(eventType, stopPropagation);
  });

  const overviewMapControl = map
    .getControls?.()
    .getArray()
    .find((control) => control.getOverviewMap);

  if (collapsed !== undefined) {
    overviewMapControl?.setCollapsed?.(collapsed);
  }

  const overviewMap = overviewMapControl?.getOverviewMap?.();
  let overviewView: WSIOverviewViewLike;
  let fittedOverviewView: WSIOverviewViewLike;
  const fitOverviewMap = () => {
    const size = overviewMap.getSize();
    if (!size || size[0] <= 0 || size[1] <= 0) {
      return;
    }
    const view = overviewMap.getView();
    const projection = view.getProjection();
    const extent = projection.getExtent();
    const width = extent[2] - extent[0];
    const height = extent[3] - extent[1];
    const rotation = view.getRotation();
    const cos = Math.abs(Math.cos(rotation));
    const sin = Math.abs(Math.sin(rotation));
    const resolution = Math.max(
      (width * cos + height * sin) / size[0],
      (width * sin + height * cos) / size[1]
    );
    if (
      view.getMinResolution() === resolution &&
      view.getMaxResolution() === resolution
    ) {
      return;
    }
    const center: [number, number] = [
      (extent[0] + extent[2]) / 2,
      (extent[1] + extent[3]) / 2,
    ];
    // The microscopy viewer locks zoom to its inline dimensions, which CSS can override.
    fittedOverviewView = new view.constructor({
      projection,
      rotation,
      center,
      resolution,
      minResolution: resolution,
      maxResolution: resolution,
      extent: center.concat(center),
      constrainOnlyCenter: true,
      showFullExtent: true,
    });
    overviewMap.setView(fittedOverviewView);
  };
  const bindOverviewView = () => {
    overviewView?.un('change:rotation', fitOverviewMap);
    overviewView = overviewMap.getView();
    overviewView.on('change:rotation', fitOverviewMap);
    if (overviewView !== fittedOverviewView) {
      fitOverviewMap();
    }
  };
  if (overviewMap) {
    overviewMap.on('change:size', fitOverviewMap);
    overviewMap.on('change:view', bindOverviewView);
    bindOverviewView();
  }
  const overviewMapElement = overviewMapControl?.element?.querySelector(
    '.ol-overviewmap-map'
  );
  const magnificationBox = overviewMapControl?.element?.querySelector(
    '.ol-overviewmap-box'
  );
  let stopPanning: (() => void) | undefined;

  const startPanning = (event: Event) => {
    if (
      event.target !== magnificationBox ||
      !overviewMap ||
      !map.getOwnerDocument
    ) {
      return;
    }

    event.stopImmediatePropagation();
    stopPanning?.();

    const ownerDocument = map.getOwnerDocument();
    const panViewport = (pointerEvent: Event) => {
      map.getView().setCenter(overviewMap.getEventCoordinate(pointerEvent));
    };
    const stopCurrentPan = () => {
      ownerDocument.removeEventListener('pointermove', panViewport, true);
      ownerDocument.removeEventListener('pointerup', finishPanning, true);
      ownerDocument.removeEventListener('pointercancel', finishPanning, true);
      stopPanning = undefined;
    };

    const finishPanning = (pointerEvent: Event) => {
      pointerEvent.stopPropagation();
      stopCurrentPan();
    };
    stopPanning = stopCurrentPan;
    ownerDocument.addEventListener('pointermove', panViewport, true);
    ownerDocument.addEventListener('pointerup', finishPanning, {
      capture: true,
      once: true,
    });
    ownerDocument.addEventListener('pointercancel', finishPanning, {
      capture: true,
      once: true,
    });
  };

  overviewMapElement?.addEventListener('pointerdown', startPanning, true);

  return {
    cleanup: () => {
      overviewView?.un('change:rotation', fitOverviewMap);
      overviewMap?.un('change:size', fitOverviewMap);
      overviewMap?.un('change:view', bindOverviewView);
      stopPanning?.();
      overviewMapElement?.removeEventListener(
        'pointerdown',
        startPanning,
        true
      );
      blockedEventTypes.forEach((eventType) => {
        controlContainer?.removeEventListener(eventType, stopPropagation);
      });
    },
    getCollapsed: () => overviewMapControl?.getCollapsed?.(),
  };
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
  // Some slides have a depth of 0, which makes indexToWorld not invertible.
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
      frameOfReferenceUID = imageFrameOfReference;
    } else if (imageFrameOfReference !== frameOfReferenceUID) {
      imageMetadata['00200052'].Value = [frameOfReferenceUID];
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
