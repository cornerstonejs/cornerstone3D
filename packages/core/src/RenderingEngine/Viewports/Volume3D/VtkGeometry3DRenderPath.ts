import '@kitware/vtk.js/Rendering/Profiles/Geometry';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData';
import type { RGBColor } from '@kitware/vtk.js/types';
import vtkCellArray from '@kitware/vtk.js/Common/Core/CellArray';
import { GeometryType, ViewportType } from '../../../enums';
import uuidv4 from '../../../utilities/uuidv4';
import type {
  ActorEntry,
  IGeometry,
  IMesh,
  ISurface,
  Point2,
  Point3,
} from '../../../types';
import {
  canvasToWorldContextPool,
  worldToCanvasContextPool,
} from '../../helpers/vtkCanvasCoordinateTransforms';
import type {
  DataAddOptions,
  LoadedData,
  RenderPathAttachment,
  RenderPathDefinition,
  RenderPath,
} from '../ViewportArchitectureTypes';
import type {
  Volume3DGeometryPayload,
  Volume3DGeometryRendering,
  Volume3DCamera,
  Volume3DDisplaySetAppearance,
  Volume3DViewportRenderContext,
  Volume3DVtkGeometryAdapterContext,
} from './VolumeViewport3DTypes';
import applyVolume3DCamera from './applyVolume3DCamera';
import {
  VOLUME_3D_FIT_VIEW_ANGLE,
  getVolume3DFitCamera,
  setVolume3DPhysicalCamera,
} from './vtkVolume3DInitialCamera';

/** @internal */
export class VtkGeometry3DRenderPath
  implements RenderPath<Volume3DVtkGeometryAdapterContext>
{
  async addData(
    ctx: Volume3DVtkGeometryAdapterContext,
    data: LoadedData,
    options: DataAddOptions
  ): Promise<RenderPathAttachment<Volume3DDisplaySetAppearance>> {
    const payload: Volume3DGeometryPayload =
      data as unknown as LoadedData<Volume3DGeometryPayload>;
    const actors = createActorEntries(payload);
    const hadVisibleProps = hasVisibleProps(ctx);

    actors.forEach((actorEntry) => {
      ctx.vtk.renderer.addActor(actorEntry.actor as vtkActor);
    });

    if (!hadVisibleProps) {
      fitCameraToGeometry(ctx);
    }

    ctx.vtk.renderer.resetCameraClippingRange();

    const surface = getSurface(payload.geometry);
    const rendering: Volume3DGeometryRendering = {
      renderMode: 'vtkGeometry3d',
      actors,
      frameOfReferenceUID: surface?.frameOfReferenceUID,
      shownSurface: surface && getShownSurface(surface),
    };

    return {
      rendering,
      updateAppearance: (props) => {
        this.updateAppearance(rendering, props);
      },
      applyViewState: (camera) => {
        this.applyViewState(ctx, camera);
      },
      getFrameOfReferenceUID: () => {
        return this.getFrameOfReferenceUID(rendering);
      },
      render: () => {
        this.render(ctx, rendering, payload.geometry);
      },
      resize: () => {
        this.resize(ctx);
      },
      removeData: () => {
        this.removeData(ctx, rendering);
      },
    };
  }

  private updateAppearance(
    rendering: Volume3DGeometryRendering,
    props: unknown
  ): void {
    applyAppearance(
      rendering,
      props as Volume3DDisplaySetAppearance | undefined
    );
  }

  private applyViewState(
    ctx: Volume3DVtkGeometryAdapterContext,
    camera: unknown
  ): void {
    applyVolume3DCamera(ctx, camera as Partial<Volume3DCamera> | undefined);
  }

  private canvasToWorld(
    ctx: Volume3DVtkGeometryAdapterContext,
    canvasPos: Point2
  ): Point3 {
    return canvasToWorldContextPool({
      canvas: ctx.vtk.canvas,
      renderer: ctx.vtk.renderer,
      canvasPos,
    });
  }

  private worldToCanvas(
    ctx: Volume3DVtkGeometryAdapterContext,
    worldPos: Point3
  ): Point2 {
    return worldToCanvasContextPool({
      canvas: ctx.vtk.canvas,
      renderer: ctx.vtk.renderer,
      worldPos,
    });
  }

  private getFrameOfReferenceUID(
    rendering: Volume3DGeometryRendering
  ): string | undefined {
    return rendering.frameOfReferenceUID;
  }

  /**
   * Asks for a render. A surface is drawn as it is in its geometry now: when
   * its points or its polys are other arrays than at the last render, or the
   * same arrays with another length, as after a face appended in place, the
   * actor gets new poly data first, and keeps its place in the scene.
   */
  private render(
    ctx: Volume3DVtkGeometryAdapterContext,
    rendering: Volume3DGeometryRendering,
    geometry: IGeometry
  ): void {
    const surface = getSurface(geometry);
    const { shownSurface } = rendering;

    if (
      surface &&
      shownSurface &&
      (shownSurface.points !== surface.points ||
        shownSurface.polys !== surface.polys ||
        shownSurface.pointsLength !== surface.points.length ||
        shownSurface.polysLength !== surface.polys.length)
    ) {
      (rendering.actors[0].actor as vtkActor)
        .getMapper()
        .setInputData(createSurfacePolyData(surface));
      rendering.shownSurface = getShownSurface(surface);
      ctx.vtk.renderer.resetCameraClippingRange();
    }

    ctx.display.requestRender();
  }

  private resize(ctx: Volume3DVtkGeometryAdapterContext): void {
    ctx.display.requestRender();
  }

  private removeData(
    ctx: Volume3DVtkGeometryAdapterContext,
    rendering: Volume3DGeometryRendering
  ): void {
    rendering.actors.forEach((actorEntry) => {
      ctx.vtk.renderer.removeActor(actorEntry.actor as vtkActor);
    });
  }
}

