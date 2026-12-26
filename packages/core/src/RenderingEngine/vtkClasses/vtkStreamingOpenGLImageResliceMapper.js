import { installPlanarCropShader } from './planarCropShader';
import {
  addPixelCenterShader,
  beforeClipping,
  setPixelCenterViewport,
} from './pixelCenterShader';
import macro from '@kitware/vtk.js/macros';
import { resliceShader } from './physicalSlabShader';
import slabLabelOutlineShader from './slabLabelOutlineShader';
import labelmapFragmentShader from './labelmapFragmentShader';
import vtkCellArray from '@kitware/vtk.js/Common/Core/CellArray';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData';
import * as vtkMath from '@kitware/vtk.js/Common/Core/Math';
import {
  computeObliqueSliceGeometryData,
  computeOrthoSliceGeometryData,
  computeResliceGeometryState,
} from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper/ResliceGeometryHelper';
import {
  getExactSliceAxis,
  isRayAlongAxis,
} from '../../utilities/volumeSliceGeometry';
import { getSlabPolygonOf } from './vtkSharedImageResliceMapper';
import { VtkDataTypes } from '@kitware/vtk.js/Common/Core/DataArray/Constants';
import { Representation } from '@kitware/vtk.js/Rendering/Core/Property/Constants';
import InterpolationType from '../../enums/InterpolationType';
import vtkOpenGLImageResliceMapper from '@kitware/vtk.js/Rendering/OpenGL/ImageResliceMapper';
import {
  getImageDataHash,
  getTransferFunctionsHash,
} from '@kitware/vtk.js/Rendering/OpenGL/RenderWindow/resourceSharingHelper';
import vtkOpenGLTexture from '@kitware/vtk.js/Rendering/OpenGL/Texture';
import { getCanUseNorm16Texture } from '../../init';
import {
  getGpuMemoryTotal,
  removeGpuMemoryEntry,
  setGpuMemoryEntry,
} from '../../utilities/gpuMemoryLedger';
import {
  cancelTextureAllocation,
  noteTextureAllocation,
  noteTextureRendered,
  checkTextureOutOfMemory,
  isRefusedAfterOutOfMemory,
  refuseAfterOutOfMemory,
} from '../../utilities/gpuAllocationTracker';
import gridFitsGpuSettings from './gridFitsGpuSettings';
import allocatedTextureBytes from './allocatedTextureBytes';
import { gpuTextureBytesPerVoxel } from '../../utilities/gpuSettingsPresets';
import takeBoundScalarTexture from './takeBoundScalarTexture';
import trackSharedGraphicsResources from './trackSharedGraphicsResources';
import {
  newFloatSafeTexture,
  sampleUnfilterableFloatNearest,
} from './floatLinearFilter';
import actorsWaitingForStorage from '../helpers/actorsWaitingForStorage';

const { vtkErrorMacro } = macro;

/**
 * A plain vtk.js texture whose release and delete also remove its entry of
 * the GPU memory ledger. vtk.js freezes the public API of an instance, so the
 * override happens in the constructor, before the freeze. It registers no
 * class name, so the vtk.js factory of `vtkOpenGLTexture` stays as it is.
 */
export const newLedgerTexture = macro.newInstance(
  (publicAPI, model, initialValues) => {
    vtkOpenGLTexture.extend(publicAPI, model, initialValues);
    sampleUnfilterableFloatNearest(publicAPI);

    const superRelease = publicAPI.releaseGraphicsResources;
    const superDelete = publicAPI.delete;

    publicAPI.releaseGraphicsResources = (...args) => {
      removeGpuMemoryEntry(publicAPI);

      return superRelease(...args);
    };
    publicAPI.delete = () => {
      removeGpuMemoryEntry(publicAPI);
      superDelete();
    };
  }
);

/** The out-of-memory refusal of each scalars array, shared by its viewports. */
const outOfMemoryRefusals = new WeakMap();

/**
 * Uploads the full-resolution scalars of `imageData` into a new texture, for
 * the path that cannot stream. This path builds the texture from the scalars
 * of `imageData`, which are the full-resolution voxels, so the dimensions are
 * the ones of `imageData`.
 *
 * Firefox and Safari report a GPU out of memory through `getError()` and keep
 * the context, so the error is read after the upload. The texture then goes,
 * and its shape is refused for a time (see `refuseAfterOutOfMemory`), so the
 * renders that follow neither allocate it again nor report the failure again.
 * The refusal belongs to the scalars, not to the mapper: every viewport of the
 * scalars shares their texture, so one failure stops the uploads of all of them.
 *
 * @returns the texture, or `undefined` when nothing was uploaded
 */
