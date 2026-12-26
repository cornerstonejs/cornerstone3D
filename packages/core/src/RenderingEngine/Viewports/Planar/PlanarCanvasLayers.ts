import { watchCanvas } from '../../helpers/canvasRecovery';
import { keepInlineStyles } from '../../helpers/keepInlineStyles';
import type { RenderSurface } from '../../helpers/renderBackendRegistry';
import { applyCanvasSharpeningSmoothing } from './planarCanvasSharpeningSmoothing';
import type { PlanarDisplaySetAppearance } from './PlanarViewportTypes';

/**
 * The class of the canvas that shows the picture of a viewport. The rendering
 * engine gives it to the canvas it makes (`getOrCreateCanvas`); a planar
 * viewport moves it to its CPU canvas while it draws there, as the legacy CPU
 * stack viewport drew into the canvas of that class.
 */
const CANVAS_CSS_CLASS = 'cornerstone-canvas';

/**
 * Blending translucent slices, compositing labelmaps and applying image filters
 * all read pixels back from this canvas. Request a context optimized for
 * frequent reads before the first draw so the browser can avoid repeated GPU
 * readbacks.
 */
const CPU_CANVAS_CONTEXT_ATTRIBUTES: CanvasRenderingContext2DSettings = {
  willReadFrequently: true,
};

/**
 * The two canvases of a planar viewport, one over the other in its element: the
 * canvas of vtk.js that the rendering engine made, and a CPU canvas that this
 * class makes. One of them shows at a time. The class knows whether they hold a
 * picture of display sets, and does what is done to a finished picture: it
 * clears it, carries it from one canvas to the other, and sharpens or smooths
 * it.
 */
class PlanarCanvasLayers {
  readonly cpuCanvas: HTMLCanvasElement;
  readonly cpuContext: CanvasRenderingContext2D;
  /** Whether a canvas shows a draw of display sets, see `clearPicture`. */
  private showsPicture = false;
  /** Gives the element and its canvas back the layers they had before. */
  private readonly restoreLayerStyles: () => void;
  private readonly stopWatchingCanvases: () => void;

  /**
   * @param element - The element of the viewport.
   * @param vtkCanvas - The canvas of the element that the engine draws to.
   * @param onRestored - Called when the browser gave a canvas its 2D context
   * back, whose picture is lost then.
   */
  constructor(
    private readonly element: HTMLDivElement,
    private readonly vtkCanvas: HTMLCanvasElement,
    onRestored: (canvas: HTMLCanvasElement) => void
  ) {
    element.style.position = element.style.position || 'relative';
    element.style.overflow = 'hidden';
    element.style.background = element.style.background || '#000';
    const viewportElement = this.getViewportElement();

    this.restoreLayerStyles = keepInlineStyles([
      [element, ['isolation']],
      [vtkCanvas, ['display']],
      [viewportElement, ['position', 'z-index', 'pointer-events']],
    ]);
    // Establish a stacking context on the viewport element so the cpuCanvas /
    // viewport-element z-index layering applied below stays contained. Because
    // this element is position:relative with z-index:auto it is not a stacking
    // context on its own, so the viewport-element's z-index:1 would otherwise
    // leak into the host's stacking context and paint the rendered canvas above
    // any overlays the host renders as siblings of this element (e.g. OHIF's
    // corner overlays / orientation markers). isolation keeps the element at the
    // same stack level relative to its siblings while containing its children.
    element.style.isolation = 'isolate';

    const cpuCanvas = document.createElement('canvas');
    cpuCanvas.style.display = 'none';
    cpuCanvas.style.height = '100%';
    cpuCanvas.style.inset = '0';
    cpuCanvas.style.pointerEvents = 'none';
    cpuCanvas.style.position = 'absolute';
    cpuCanvas.style.width = '100%';
    cpuCanvas.style.zIndex = '0';
    element.appendChild(cpuCanvas);
    this.cpuCanvas = cpuCanvas;

    if (viewportElement) {
      viewportElement.style.position =
        viewportElement.style.position || 'relative';
      viewportElement.style.zIndex = '1';
    }

    const cpuContext = cpuCanvas.getContext(
      '2d',
      CPU_CANVAS_CONTEXT_ATTRIBUTES
    );

    if (!cpuContext) {
      throw new Error('[PlanarViewport] Failed to initialize CPU canvas');
    }

    this.cpuContext = cpuContext;

    const watches = [cpuCanvas, vtkCanvas].map((canvas) =>
      watchCanvas(canvas, () => onRestored(canvas))
    );

    this.stopWatchingCanvases = () => watches.forEach((stop) => stop());
  }