/** @internal */
export class VtkGeometry3DPath
  implements
    RenderPathDefinition<
      Volume3DViewportRenderContext,
      Volume3DVtkGeometryAdapterContext
    >
{
  readonly id = 'volume3d:vtk-geometry';
  readonly type = ViewportType.VOLUME_3D;

  /**
   * Whether this path draws the data: a geometry for `vtkGeometry3d` that is
   * a surface or a mesh. It does not match another geometry, as a contour,
   * so a mount of one finds no render path before it changes the viewport.
   */
  matches(data: LoadedData, options: DataAddOptions): boolean {
    return (
      data.type === 'geometry' &&
      options.renderMode === 'vtkGeometry3d' &&
      isDrawnGeometry(
        (data as unknown as LoadedData<Volume3DGeometryPayload>).geometry
      )
    );
  }

  createRenderPath() {
    return new VtkGeometry3DRenderPath();
  }

  selectContext(
    rootContext: Volume3DViewportRenderContext
  ): Volume3DVtkGeometryAdapterContext {
    return rootContext;
  }
}

/** Whether the 3D geometry path draws a geometry: a surface or a mesh. */
function isDrawnGeometry(geometry: IGeometry | undefined): boolean {
  return (
    geometry?.type === GeometryType.SURFACE ||
    geometry?.type === GeometryType.MESH
  );
}

/** The surface of a geometry, when the geometry is a surface. */
function getSurface(geometry: IGeometry): ISurface | undefined {
  return geometry.type === GeometryType.SURFACE
    ? (geometry.data as ISurface)
    : undefined;
}

/**
 * The record of the points and the polys of a surface that an actor draws,
 * with their number of values. The arrays can change in place, so their
 * lengths are kept apart from them.
 */
function getShownSurface(
  surface: ISurface
): Volume3DGeometryRendering['shownSurface'] {
  return {
    points: surface.points,
    polys: surface.polys,
    pointsLength: surface.points.length,
    polysLength: surface.polys.length,
  };
}

/** The poly data of the points and the polys of a surface. */
function createSurfacePolyData(surface: ISurface): vtkPolyData {
  const polyData = vtkPolyData.newInstance();

  polyData.getPoints().setData(Float32Array.from(surface.points), 3);
  polyData.setPolys(
    vtkCellArray.newInstance({
      values: Uint32Array.from(surface.polys),
    })
  );

  return polyData;
}

/**
 * The actor entries of a geometry: one actor for a surface, the actors of a
 * mesh. Each names the geometry as its `referencedId`, and carries the
 * representation UID when the geometry shows a segmentation representation.
 */
