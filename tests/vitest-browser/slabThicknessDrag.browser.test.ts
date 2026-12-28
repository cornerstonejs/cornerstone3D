// A drag of a slab thickness compiles no shader. The panes and the layers that
// need the same shader share one program, and the thickness is a uniform of it,
// so each draw has to set the uniforms of its own layer: otherwise a pane shows
// the slab, or the volume, of the one that drew before it.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type vtkImageResliceMapper from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  getRenderingEngines,
  init as coreInit,
  RenderingEngine,
  volumeLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  context,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
} from '@cornerstonejs/tools';
import { createRandom } from '../../packages/core/test/utils/randomSlabs';
import { greyAt, renderAndWait } from './harness';
import { wait } from './harness/wait';

const { BlendModes, Events, OrientationAxis, ViewportType } = Enums;
const { AXIAL, CORONAL, SAGITTAL } = OrientationAxis;
const MAX = BlendModes.MAXIMUM_INTENSITY_BLEND;
const PANE = 80;
/** Voxels of 1 mm along each side of the CT. */
const SIDE = 33;
/** The middle of the CT. No scan lies on the origin of the world. */
const MIDDLE: Types.Point3 = [30, -50, 120];
/** The value of a CT voxel grows by this for each mm from the middle. */
const GREY_PER_MM = 8;

/** The programs that each WebGL context linked. */
let programs: Map<unknown, number>;
let shaders: number;
let elements: HTMLDivElement[] = [];

const linked = () => [...programs.values()].reduce((sum, n) => sum + n, 0);

/** vtk.js keeps the functions of a context, so this runs before its first use. */
function watchShaders() {
  const { prototype } = WebGL2RenderingContext;
  const { compileShader, linkProgram } = prototype;

  programs = new Map();
  shaders = 0;
  vi.spyOn(prototype, 'linkProgram').mockImplementation(function (program) {
    programs.set(this, (programs.get(this) ?? 0) + 1);
    linkProgram.call(this, program);
  });
  vi.spyOn(prototype, 'compileShader').mockImplementation(function (shader) {
    shaders++;
    compileShader.call(this, shader);
  });
}

beforeEach(() => {
  coreInit();
  init();
  watchShaders();
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  getRenderingEngines().forEach((engine) => engine.destroy());
  destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  elements.forEach((element) => element.remove());
  elements = [];
  vi.restoreAllMocks();
});

/** Registers a cube of voxels, and the display set of it under the same name. */
function addVolume(
  name: string,
  {
    side = SIDE,
    spacing = 1,
    offset = [0, 0, 0],
    modality = 'CT',
    value,
  }: {
    side?: number;
    spacing?: number;
    /** From the middle of the CT, in mm. */
    offset?: Types.Point3;
    modality?: string;
    /** The value of a voxel by its place from the middle of the cube, in mm. */
    value: (x: number, y: number, z: number) => number;
  }
) {
  const volumeId = `local:${name}`;
  const places = Array.from(
    { length: side },
    (_, index) => (index - (side - 1) / 2) * spacing
  );

  volumeLoader.createLocalVolume(volumeId, {
    scalarData: Uint8Array.from(
      places.flatMap((z) =>
        places.flatMap((y) => places.map((x) => value(x, y, z)))
      )
    ),
    dimensions: [side, side, side],
    spacing: [spacing, spacing, spacing],
    origin: MIDDLE.map(
      (middle, axis) => middle + offset[axis] + places[0]
    ) as Types.Point3,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: {
      Modality: modality,
      FrameOfReferenceUID: 'slab-drag',
      PhotometricInterpretation: 'MONOCHROME2',
      SamplesPerPixel: 1,
      BitsAllocated: 8,
      BitsStored: 8,
      HighBit: 7,
      PixelRepresentation: 0,
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      PixelSpacing: [spacing, spacing],
      Rows: side,
      Columns: side,
      VOILUTFunction: 'LINEAR',
      voiLut: [{ windowCenter: 128, windowWidth: 256 }],
    },
  });
  displaySetRegistry.add(name, { volumeId });
}

const addCt = () =>
  addVolume('ct', { value: (x, y, z) => GREY_PER_MM * Math.hypot(x, y, z) });

/** A coarser cube in one corner of the CT, away from the middle of the panes. */
const addPet = () =>
  addVolume('pet', {
    side: 9,
    spacing: 1.5,
    offset: [8, 8, 8],
    modality: 'PT',
    value: (x, y, z) => 20 * Math.hypot(x, y, z),
  });

