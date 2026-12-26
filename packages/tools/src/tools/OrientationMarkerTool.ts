import vtkOrientationMarkerWidget from '@kitware/vtk.js/Interaction/Widgets/OrientationMarkerWidget';
import vtkAnnotatedCubeActor from '@kitware/vtk.js/Rendering/Core/AnnotatedCubeActor';
import vtkAxesActor from '@kitware/vtk.js/Rendering/Core/AxesActor';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkXMLPolyDataReader from '@kitware/vtk.js/IO/XML/XMLPolyDataReader';
import vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData';

import { BaseTool } from './base';
import {
  Enums,
  eventTarget,
  getEnabledElementByIds,
  utilities as cornerstoneUtilities,
  type RenderPlanChangedEventDetail,
  type Types,
} from '@cornerstonejs/core';
import { filterViewportsWithToolEnabled } from '../utilities/viewportFilters';
import { drawsOnCpu } from '../utilities/viewport/getRenderPlanLayer';
import { getToolGroup } from '../store/ToolGroupManager';
import { viewportKey } from '../store/viewportKey';
import { Events } from '../enums';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.OrientationMarkerTool'
);

type OrientationMarker = {
  orientationWidget: ReturnType<typeof vtkOrientationMarkerWidget.newInstance>;
  actor: vtkActor;
  viewport: Types.IViewport;
};

const keyOf = ({ id, renderingEngineId }: Types.IViewport) =>
  viewportKey({ viewportId: id, renderingEngineId });

/** The viewports that the tool warned of, once each, for drawing on the CPU. */
const warnedOfCpu = new WeakSet<Types.IViewport>();

enum OverlayMarkerType {
  ANNOTATED_CUBE = 1,
  AXES = 2,
  CUSTOM = 3,
}

type FaceProperty = {
  text?: string;
  faceColor?: string;
  fontColor?: string;
  faceRotation?: number;
};

type AnnotatedCubeConfig = {
  faceProperties: {
    xPlus: FaceProperty;
    xMinus: FaceProperty;
    yPlus: FaceProperty;
    yMinus: FaceProperty;
    zPlus: FaceProperty;
    zMinus: FaceProperty;
  };
  defaultStyle: {
    fontStyle?: string;
    fontFamily?: string;
    fontColor?: string;
    fontSizeScale?: (res: number) => number;
    faceColor?: string;
    edgeThickness?: number;
    edgeColor?: string;
    resolution?: number;
  };
};

type OverlayConfiguration = {
  [OverlayMarkerType.ANNOTATED_CUBE]: AnnotatedCubeConfig;
  [OverlayMarkerType.AXES]: Record<string, never>;
  [OverlayMarkerType.CUSTOM]: {
    polyDataURL: string;
  };
};

/**
 * The OrientationMarker is a tool that includes an orientation marker in viewports
 * when activated. A viewport that draws on the CPU, which draws no widget,
 * shows no marker: the tool makes no WebGL context for one, and adds the
 * marker when the viewport draws with WebGL.
 */
class OrientationMarkerTool extends BaseTool {
  static toolName: string;
  static CUBE = 1;
  static AXIS = 2;
  static VTPFILE = 3;
  /** The marker of each viewport by `viewportKey`, since two rendering engines
   * can have a viewport of the same ID. */
  orientationMarkers: Record<string, OrientationMarker>;
  updatingOrientationMarker: Record<string, boolean>;
  polyDataURL;
  _resizeObservers = new Map<
    string,
    { element: HTMLDivElement; observer: ResizeObserver }
  >();
  _toolGroupViewportAddedListener: EventListener = null;
  /**
   * The keys of the viewports of the tool group that show no marker because
   * they draw on the CPU. One that draws with WebGL again gets the marker
   * (`onRenderPlanChanged`).
   */
  private viewportsOnCpu = new Set<string>();

  static OVERLAY_MARKER_TYPES = OverlayMarkerType;

