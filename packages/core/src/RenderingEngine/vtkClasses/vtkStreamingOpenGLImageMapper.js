import { smoothLabelmapShader } from './smoothLabelmapShader';
import labelmapFragmentShader from './labelmapFragmentShader';
import { installPlanarCropShader } from './planarCropShader';
import { installSlabFootprintShader } from './slabFootprintShader';
import {
  addPixelCenterShader,
  setPixelCenterViewport,
} from './pixelCenterShader';
import macro from '@kitware/vtk.js/macros';
import { mat4 } from 'gl-matrix';
import vtkOpenGLImageMapper from '@kitware/vtk.js/Rendering/OpenGL/ImageMapper';
import { Filter } from '@kitware/vtk.js/Rendering/OpenGL/Texture/Constants';
import InterpolationType from '../../enums/InterpolationType';
import {
  isUnfilterableFloatTexture,
  newFloatSafeTexture,
} from './floatLinearFilter';

/**
 * Gives a 32-bit float texture nearest filtering when this device cannot
 * filter such textures linearly: the capability profile says `floatLinear`
 * is false, as in Safari on iOS, which has no `OES_texture_float_linear`
 * (see `isUnfilterableFloatTexture`). WebGL reads a float texture with a
 * linear filter as black there, so a layer whose opacity table is such a
 * texture is fully clear. With nearest filtering the values are right and
 * the picture is not smoothed. A half float texture (R16F), which vtk.js
 * fills from float data whose values fit, is left alone: WebGL2 can filter
 * it. It sets the filters of the texture, so it suits a texture that vtk.js
 * makes again whenever its content changes, such as the opacity table.
 *
 * @param context - The WebGL context of the texture
 * @param texture - A vtk.js OpenGL texture, or nothing
 * @returns Whether the filters of the texture were changed
 */
export function useNearestForUnfilterableFloat(context, texture) {
  if (!context || !texture?.getHandle?.()) {
    return false;
  }

  if (!isUnfilterableFloatTexture(texture)) {
    return false;
  }

  if (
    texture.getMinificationFilter() === Filter.NEAREST &&
    texture.getMagnificationFilter() === Filter.NEAREST
  ) {
    return false;
  }

  texture.setMinificationFilter(Filter.NEAREST);
  texture.setMagnificationFilter(Filter.NEAREST);

  return true;
}

const pendingTextureRows = new WeakMap();

/**
 * Asks the OpenGL image mapper of an image mapper to upload only some rows of
 * its 2D texture at the next render: rows of the image whose values changed
 * in place in the same scalar array, whose size and type did not change. The
 * rows of several requests before a render add up. The image data and its
 * scalars must not be marked modified for such a change, or vtk.js uploads
 * the whole texture anyway.
 *
 * @param mapper - The vtkImageMapper (not its OpenGL node)
 * @param rows - The rows of the image that changed
 */
export function requestImageTextureRows(mapper, rows) {
  if (!mapper || !rows?.length) {
    return;
  }

  const pending = pendingTextureRows.get(mapper) ?? new Set();

  rows.forEach((row) => pending.add(row));
  pendingTextureRows.set(mapper, pending);
  mapper.modified();
}

// A hardware LINEAR sampler can round the interpolated value to the
// precision of the texture. A single integer step spans 13 grey levels in
// a 20 HU window. Interpolate the original scalar values before applying
// the window or colormap. Clamp both taps at the edge of a one-pixel axis.
const LINEAR_SCALAR = `
highp float cs3dLinearScalar(highp sampler2D image, highp vec2 uv) {
  ivec2 last = textureSize(image, 0) - 1;
  highp vec2 p = clamp(uv * vec2(last + 1) - 0.5, vec2(0.0), vec2(last));
  ivec2 lo = ivec2(p);
  ivec2 hi = min(lo + 1, last);
  highp vec2 weight = fract(p);
  highp float a = texelFetch(image, lo, 0).r;
  highp float b = texelFetch(image, ivec2(hi.x, lo.y), 0).r;
  highp float c = texelFetch(image, ivec2(lo.x, hi.y), 0).r;
  highp float d = texelFetch(image, hi, 0).r;
  return mix(mix(a, b, weight.x), mix(c, d, weight.x), weight.y);
}
`;

