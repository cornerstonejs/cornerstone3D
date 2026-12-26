import vtkPlane from '@kitware/vtk.js/Common/DataModel/Plane';
import vtkVolumeFS from '@kitware/vtk.js/Rendering/OpenGL/glsl/vtkVolumeFS.glsl';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  metaData,
  utilities,
  volumeLoader,
} from '../src/index';
import { resetInitialization } from '../src/init';
import ContextPoolRenderingEngine from '../src/RenderingEngine/ContextPoolRenderingEngine';
import {
  SAMPLE_LIMIT_UNIFORM,
  skipGradientOfClearSamples,
} from '../src/RenderingEngine/vtkClasses/volumeFragmentShader';
import {
  beginVolume3DInteraction,
  endVolume3DInteraction,
  setVolume3DTargetFpsEnabled,
} from '../src/RenderingEngine/helpers/volume3DTargetFps';
import { create2DStandIn, createWebGL2StandIn } from './utils/webglStandIn';

/**
 * The programs of the 3D volumes, and the uniforms that each draw sets. This is
 * the real engine on a stand-in for WebGL. The pictures are compared in
 * volumeShader.browser.test.ts.
 */

const mockCapabilities = {
  webgl: true,
  maxTextureSize: 4096,
  max3DTextureSize: 2048,
  renderer: 'WebGL 2.0 stand-in',
  softwareRasterizer: false,
  webglCanvasCopy: true,
  norm16: true,
  norm16Linear: true,
  float: true,
  floatLinear: true,
  halfFloat: true,
  halfFloatLinear: true,
};

jest.mock('../src/utilities/renderingCapabilities', () => ({
  ...jest.requireActual('../src/utilities/renderingCapabilities'),
  getRenderingCapabilities: () => mockCapabilities,
}));

const { BlendModes, ViewportType } = Enums;
const PANE = 200;
const DEFINE = '#define vtkMaximumNumberOfSamples';
const { get: metadataOfImages } = utilities.genericMetadataProvider;
const metadataOfSeries = (type) =>
  ({
    voiLutModule: { windowCenter: [128], windowWidth: [256] },
    generalSeriesModule: { modality: 'CT', seriesInstanceUID: 'series' },
  })[type];

let engine;
let animationFrames = [];
/** The linked programs of the volumes, and the draws of volumes in order. */
let programs;
let draws;

/** Notes the calls to one context that matter here, in their order. */
function watchWebGL() {
  let program;
  let uniforms = {};
  const isOfVolume = ({ shaders }) =>
    shaders.some(({ source }) => source.includes('applyBlend('));
  const setUniform = ([{ name }, ...value]) => {
    uniforms[name] = value.length > 1 ? value : value[0];
  };

  return new Proxy(
    {
      linkProgram: { push: ([p]) => isOfVolume(p) && programs.push(p) },
      useProgram: {
        push: ([p]) => {
          program = p;
          uniforms = {};
        },
      },
      drawArrays: {
        push: () => {
          if (program && isOfVolume(program)) {
            draws.push({ program, uniforms });
            uniforms = {};
          }
        },
      },
    },
    {
      get: (target, name) =>
        target[name] ??
        (/^uniform/.test(name) ? { push: setUniform } : { push: () => {} }),
      set: () => true,
    }
  );
}

beforeEach(() => {
  programs = [];
  draws = [];
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(function (type) {
      return type === '2d'
        ? (this.standIn2D ??= create2DStandIn(this))
        : (this.standInGL ??= createWebGL2StandIn(this, watchWebGL()));
    });
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    ...{ x: 0, y: 0, left: 0, top: 0 },
    ...{ width: PANE, height: PANE },
  });
  ['clientWidth', 'clientHeight'].forEach((side) =>
    jest.spyOn(HTMLCanvasElement.prototype, side, 'get').mockReturnValue(PANE)
  );
  jest
    .spyOn(window, 'requestAnimationFrame')
    .mockImplementation((callback) => animationFrames.push(callback));
  resetInitialization();
  init();
  metaData.addProvider(metadataOfImages);
  metaData.addProvider(metadataOfSeries);
  engine = new ContextPoolRenderingEngine('engine');
});