export function uploadFullResolutionTexture(model, imageData, scalars) {
  const dims = imageData.getDimensions();
  const numberOfComponents = scalars.getNumberOfComponents();
  const volumeId = imageData.get('id')?.id;
  /**
   * This path hands vtk.js the norm16 extension whenever the context
   * has it, so 16-bit data uploads as 2 bytes then.
   */
  const norm16Ext = model.context.getExtension('EXT_texture_norm16');

  const shape = `${dims.join('x')}x${numberOfComponents}x${scalars.getDataType()}`;

  /** A shape that ran out of GPU memory waits; see `refuseAfterOutOfMemory`. */
  if (isRefusedAfterOutOfMemory(outOfMemoryRefusals.get(scalars), shape)) {
    return undefined;
  }

  /** No reduction here: an edge above the limit gets no texture rather than a gray one. */
  if (
    !gridFitsGpuSettings(dims, scalars.getDataType(), numberOfComponents, {
      volumeId,
      norm16: Boolean(norm16Ext),
    })
  ) {
    return undefined;
  }

  /** The format that vtk.js uploads, not the type of the scalars. */
  const textureBytes =
    dims[0] *
    dims[1] *
    dims[2] *
    gpuTextureBytesPerVoxel(scalars.getDataType(), numberOfComponents, {
      norm16: Boolean(norm16Ext),
    });

  const newScalarTexture = newLedgerTexture();
  const totalBytes = getGpuMemoryTotal() + textureBytes;

  noteTextureAllocation({
    textureBytes,
    totalBytes,
    owner: newScalarTexture,
  });
  newScalarTexture.setOpenGLRenderWindow(model._openGLRenderWindow);
  newScalarTexture.setOglNorm16Ext(norm16Ext);
  newScalarTexture.resetFormatAndType();
  const created = newScalarTexture.create3DFilterableFromDataArray({
    width: dims[0],
    height: dims[1],
    depth: dims[2],
    dataArray: scalars,
  });

  /** An upload that vtk.js refused holds no memory and draws nothing. */
  if (created === false) {
    cancelTextureAllocation(newScalarTexture);
    newScalarTexture.delete();
    return undefined;
  }

  if (
    checkTextureOutOfMemory(model.context, newScalarTexture, {
      textureBytes,
      totalBytes,
    })
  ) {
    /** `delete()` alone keeps the GL texture; the release deletes it. */
    newScalarTexture.releaseGraphicsResources(model._openGLRenderWindow);
    newScalarTexture.delete();
    outOfMemoryRefusals.set(
      scalars,
      refuseAfterOutOfMemory(shape, outOfMemoryRefusals.get(scalars))
    );
    return undefined;
  }

  outOfMemoryRefusals.delete(scalars);

  /** The bytes of the type that vtk.js uploaded. */
  setGpuMemoryEntry(newScalarTexture, {
    kind: 'texture',
    bytes: allocatedTextureBytes(newScalarTexture) || textureBytes,
    volumeId,
  });

  return newScalarTexture;
}

function findLabelOutlineProperties(actor, currentValidInputs) {
  const labelmapProperties = [];

  for (let i = 0; i < currentValidInputs.length; i++) {
    const property = actor.getProperty(currentValidInputs[i].inputIndex);

    if (property?.getUseLabelOutline()) {
      labelmapProperties.push({
        property,
        arrayIndex: i,
      });
    }
  }

  return labelmapProperties;
}

/**
 * The polygon that a slab draws on its plane, in the form of the geometry
 * helpers of vtk.js: around everything that the slab shows, not only the cut of
 * the plane. A slab beside the volume has none.
 *
 * @param polygon - The corners of what the slab shows (`getSlabPolygonOf`)
 */
function computeSlabGeometryData(polygon, slicePlane) {
  const normal = [...slicePlane.getNormal()];

  vtkMath.normalize(normal);

  return {
    points: Float32Array.from(polygon.flat()),
    polys: Uint16Array.from(
      polygon.length ? [polygon.length, ...polygon.keys()] : []
    ),
    normalsData: Float32Array.from(polygon.flatMap(() => normal)),
  };
}

/** Points closer to the plane than this stay: layers lie 0.0001 mm apart. */
const PLANE_TOLERANCE = 1e-5;

/**
 * Lays the corners of a slice of the grid into the plane of the view, along its
 * normal. The slice is turned against the plane when an orientation is rounded,
 * and would lie partly behind the layer below (see `layIntoPlane` of the
 * utilities, for the slices that have a 2D texture).
 */