/**
 * The rows of the 2D texture of an image mapper that wait for their upload
 * (see {@link requestImageTextureRows}), in order.
 *
 * @param mapper - The vtkImageMapper (not its OpenGL node)
 */
export function getPendingImageTextureRows(mapper) {
  return [...(pendingTextureRows.get(mapper) ?? [])].sort((a, b) => a - b);
}

/**
 * The values of some rows of an image in the form of the texture that holds
 * the image, as `vtkOpenGLTexture.updateArrayDataTypeForGL` gives them for the
 * whole image: as they are for a texture of their own type (a norm16 texture
 * of 16-bit integers, a float texture of float values), converted for a float
 * texture of integer values, or undefined for a texture that needs another
 * conversion (half float, 8-bit from wider values), which is uploaded whole.
 */
function getTextureRowValues(context, openGLDataType, values) {
  const isFloatArray = values instanceof Float32Array;

  if (openGLDataType === context.FLOAT) {
    return isFloatArray ? values : new Float32Array(values);
  }

  if (
    (openGLDataType === context.SHORT && values instanceof Int16Array) ||
    (openGLDataType === context.UNSIGNED_SHORT &&
      values instanceof Uint16Array) ||
    (openGLDataType === context.UNSIGNED_BYTE && values instanceof Uint8Array)
  ) {
    return values;
  }
}

/**
 * Uploads some rows of the image of a 2D texture with `texSubImage2D`, one
 * call for each run of adjacent rows, when the texture holds an image of this
 * width and these components and their values need no conversion that
 * vtk.js makes for the whole image only (see `getTextureRowValues`).
 *
 * @param context - The WebGL2 context
 * @param texture - The vtk.js OpenGL texture of the image
 * @param values - The scalar values of the whole image
 * @param width - The width of the image
 * @param numberOfComponents - The values of one pixel
 * @param rows - The rows to upload, in order
 * @returns The number of rows uploaded, or -1 when the rows cannot be
 *   uploaded on their own and the texture needs a whole upload
 */
export function uploadImageTextureRows(
  context,
  texture,
  values,
  width,
  numberOfComponents,
  rows
) {
  if (
    !context?.texSubImage2D ||
    !texture?.getHandle?.() ||
    texture.getWidth() !== width ||
    texture.getComponents() !== numberOfComponents ||
    texture.getHeight() * width * numberOfComponents !== values.length
  ) {
    return -1;
  }

  const openGLDataType = texture.getReferenceByName('openGLDataType');
  const format = texture.getReferenceByName('format');
  const rowLength = width * numberOfComponents;
  const runs = [];

  rows.forEach((row) => {
    const run = runs[runs.length - 1];

    if (run && run.last === row - 1) {
      run.last = row;
    } else {
      runs.push({ first: row, last: row });
    }
  });

  const runValues = runs.map(({ first, last }) =>
    getTextureRowValues(
      context,
      openGLDataType,
      values.subarray(first * rowLength, (last + 1) * rowLength)
    )
  );

  if (runValues.some((runValue) => !runValue)) {
    return -1;
  }

  texture.activate();
  context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, false);
  context.pixelStorei(context.UNPACK_ALIGNMENT, 1);
  runs.forEach(({ first, last }, index) => {
    context.texSubImage2D(
      context.TEXTURE_2D,
      0,
      0,
      first,
      width,
      last - first + 1,
      format,
      openGLDataType,
      runValues[index]
    );
  });
  texture.deactivate();

  return rows.length;
}

const TEXTURE_FORMAT_NAMES = {
  0x8f98: 'R16_SNORM',
  0x822a: 'R16',
  0x822e: 'R32F',
  0x822d: 'R16F',
  0x8229: 'R8',
};

const imageTextureFacts = new WeakMap();

/**
 * Names the internal format of a single channel texture: 'R16_SNORM', 'R16',
 * 'R32F', 'R16F', 'R8', or 'unknown'.
 *
 * @param internalFormat - The WebGL internal format
 */
export function getTextureFormatName(internalFormat) {
  return TEXTURE_FORMAT_NAMES[internalFormat] ?? 'unknown';
}