afterEach(() => {
  engine.destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  metaData.removeProvider(metadataOfImages);
  metaData.removeProvider(metadataOfSeries);
  animationFrames = [];
  mockCapabilities.softwareRasterizer = false;
  document.body.innerHTML = '';
  jest.restoreAllMocks();
  resetInitialization();
});

const runFrame = () =>
  animationFrames.splice(0).forEach((callback) => callback());

/** Opens a 3D pane with a volume of its own, of this many voxels of 1 mm. */
async function openVolume(
  name,
  {
    dimensions = [20, 30, 40],
    components = 1,
    voxel = Uint8Array.of(0),
    inEngine = engine,
  } = {}
) {
  const [columns, rows, slices] = dimensions;
  const imageIds = Array.from({ length: slices }, (_, k) => `${name}:${k}`);

  imageIds.forEach((imageId, k) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new voxel.constructor(columns * rows * components).fill(
        voxel[0]
      ),
      dimensions: [columns, rows],
      spacing: [1, 1],
      origin: [0, 0, k],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
    })
  );

  const { volumeId } = volumeLoader.createAndCacheVolumeFromImagesSync(
    `volume:${name}`,
    imageIds
  );
  const element = document.createElement('div');

  document.body.appendChild(element);
  displaySetRegistry.add(name, { volumeId });
  inEngine.enableElement({
    viewportId: name,
    type: ViewportType.VOLUME_3D,
    element,
  });
  runFrame();

  const viewport = inEngine.getViewport(name);

  await viewport.setDisplaySets({ displaySetId: name });
  viewport.setDisplaySetAppearance(name, { preset: 'CT-Bone' });
  runFrame();

  return viewport;
}

const actorOf = (viewport) => viewport.getActors()[0].actor;
const mapperOf = (viewport) => actorOf(viewport).getMapper();

/** What a frame of these viewports draws: a volume for each of them. */
function draw(...viewports) {
  draws = [];
  viewports.forEach((viewport) => viewport.render());
  runFrame();
  expect(draws).toHaveLength(viewports.length);

  return draws;
}

const fragmentOf = ({ program }) =>
  program.shaders.find(({ source }) => source.includes('applyBlend(')).source;

/** The limit that a draw has: a uniform, or a number in the text of vtk.js. */
function limitOf(drawn) {
  const [, written] =
    fragmentOf(drawn).match(new RegExp(`${DEFINE} (\\d+)`)) ?? [];

  return written ? Number(written) : drawn.uniforms[SAMPLE_LIMIT_UNIFORM];
}

/** The number of samples of 1 mm, or of another size, along the diagonal. */
const samplesAlong = (dimensions, distance) =>
  Math.ceil(Math.hypot(...dimensions) / distance);

/** Code of an application in the shader, which changes no picture. */
const CUSTOM_CODE = {
  shaderType: 'Fragment',
  originalValue: '//VTK::CustomColorMix',
  replaceFirst: true,
  replacementValue: '// of an application',
  replaceAll: false,
};

function addCustomCode(viewport, ...replacements) {
  mapperOf(viewport).setViewSpecificProperties({
    OpenGL: { ShaderReplacements: replacements },
  });
}

/**
 * Opens two panes with the same volume, one of them with the shader of vtk.js,
 * and gives a way to change both.
 */
async function openTwins(options) {
  const twins = [
    await openVolume('ours', options),
    await openVolume('of vtk.js', options),
  ];

  addCustomCode(twins[1], CUSTOM_CODE);

  return { twins, change: (look) => twins.forEach(look) };
}

/** The shader that vtk.js has written: the text of ours without its uniform and
 * the line that names it. */
const textOfVtk = (drawn) =>
  fragmentOf(drawn)
    .replace(CUSTOM_CODE.replacementValue, CUSTOM_CODE.originalValue)
    .replace(/^\/\/ Cornerstone .*\n/m, '')
    .replace(
      `uniform int ${SAMPLE_LIMIT_UNIFORM};\n${DEFINE} ${SAMPLE_LIMIT_UNIFORM}`,
      `${DEFINE} ${limitOf(drawn)}`
    );