  constructor(
    toolProps = {},
    defaultToolProps = {
      configuration: {
        orientationWidget: {
          enabled: true,
          viewportCorner: vtkOrientationMarkerWidget.Corners.BOTTOM_RIGHT,
          viewportSize: 0.15,
          minPixelSize: 100,
          maxPixelSize: 300,
        },
        overlayMarkerType:
          OrientationMarkerTool.OVERLAY_MARKER_TYPES.ANNOTATED_CUBE,
        overlayConfiguration: {
          [OrientationMarkerTool.OVERLAY_MARKER_TYPES.ANNOTATED_CUBE]: {
            faceProperties: {
              xPlus: { text: 'L', faceColor: '#ffff00', faceRotation: 90 },
              xMinus: { text: 'R', faceColor: '#ffff00', faceRotation: 270 },
              yPlus: {
                text: 'P',
                faceColor: '#00ffff',
                fontColor: 'white',
                faceRotation: 180,
              },
              yMinus: { text: 'A', faceColor: '#00ffff', fontColor: 'white' },
              zPlus: { text: 'S' },
              zMinus: { text: 'I' },
            },
            defaultStyle: {
              fontStyle: 'bold',
              fontFamily: 'Arial',
              fontColor: 'black',
              fontSizeScale: (res) => res / 2,
              faceColor: '#0000ff',
              edgeThickness: 0.1,
              edgeColor: 'black',
              resolution: 400,
            },
          } as AnnotatedCubeConfig,
          [OrientationMarkerTool.OVERLAY_MARKER_TYPES.AXES]: {},
          [OrientationMarkerTool.OVERLAY_MARKER_TYPES.CUSTOM]: {
            polyDataURL:
              'https://raw.githubusercontent.com/Slicer/Slicer/80ad0a04dacf134754459557bf2638c63f3d1d1b/Base/Logic/Resources/OrientationMarkers/Human.vtp',
          },
        } as OverlayConfiguration,
      },
    }
  ) {
    super(toolProps, defaultToolProps);
    this.orientationMarkers = {};
    this.updatingOrientationMarker = {};
  }

  onSetToolEnabled = (): void => {
    this.initViewports();
    this._subscribeToViewportEvents();
  };

  onSetToolActive = (): void => {
    this.initViewports();

    this._subscribeToViewportEvents();
  };

  onSetToolDisabled = (): void => {
    this.cleanUpData();
    this._unsubscribeToViewportNewVolumeSet();
  };

  _getViewportsInfo = () => {
    const viewports = getToolGroup(this.toolGroupId).viewportsInfo;

    return viewports;
  };

  resize = (viewportId: string) => {
    for (const marker of Object.values(this.orientationMarkers)) {
      if (marker.viewport.id === viewportId)
        marker.orientationWidget.updateViewport();
    }
  };

  /**
   * Builds the markers again when a viewport shows another source display
   * set. An overlay that comes or goes, such as a labelmap, keeps them.
   */
  _onDisplaySetsChanged = (
    evt: Types.EventTypes.DisplaySetsChangedEvent
  ): void => {
    if (!evt.detail.sourceChanged) {
      return;
    }

    this.initViewports();
  };

  /**
   * Removes the listeners and the resize observers of the viewports that the
   * tool subscribed to, and its listener of the viewports added to a tool
   * group. The tool group, the viewports and their engine may be gone.
   */
  _unsubscribeToViewportNewVolumeSet() {
    for (const key of [...this._resizeObservers.keys()])
      this.unsubscribeFromViewport(key);

    eventTarget.removeEventListener(
      Events.TOOLGROUP_VIEWPORT_ADDED,
      this._toolGroupViewportAddedListener
    );
    this._toolGroupViewportAddedListener = null;
    eventTarget.removeEventListener(
      Enums.Events.RENDER_PLAN_CHANGED,
      this.onRenderPlanChanged
    );
    this.viewportsOnCpu.clear();
  }

  private unsubscribeFromViewport(key: string): void {
    const subscription = this._resizeObservers.get(key);

    subscription?.observer.disconnect();
    subscription?.element.removeEventListener(
      Enums.Events.DISPLAY_SETS_CHANGED,
      this._onDisplaySetsChanged as EventListener
    );
    this._resizeObservers.delete(key);
  }

  /**
   * Takes the marker off a viewport of the tool group that now draws on the
   * CPU, which draws no widget, and adds it again once the viewport draws
   * with WebGL. A viewport switches with `setRenderBackend`, the
   * `renderBackend` of a display set, or a lost WebGL context.
   */
  private onRenderPlanChanged = (
    evt: CustomEvent<RenderPlanChangedEventDetail>
  ): void => {
    const { viewportId, renderingEngineId } = evt.detail;
    const key = viewportKey({ viewportId, renderingEngineId });
    const viewportsInfo = getToolGroup(this.toolGroupId)?.viewportsInfo ?? [];
    const inToolGroup = viewportsInfo.some(
      (info) =>
        info.viewportId === viewportId &&
        info.renderingEngineId === renderingEngineId
    );
    const viewport =
      inToolGroup &&
      getEnabledElementByIds(viewportId, renderingEngineId)?.viewport;

    if (!viewport) {
      return;
    }

    if (drawsOnCpu(viewport)) {
      if (this.orientationMarkers[key]) {
        this.removeMarker(key);
        this.viewportsOnCpu.add(key);
      }

      return;
    }

    if (this.viewportsOnCpu.delete(key)) {
      this.initViewports();
    }
  };

  /** Takes the marker off one viewport: its widget and its actor. */
  private removeMarker(key: string): void {
    const { actor, orientationWidget } = this.orientationMarkers[key] ?? {};

    orientationWidget?.setEnabled(false);
    orientationWidget?.delete();
    actor?.delete();
    delete this.orientationMarkers[key];
  }