function createActorEntries(payload: Volume3DGeometryPayload): ActorEntry[] {
  const { geometry, reference } = payload;
  const surface = getSurface(geometry);
  const representation =
    reference?.kind === 'segmentation' && reference.representationUID
      ? { representationUID: reference.representationUID }
      : {};

  if (surface) {
    const mapper = vtkMapper.newInstance();
    mapper.setInputData(createSurfacePolyData(surface));

    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.setVisibility(surface.visible !== false);
    actor
      .getProperty()
      .setColor(
        surface.color[0] / 255,
        surface.color[1] / 255,
        surface.color[2] / 255
      );

    return [
      {
        actor,
        referencedId: geometry.id,
        uid: uuidv4(),
        ...representation,
      },
    ];
  }

  if (geometry.type === GeometryType.MESH) {
    const mesh = geometry.data as IMesh;

    return mesh.actors.map((sourceActor, index) => {
      return {
        actor: sourceActor,
        referencedId: geometry.id,
        uid: uuidv4(),
        ...representation,
      };
    });
  }

  throw new Error(
    `[VolumeViewport3D] Geometry type ${geometry.type} is not supported in 3D Next rendering`
  );
}

/**
 * The colour and the opacity that an override replaced on an actor. It is
 * kept by actor because the viewports that show a mesh share its actors.
 */
const replacedLooks = new WeakMap<
  vtkActor,
  { color?: RGBColor; opacity?: number }
>();

/**
 * Gives the actors of a geometry the overrides of an appearance. An override
 * that goes puts back what it replaced; a colour or an opacity that no
 * override of this viewport replaced is not touched, so one that the
 * application gave the actor itself stays.
 */
function applyAppearance(
  rendering: Volume3DGeometryRendering,
  props?: Volume3DDisplaySetAppearance
): void {
  const previous = rendering.appliedAppearance;

  rendering.actors.forEach((actorEntry) => {
    const actor = actorEntry.actor as vtkActor;
    const property = actor.getProperty();
    const replaced = replacedLooks.get(actor) ?? {};

    replacedLooks.set(actor, replaced);
    actor.setVisibility(props?.visible === false ? false : true);

    if (props?.opacity !== undefined) {
      replaced.opacity ??= property.getOpacity();
      property.setOpacity(props.opacity);
    } else if (previous?.opacity !== undefined) {
      property.setOpacity(replaced.opacity ?? property.getOpacity());
      replaced.opacity = undefined;
    }

    if (props?.color) {
      replaced.color ??= [...property.getColor()] as RGBColor;
      property.setColor(
        props.color[0] / 255,
        props.color[1] / 255,
        props.color[2] / 255
      );
    } else if (previous?.color) {
      property.setColor(...(replaced.color ?? property.getColor()));
      replaced.color = undefined;
    }
  });

  rendering.appliedAppearance = { ...props };
}

/**
 * Fits the camera of a 3D viewport that shows nothing yet to the geometry
 * that it gets, with the fit and the view angle of `resetViewState`, as the
 * legacy 3D viewport fitted an actor in `setActors` and `resetCamera`. The
 * view plane normal and the view up stay.
 */
function fitCameraToGeometry(ctx: Volume3DVtkGeometryAdapterContext): void {
  const { renderer } = ctx.vtk;
  const vtkCamera = renderer.getActiveCamera();
  const fit = getVolume3DFitCamera(
    ctx,
    { bounds: renderer.computeVisiblePropBounds() },
    vtkCamera.getViewPlaneNormal() as Point3,
    vtkCamera.getViewUp() as Point3
  );

  applyVolume3DCamera(ctx, {
    focalPoint: fit.focalPoint,
    position: fit.position,
    parallelScale: fit.parallelScale,
    viewAngle: VOLUME_3D_FIT_VIEW_ANGLE,
    viewUp: fit.viewUpToUse,
  });
  setVolume3DPhysicalCamera(ctx, fit.radius, fit.focalPoint);
}

function hasVisibleProps(ctx: Volume3DVtkGeometryAdapterContext): boolean {
  const renderer = ctx.vtk.renderer as unknown as {
    getActors?: () => { length: number };
    getVolumes?: () => { length: number };
  };

  return Boolean(
    renderer.getActors?.().length || renderer.getVolumes?.().length
  );
}
