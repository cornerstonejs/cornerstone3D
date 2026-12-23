import { newFloatSafeTexture } from '../src/RenderingEngine/vtkClasses/floatLinearFilter';
import { describe, it, expect } from '@jest/globals';
import vtkOpenGLTexture from '@kitware/vtk.js/Rendering/OpenGL/Texture';
import vtkImageMapper from '@kitware/vtk.js/Rendering/Core/ImageMapper';
import vtkImageResliceMapper from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper';
import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import { extend as extendReslice } from '../src/RenderingEngine/vtkClasses/vtkStreamingOpenGLImageResliceMapper';
import {
  drawsLabelOutlineAtImageEdges,
  extend,
} from '../src/RenderingEngine/vtkClasses/vtkStreamingOpenGLImageMapper';

const GL = {
  BYTE: 0x1400,
  UNSIGNED_BYTE: 0x1401,
  SHORT: 0x1402,
  UNSIGNED_SHORT: 0x1403,
  FLOAT: 0x1406,
  HALF_FLOAT: 0x140b,
};

/** A render window whose context holds only the type constants. */
function renderWindow() {
  return { getContext: () => GL };
}

/** The texel that WebGL2 reads from a norm16 texture for a stored value. */
function norm16Texel(value, signed) {
  return signed ? Math.max(value / 32767, -1) : value / 65535;
}

/** A texture of the given kind with its OpenGL data type set. */
function textureOf(createTexture, openGLDataType) {
  const texture = createTexture();

  texture.setOpenGLRenderWindow(renderWindow());
  texture.setOpenGLDataType(openGLDataType);

  return texture;
}

describe('norm16 texel back to the data value', () => {
  const int16Values = [-32767, -1024, -1, 0, 1, 1000, 3071, 32767];
  const uint16Values = [0, 1, 1000, 4095, 32768, 65535];

  it('gives every Int16 value back exactly with the native pair', () => {
    const texture = textureOf(newFloatSafeTexture, GL.SHORT);
    const { shift, scale } = texture.getShiftAndScale();

    int16Values.forEach((value) => {
      expect(norm16Texel(value, true) * scale + shift).toBeCloseTo(value, 6);
    });
  });

  it('gives -32768 back as -32767, the clamp of R16_SNORM', () => {
    const texture = textureOf(newFloatSafeTexture, GL.SHORT);
    const { shift, scale } = texture.getShiftAndScale();

    expect(norm16Texel(-32768, true) * scale + shift).toBe(-32767);
  });

  it('gives every Uint16 value back exactly with the native pair', () => {
    const texture = textureOf(newFloatSafeTexture, GL.UNSIGNED_SHORT);
    const { shift, scale } = texture.getShiftAndScale();

    uint16Values.forEach((value) => {
      expect(norm16Texel(value, false) * scale + shift).toBeCloseTo(value, 6);
    });
  });

  it('uses the native vtk.js 38 shift and scale for both 16-bit formats', () => {
    expect(
      textureOf(vtkOpenGLTexture.newInstance, GL.SHORT).getShiftAndScale()
    ).toEqual({ shift: 0, scale: 32767 });
    expect(
      textureOf(
        vtkOpenGLTexture.newInstance,
        GL.UNSIGNED_SHORT
      ).getShiftAndScale()
    ).toEqual({ shift: 0, scale: 65535 });
  });

  it('gives the same pair as vtk.js for a float or half float texture', () => {
    [GL.FLOAT, GL.HALF_FLOAT, GL.UNSIGNED_BYTE].forEach((type) => {
      expect(textureOf(newFloatSafeTexture, type).getShiftAndScale()).toEqual(
        textureOf(vtkOpenGLTexture.newInstance, type).getShiftAndScale()
      );
    });
  });
});