function layPointsIntoPlane(points, slicePlane) {
  const origin = slicePlane.getOrigin();
  const normal = [...slicePlane.getNormal()];

  vtkMath.normalize(normal);

  for (let i = 0; i < points.length; i += 3) {
    const depth = [0, 1, 2].reduce(
      (sum, axis) => sum + (points[i + axis] - origin[axis]) * normal[axis],
      0
    );

    if (Math.abs(depth) > PLANE_TOLERANCE) {
      normal.forEach((value, axis) => {
        points[i + axis] -= depth * value;
      });
    }
  }
}

/**
 * Lets the panes and layers that need the same shader share one program, so
 * that a new slab thickness compiles nothing.
 *
 * vtk.js gives each mapper a program of its own, and a new one when it writes
 * the shader after a change of the geometry: `replaceShaderPositionVC` puts both
 * into a comment of the vertex shader (Rendering/OpenGL/ImageResliceMapper.js,
 * line 1166 in vtk.js 38.2.20):
 *
 *     //${publicAPI.getMTime()}${model.resliceGeomUpdateString}
 *
 * So each step of a slab thickness compiled a program for every pane and layer,
 * and the shader cache kept them all. vtk.js needs the comment because this
 * mapper, unlike its others, sets its textures, matrices and slab only after a
 * build, and a shared program holds those of the mapper that drew last. Without
 * the comment, each draw has to set them.
 *
 * Remove this when vtk.js has the fix: resliceMapperPrograms.jest.js fails then.
 */
function shareShaderPrograms(publicAPI, model) {
  const {
    getNeedToRebuildShaders,
    replaceShaderPositionVC,
    setMapperShaderParameters,
  } = publicAPI;

  publicAPI.replaceShaderPositionVC = (shaders, ...args) => {
    replaceShaderPositionVC(shaders, ...args);
    shaders.Vertex = shaders.Vertex.replace(
      `//${publicAPI.getMTime()}${model.resliceGeomUpdateString}`,
      ''
    );
  };

  publicAPI.setMapperShaderParameters = (cellBO, ...args) => {
    // vtk.js sets them for a shader that is newer than the last draw.
    cellBO.getShaderSourceTime().modified();
    setMapperShaderParameters(cellBO, ...args);
  };

  publicAPI.getNeedToRebuildShaders = (...args) => {
    const thickness = model.renderable.getSlabThickness();

    // The thickness is a uniform. The shader only tells a slab from a plane.
    if (thickness > 0 && model.lastSlabThickness > 0) {
      model.lastSlabThickness = thickness;
    }

    return getNeedToRebuildShaders(...args);
  };
}

