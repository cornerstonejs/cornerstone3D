import type { BindingRole } from '../ViewportArchitectureTypes';
import type { PlanarDataBinding } from './PlanarMountedData';
import type { PlanarRendering } from './planarRuntimeTypes';
import type {
  PlanarViewportRenderContext,
  PlanarViewState,
} from './PlanarViewportTypes';

/**
 * What a planar viewport shows now: the questions that its parts share. Each
 * part names the ones that it asks.
 *
 * The viewport answers each with the published member of the same meaning. An
 * application can extend `PlanarViewport` and override that member, or replace
 * a protected field such as `bindings`, and every part then gets the new
 * answer. So a part keeps none of these answers, and no part reads the bindings
 * or the source past them.
 *
 * A part asks nothing while the constructor of the viewport runs. The parts are
 * made one after the other, and the fields of a subclass come after all of
 * them: an early question meets a part, or an answer, that is not there yet.
 */
export type PlanarScene = {
  /** Every mounted binding, by its display set (`bindings`). */
  getBindings(): ReadonlyMap<string, PlanarDataBinding>;
  /** The binding of a display set (`getBinding`). */
  getBinding(displaySetId: string): PlanarDataBinding | undefined;
  /** The role of a mounted display set (`getDisplaySetRole`). */
  getRole(displaySetId: string): BindingRole | undefined;
  /** What the viewport is about, the source as a rule (`getCurrentBinding`). */
  getCurrentBinding(): PlanarDataBinding | undefined;
  /** How that is drawn (`getCurrentPlanarRendering`). */
  getCurrentRendering(): PlanarRendering | undefined;
  /** The view state itself, not a copy (`viewState`). */
  getViewState(): PlanarViewState;
  /** What the render paths get of the viewport (`renderContext`). */
  getRenderContext(): PlanarViewportRenderContext;
  isDestroyed(): boolean;
};