describe('vtkStreamingOpenGLImageMapper', () => {
  it('interpolates scalar values in high precision before the VOI lookup only for linear images', () => {
    const api = {};
    const model = {};
    extend(api, model);
    const actor = vtkImageSlice.newInstance();
    const mapper = vtkImageMapper.newInstance();
    model.renderable = mapper;
    actor.setMapper(mapper);
    const fragment = (components = 1) => {
      model.openGLTexture.set({ components }, true);
      const shaders = { Vertex: '', Fragment: '', Geometry: '' };
      api.getShaderTemplate(shaders, undefined, actor);
      api.replaceShaderValues(shaders, undefined, actor);
      if (shaders.Fragment.includes('cs3dLinearScalar')) {
        expect(shaders.Vertex).toContain('cs3dClip = gl_Position.xyw');
      }
      return shaders.Fragment;
    };

    actor.getProperty().setInterpolationTypeToLinear();
    const linear = fragment();
    expect(linear).toContain('float intensity = cs3dLinearScalar(');
    expect(linear).toContain('gl_FragCoord.xy - cs3dViewport.xy');
    expect(linear).toContain('texelFetch(image,');
    expect(linear).toContain('intensity * cscale0 + cshift0');
    expect(fragment(3)).not.toContain('cs3dLinearScalar');
    actor.getProperty().setUseLabelOutline(true);
    expect(fragment()).not.toContain('cs3dLinearScalar');
    actor.getProperty().setUseLabelOutline(false);
    actor.getProperty().setInterpolationTypeToNearest();
    const nearest = fragment();
    expect(nearest).not.toContain('cs3dLinearScalar');
    expect(nearest).toContain('cs3dSamplePosition + vec2(1.1920929e-7)');
    mapper.set({ isSegmentationOverlay: true }, true);
    expect(fragment()).toContain('cs3dLabel(texture1, cs3dSamplePosition)');
    expect(fragment()).toContain('return texelFetch(image, index, 0)');
    actor.getProperty().setUseLabelOutline(true);
    expect(fragment()).not.toContain('cs3dPixelCenter');
    expect(fragment()).toContain(
      'cs3dLabel(texture1, getSliceCoords(centerPosIS'
    );
    expect(fragment()).toContain(
      'cs3dLabel(texture1, getSliceCoords(neighborPosIS'
    );
    expect(fragment()).toContain('fragCoordToIndexSpace(gl_FragCoord)');
  });

  it('draws through a vtk.js texture', () => {
    const publicAPI = {};
    const model = {};

    extend(publicAPI, model);

    expect(publicAPI.isA('vtkOpenGLImageMapper')).toBe(true);
    expect(publicAPI.isA('vtkStreamingOpenGLImageMapper')).toBe(true);
    expect(model.openGLTexture.isA('vtkOpenGLTexture')).toBe(true);
  });
});