function vtkStreamingOpenGLImageResliceMapper(publicAPI, model) {
  model.classHierarchy.push('vtkStreamingOpenGLImageResliceMapper');

  const useSharedResource = trackSharedGraphicsResources(publicAPI);

  shareShaderPrograms(publicAPI, model);

  const updateGeometry = publicAPI.updateResliceGeometry;
  publicAPI.updateResliceGeometry = () => {
    const image = model.currentValidInputs[0].imageData;
    const { resGeomString, slicePD, slicePlane, orthoSlicing } =
      computeResliceGeometryState(model.renderable, image);
    const thickness = model.renderable.getSlabThickness();
    const geometryString = thickness
      ? `${resGeomString}Slab${thickness}`
      : resGeomString;
    if (model.resliceGeom && model.resliceGeomUpdateString === geometryString)
      return;
    if (slicePD || !image || !slicePlane) return updateGeometry();

    // vtk.js tests whether the normal follows a grid step. With gantry
    // tilt that step can cross the acquired plane at an angle. A constant
    // index is valid only for a normal perpendicular to the other two axes.
    const grid = { direction: image.getDirection() };
    const normal = slicePlane.getNormal();
    const axis = getExactSliceAxis(grid, normal);
    // The rays of any other slab reach the volume beside the cut of the plane.
    const slabPolygon = isRayAlongAxis(grid, normal, axis)
      ? undefined
      : getSlabPolygonOf(model.renderable, image);
    if (!slabPolygon && axis === undefined && !orthoSlicing) {
      updateGeometry();
      model.resliceGeomUpdateString = geometryString;
      return;
    }

    let data;
    if (slabPolygon) {
      data = computeSlabGeometryData(slabPolygon, slicePlane);
    } else if (axis === undefined) {
      data = computeObliqueSliceGeometryData(
        image,
        slicePlane,
        model.outlineFilter,
        model.cutter,
        model.lineToSurfaceFilter
      );
    } else {
      data = computeOrthoSliceGeometryData(
        image,
        slicePlane,
        axis,
        model.transform
      );
      layPointsIntoPlane(data.points, slicePlane);
    }
    const { points, polys, normalsData } = data;
    const geometry = (model.resliceGeom ??= vtkPolyData.newInstance());
    geometry.getPoints().setData(points, 3);
    geometry.getPolys().setData(polys, 1);
    geometry.getPointData().setNormals(
      vtkDataArray.newInstance({
        numberOfComponents: 3,
        values: normalsData,
        name: 'Normals',
      })
    );
    model.resliceGeomUpdateString = geometryString;
    geometry.modified();
  };

  const replaceShaderValues = publicAPI.replaceShaderValues;
  publicAPI.replaceShaderValues = (shaders, ren, actor) => {
    replaceShaderValues(shaders, ren, actor);
    const isOverlay = model.renderable.getReferenceByName(
      'isSegmentationOverlay'
    );
    const thickness = model.renderable.getSlabThickness();
    shaders.Fragment = labelmapFragmentShader(
      resliceShader(shaders.Fragment, thickness, isOverlay)
    );
    if (
      !isOverlay &&
      model.numberOfComponents === 1 &&
      !model.labelOutlineProperties.length
    ) {
      // vtk.js reuses this program when interpolation changes. Consult the
      // same per-draw uniform as the sampler so switching back to nearest
      // keeps its exact texel-boundary rule.
      addPixelCenterShader(shaders, 'vec3');
      shaders.Fragment = shaders.Fragment.replace(
        'vec3 fragWorldPos = vertexWCVSOutput.xyz;',
        `vec3 fragWorldPos = nearestInputMask == 0
          ? cs3dSamplePosition
          : vertexWCVSOutput.xyz;`
      );
    }
    // vtk.js gives the outline of a label its own opacity only, so a labelmap
    // that is dimmed or has an opacity of 0 kept it at full strength.
    shaders.Fragment = slabLabelOutlineShader(shaders.Fragment)
      .replace(
        'vec4(tColor, outlineOpacity)',
        'vec4(tColor, outlineOpacity * opacity)'
      )
      .replace(
        'vec4(edgeColor, edgeOpacity)',
        'vec4(edgeColor, edgeOpacity * opacity)'
      );
    if (isOverlay && !model.multiTexturePerVolumeEnabled) {
      // Round an in-plane tie to the same voxel as the 2D labelmap.
      // At fractional pixel ratios, interpolating the world position can
      // put a whole edge one Float32 epsilon below a texel boundary.
      // Compute derivatives before the bounds check. A fixed slice
      // coordinate has zero width and must keep its original value.
      shaders.Fragment = beforeClipping(
        shaders.Fragment,
        `vec3 labelOffset = sign(fwidth((WCTCMatrix0 * vec4(vertexWCVSOutput.xyz, 1.0)).xyz)) * 1.1920929e-7;`
      ).replace(
        'vec4 tvalue = rawSampleTexture(fragWorldPos);',
        // A slab samples along a ray of its own and has this rule there. Its
        // outline starts from the texture coordinate. A ray on the last face
        // of the volume stays on it.
        `fragTexCoord += labelOffset;
        ${thickness ? 'if (startsInside) fragTexCoord = min(fragTexCoord, vec3(1.0));' : ''}
        vec4 tvalue = ${
          thickness
            ? 'rawSampleTexture(fragWorldPos)'
            : 'texture(volumeTexture[0], fragTexCoord)'
        };`
      );
    }
  };

  const setPropertyShaderParameters = publicAPI.setPropertyShaderParameters;
  publicAPI.setPropertyShaderParameters = (cellBO, ren, actor) => {
    setPropertyShaderParameters(cellBO, ren, actor);
    const program = cellBO.getProgram();
    setPixelCenterViewport(program, model._openGLRenderer);
    if (program.isUniformUsed('nearestInputMask')) {
      let nearest = 0;
      for (let i = 0; i < model.currentValidInputs.length; i++) {
        const property = actor.getProperty(
          model.currentValidInputs[i].inputIndex
        );
        if (property?.getInterpolationType() === InterpolationType.NEAREST)
          nearest |= 1 << i;
      }
      program.setUniformi('nearestInputMask', nearest);
    }
    if (program.isUniformUsed('interactiveMIP')) {
      program.setUniformi(
        'interactiveMIP',
        model.renderable.getReferenceByName('interactiveMIP') ? 1 : 0
      );
    }
    if (program.isUniformUsed('slabValueOffset')) {
      const shifts = [0, 0, 0, 0];
      for (let c = 0; c < model.numberOfComponents; ++c) {
        const multiple = model.multiTexturePerVolumeEnabled;
        const info = model.scalarTextures[multiple ? c : 0].getVolumeInfo();
        const i = multiple ? 0 : c;
        shifts[c] = info.scale[i] ? info.offset[i] / info.scale[i] : 0;
      }
      program.setUniform4fv('slabValueOffset', shifts);
    }
  };

  publicAPI.renderPiece = (ren, actor) => {
    // The texture that this node still has is not the one of the view.
    if (model.renderable.getReferenceByName('drawsNothing')) {
      return;
    }

    publicAPI.invokeEvent({ type: 'StartEvent' });
    model.renderable.update();
    const numberOfInputs = model.renderable.getNumberOfInputPorts();
    model.currentValidInputs = [];

    for (let inputIndex = 0; inputIndex < numberOfInputs; ++inputIndex) {
      const imageData = model.renderable.getInputData(inputIndex);

      if (imageData && !imageData.isDeleted()) {
        model.currentValidInputs.push({ imageData, inputIndex });
      }
    }

    const numberOfValidInputs = model.currentValidInputs.length;

    if (numberOfValidInputs <= 0) {
      vtkErrorMacro('No input!');
      return;
    }

    model.labelOutlineProperties = findLabelOutlineProperties(
      actor,
      model.currentValidInputs
    );

    const firstImageData = model.currentValidInputs[0].imageData;
    const firstScalars = firstImageData.getPointData().getScalars();
    const { numberOfComponents } = firstImageData.get('numberOfComponents') || {
      numberOfComponents: undefined,
    };

    model.multiTexturePerVolumeEnabled = numberOfValidInputs > 1;
    model.numberOfComponents = model.multiTexturePerVolumeEnabled
      ? numberOfValidInputs
      : typeof numberOfComponents === 'number'
        ? numberOfComponents
        : (firstScalars?.getNumberOfComponents?.() ?? 1);

    publicAPI.updateResliceGeometry();
    publicAPI.renderPieceStart(ren, actor);

    // A draw that samples storage that the browser still clears would block.
    if (model.scalarTextures?.some((texture) => texture?.isInitializing?.())) {
      actorsWaitingForStorage.set(actor, performance.now());
    } else if (model.scalarTextureRefused) {
      /**
       * The GPU settings refused a full-resolution texture, so its slot holds
       * a texture with no storage, which vtk.js cannot activate. Nothing
       * draws, and the next render tries the upload again.
       */
      actorsWaitingForStorage.delete(actor);
    } else {
      actorsWaitingForStorage.delete(actor);
      publicAPI.renderPieceDraw(ren, actor);
      /** Only a draw that ran settles a large allocation. */
      noteTextureRendered(model.context, model.scalarTextures);
    }

    publicAPI.renderPieceFinish(ren, actor);
    publicAPI.invokeEvent({ type: 'EndEvent' });
  };

  publicAPI.getNeedToRebuildBufferObjects = (ren, actor) => {
    const useLabelOutline = model.labelOutlineProperties.length > 0;

    /**
     * A refused upload tries again on each render, also when the slot still
     * holds an earlier texture, until the upload succeeds. A shape that ran
     * out of GPU memory does not allocate again until its refusal ends.
     */
    if (model.scalarTextureRefused) {
      return true;
    }

    if (
      model.VBOBuildTime.getMTime() < publicAPI.getMTime() ||
      model.VBOBuildTime.getMTime() < actor.getMTime() ||
      model.VBOBuildTime.getMTime() < model.renderable.getMTime() ||
      model.VBOBuildTime.getMTime() <
        actor.getProperty(model.currentValidInputs[0].inputIndex)?.getMTime() ||
      model.currentValidInputs.some(
        ({ imageData }) => model.VBOBuildTime.getMTime() < imageData.getMTime()
      ) ||
      model.VBOBuildTime.getMTime() < model.resliceGeom.getMTime() ||
      model.scalarTextures.length !== model.currentValidInputs.length ||
      !model.colorTexture?.getHandle() ||
      !model.pwfTexture?.getHandle() ||
      (useLabelOutline &&
        (!model.labelOutlineThicknessTexture?.getHandle() ||
          !model.labelOutlineOpacityTexture?.getHandle()))
    ) {
      return true;
    }

    if (model.scalarTextures && model.scalarTextures.length > 0) {
      for (let i = 0; i < model.scalarTextures.length; i++) {
        const texture = model.scalarTextures[i];

        if (
          texture &&
          (model.VBOBuildTime.getMTime() < texture.getMTime() ||
            !texture.getHandle())
        ) {
          return true;
        }
      }
    }

    return false;
  };

  publicAPI.buildBufferObjects = (ren, actor) => {
    const actorProperties = actor.getProperties();

    takeBoundScalarTexture(model);
    model.scalarTextureRefused = false;
    model.currentValidInputs.forEach(({ imageData }, component) => {
      if (!model.scalarTextures) {
        model.scalarTextures = [];
      }

      if (!model.scalarTextures[component]) {
        model.scalarTextures[component] = vtkOpenGLTexture.newInstance();
      }

      const currentTexture = model.scalarTextures[component];
      const actorProperty = actorProperties[component];
      const updatedExtents = actorProperty.getUpdatedExtents();
      const hasUpdatedExtents = !!updatedExtents.length;
      const canStream =
        currentTexture && typeof currentTexture.hasUpdatedFrames === 'function';

      if (canStream) {
        // A reduced texture states its own grid; `imageData` is always the
        // full-resolution grid.
        const dims =
          currentTexture.getGrid?.()?.dimensions ?? imageData.getDimensions();
        const { dataType } = imageData.get('dataType');
        const numComps = model.numberOfComponents;

        currentTexture.setOpenGLRenderWindow(model._openGLRenderWindow);
        currentTexture.enableUseHalfFloat?.(false);

        const previousTextureParameters =
          currentTexture.getTextureParameters?.();

        let shouldReset = true;

        /** A texture whose creation failed has no storage to update. */
        const hasStorage =
          typeof currentTexture.getHandle !== 'function' ||
          Boolean(currentTexture.getHandle());

        if (hasStorage && previousTextureParameters?.dataType === dataType) {
          if (
            previousTextureParameters?.width === dims[0] &&
            previousTextureParameters?.height === dims[1] &&
            previousTextureParameters?.depth === dims[2]
          ) {
            shouldReset = false;
          }
        }

        if (shouldReset) {
          const norm16Ext = model.context.getExtension('EXT_texture_norm16');

          currentTexture.setOglNorm16Ext(
            getCanUseNorm16Texture() ? norm16Ext : null
          );
          currentTexture.resetFormatAndType();
          currentTexture.setTextureParameters?.({
            width: dims[0],
            height: dims[1],
            depth: dims[2],
            numberOfComponents: numComps,
            dataType,
          });
          const created = currentTexture.create3DFromRaw({
            width: dims[0],
            height: dims[1],
            depth: dims[2],
            numComps,
            dataType,
            data: null,
          });

          /**
           * A refused texture has no storage, which vtk.js cannot activate,
           * so nothing draws and the next render tries again.
           */
          if (created === false) {
            model.scalarTextureRefused = true;
          } else {
            currentTexture.update3DFromRaw();
          }
        } else {
          currentTexture.deactivate?.();
          currentTexture.update3DFromRaw();
        }

        if (hasUpdatedExtents) {
          actorProperty.setUpdatedExtents([]);
        }

        return;
      }

      const scalars = imageData.getPointData().getScalars();

      if (!scalars) {
        vtkErrorMacro('No scalars available for non-streaming reslice mapper');
        return;
      }

      const tex =
        model._openGLRenderWindow.getGraphicsResourceForObject(scalars);
      const scalarsHash = getImageDataHash(imageData, scalars);
      const reBuildTex =
        !tex?.oglObject?.getHandle() || tex?.hash !== scalarsHash;

      if (reBuildTex && !hasUpdatedExtents) {
        const newScalarTexture = uploadFullResolutionTexture(
          model,
          imageData,
          scalars
        );

        if (!newScalarTexture) {
          model.scalarTextureRefused = true;
          return;
        }

        model._openGLRenderWindow.setGraphicsResourceForObject(
          scalars,
          newScalarTexture,
          scalarsHash
        );
        model.scalarTextures[component] = newScalarTexture;
      } else {
        model.scalarTextures[component] = tex.oglObject;
      }

      if (hasUpdatedExtents) {
        actorProperty.setUpdatedExtents([]);
        // The scalars of `imageData` again, so the dimensions are its own.
        const dims = imageData.getDimensions();
        model.scalarTextures[component].create3DFilterableFromDataArray({
          width: dims[0],
          height: dims[1],
          depth: dims[2],
          dataArray: scalars,
          updatedExtents,
        });
      }

      useSharedResource(
        model._openGLRenderWindow,
        `scalars${component}`,
        scalars
      );
    });

    const firstValidInput = model.currentValidInputs[0];
    const firstActorProperty = actorProperties[firstValidInput.inputIndex];
    const iComps = firstActorProperty.getIndependentComponents();
    const numIComps = iComps ? model.numberOfComponents : 1;
    const textureHeight = iComps ? 2 * numIComps : 1;

    const colorTransferFunctions = [];
    for (let component = 0; component < numIComps; ++component) {
      colorTransferFunctions.push(
        firstActorProperty.getRGBTransferFunction(component)
      );
    }

    const colorFuncHash = getTransferFunctionsHash(
      colorTransferFunctions,
      iComps,
      numIComps
    );
    const firstColorTransferFunc = firstActorProperty.getRGBTransferFunction();
    const cTex = firstColorTransferFunc
      ? model._openGLRenderWindow.getGraphicsResourceForObject(
          firstColorTransferFunc
        )
      : model._defaultColorTexture;
    const reBuildC =
      !cTex?.oglObject?.getHandle() || cTex?.hash !== colorFuncHash;

    if (reBuildC) {
      let cWidth = model.renderable.getColorTextureWidth();

      if (cWidth <= 0) {
        cWidth = model.context.getParameter(model.context.MAX_TEXTURE_SIZE);
      }

      const cSize = cWidth * textureHeight * 3;
      const cTable = new Uint8ClampedArray(cSize);
      const newColorTexture = vtkOpenGLTexture.newInstance();
      newColorTexture.setOpenGLRenderWindow(model._openGLRenderWindow);

      if (firstColorTransferFunc) {
        const tmpTable = new Float32Array(cWidth * 3);

        for (let c = 0; c < numIComps; c++) {
          const cfun = firstActorProperty.getRGBTransferFunction(c);
          const cRange = cfun.getRange();
          cfun.getTable(cRange[0], cRange[1], cWidth, tmpTable, 1);

          if (iComps) {
            for (let i = 0; i < cWidth * 3; i++) {
              cTable[c * cWidth * 6 + i] = 255.0 * tmpTable[i];
              cTable[c * cWidth * 6 + i + cWidth * 3] = 255.0 * tmpTable[i];
            }
          } else {
            for (let i = 0; i < cWidth * 3; i++) {
              cTable[c * cWidth * 3 + i] = 255.0 * tmpTable[i];
            }
          }
        }

        newColorTexture.resetFormatAndType();
        newColorTexture.create2DFromRaw({
          width: cWidth,
          height: textureHeight,
          numComps: 3,
          dataType: VtkDataTypes.UNSIGNED_CHAR,
          data: cTable,
        });
      } else {
        for (let column = 0; column < cWidth * 3; ++column) {
          const opacity = (255.0 * column) / ((cWidth - 1) * 3);

          for (let row = 0; row < textureHeight; ++row) {
            cTable[row * cWidth * 3 + column + 0] = opacity;
            cTable[row * cWidth * 3 + column + 1] = opacity;
            cTable[row * cWidth * 3 + column + 2] = opacity;
          }
        }

        newColorTexture.resetFormatAndType();
        newColorTexture.create2DFromRaw({
          width: cWidth,
          height: 1,
          numComps: 3,
          dataType: VtkDataTypes.UNSIGNED_CHAR,
          data: cTable,
        });
      }

      if (firstColorTransferFunc) {
        model._openGLRenderWindow.setGraphicsResourceForObject(
          firstColorTransferFunc,
          newColorTexture,
          colorFuncHash
        );
      } else {
        // No function to share it by: vtk.js frees this one with the node.
        model._defaultColorTexture?.oglObject.releaseGraphicsResources(
          model._openGLRenderWindow
        );
        model._defaultColorTexture = {
          oglObject: newColorTexture,
          hash: colorFuncHash,
        };
      }

      model.colorTexture = newColorTexture;
    } else {
      model.colorTexture = cTex.oglObject;
    }

    useSharedResource(
      model._openGLRenderWindow,
      'colour',
      firstColorTransferFunc
    );

    const opacityFunctions = [];
    for (let component = 0; component < numIComps; ++component) {
      opacityFunctions.push(firstActorProperty.getPiecewiseFunction(component));
    }

    const opacityFuncHash = getTransferFunctionsHash(
      opacityFunctions,
      iComps,
      numIComps
    );
    const firstPwFunc = firstActorProperty.getPiecewiseFunction();
    const pwfTex = firstPwFunc
      ? model._openGLRenderWindow.getGraphicsResourceForObject(firstPwFunc)
      : model._defaultPwfTexture;
    const reBuildPwf =
      !pwfTex?.oglObject?.getHandle() || pwfTex?.hash !== opacityFuncHash;

    if (reBuildPwf) {
      let pwfWidth = model.renderable.getOpacityTextureWidth();

      if (pwfWidth <= 0) {
        pwfWidth = model.context.getParameter(model.context.MAX_TEXTURE_SIZE);
      }

      const pwfSize = pwfWidth * textureHeight;
      const pwfTable = new Uint8ClampedArray(pwfSize);
      const newOpacityTexture = newFloatSafeTexture();
      newOpacityTexture.setOpenGLRenderWindow(model._openGLRenderWindow);

      if (firstPwFunc) {
        const pwfFloatTable = new Float32Array(pwfSize);
        const tmpTable = new Float32Array(pwfWidth);

        for (let c = 0; c < numIComps; ++c) {
          const pwfun = firstActorProperty.getPiecewiseFunction(c);

          if (pwfun === null) {
            pwfFloatTable.fill(1.0);
          } else {
            const pwfRange = pwfun.getRange();
            pwfun.getTable(pwfRange[0], pwfRange[1], pwfWidth, tmpTable, 1);

            if (iComps) {
              for (let i = 0; i < pwfWidth; i++) {
                pwfFloatTable[c * pwfWidth * 2 + i] = tmpTable[i];
                pwfFloatTable[c * pwfWidth * 2 + i + pwfWidth] = tmpTable[i];
              }
            } else {
              for (let i = 0; i < pwfWidth; i++) {
                pwfFloatTable[i] = tmpTable[i];
              }
            }
          }
        }

        newOpacityTexture.resetFormatAndType();
        newOpacityTexture.create2DFromRaw({
          width: pwfWidth,
          height: textureHeight,
          numComps: 1,
          dataType: VtkDataTypes.FLOAT,
          data: pwfFloatTable,
        });
      } else {
        pwfTable.fill(255.0);
        newOpacityTexture.resetFormatAndType();
        newOpacityTexture.create2DFromRaw({
          width: pwfWidth,
          height: textureHeight,
          numComps: 1,
          dataType: VtkDataTypes.UNSIGNED_CHAR,
          data: pwfTable,
        });
      }

      if (firstPwFunc) {
        model._openGLRenderWindow.setGraphicsResourceForObject(
          firstPwFunc,
          newOpacityTexture,
          opacityFuncHash
        );
      } else {
        model._defaultPwfTexture?.oglObject.releaseGraphicsResources(
          model._openGLRenderWindow
        );
        model._defaultPwfTexture = {
          oglObject: newOpacityTexture,
          hash: opacityFuncHash,
        };
      }

      model.pwfTexture = newOpacityTexture;
    } else {
      model.pwfTexture = pwfTex.oglObject;
    }

    useSharedResource(model._openGLRenderWindow, 'opacity', firstPwFunc);

    if (model.labelOutlineProperties.length > 0) {
      publicAPI.updateLabelOutlineThicknessTexture(
        model.labelOutlineProperties
      );
      publicAPI.updateLabelOutlineOpacityTexture(model.labelOutlineProperties);
    }

    const vboString = `${model.resliceGeom.getMTime()}A${model.renderable.getSlabThickness()}`;

    if (
      !model.tris.getCABO().getElementCount() ||
      model.VBOBuildString !== vboString
    ) {
      const points = vtkDataArray.newInstance({
        numberOfComponents: 3,
        values: model.resliceGeom.getPoints().getData(),
      });
      points.setName('points');
      const cells = vtkCellArray.newInstance({
        values: model.resliceGeom.getPolys().getData(),
      });

      const options = {
        points,
        cellOffset: 0,
        // The vtk.js 38 mapper draws triangles with drawArrays, not an index buffer.
        forceFlatten: true,
      };

      if (model.renderable.getSlabThickness() > 0.0) {
        const normals = model.resliceGeom.getPointData().getNormals();

        if (!normals) {
          vtkErrorMacro('Slab mode requested without normals');
        } else {
          options.normals = normals;
        }
      }

      model.tris
        .getCABO()
        .createVBO(cells, 'polys', Representation.SURFACE, options);
    }

    model.VBOBuildString = vboString;
    model.VBOBuildTime.modified();
  };
}

const DEFAULT_VALUES = {};

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  vtkOpenGLImageResliceMapper.extend(publicAPI, model, initialValues);

  if (initialValues.scalarTexture) {
    model.scalarTextures = [initialValues.scalarTexture];
  } else {
    model.scalarTextures = [];
  }

  model.scalarTextureStrings = [];
  model._scalarTexturesCore = [];

  vtkStreamingOpenGLImageResliceMapper(publicAPI, model);
  installPlanarCropShader(publicAPI, model);
}

export const newInstance = macro.newInstance(
  extend,
  'vtkStreamingOpenGLImageResliceMapper'
);

export default { newInstance, extend };