describe('the program of a 3D volume', () => {
  it('serves each sample distance and each size, and every draw has its own limit', async () => {
    const small = await openVolume('small');
    const large = await openVolume('large', { dimensions: [90, 80, 70] });

    draw(small, large);
    programs.length = 0;

    for (const multiplier of [1, 1.27, 1.6, 4, 0.5, 0.31, 1]) {
      small.setDisplaySetAppearance('small', {
        sampleDistanceMultiplier: multiplier,
      });

      const [ofSmall, ofLarge] = draw(small, large);

      expect(ofSmall.program).toBe(ofLarge.program);
      expect(limitOf(ofSmall)).toBe(
        samplesAlong([20, 30, 40], mapperOf(small).getSampleDistance())
      );
      expect(limitOf(ofLarge)).toBe(
        samplesAlong([90, 80, 70], mapperOf(large).getSampleDistance())
      );
    }
    expect(programs).toEqual([]);
  });

  it('is written once for frames that only turn the view', async () => {
    const viewport = await openVolume('ct');

    draw(viewport);

    const triangles = engine
      .getOffscreenMultiRenderWindow('ct')
      .getOpenGLRenderWindow()
      .getViewNodeFor(mapperOf(viewport))
      .getReferenceByName('tris');
    const written = () => triangles.getShaderSourceTime().getMTime();
    const before = written();

    for (const x of [0.36, -0.36]) {
      viewport.setViewReference({
        ...viewport.getViewReference(),
        viewPlaneNormal: [x, -0.48, 0.8],
        viewUp: [0.48, -0.64, -0.6],
      });
      draw(viewport);
    }
    expect(before).toBeGreaterThan(0);
    expect(written()).toBe(before);
    mapperOf(viewport).setSampleDistance(0.7);
    draw(viewport);
    expect(written()).toBeGreaterThan(before);
  });

  it('has the limit of its volume in each of two contexts', async () => {
    const other = new ContextPoolRenderingEngine('other');

    try {
      const small = await openVolume('small');
      const large = await openVolume('large', {
        dimensions: [90, 80, 70],
        inEngine: other,
      });

      for (const distance of [1, 0.4, 1]) {
        mapperOf(small).setSampleDistance(distance);

        const [ofSmall] = draw(small);
        const [ofLarge] = draw(large);

        expect(ofSmall.program).not.toBe(ofLarge.program);
        expect(limitOf(ofSmall)).toBe(samplesAlong([20, 30, 40], distance));
        expect(limitOf(ofLarge)).toBe(
          samplesAlong([90, 80, 70], mapperOf(large).getSampleDistance())
        );
      }
    } finally {
      other.destroy();
    }
  });

  it('is that of vtk.js, but for the light of a clear sample and the limit', async () => {
    const { twins, change } = await openTwins();

    for (const [light, gradient] of [
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ]) {
      change((viewport) => {
        actorOf(viewport).getProperty().setShade(light);
        actorOf(viewport).getProperty().setUseGradientOpacity(0, gradient);
      });

      const [ours, plain] = draw(...twins);

      expect(fragmentOf(ours)).toContain(
        `#define vtkNumberOfLights ${light ? 1 : 0}`
      );
      expect(textOfVtk(ours)).toBe(
        light ? skipGradientOfClearSamples(textOfVtk(plain)) : textOfVtk(plain)
      );
      expect(textOfVtk(ours) === textOfVtk(plain)).toBe(!light);
      expect(limitOf(ours)).toBe(limitOf(plain));
    }
  });

  // 0 times a number that is not finite is no number, so a sample of opacity 0
  // could have another end then. The shader of vtk.js decides about it.
  it('has the light of vtk.js for voxels that can be no number', async () => {
    const { twins, change } = await openTwins({ voxel: Float32Array.of(0.5) });
    const [ours, plain] = draw(...twins);

    expect(textOfVtk(ours)).toBe(textOfVtk(plain));

    // The gradient has no part in the opacity here.
    change((viewport) =>
      actorOf(viewport).getProperty().setUseGradientOpacity(0, false)
    );
    expect(fragmentOf(draw(...twins)[0])).toContain('opacityOfSample');
  });

  it.each([
    ['limits without a distance', [50, 0, 50, 1]],
    ['two equal limits at 0', [0, 1, 0, 1]],
    ['limits that nearly touch', [0, 0, 1e-12, 1]],
    ['an opacity that is no number', [0, NaN, 100, 1]],
    ['an opacity without an end', [0, 0, 100, Infinity]],
    ['a value without an end', [-Infinity, 0, 100, 1]],
    ['a value far away from the voxels', [1e12, 0, 1e12 + 1, 1]],
    ['limits that are too large for the GPU', [0, 0.5, 1e306, 1e306]],
  ])(
    'has the light of vtk.js while the opacity by gradient has %s',
    async (_name, limits) => {
      const { twins, change } = await openTwins();
      const setLimits = ([value, opacity, upperValue, upperOpacity]) =>
        change((viewport) => {
          const property = actorOf(viewport).getProperty();

          property.setGradientOpacityMinimumValue(0, value);
          property.setGradientOpacityMinimumOpacity(0, opacity);
          property.setGradientOpacityMaximumValue(0, upperValue);
          property.setGradientOpacityMaximumOpacity(0, upperOpacity);
        });
      const [first] = draw(...twins);

      expect(fragmentOf(first)).toContain('opacityOfSample');
      setLimits(limits);

      const [ours, plain] = draw(...twins);

      expect(textOfVtk(ours)).toBe(textOfVtk(plain));
      expect(limitOf(ours)).toBe(limitOf(plain));
      setLimits([10, 0.2, 100, 1]);
      expect(draw(...twins)[0].program).toBe(first.program);
    }
  );

  it('has the light of vtk.js for voxels of nearly no size', async () => {
    const { twins, change } = await openTwins();

    expect(fragmentOf(draw(...twins)[0])).toContain('opacityOfSample');
    change((viewport) =>
      mapperOf(viewport).getInputData().setSpacing(1, 1e-12, 1)
    );

    const [ours, plain] = draw(...twins);

    expect(textOfVtk(ours)).toBe(textOfVtk(plain));
  });

  it('has the light of vtk.js without a GPU', async () => {
    mockCapabilities.softwareRasterizer = true;

    const { twins } = await openTwins();
    const [ours, plain] = draw(...twins);

    expect(fragmentOf(ours)).toContain('#define vtkNumberOfLights 1');
    expect(fragmentOf(ours)).toContain(SAMPLE_LIMIT_UNIFORM);
    expect(textOfVtk(ours)).toBe(textOfVtk(plain));
  });

  it.each([
    ['of three values', 3, () => {}],
    [
      'of three values that are independent',
      3,
      (property) => property.setIndependentComponents(true),
    ],
    [
      'with the outline of its label',
      1,
      (property) => property.setUseLabelOutline(true),
    ],
  ])(
    'is that of vtk.js, but for the limit, for a voxel %s',
    async (_name, components, look) => {
      const { twins, change } = await openTwins({ components });

      change((viewport) => {
        const property = actorOf(viewport).getProperty();

        property.setShade(true);
        look(property);
      });

      const [ours, plain] = draw(...twins);

      expect(fragmentOf(ours)).toContain('#define vtkNumberOfLights 1');
      expect(fragmentOf(ours)).toContain(
        `#define vtkNumberOfComponents ${components}`
      );
      expect(fragmentOf(ours)).toContain(SAMPLE_LIMIT_UNIFORM);
      expect(textOfVtk(ours)).toBe(textOfVtk(plain));
    }
  );
});