  /** Warns once for each viewport that it shows no marker on the CPU. */
  private warnOfCpu(viewport: Types.IViewport): void {
    if (warnedOfCpu.has(viewport)) {
      return;
    }

    warnedOfCpu.add(viewport);
    cs3dLogger.warn(
      `OrientationMarkerTool: viewport ${viewport.id} draws on the CPU, which does not draw the orientation marker. The tool adds it when the viewport draws with WebGL.`
    );
  }

  _subscribeToViewportEvents() {
    const subscribeToElementResize = () => {
      this.initViewports();
      this.getViewports().forEach(
        ({ id: viewportId, renderingEngineId, element }) => {
          const key = viewportKey({ viewportId, renderingEngineId });

          this.unsubscribeFromViewport(key);
          element.addEventListener(
            Enums.Events.DISPLAY_SETS_CHANGED,
            this._onDisplaySetsChanged as EventListener
          );

          const observer = new ResizeObserver(() => {
            // Todo: i wish there was a better way to do this
            setTimeout(() => {
              const viewport = getEnabledElementByIds(
                viewportId,
                renderingEngineId
              )?.viewport;
              if (!viewport) {
                return;
              }
              this.resize(viewportId);
              viewport.render();
            }, 100);
          });

          observer.observe(element);
          this._resizeObservers.set(key, { element, observer });
        }
      );
    };

    subscribeToElementResize();

    eventTarget.removeEventListener(
      Events.TOOLGROUP_VIEWPORT_ADDED,
      this._toolGroupViewportAddedListener
    );
    this._toolGroupViewportAddedListener = ((evt: CustomEvent) => {
      const toolInstances =
        getToolGroup(this.toolGroupId)?.getToolInstances() ?? {};

      if (!Object.values(toolInstances).includes(this)) {
        this._unsubscribeToViewportNewVolumeSet();
        return;
      }

      if (evt.detail.toolGroupId !== this.toolGroupId) {
        return;
      }

      subscribeToElementResize();
    }) as EventListener;
    eventTarget.addEventListener(
      Events.TOOLGROUP_VIEWPORT_ADDED,
      this._toolGroupViewportAddedListener
    );
    eventTarget.addEventListener(
      Enums.Events.RENDER_PLAN_CHANGED,
      this.onRenderPlanChanged
    );
  }

  /** The open viewports of the tool group, in every rendering engine. */
  private getViewports(): Types.IViewport[] {
    const viewportsInfo = getToolGroup(this.toolGroupId)?.viewportsInfo ?? [];

    return viewportsInfo.flatMap(
      ({ viewportId, renderingEngineId }) =>
        getEnabledElementByIds(viewportId, renderingEngineId)?.viewport ?? []
    );
  }

  /** Removes every marker, also of a viewport or an engine that has gone. */
  private cleanUpData() {
    for (const [key, { viewport }] of Object.entries(this.orientationMarkers)) {
      this.removeMarker(key);
      viewport.getRenderingEngine()?.render();
    }
  }

  private getViewportsWithTool(): Types.IViewport[] {
    return filterViewportsWithToolEnabled(
      this.getViewports(),
      this.getToolName()
    );
  }

  private initViewports() {
    this.getViewportsWithTool().forEach((viewport) => {
      // The orientation marker relies on the VTK offscreen-render pipeline
      // (addWidget/getRenderer/getOffscreenMultiRenderWindow). The next planar
      // and 3D viewports have it; a next viewport without a vtk.js renderer
      // (video, whole slide, ECG) is skipped instead of crashing.
      // This is the single choke point - addAxisActorInViewport is never
      // reached for them, and resize()/cleanUpData() already self-guard.
      if (
        typeof (viewport as { addWidget?: unknown }).addWidget !== 'function' ||
        typeof (viewport as { getRenderer?: unknown }).getRenderer !==
          'function'
      ) {
        return;
      }

      // The CPU path draws no widget, and the render window of a viewport
      // that draws on the CPU would make a WebGL context for nothing.
      if (drawsOnCpu(viewport)) {
        this.viewportsOnCpu.add(keyOf(viewport));
        this.warnOfCpu(viewport);
        return;
      }

      if (!this.hasOrientationMarker(viewport)) {
        this.addAxisActorInViewport(viewport);
      }
    });
  }

  /**
   * Whether the tool has a live orientation marker for this viewport. The
   * tool keeps its markers by the ids of the viewport and its engine, so the
   * marker of a viewport that was disabled does not count for a viewport that
   * is enabled again under the same ids: its widget has the renderer of the
   * disabled viewport.
   */
  private hasOrientationMarker(
    viewport: Types.IViewport & { getRenderer?: () => unknown }
  ): boolean {
    const widget = this.orientationMarkers[keyOf(viewport)]?.orientationWidget;

    return Boolean(
      widget &&
        !widget.isDeleted() &&
        widget.getParentRenderer() === viewport.getRenderer?.()
    );
  }