/**
 * What the GPU holds for the image of an image mapper after its last draw:
 * the internal format of the 2D texture (see {@link getTextureFormatName}),
 * the filter that WebGL samples it with ('linear' or 'nearest'), and
 * `nearestForFloat`, true when that filter is nearest only because this
 * device cannot filter float textures. Undefined before the first draw.
 *
 * @param mapper - The vtkImageMapper (not its OpenGL node)
 */
export function getImageMapperTextureFacts(mapper) {
  return mapper ? imageTextureFacts.get(mapper) : undefined;
}

/** Reads the facts of {@link getImageMapperTextureFacts} from a texture. */
function readTextureFacts(context, texture) {
  if (!context || !texture?.getHandle?.()) {
    return undefined;
  }

  const filter = texture.getOpenGLFilterMode(texture.getMagnificationFilter());

  return {
    textureFormat: getTextureFormatName(
      texture.getReferenceByName('internalFormat')
    ),
    filter: filter === context.NEAREST ? 'nearest' : 'linear',
    nearestForFloat: isUnfilterableFloatTexture(texture),
  };
}

/**
 * The image that {@link vtkStreamingOpenGLImageMapper} shows vtk.js when it
 * asks whether the shader must be built again: one modified at time 0.
 */
const UNCHANGED_IMAGE = Object.freeze({ getMTime: () => 0 });

// A normalized NEAREST read can round a label boundary down even when
// the shader computed the correct coordinate (e.g. row 8 of 25 at DPR
// 2.625). Choose the integer texel here for both the fill and outline.
// On a short axis the interpolated coordinate can miss an exact boundary
// by several millionths of a voxel. Bound that tolerance in texels.
const NEAREST_LABEL = `
highp vec4 cs3dLabel(highp sampler2D image, highp vec2 uv) {
  ivec2 size = textureSize(image, 0);
  highp vec2 tolerance = max(vec2(1e-5), vec2(size) * 1.1920929e-7);
  ivec2 index = clamp(ivec2(uv * vec2(size) + tolerance), ivec2(0), size - 1);
  return texelFetch(image, index, 0);
}
`;

// vtk.js gives the outline of a label its own opacity only, so an image that
// is dimmed or has an opacity of 0 kept it at full strength.
const LABEL_OUTLINE_OPACITY =
  'float outlineOpacity = texture2D(labelOutlineOpacityTexture1, vec2(textureCoordinate, 0.5)).r;';
const LABEL_OUTLINE_OPACITY_OF_IMAGE = LABEL_OUTLINE_OPACITY.replace(
  '.r;',
  '.r * opacity;'
);

const LABEL_OUTLINE_NEIGHBOR_READ =
  'float value = texture2D(texture1, getSliceCoords(neighborPosIS, sliceAxis)).r;';

/**
 * The same read for an image whose edges are faces of a volume: a neighbour
 * outside the image makes the pixel a border pixel, as the label outline of
 * the vtk.js image reslice mapper does with a neighbour outside its 3D
 * texture.
 */
const LABEL_OUTLINE_NEIGHBOR_READ_AT_IMAGE_EDGES = [
  'vec2 neighborSliceCoords = getSliceCoords(neighborPosIS, sliceAxis);',
  'if (any(greaterThan(neighborSliceCoords, vec2(1.0))) || any(lessThan(neighborSliceCoords, vec2(0.0)))) {',
  '  pixelOnBorder = true;',
  '  break;',
  '}',
  'float value = texture2D(texture1, neighborSliceCoords).r;',
].join('\n');

/**
 * Whether an image mapper draws the label outline at the edges of its image
 * (the field `labelOutlineAtImageEdges` of the vtkImageMapper, set with
 * `mapper.set({ labelOutlineAtImageEdges: true }, true)`). Without it, vtk.js
 * reads a neighbour outside the image from the nearest edge pixel, so a label
 * that reaches the edge has no outline there.
 *
 * @param mapper - The vtkImageMapper (not its OpenGL node)
 */
export function drawsLabelOutlineAtImageEdges(mapper) {
  return mapper?.getReferenceByName?.('labelOutlineAtImageEdges') === true;
}