describe('the limit of a ray', () => {
  /** Turns both views, scales both volumes and so on. */
  const STATES = {
    'as opened': () => {},
    'an actor that is scaled': (viewport) =>
      actorOf(viewport).setScale(1, 6, 1),
    'a tilted view': (viewport) =>
      viewport.setViewReference({
        ...viewport.getViewReference(),
        viewPlaneNormal: [0.36, -0.48, 0.8],
        viewUp: [0.48, -0.64, -0.6],
      }),
    'a crop': (viewport) =>
      mapperOf(viewport).addClippingPlane(
        vtkPlane.newInstance({ origin: [9, 9, 9], normal: [0.6, 0, 0.8] })
      ),
  };
  const distanceOf = (viewport) => mapperOf(viewport).getSampleDistance();

  it.each(Object.values(BlendModes).filter(Number.isInteger))(
    'is the number that vtk.js writes, in blend mode %i, also in a drag and after it',
    async (blendMode) => {
      const { twins, change } = await openTwins();
      const compare = () => {
        const [ours, plain] = draw(...twins);

        expect(fragmentOf(plain)).toMatch(new RegExp(`${DEFINE} \\d+\n`));
        expect(fragmentOf(ours)).toContain(SAMPLE_LIMIT_UNIFORM);
        expect(limitOf(ours)).toBe(limitOf(plain));

        return limitOf(ours);
      };

      change((viewport) => {
        mapperOf(viewport).setBlendMode(blendMode);
        setVolume3DTargetFpsEnabled(viewport.id, false);
      });
      for (const [index, state] of Object.values(STATES).entries()) {
        change(state);
        change((viewport) =>
          mapperOf(viewport).setSampleDistance([0.5, 0.4, 2.3, 1][index])
        );

        const before = compare();

        for (const sampleDistanceFactor of [2, 0.5]) {
          change((viewport) =>
            beginVolume3DInteraction(viewport, { sampleDistanceFactor })
          );
          compare();
          change(endVolume3DInteraction);
          expect(compare()).toBe(before);
        }
      }
    }
  );

  // A drag sets the number of the volume before it (volume3DTargetFps), so that
  // the text of the shader stays, and vtk.js would write this one.
  it.each([
    ['a drag that takes fewer samples', 3, 1, 108, 108],
    ['a drag that takes more samples', 0.5, 1, 108, 216],
    ['a drag of an actor that is scaled', 2, 6, 371, 108],
  ])(
    'is the one of %s, and the ordinary one after it',
    async (_name, sampleDistanceFactor, scale, ordinary, inDrag) => {
      const viewport = await openVolume('ct');
      const limit = () => limitOf(draw(viewport)[0]);

      expect(distanceOf(viewport)).toBe(0.5);
      actorOf(viewport).setScale(1, scale, 1);
      expect(limit()).toBe(ordinary);
      programs.length = 0;
      setVolume3DTargetFpsEnabled(viewport.id, false);
      beginVolume3DInteraction(viewport, { sampleDistanceFactor });
      expect(distanceOf(viewport)).toBe(0.5 * sampleDistanceFactor);
      expect(limit()).toBe(inDrag);
      endVolume3DInteraction(viewport);
      expect(limit()).toBe(ordinary);
      expect(programs).toEqual([]);
    }
  );

  it.each([
    ['no properties', {}],
    ['no code', { OpenGL: {} }],
    ['empty code', { OpenGL: { FragmentShaderCode: '' } }],
    ['no replacements', { OpenGL: { ShaderReplacements: null } }],
    ['an object without replacements', { OpenGL: { ShaderReplacements: {} } }],
  ])('is a uniform for a mapper with %s', async (_name, properties) => {
    const viewport = await openVolume('ct');

    mapperOf(viewport).setViewSpecificProperties(properties);
    mapperOf(viewport).setSampleDistance(0.7);

    const [drawn] = draw(viewport);

    expect(fragmentOf(drawn)).toContain(SAMPLE_LIMIT_UNIFORM);
    expect(limitOf(drawn)).toBe(samplesAlong([20, 30, 40], 0.7));
  });

  // `040` is 32 in a shader, and `09` is no number at all.
  it.each(['77', '040', '09'])(
    'is the text of the application that writes %s in its place',
    async (own) => {
      const viewport = await openVolume('ct');

      addCustomCode(viewport, {
        ...CUSTOM_CODE,
        originalValue: '//VTK::MaximumNumberOfSamples',
        replacementValue: own,
      });

      const [drawn] = draw(viewport);

      expect(fragmentOf(drawn)).toContain(`${DEFINE} ${own}\n`);
      expect(fragmentOf(drawn)).not.toContain(SAMPLE_LIMIT_UNIFORM);
    }
  );
});