/** A mask in another corner, with another label for each 3 mm from its middle. */
function addMask(name: string, corner: Types.Point3) {
  addVolume(name, {
    value: (...at) => {
      const distance = Math.hypot(...at.map((x, axis) => x - corner[axis]));

      return distance < 7 ? 1 + Math.floor(distance / 3) : 0;
    },
  });
  segmentation.addSegmentations([
    {
      segmentationId: name,
      segments: {
        1: { color: [255, 0, 0] },
        2: { color: [0, 255, 0] },
        3: { color: [0, 0, 255] },
      },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId: `local:${name}` },
      },
    },
  ]);
}

const LOOKS = {
  ct: { voiRange: { lower: 0, upper: 255 } },
  pet: {
    colormap: { name: 'hsv' },
    opacity: 0.5,
    voiRange: { lower: 0, upper: 160 },
  },
};
type Layer = keyof typeof LOOKS;

async function openPane(
  engine: RenderingEngine,
  orientation: Enums.OrientationAxis,
  layers: Layer[] = ['ct']
): Promise<PlanarViewport> {
  const element = document.createElement('div');
  const viewportId = `pane-${elements.length}`;

  element.style.cssText = `width:${PANE}px;height:${PANE}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

  const viewport = engine.getViewport<PlanarViewport>(viewportId);

  // One 3D texture for the plane and for the slab, so both draw with the same
  // mapper.
  await viewport.setDisplaySets(
    ...layers.map((displaySetId) => ({
      displaySetId,
      options: {
        role: displaySetId === 'ct' ? 'source' : 'overlay',
        renderBackend: 'gpu',
        textureMode: '3d',
        orientation,
        appearance: LOOKS[displaySetId],
      } as const,
    }))
  );
  await renderAndWait(viewport.element, viewport);

  return viewport;
}

/** Gives the layers of a pane a slab, waits for the masks and draws. */
async function showSlab(
  viewport: PlanarViewport,
  slabThickness: number,
  layers: Layer[] = ['ct']
) {
  layers.forEach((layer) =>
    viewport.setDisplaySetAppearance(layer, { slabThickness, blendMode: MAX })
  );
  await expect
    .poll(() => viewport.getRenderPlan().map(({ slab }) => slab))
    .toEqual(viewport.getRenderPlan().map(() => slabThickness));
  await renderAndWait(viewport.element, viewport);
}

/** The projection of the CT in the middle of a pane, as a slab shows it. */
const greyOfSlab = (thickness: number) => (GREY_PER_MM * thickness) / 2;

/** Whether the middle of each pane shows the farthest voxel in its slab. */
function expectSlabs(slabs: [PlanarViewport, number][]) {
  slabs.forEach(([viewport, thickness]) => {
    const difference = greyAt(viewport) - greyOfSlab(thickness);

    expect(
      Math.abs(difference),
      `${viewport.id} at ${thickness} mm`
    ).toBeLessThan(4);
  });
}

describe('a drag of the slab thickness', () => {
  test.each<[string, Layer[], number]>([
    ['a CT', ['ct'], 0],
    ['a CT with a PET', ['ct', 'pet'], 0],
    ['a CT with two masks', ['ct'], 2],
  ])('compiles nothing in three panes of %s', async (_name, layers, masks) => {
    addCt();
    addPet();

    const engine = new RenderingEngine('drag');
    const panes: PlanarViewport[] = [];

    for (const orientation of [AXIAL, SAGITTAL, CORONAL]) {
      panes.push(await openPane(engine, orientation, layers));
    }
    Array.from({ length: masks }, (_, index) =>
      addMask(`mask${index}`, index ? [-9, 9, -9] : [9, -9, 9])
    );
    await expect
      .poll(() => panes.map((pane) => pane.getRenderPlan().length))
      .toEqual(panes.map(() => layers.length + masks));

    for (const pane of panes) {
      await showSlab(pane, 6, layers);
    }

    const before = { programs: linked(), shaders };

    for (let thickness = 8; thickness <= 24; thickness += 4) {
      const slabs = panes.map(
        (pane, index) =>
          [pane, thickness + 2 * index] as [PlanarViewport, number]
      );

      for (const [pane, slab] of slabs) {
        await showSlab(pane, slab, layers);
      }
      expectSlabs(slabs);
    }

    expect({ programs: linked(), shaders }).toEqual(before);
  });

  test('takes another program only between a plane and a slab', async () => {
    addCt();

    const pane = await openPane(new RenderingEngine('plane'), AXIAL);
    const programsFor = async (thickness: number) => {
      const before = linked();

      await showSlab(pane, thickness);
      expectSlabs([[pane, thickness]]);

      return linked() - before;
    };

    expect(await programsFor(0)).toBe(0);
    expect(await programsFor(12)).toBe(1);
    // The shader cache has both now.
    expect(await programsFor(0)).toBe(0);
    expect(await programsFor(20)).toBe(0);
    expect(await programsFor(0)).toBe(0);
  });
});

describe('panes that share a program', () => {
  type Slab = [PlanarViewport, number];

  /** A pane in each plane, with a slab of its own. */
  async function openThreePanes(engine: RenderingEngine) {
    const slabs: Slab[] = [
      [await openPane(engine, AXIAL), 8],
      [await openPane(engine, SAGITTAL), 16],
      [await openPane(engine, CORONAL), 24],
    ];

    for (const slab of slabs) {
      await showSlab(...slab);
    }
    expectSlabs(slabs);

    return slabs;
  }

  /**
   * Zooms one pane after the other, then in the other order, and reads all of
   * them each time. A zoom builds nothing, so vtk.js alone would not set the
   * slab again.
   */
  async function expectOwnSlabs(slabs: Slab[]) {
    for (const [pane] of [...slabs, ...slabs.slice().reverse()]) {
      pane.setZoom(pane.getZoom() * 1.05);
      await renderAndWait(pane.element, pane);
      expectSlabs(slabs);
    }
  }

  test('show their own slab, whichever of them drew before', async () => {
    addCt();
    await expectOwnSlabs(await openThreePanes(new RenderingEngine('turns')));
  });

  test('show their own slab in two engines that drag in turns', async () => {
    addCt();

    const slabs = [
      ...(await openThreePanes(new RenderingEngine('one'))),
      ...(await openThreePanes(new RenderingEngine('two'))),
    ];
    const before = linked();

    for (let step = 1; step < 4; step++) {
      for (const [index, slab] of slabs.entries()) {
        slab[1] = 6 + ((5 * index + 4 * step) % 20);
        await showSlab(...slab);
      }
      expectSlabs(slabs);
    }
    await expectOwnSlabs(slabs);
    expect(linked()).toBe(before);
  });

  test('show their own slab after a lost WebGL context', async () => {
    addCt();

    const engine = new RenderingEngine('losing');
    const slabs = await openThreePanes(engine);
    const extension = engine
      .getOffscreenMultiRenderWindow(slabs[0][0].id)
      .getOpenGLRenderWindow()
      .get3DContext()
      .getExtension('WEBGL_lose_context');
    const event = (type: Enums.Events) =>
      new Promise((resolve) => eventTarget.addEventListenerOnce(type, resolve));
    const lost = event(Events.WEBGL_CONTEXT_LOST);
    const restored = event(Events.WEBGL_CONTEXT_RESTORED);

    extension.loseContext();
    await lost;
    // The browser restores a context only after its loss was handled.
    await wait(50);
    extension.restoreContext();
    await restored;

    const drag = async (change: number) => {
      for (const slab of slabs) {
        slab[1] += change;
        await showSlab(...slab);
      }
      await expectOwnSlabs(slabs);
    };

    await drag(4);

    const before = linked();

    await drag(-6);
    expect(linked()).toBe(before);
  });

  test('keep it when the pane that drew with it last is closed', async () => {
    addCt();

    const engine = new RenderingEngine('closing');
    const [first, second, [last]] = await openThreePanes(engine);
    const before = linked();

    engine.disableElement(last.id);
    await expectOwnSlabs([first, second]);

    const next: Slab = [await openPane(engine, CORONAL), 20];

    await showSlab(...next);
    await expectOwnSlabs([first, second, next]);
    expect(linked()).toBe(before);
  });
});

describe('random steps over panes with a CT, a PET and a mask', () => {
  // A longer run: VITE_SLAB_STEPS=200 VITE_SLAB_SEED=5.
  const STEPS = Number(import.meta.env.VITE_SLAB_STEPS ?? 24);
  const SEED = Number(import.meta.env.VITE_SLAB_SEED ?? 1);
  const LAYERS: Layer[] = ['ct', 'pet'];
  let ownPrograms = 0;

  /**
   * Gives each layer of a pane a program of its own, which vtk.js does as well
   * as long as nobody shares them: a comment makes the text of its shader differ
   * from every other.
   */
  function unshareProgramsOf(viewport: PlanarViewport) {
    viewport.getActors().forEach(({ actor }) => {
      const mapper = actor.getMapper() as vtkImageResliceMapper;
      const properties = mapper.getViewSpecificProperties() as {
        OpenGL?: object;
      };

      if (!mapper.isA('vtkImageResliceMapper') || properties.OpenGL) {
        return;
      }

      properties.OpenGL = {
        ShaderReplacements: [
          {
            shaderType: 'Vertex',
            originalValue: 'void main',
            replacementValue: `// layer ${++ownPrograms}\nvoid main`,
            replaceFirst: false,
            replaceAll: false,
          },
        ],
      };
      // vtk.js writes the shader again when this changes. Ours does not read it.
      mapper.setSlabTrapezoidIntegration(1);
    });
  }

  type Act = (viewport: PlanarViewport) => unknown;

  /** One change of a pane, which does the same to each pane that it gets. */
  function randomAct(random: () => number): [string, Act] {
    const pick = <T>(...list: T[]) => list[Math.floor(random() * list.length)];
    const layer = pick(...LAYERS);
    const slabThickness = pick(0, 5, 9, 14.5, 22, 30);
    const blendMode = pick(
      MAX,
      BlendModes.MINIMUM_INTENSITY_BLEND,
      BlendModes.AVERAGE_INTENSITY_BLEND
    );
    const lower = 100 * random();
    const part = random();
    const angle = Math.PI * random();
    const orientation = pick<
      | Enums.OrientationAxis
      | { viewPlaneNormal: Types.Point3; viewUp: Types.Point3 }
    >(AXIAL, SAGITTAL, CORONAL, {
      viewPlaneNormal: [Math.sin(angle), -Math.cos(angle), 0],
      viewUp: [0, 0, 1],
    });
    const look = (appearance: object): Act => {
      return (viewport) => viewport.setDisplaySetAppearance(layer, appearance);
    };

    return pick<[string, Act]>(
      [`${layer} ${slabThickness} mm`, look({ slabThickness })],
      [`${layer} ${slabThickness} mm`, look({ slabThickness })],
      [`${layer} blend mode ${blendMode}`, look({ blendMode })],
      [`${layer} window`, look({ voiRange: { lower, upper: lower + 150 } })],
      [
        'opacity',
        (pane) => pane.setDisplaySetAppearance('pet', { opacity: part }),
      ],
      ['scroll', (viewport) => viewport.scroll(Math.floor(9 * part) - 4)],
      ['turn', (viewport) => viewport.setViewState({ orientation })],
      ['zoom', (viewport) => viewport.setZoom(0.7 + part)],
      [
        'outline',
        (viewport) =>
          context.forViewport(viewport).setDefaultStyle('Labelmap', {
            renderOutline: part < 0.5,
            fillAlpha: 0.2 + part / 2,
          }),
      ]
    );
  }

  const pictureOf = (viewport: PlanarViewport) => {
    const canvas = viewport.getCanvas();
    const { data } = canvas
      .getContext('2d')
      .getImageData(0, 0, canvas.width, canvas.height);

    return new Uint32Array(data.buffer);
  };

  test('shows the same pixels as with a program for each layer', async () => {
    const random = createRandom(SEED);
    const engine = new RenderingEngine('walk');
    // The second pane of each pair is the reference. It is in the same engine:
    // two engines take the texture of a volume from each other, and a build of
    // every layer at every draw would hide a value that was left out.
    const pairs: PlanarViewport[][] = [];
    const pictures = new Set<string>();

    addCt();
    addPet();
    for (const orientation of [AXIAL, CORONAL]) {
      pairs.push([
        await openPane(engine, orientation, LAYERS),
        await openPane(engine, orientation, LAYERS),
      ]);
    }
    addMask('mask', [9, -9, 9]);
    await expect
      .poll(() => pairs.flat().map((pane) => pane.getRenderPlan().length))
      .toEqual([3, 3, 3, 3]);

    pairs.forEach(([, reference]) => unshareProgramsOf(reference));

    for (let step = 0; step < STEPS; step++) {
      const pair = pairs[Math.floor(random() * pairs.length)];
      const acts = [randomAct(random), randomAct(random)].slice(
        Math.floor(2 * random())
      );

      for (const pane of pair) {
        acts.forEach(([, act]) => act(pane));
      }
      unshareProgramsOf(pair[1]);
      await Promise.all(pair.map((pane) => renderAndWait(pane.element, pane)));
      await expect
        .poll(
          () =>
            pairs.map(([one, two]) => {
              const reference = pictureOf(two);

              return pictureOf(one).filter(
                (pixel, at) => pixel !== reference[at]
              ).length;
            }),
          { message: `step ${step}: ${acts.map(([name]) => name).join(', ')}` }
        )
        .toEqual([0, 0]);
      pictures.add(pictureOf(pair[0]).join());
    }

    // The steps change the picture, and the reference shares nothing.
    expect(pictures.size).toBeGreaterThan(STEPS / 2);
    expect(ownPrograms).toBeGreaterThanOrEqual(6);
  });
});