/**
 * vtk.js gives the image texture and the opacity table a linear filter
 * whenever the image is interpolated, also when they are 32-bit float
 * textures on a device that cannot filter those. This class samples such a
 * texture with nearest filtering: its image texture always does that (see
 * `newFloatSafeTexture`), and the opacity table, which vtk.js
 * makes again for each new opacity function, gets nearest filters after each
 * build (see {@link useNearestForUnfilterableFloat}). It also keeps
 * what it holds for the debug panel and the draw self-test (see
 * {@link getImageMapperTextureFacts}).
 *
 * A mapper whose image is a labelmap slice of a volume can draw the label
 * outline at the edges of its image, as the image reslice mapper draws it at
 * the faces of the volume (see {@link drawsLabelOutlineAtImageEdges}).
 *
 * @param {*} publicAPI The public API to extend
 * @param {*} model The private model to extend.
 */
function vtkStreamingOpenGLImageMapper(publicAPI, model) {
  model.classHierarchy.push('vtkStreamingOpenGLImageMapper');

  const superBuildBufferObjects = publicAPI.buildBufferObjects;

  publicAPI.buildBufferObjects = (ren, actor) => {
    uploadPendingRows();
    superBuildBufferObjects(ren, actor);
    useNearestForUnfilterableFloat(model.context, model.pwfTexture);

    const facts = readTextureFacts(model.context, model.openGLTexture);

    if (model.renderable && facts) {
      imageTextureFacts.set(model.renderable, facts);
    }
  };

  /**
   * Uploads the rows that wait (`requestImageTextureRows`) into the texture
   * that holds the image now, or, when they cannot go on their own, marks the
   * scalars modified so that vtk.js uploads the whole image in this build.
   */
  function uploadPendingRows() {
    const rows = getPendingImageTextureRows(model.renderable);

    if (!rows.length) {
      return;
    }

    pendingTextureRows.delete(model.renderable);

    const scalars = model.currentInput?.getPointData?.()?.getScalars?.();

    if (!scalars) {
      return;
    }

    const uploaded = uploadImageTextureRows(
      model.context,
      model.openGLTexture,
      scalars.getData(),
      model.currentInput.getDimensions()[0],
      scalars.getNumberOfComponents(),
      rows
    );

    if (uploaded < 0) {
      scalars.modified();
    }
  }

  const superGetNeedToRebuildShaders = publicAPI.getNeedToRebuildShaders;

  /**
   * vtk.js builds the shader of the image again whenever the image data was
   * modified after the last build: the text of both shaders, its MD5 hash for
   * the shader cache and the vertex attributes, for every new slice. The text
   * does not read the image data (it reads the components of the texture,
   * the property, the mapper and the render pass, which vtk.js still
   * checks), so this asks vtk.js with an image that never changed: a new
   * slice keeps the program it has.
   */
  publicAPI.getNeedToRebuildShaders = (cellBO, ren, actor) => {
    const image = model.currentInput;

    model.currentInput = UNCHANGED_IMAGE;

    try {
      return superGetNeedToRebuildShaders(cellBO, ren, actor);
    } finally {
      model.currentInput = image;
    }
  };

  const superSetCameraShaderParameters = publicAPI.setCameraShaderParameters;
  const worldToLabel = new Float64Array(16);
  publicAPI.setCameraShaderParameters = (cellBO, ren, actor) => {
    superSetCameraShaderParameters(cellBO, ren, actor);
    const program = cellBO.getProgram();
    setPixelCenterViewport(program, model._openGLRenderer);
    if (actor.getProperty().getUseLabelOutline()) {
      // vtk.js places the quad with the actor matrix, but reads outlined
      // labels from gl_FragCoord in world coordinates. Undo that matrix
      // before looking up both the center label and its neighbors.
      const { mcwc } = model.openGLImageSlice.getKeyMatrices();
      if (mat4.invert(worldToLabel, mcwc)) {
        mat4.multiply(
          worldToLabel,
          model.currentInput.getWorldToIndex(),
          worldToLabel
        );
        program.setUniformMatrix('vWCtoIDX', worldToLabel);
      }
    }
  };

  const superReplaceShaderValues = publicAPI.replaceShaderValues;

  publicAPI.replaceShaderValues = (shaders, ren, actor) => {
    superReplaceShaderValues(shaders, ren, actor);
    shaders.Fragment = labelmapFragmentShader(shaders.Fragment);

    const interpolation = actor.getProperty().getInterpolationType();
    const label = model.renderable?.getReferenceByName?.(
      'isSegmentationOverlay'
    );
    const smooth =
      model.renderable?.getReferenceByName?.('smoothLabelmapEdges') === true;
    const discreteLabel =
      label && !smooth && interpolation === InterpolationType.NEAREST;
    const singleChannel =
      model.openGLTexture.getComponents() === 1 &&
      !actor.getProperty().getUseLabelOutline();

    // At a texel boundary WebKit can interpolate the UV on opposite sides
    // in the two triangles of a quad. Break nearest-neighbor ties toward
    // the higher index with one Float32 epsilon in normalized coordinates.
    // The outline pass computes the UV from the screen pixel instead of
    // the interpolated UV. Use the same rule there for the center and
    // every neighbor. At DPR 2.625 a whole row can land on the boundary.
    if (interpolation === InterpolationType.NEAREST) {
      // At a small display size, rounding a projected image corner can
      // select a different texel even away from an exact tie. Correct the
      // sample position before the tie break. Outlined labels already
      // compute the center and neighbors from gl_FragCoord.
      if (singleChannel) {
        addPixelCenterShader(shaders, 'vec2');
      }
      const uv = singleChannel ? 'cs3dSamplePosition' : 'tcoordVCVSOutput';
      shaders.Fragment = shaders.Fragment.replace(
        /texture2D\(texture1, tcoordVCVSOutput(?:\.st)?\)/g,
        `texture2D(texture1, ${discreteLabel ? uv : uv + ' + vec2(1.1920929e-7)'})`
      );
      if (!discreteLabel) {
        shaders.Fragment = shaders.Fragment.replace(
          'return (index + vec3(0.5)) / vec3(imageDimensions);',
          'return (index + vec3(0.5)) / vec3(imageDimensions) + vec3(1.1920929e-7);'
        );
      }
    } else if (
      interpolation === InterpolationType.LINEAR &&
      singleChannel &&
      !label &&
      !isUnfilterableFloatTexture(model.openGLTexture)
    ) {
      addPixelCenterShader(shaders, 'vec2');
      shaders.Fragment = shaders.Fragment.replace(
        'void main(',
        LINEAR_SCALAR + 'void main('
      ).replace(
        'texture2D(texture1, tcoordVCVSOutput).r',
        'cs3dLinearScalar(texture1, cs3dSamplePosition)'
      );
    }

    shaders.Fragment = shaders.Fragment.replace(
      LABEL_OUTLINE_OPACITY,
      LABEL_OUTLINE_OPACITY_OF_IMAGE
    );
    if (drawsLabelOutlineAtImageEdges(model.renderable)) {
      shaders.Fragment = shaders.Fragment.replace(
        LABEL_OUTLINE_NEIGHBOR_READ,
        LABEL_OUTLINE_NEIGHBOR_READ_AT_IMAGE_EDGES
      );
    }
    if (smooth) {
      shaders.Fragment = smoothLabelmapShader(shaders.Fragment);
    } else if (discreteLabel) {
      shaders.Fragment = shaders.Fragment.replace(
        /texture2D\(texture1,/g,
        'cs3dLabel(texture1,'
      ).replace('void main(', NEAREST_LABEL + 'void main(');
    }
  };
}

const DEFAULT_VALUES = {};

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, DEFAULT_VALUES, initialValues);

  vtkOpenGLImageMapper.extend(publicAPI, model, initialValues);

  model.openGLTexture = newFloatSafeTexture({ resizable: true });

  vtkStreamingOpenGLImageMapper(publicAPI, model);
  installPlanarCropShader(publicAPI, model);
  installSlabFootprintShader(publicAPI, model);
}

export const newInstance = macro.newInstance(
  extend,
  'vtkStreamingOpenGLImageMapper'
);

export default { newInstance, extend };