describe('a shader with code of an application', () => {
  /** The lines that vtk.js does not write numbers or flags into. */
  const linesOf = (shader) =>
    shader
      .replaceAll('gl_FragData[0]', 'fragOutput0')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.includes('//VTK::'));

  it('is that of vtk.js, with a number in it as the limit', async () => {
    const viewport = await openVolume('ct');

    addCustomCode(viewport, CUSTOM_CODE);

    const fragment = fragmentOf(draw(viewport)[0]);
    const lines = new Set(linesOf(fragment));

    expect(fragment).toContain(CUSTOM_CODE.replacementValue);
    expect(linesOf(vtkVolumeFS).filter((line) => !lines.has(line))).toEqual([]);
    expect(fragment).not.toContain('opacityOfSample');

    // Each limit has a program, as the code can depend on the number.
    programs.length = 0;
    mapperOf(viewport).setSampleDistance(0.7);
    expect(limitOf(draw(viewport)[0])).toBe(samplesAlong([20, 30, 40], 0.7));
    expect(programs).toHaveLength(1);
  });

  const MARK = '//VTK::MaximumNumberOfSamples';
  const replace = (originalValue, replacementValue, replaceFirst = true) => ({
    ...CUSTOM_CODE,
    originalValue,
    replacementValue,
    replaceFirst,
  });

  // An application sets its uniforms itself, so nobody else may write to them.
  it.each([
    [
      'a uniform in place of the constant',
      'uniform int vtkMaximumNumberOfSamples;',
      (own) => ({ ShaderReplacements: [replace(`${DEFINE} ${MARK}`, own)] }),
    ],
    [
      'a uniform after vtk.js has finished',
      'uniform int vtkMaximumNumberOfSamples;',
      (own) => ({
        ShaderReplacements: [
          replace(`${DEFINE} 77`, own, false),
          replace(MARK, '77'),
        ],
      }),
    ],
    [
      'a line after the number',
      `${DEFINE} 77\n// of an application`,
      () => ({
        ShaderReplacements: [replace(MARK, '77\n// of an application')],
      }),
    ],
    [
      'replacements that are no array',
      CUSTOM_CODE.replacementValue,
      () => ({ ShaderReplacements: { length: 1, 0: CUSTOM_CODE } }),
    ],
    [
      'all of the text',
      'uniform int vtkMaximumNumberOfSamples;',
      (own) => ({
        FragmentShaderCode: vtkVolumeFS.replace(`${DEFINE} ${MARK}`, own),
      }),
    ],
    [
      'all of the text, with the name of our uniform',
      `uniform int ${SAMPLE_LIMIT_UNIFORM};\n${DEFINE} ${SAMPLE_LIMIT_UNIFORM}`,
      (own) => ({
        FragmentShaderCode: vtkVolumeFS.replace(`${DEFINE} ${MARK}`, own),
      }),
    ],
    [
      'all of the text, with the constant',
      `${DEFINE} ${samplesAlong([20, 30, 40], 0.7)}\n`,
      () => ({ FragmentShaderCode: vtkVolumeFS }),
    ],
  ])('gets no number from us with %s', async (_name, own, createCode) => {
    const viewport = await openVolume('ct');

    draw(viewport);
    mapperOf(viewport).setViewSpecificProperties({ OpenGL: createCode(own) });
    // vtk.js looks at it when it writes the shader for another reason.
    mapperOf(viewport).setSampleDistance(0.7);

    const [drawn] = draw(viewport);

    expect(fragmentOf(drawn)).toContain(own);
    expect(fragmentOf(drawn)).not.toContain('opacityOfSample');
    expect(Object.keys(drawn.uniforms).join()).not.toMatch(
      /MaximumNumberOfSamples/i
    );
  });

  // vtk.js keeps a program for each text, with the last value of each uniform.
  it('has no program of ours, also with the same uniform in the same place', async () => {
    const viewport = await openVolume('ct');
    const [ours] = draw(viewport);
    const [before, after] = fragmentOf(ours).split(
      `uniform int ${SAMPLE_LIMIT_UNIFORM};`
    );

    expect(after).toBeDefined();
    // Our line is the only difference from what an application can write.
    expect(before.trimEnd().split('\n').at(-1)).toMatch(/^\/\/ Cornerstone/);
  });

  it('comes and goes with the code', async () => {
    const viewport = await openVolume('ct');
    const [first] = draw(viewport);

    addCustomCode(viewport, CUSTOM_CODE);
    expect(fragmentOf(draw(viewport)[0])).not.toContain(SAMPLE_LIMIT_UNIFORM);
    addCustomCode(viewport);
    // The program from before, with the number of now.
    mapperOf(viewport).setSampleDistance(0.7);

    const [last] = draw(viewport);

    expect(last.program).toBe(first.program);
    expect(limitOf(last)).toBe(samplesAlong([20, 30, 40], 0.7));
  });

  // vtk.js does not see a change in the list itself. It takes the code when it
  // writes the shader for another reason, and our condition is no such reason.
  it('waits for vtk.js when the application changes its list in place', async () => {
    const viewport = await openVolume('ct');
    const property = actorOf(viewport).getProperty();
    const list = [];
    const drawWith = ({ distance, upperValue }) => {
      mapperOf(viewport).setSampleDistance(distance);
      property.setGradientOpacityMaximumValue(0, upperValue);

      const [drawn] = draw(viewport);

      expect(limitOf(drawn)).toBe(samplesAlong([20, 30, 40], distance));

      return {
        custom: fragmentOf(drawn).includes(CUSTOM_CODE.replacementValue),
        skipsLight: fragmentOf(drawn).includes('opacityOfSample'),
      };
    };
    // The gradient opacity divides by the distance of its limits.
    const noDistance = property.getGradientOpacityMinimumValue(0);

    mapperOf(viewport).setViewSpecificProperties({
      OpenGL: { ShaderReplacements: list },
    });
    expect(drawWith({ distance: 1, upperValue: 100 })).toEqual({
      custom: false,
      skipsLight: true,
    });

    list.push(CUSTOM_CODE);
    expect(drawWith({ distance: 1, upperValue: noDistance })).toEqual({
      custom: false,
      skipsLight: false,
    });
    expect(drawWith({ distance: 0.7, upperValue: noDistance })).toEqual({
      custom: true,
      skipsLight: false,
    });

    list.length = 0;
    expect(drawWith({ distance: 0.7, upperValue: 100 })).toEqual({
      custom: true,
      skipsLight: false,
    });
    expect(drawWith({ distance: 1, upperValue: 100 })).toEqual({
      custom: false,
      skipsLight: true,
    });
  });
});

/**
 * Volumes share programs, so a uniform that one draw leaves out has the value
 * of another volume. What vtk.js leaves out must be in the text of the shader,
 * as a flag. When this fails after an update of vtk.js, look which uniform is
 * set after a build only, and let `adaptVolumeShader` set it at each draw.
 */
describe('vtk.js', () => {
  it.each([
    ['a preset with light', {}, 1],
    ['a preset without light', { preset: 'CT-Soft-Tissue' }, 1],
    ['colours', {}, 3],
  ])(
    'sets all uniforms of a volume at each draw, with %s',
    async (_name, appearance, components) => {
      const viewport = await openVolume('ct', { components });

      viewport.setDisplaySetAppearance('ct', appearance);
      mapperOf(viewport).setSampleDistance(0.9);

      const [built] = draw(viewport);
      const [again] = draw(viewport);

      expect(Object.keys(built.uniforms)).toContain('sampleDistance');
      expect(Object.keys(again.uniforms).sort()).toEqual(
        Object.keys(built.uniforms).sort()
      );
    }
  );
});