  async addAxisActorInViewport(viewport) {
    const viewportId = viewport.id;
    const key = keyOf(viewport);
    if (!this.updatingOrientationMarker[key]) {
      this.updatingOrientationMarker[key] = true;
      const type = this.configuration.overlayMarkerType;

      const overlayConfiguration =
        this.configuration.overlayConfiguration[type];

      // remove the previous one
      this.removeMarker(key);

      let actor;
      try {
        if (type === 1) {
          actor = this.createAnnotationCube(overlayConfiguration);
        } else if (type === 2) {
          actor = vtkAxesActor.newInstance();
        } else if (type === 3) {
          actor = await this.createCustomActor();
        }
      } finally {
        this.updatingOrientationMarker[key] = false;
      }

      // While a custom actor loads, the tool can be turned off, and the
      // viewport can close or be opened again.
      if (!this.getViewportsWithTool().includes(viewport)) {
        actor?.delete();
        this.initViewports();
        return;
      }

      // The viewport can draw on the CPU here, also after the load of a
      // custom actor; its render window would make a WebGL context.
      if (drawsOnCpu(viewport)) {
        actor?.delete();
        this.removeMarker(key);
        this.viewportsOnCpu.add(key);
        return;
      }

      const renderer = viewport.getRenderer();
      const renderWindow = viewport
        .getRenderingEngine()
        .getOffscreenMultiRenderWindow(viewportId)
        .getRenderWindow();

      const {
        enabled,
        viewportCorner,
        viewportSize,
        minPixelSize,
        maxPixelSize,
      } = this.configuration.orientationWidget;

      const orientationWidget = vtkOrientationMarkerWidget.newInstance({
        actor,
        interactor: renderWindow.getInteractor(),
        parentRenderer: renderer,
      });

      orientationWidget.setEnabled(enabled);
      orientationWidget.setViewportCorner(viewportCorner);
      orientationWidget.setViewportSize(viewportSize);
      orientationWidget.setMinPixelSize(minPixelSize);
      orientationWidget.setMaxPixelSize(maxPixelSize);

      orientationWidget.updateMarkerOrientation();
      this.orientationMarkers[key] = { orientationWidget, actor, viewport };
      viewport.addWidget(this.getToolName(), orientationWidget);
      renderWindow.render();
      viewport.getRenderingEngine().render();
    }
  }

  private async createCustomActor() {
    const url =
      this.configuration.overlayConfiguration[OverlayMarkerType.CUSTOM]
        .polyDataURL;

    const response = await fetch(url);
    const arrayBuffer = await response.arrayBuffer();
    const vtpReader = vtkXMLPolyDataReader.newInstance();
    vtpReader.parseAsArrayBuffer(arrayBuffer);
    vtpReader.update();

    const polyData = vtkPolyData.newInstance();
    polyData.shallowCopy(vtpReader.getOutputData());
    polyData.getPointData().setActiveScalars('Color');
    const mapper = vtkMapper.newInstance();
    mapper.setInputData(polyData);
    mapper.setColorModeToDirectScalars();

    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.rotateZ(180);
    return actor;
  }

  private createAnnotationCube(overlayConfiguration: AnnotatedCubeConfig) {
    const actor = vtkAnnotatedCubeActor.newInstance();
    actor.setDefaultStyle({ ...overlayConfiguration.defaultStyle });
    actor.setXPlusFaceProperty({
      ...overlayConfiguration.faceProperties.xPlus,
    });
    actor.setXMinusFaceProperty({
      ...overlayConfiguration.faceProperties.xMinus,
    });
    actor.setYPlusFaceProperty({
      ...overlayConfiguration.faceProperties.yPlus,
    });
    actor.setYMinusFaceProperty({
      ...overlayConfiguration.faceProperties.yMinus,
    });
    actor.setZPlusFaceProperty({
      ...overlayConfiguration.faceProperties.zPlus,
    });
    actor.setZMinusFaceProperty({
      ...overlayConfiguration.faceProperties.zMinus,
    });
    return actor;
  }

  async createAnnotatedCubeActor() {
    const axes = vtkAnnotatedCubeActor.newInstance();
    const { faceProperties, defaultStyle } = this.configuration.annotatedCube;

    axes.setDefaultStyle(defaultStyle);

    Object.keys(faceProperties).forEach((key) => {
      const methodName = `set${
        key.charAt(0).toUpperCase() + key.slice(1)
      }FaceProperty`;
      axes[methodName](faceProperties[key]);
    });

    return axes;
  }
}

OrientationMarkerTool.toolName = 'OrientationMarker';
export default OrientationMarkerTool;
