import type { ActorEntry, Point2, Point3 } from '../../../types';
import { coreLog } from '../../../utilities/logger';
import { getRenderSurfaceForRenderMode } from '../../helpers/renderBackendRegistry';
import type { ViewportWidget } from '../Volume3D/VolumeViewport3DTypes';
import { drawCpuPropLines, isCpuDrawnProp } from './planarCpuPropLines';
import { fitPlanarCameraClippingRange } from './planarRenderCamera';
import type { PlanarViewportRenderContext } from './PlanarViewportTypes';

const log = coreLog.getLogger('RenderingEngine', 'PlanarViewport');

export type PlanarRendererContentHost = {
  renderContext: PlanarViewportRenderContext;
  /** The actors of the display sets, which are not content of others. */
  getActors(): ActorEntry[];
  getWidgets(): ViewportWidget[];
  getCanvasSize(): { width: number; height: number };
  worldToCanvas(point: Point3): Point2;
};

/**
 * What an application put into the vtk.js renderer of a planar viewport, and
 * the widgets of its tools. The GPU draws them with the slice. The CPU path
 * draws of them only the props made of lines, and this class warns once of
 * the rest.
 */
class PlanarRendererContent {
  /**
   * Set once the viewport warned that the CPU path does not draw the props
   * that the application added to its vtk.js renderer. A draw on the GPU
   * clears it.
   */
  private warnedOfHiddenContent = false;

  constructor(private readonly host: PlanarRendererContentHost) {}

  /**
   * Answers for the props that the application added to the vtk.js renderer
   * of the viewport, and for its widgets. On the GPU the clipping range of
   * the camera holds every visible prop, so a prop is not cut by the depth
   * of the slice. The CPU path draws the props made of lines
   * (`drawLinesOnCpuCanvas`), and not the other props nor the
   * widgets: the viewport warns once that those do not show, and draws on.
   */
  prepareDraw(): void {
    const { renderPath, viewportId, vtk } = this.host.renderContext;
    const { renderer } = vtk;

    if (getRenderSurfaceForRenderMode(renderPath.renderMode) !== 'cpu') {
      this.warnedOfHiddenContent = false;
      fitPlanarCameraClippingRange(renderer);
      return;
    }

    if (this.warnedOfHiddenContent) {
      return;
    }

    const props = this.getAddedProps().filter(
      (prop) => !isCpuDrawnProp(prop)
    ).length;
    const widgets = this.host
      .getWidgets()
      .filter((widget) => widget.getEnabled?.()).length;

    if (!props && !widgets) {
      return;
    }

    this.warnedOfHiddenContent = true;
    log.warn(
      `[PlanarViewport] Viewport ${viewportId} draws its slice on the CPU, and the CPU path draws of the vtk.js renderer only the props made of lines: ${props} other prop(s) added with getRenderer() and ${widgets} widget(s) added with addWidget() do not show. Draw the slice on the GPU to show them.`
    );
  }

  /**
   * Draws on the CPU canvas, over the layers of the frame, the props of the
   * vtk.js renderer that the CPU path draws: the props made of lines, such as
   * the cut of a surface (`drawCpuPropLines`), at the camera that the slice
   * was drawn with.
   */
  drawLinesOnCpuCanvas(): void {
    const { cpu, view, vtk } = this.host.renderContext;
    const camera = view.activeSourceICamera;

    if (
      !vtk.renderer.getViewProps().length ||
      !camera?.focalPoint ||
      !camera.viewPlaneNormal
    ) {
      return;
    }

    const props = this.getAddedProps();

    if (!props.length) {
      return;
    }

    const { canvas, context } = cpu;
    const { width, height } = this.host.getCanvasSize();
    const scaleX = width ? canvas.width / width : 1;
    const scaleY = height ? canvas.height / height : 1;

    drawCpuPropLines(
      context,
      props,
      (point) => {
        const [x, y] = this.host.worldToCanvas(point);

        return [x * scaleX, y * scaleY];
      },
      { point: camera.focalPoint, normal: camera.viewPlaneNormal }
    );
  }

  /** The props of the renderer that draw no display set. */
  private getAddedProps() {
    const ownActors = new Set<unknown>(
      this.host.getActors().map(({ actor }) => actor)
    );

    return this.host.renderContext.vtk.renderer
      .getViewProps()
      .filter((prop) => !ownActors.has(prop));
  }
}

export default PlanarRendererContent;