  /** Shows the canvas of a surface and hides the other one. */
  show(surface: RenderSurface): void {
    const useCPUCanvas = surface === 'cpu';
    const { cpuCanvas, vtkCanvas } = this;
    const viewportElement = this.getViewportElement();

    cpuCanvas.style.display = useCPUCanvas ? '' : 'none';
    cpuCanvas.style.pointerEvents = useCPUCanvas ? 'auto' : 'none';
    vtkCanvas.style.display = useCPUCanvas ? 'none' : '';
    cpuCanvas.classList.toggle(CANVAS_CSS_CLASS, useCPUCanvas);
    vtkCanvas.classList.toggle(CANVAS_CSS_CLASS, !useCPUCanvas);

    if (viewportElement) {
      viewportElement.style.pointerEvents = useCPUCanvas ? 'none' : '';
    }
  }

  /**
   * Gives the CPU canvas a size in device pixels. A new size of a canvas clears
   * it.
   *
   * @returns Whether the canvas was cleared.
   */
  sizeCpuCanvas(width: number, height: number): boolean {
    const canvas = this.cpuCanvas;
    const cleared = canvas.width !== width || canvas.height !== height;

    if (cleared) {
      canvas.width = width;
      canvas.height = height;
    }

    return cleared;
  }

  /** Remembers whether the frame that was drawn shows a display set. */
  notePicture(showsPicture: boolean): void {
    this.showsPicture = showsPicture;
  }

  /**
   * Takes the last picture off the CPU canvas. The canvases keep their pixels
   * until the next draw. The canvas of vtk.js is cleared by a draw of the
   * rendering engine.
   *
   * @returns Whether there was a picture.
   */
  clearPicture(): boolean {
    if (!this.showsPicture) {
      return false;
    }

    const { cpuCanvas, cpuContext } = this;

    this.showsPicture = false;
    cpuContext.setTransform(1, 0, 0, 1, 0, 0);
    cpuContext.clearRect(0, 0, cpuCanvas.width, cpuCanvas.height);

    return true;
  }

  /**
   * A mount that moves the pane from the CPU to the GPU, or back, shows its
   * other canvas at once, and the first draw comes later. That canvas still has
   * the last frame that was drawn on it, which can be of another display set.
   * It takes the picture that the pane shows, so a change of the backend looks
   * like any other mount.
   */
  carryPictureTo(surface: RenderSurface): void {
    const { cpuCanvas, vtkCanvas } = this;
    const [shown, next] =
      surface === 'cpu' ? [vtkCanvas, cpuCanvas] : [cpuCanvas, vtkCanvas];
    const context = next.getContext('2d');

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, next.width, next.height);
    if (this.showsPicture && shown.width && shown.height) {
      context.globalAlpha = 1;
      context.drawImage(shown, 0, 0, next.width, next.height);
    }
    context.restore();
  }

  /**
   * Applies the sharpening or the smoothing of the source display set to the
   * CPU canvas after the CPU draw step drew the frame with every layer, so the
   * canvas shows what the render passes show on the GPU.
   */
  sharpenAndSmooth(appearance: PlanarDisplaySetAppearance): void {
    applyCanvasSharpeningSmoothing(this.cpuCanvas, this.cpuContext, appearance);
  }

  /**
   * Takes the CPU canvas out of the element. The next viewport of the element
   * draws on the same canvas and lays its own layers around it.
   */
  destroy(): void {
    this.stopWatchingCanvases();
    this.cpuCanvas.remove();
    this.restoreLayerStyles();
    this.vtkCanvas.classList.add(CANVAS_CSS_CLASS);
  }

  private getViewportElement(): HTMLDivElement | null {
    return this.element.querySelector('.viewport-element');
  }
}

export default PlanarCanvasLayers;