describe('label outline at the edges of the image', () => {
  /** Builds the fragment shader of a label outline image for a mapper. */
  function buildLabelOutlineFragmentShader(mapper) {
    const publicAPI = {};
    const model = {};

    extend(publicAPI, model);
    model.renderable = mapper;
    model.openGLTexture.set({ components: 1 }, true);

    const actor = vtkImageSlice.newInstance();

    actor.setMapper(mapper);
    actor.getProperty().setUseLabelOutline(true);

    const shaders = { Vertex: '', Fragment: '', Geometry: '' };

    publicAPI.getShaderTemplate(shaders, undefined, actor);
    publicAPI.replaceShaderValues(shaders, undefined, actor);

    return shaders.Fragment;
  }

  it('discards label zero before the translucent pass writes its outputs on a slice', () => {
    const fragment = buildLabelOutlineFragmentShader(
      vtkImageMapper.newInstance()
    );
    expect(fragment).toMatch(/if \(segmentIndex == 0\)\s*\{\s*discard;/);
  });

  function buildResliceFragment({
    overlay = true,
    outline = true,
    slab = 0,
  } = {}) {
    const publicAPI = {};
    const model = {};
    extendReslice(publicAPI, model);
    const actor = vtkImageSlice.newInstance();
    const mapper = vtkImageResliceMapper.newInstance();
    actor.setMapper(mapper);
    mapper.set({ isSegmentationOverlay: overlay }, true);
    mapper.setSlabThickness(slab);
    actor.getProperty().setUseLabelOutline(outline);
    Object.assign(model, {
      renderable: mapper,
      currentValidInputs: [{ inputIndex: 0 }],
      labelOutlineProperties: outline ? [actor.getProperty()] : [],
      numberOfComponents: 1,
      scalarTextures: [vtkOpenGLTexture.newInstance()],
    });
    const shaders = { Vertex: '', Fragment: '', Geometry: '' };
    publicAPI.getShaderTemplate(shaders, undefined, actor);
    publicAPI.replaceShaderValues(shaders, undefined, actor);
    return shaders.Fragment;
  }

  it('corrects rasterizer rounding on linear scalar reslices only', () => {
    for (const slab of [0, 5]) {
      const image = buildResliceFragment({
        overlay: false,
        outline: false,
        slab,
      });
      expect(image).toMatch(
        /fragWorldPos = nearestInputMask == 0\s*\? cs3dSamplePosition\s*: vertexWCVSOutput.xyz;/
      );
    }
    for (const outline of [true, false]) {
      expect(buildResliceFragment({ outline })).not.toContain(
        'cs3dPixelCenter'
      );
    }
  });

  it('also discards label zero when sampling a 3D texture', () => {
    expect(buildResliceFragment()).toMatch(
      /if \(segmentIndex == 0\)\s*\{\s*discard;/
    );
  });

  it('resolves in-plane ties for both kinds of label fill, in a slab too, and leaves scalar images alone', () => {
    for (const outline of [false, true]) {
      const fragment = buildResliceFragment({ outline });
      expect(fragment).toContain('labelOffset = sign(fwidth(');
      expect(fragment.indexOf('labelOffset = sign(fwidth(')).toBeLessThan(
        fragment.indexOf('vec3 fragTexCoord =')
      );
      expect(fragment).toContain('fragTexCoord += labelOffset;');
      expect(fragment).toContain(
        'vec4 tvalue = texture(volumeTexture[0], fragTexCoord);'
      );
    }
    const slab = buildResliceFragment({ slab: 5 });
    const image = buildResliceFragment({ overlay: false, outline: false });

    expect(slab).toContain('fragTexCoord += labelOffset;');
    expect(image).not.toContain('labelOffset = sign(fwidth(');
    for (const fragment of [slab, image]) {
      expect(fragment).toContain(
        'vec4 tvalue = rawSampleTexture(fragWorldPos);'
      );
    }
  });

  it.each([0, 5])(
    'dims the outline of a label with its display set, at slab %d',
    (slab) => {
      const fragment = buildResliceFragment({ slab });

      expect(fragment).toContain(
        slab
          ? 'vec4(edgeColor, edgeOpacity * opacity)'
          : 'vec4(tColor, outlineOpacity * opacity)'
      );
    }
  );

  it('looks for the labels above 31 in a slab, which vtk.js leaves out', () => {
    const fragment = buildResliceFragment({ slab: 5 });

    // Both hooks into the shader of vtk.js, so an upgrade cannot drop them.
    expect(fragment).toContain('int cs3dSlabLabel(');
    expect(fragment).toContain('if (frontLabel <= 31) {');
    expect(fragment.indexOf('int cs3dSlabLabel(')).toBeLessThan(
      fragment.indexOf('int frontLabel = 0;')
    );
    expect(buildResliceFragment({})).not.toContain('cs3dSlabLabel');
  });

  it('reads a neighbour outside the image from the edge pixel by default', () => {
    const fragment = buildLabelOutlineFragmentShader(
      vtkImageMapper.newInstance()
    );

    expect(fragment).toContain(
      'float value = texture2D(texture1, getSliceCoords(neighborPosIS, sliceAxis)).r;'
    );
    expect(fragment).not.toContain('neighborSliceCoords');
  });

  it('makes a pixel whose neighbour is outside the image a border pixel when asked', () => {
    const mapper = vtkImageMapper.newInstance();

    mapper.set({ labelOutlineAtImageEdges: true }, true);

    const fragment = buildLabelOutlineFragmentShader(mapper);

    expect(drawsLabelOutlineAtImageEdges(mapper)).toBe(true);
    expect(fragment).toContain(
      'if (any(greaterThan(neighborSliceCoords, vec2(1.0))) || any(lessThan(neighborSliceCoords, vec2(0.0)))) {'
    );
    expect(fragment).toContain(
      'float value = texture2D(texture1, neighborSliceCoords).r;'
    );
  });
});
