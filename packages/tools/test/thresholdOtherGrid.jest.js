import { mat3, vec3 } from 'gl-matrix';
import thresholdVolumeByRange from '../src/utilities/segmentation/thresholdVolumeByRange';
import { close, setup, target, volume } from './labelmapEditSetup';

// A voxel of the mask takes the samples of a source on another grid that lie in
// it. A voxel is a box along the axes of its own grid, and a mask can lie in any
// direction in the patient.

const RULES = [
  ['any', 0],
  ['all', 1],
];
/** Where the columns, the rows and the slices of a grid point. */
const DIRECTIONS = {
  axial: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  sagittal: [0, 1, 0, 0, 0, 1, 1, 0, 0],
  coronal: [1, 0, 0, 0, 0, 1, 0, -1, 0],
  'mirrored axial': [-1, 0, 0, 0, 1, 0, 0, 0, 1],
  'mirrored sagittal': [0, -1, 0, 0, 0, 1, 1, 0, 0],
};

const AXES = [0, 1, 2];
/** A place in the grid, seen from the patient. */
const inPatient = (direction, place) =>
  AXES.map((axis) =>
    place.reduce((sum, mm, edge) => sum + mm * direction[3 * edge + axis], 0)
  );
const turnedBy = (turn, direction) =>
  AXES.flatMap((edge) =>
    inPatient(turn, direction.slice(3 * edge, 3 * edge + 3))
  );
/** A turn around the axis from the feet to the head, or around the one from the
 * right to the left. */
const [aroundLength, aroundWidth] = [
  (s, c) => [c, s, 0, -s, c, 0, 0, 0, 1],
  (s, c) => [1, 0, 0, 0, c, s, 0, -s, c],
].map((turn) => (angle) => turn(Math.sin(angle), Math.cos(angle)));
const TILTED = turnedBy(aroundWidth(0.7), aroundLength(0.4));

const indicesOf = ([columns, rows, slices]) =>
  Array.from({ length: columns * rows * slices }, (_, i) => [
    i % columns,
    Math.floor(i / columns) % rows,
    Math.floor(i / (columns * rows)),
  ]);

/** The voxels of the mask that a threshold marks. `prepare` gets the source. */
function marksOf({ mask, source, overlapType }, prepare = () => {}) {
  const values = new Uint8Array(mask.dimensions.reduce((a, b) => a * b));
  const grid = [mask.spacing, mask.origin, mask.direction];
  const scan = volume(
    'scan',
    source.samples,
    source.dimensions,
    source.spacing,
    source.origin,
    source.direction
  );
  prepare(scan);
  thresholdVolumeByRange(
    setup(values, mask.dimensions, false, grid),
    [{ volume: scan, lower: 50, upper: 150 }],
    { ...target, overwrite: false, overlapType }
  );
  const marks = indicesOf(mask.dimensions).filter((_, i) => values[i]);
  close();
  return marks;
}
const numbersOf = (marks, [columns, rows]) =>
  marks.map(([x, y, z]) => x + columns * (y + rows * z));

describe('one bright voxel of 1 mm marks the four voxels that it lies in', () => {
  // The mask has voxels of 1 x 1 x 4 mm, and only it is turned.
  it.each([
    ['axial', [0.1, 0.1, 0.1], [4, 4, 5]],
    ['sagittal', [0.1, 0.1, 0.1], [5, 4, 4]],
    ['coronal', [0.1, -10.9, 0.1], [4, 6, 4]],
  ])('of a mask that is %s', (name, origin, bright) => {
    const samples = Int16Array.from(indicesOf([11, 11, 11]), (index) =>
      String(index) === String(bright) ? 100 : 0
    );
    const mask = {
      dimensions: [9, 9, 3],
      spacing: [1, 1, 4],
      origin: [0, 0, 0],
      direction: DIRECTIONS[name],
    };
    const source = {
      samples,
      dimensions: [11, 11, 11],
      spacing: [1, 1, 1],
      origin,
      direction: DIRECTIONS.axial,
    };
    expect(marksOf({ mask, source, overlapType: 0 })).toEqual([
      [4, 4, 1],
      [5, 4, 1],
      [4, 5, 1],
      [5, 5, 1],
    ]);
  });
});

const voxelAt = ({ spacing, origin, direction }, index) => ({
  center: vec3.add(
    [],
    origin,
    inPatient(
      direction,
      index.map((n, edge) => n * spacing[edge])
    )
  ),
  /** From the center to the middle of three faces. */
  halves: AXES.map((edge) =>
    direction.slice(3 * edge, 3 * edge + 3).map((v) => (v * spacing[edge]) / 2)
  ),
});

/** Whether two voxels share a point. What two boxes share has corners, and each
 * of these corners lies on three of the twelve faces. */
function sharePoint(...voxels) {
  // Most of them are far from each other.
  const isFar = AXES.some((axis) => {
    const [[a, own], [b, other]] = voxels.map(({ center, halves }) => [
      center[axis],
      halves.reduce((sum, half) => sum + Math.abs(half[axis]), 0),
    ]);
    return Math.abs(a - b) > own + other;
  });
  if (isFar) return false;
  const faces = voxels.flatMap(({ center, halves }) =>
    halves.flatMap((half) =>
      [half, half.map((mm) => -mm)].map((out) => ({
        out,
        limit: vec3.dot(out, center) + vec3.dot(out, out),
      }))
    )
  );
  return faces.some((a, i) =>
    faces.some((b, j) =>
      faces.some((c, k) => {
        if (!(i < j && j < k)) return false;
        const across = [...a.out, ...b.out, ...c.out];
        if (Math.abs(mat3.determinant(across)) < 1e-9) return false;
        const back = mat3.invert([], mat3.transpose([], across));
        const limits = [a.limit, b.limit, c.limit];
        const corner = vec3.transformMat3([], limits, back);
        return faces.every(
          ({ out, limit }) => vec3.dot(out, corner) < limit + 1e-9
        );
      })
    )
  );
}

/** The marks by the definition. */
function expected({ mask, source, overlapType }) {
  const samples = indicesOf(source.dimensions).map((index, i) => ({
    voxel: voxelAt(source, index),
    inRange: source.samples[i] === 100,
  }));
  return indicesOf(mask.dimensions).filter((index) => {
    const own = voxelAt(mask, index);
    const inside = samples.filter(({ voxel }) => sharePoint(own, voxel));
    return overlapType === 1
      ? inside.length > 0 && inside.every(({ inRange }) => inRange)
      : inside.some(({ inRange }) => inRange);
  });
}
const MASK = { dimensions: [5, 4, 3], spacing: [1, 1.5, 4] };
const SOURCE = { dimensions: [6, 8, 6], spacing: [1.3, 0.9, 2.2] };
/** A few voxels by themselves. They are bright for the rule `any`, and the only
 * dark ones for the rule `all`. */
const LONE = ['1,2,1', '3,5,3', '4,6,4', '3,1,3', '2,6,2'];
const samplesFor = (overlapType) =>
  Int16Array.from(indicesOf(SOURCE.dimensions), (index) =>
    LONE.includes(String(index)) === (overlapType === 0) ? 100 : 0
  );
const middleOf = ({ dimensions, spacing, direction }) =>
  inPatient(
    direction,
    spacing.map((mm, axis) => ((dimensions[axis] - 1) * mm) / 2)
  );
/** The middle of the source lies near the middle of the mask, and no edge of a
 * voxel meets one of the other grid. */
function scene(own, along, overlapType) {
  const mask = { ...MASK, origin: [0, 0, 0], direction: own };
  const source = {
    ...SOURCE,
    samples: samplesFor(overlapType),
    direction: along,
  };
  source.origin = vec3.sub([], middleOf(mask), middleOf(source));
  source.origin = source.origin.map(
    (mm, axis) => mm + [0.1737, 0.2111, 0.3019][axis]
  );
  return { mask, source, overlapType };
}
const turnedBoth = ({ mask, source, ...rest }, turn, center = [0, 0, 0]) => {
  const [m, s] = [mask, source].map((grid) => ({
    ...grid,
    origin: vec3.add(
      [],
      center,
      inPatient(turn, vec3.sub([], grid.origin, center))
    ),
    direction: turnedBy(turn, grid.direction),
  }));
  return { ...rest, mask: m, source: s };
};

describe.each(RULES)('samples in range, the rule for %s of them', (_, rule) => {
  it('marks what lies in a voxel for every two directions of the grids', () => {
    const wrong = [];
    for (const [own, direction] of Object.entries(DIRECTIONS))
      for (const [other, along] of Object.entries(DIRECTIONS)) {
        const both = scene(direction, along, rule);
        const marks = expected(both);
        expect(marks.length).toBeGreaterThan(3);
        if (String(marksOf(both)) !== String(marks))
          wrong.push(`mask ${own}, source ${other}`);
      }
    expect(wrong).toEqual([]);
  });

  it.each([
    ['tilted', TILTED, DIRECTIONS.axial],
    ['tilted in its own plane', aroundLength(0.4), DIRECTIONS.axial],
    ['tilted against a sagittal source', TILTED, DIRECTIONS.sagittal],
    ['tilted in another way than the source', TILTED, aroundLength(-0.9)],
  ])(
    'misses none that lies in a voxel of a mask that is %s',
    (_, own, along) => {
      const both = scene(own, along, rule);
      const marks = marksOf(both).map(String);
      const exact = expected(both).map(String);
      // A sample close beside a tilted voxel counts too, as it always did for an
      // axial mask with a tilted source. So `any` can mark more, and `all` less.
      const [fewer, more] = rule === 1 ? [marks, exact] : [exact, marks];
      expect(fewer.length).toBeGreaterThan(3);
      expect(more).toEqual(expect.arrayContaining(fewer));
    }
  );
});

/** Two axial grids that share edges, the samples that stand alone, and the marks
 * of an axial mask. An edge counts on its upper side, as far as the last digits
 * of a number allow it. In the third and the fourth scene they decide. */
const SHARED_EDGES = {
  'whole millimetres': {
    mask: { dimensions: [3, 3, 1], spacing: [1, 1, 1], origin: [0, 0, 0] },
    source: { dimensions: [4, 4, 1], spacing: [1, 1, 1], origin: [0, 0, 0] },
    alone: [5],
    any: [0, 1, 3, 4],
    all: [2, 5, 6, 7, 8],
  },
  // Only one of the two origins is a short number.
  'thirds of a millimetre': {
    mask: {
      dimensions: [6, 6, 1],
      spacing: [1 / 3, 1 / 3, 1],
      origin: [0, 0, 0],
    },
    source: {
      dimensions: [2, 2, 1],
      spacing: [1, 1, 1],
      origin: [1 / 3, 1 / 3, 0],
    },
    alone: [0],
    any: [0, 1, 2, 6, 7, 8, 12, 13, 14],
    all: [3, 4, 5, 9, 10, 11, ...Array.from({ length: 21 }, (_, i) => 15 + i)],
  },
  'decimal numbers': {
    mask: {
      dimensions: [3, 3, 2],
      spacing: [1, 0.6, 0.9],
      origin: [0.35, 0.35, 0.35],
    },
    source: {
      dimensions: [4, 4, 3],
      spacing: [1, 0.3, 2.1],
      origin: [0.35, 0.2, 0.95],
    },
    alone: [5, 18, 27, 38],
    any: [0, 1, 3, 4, 9, 10, 12, 13],
    all: [2, 5, 6, 7, 8, 11, 14, 15, 16, 17],
  },
  'numbers of a scanner': {
    // 500 mm in 512 columns, and in 256.
    mask: {
      dimensions: [3, 3, 2],
      spacing: [0.9765625, 0.9765625, 2.5],
      origin: [12.20703125, -179.6484375, -1139.25],
    },
    source: {
      dimensions: [4, 4, 3],
      spacing: [1.953125, 1.953125, 2.5],
      origin: [12.6953125, -179.16015625, -1139.25],
    },
    alone: [5, 18, 27, 38],
    any: [7, 8],
    all: [0, 1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17],
  },
};
describe.each(RULES)(
  'edges that voxels share, the rule for %s',
  (name, rule) => {
    const sceneOf = ({ mask, source, alone }) => {
      const size = source.dimensions.reduce((a, b) => a * b);
      const samples = Int16Array.from({ length: size }, (_, i) =>
        alone.includes(i) === (name === 'any') ? 100 : 0
      );
      const direction = DIRECTIONS.axial;
      return {
        mask: { ...mask, direction },
        source: { ...source, direction, samples },
        overlapType: rule,
      };
    };

    describe.each(Object.keys(SHARED_EDGES))('with %s', (numbers) => {
      const { mask, [name]: marks, ...rest } = SHARED_EDGES[numbers];
      it.each([
        ['lies straight', DIRECTIONS.axial],
        ['lies on the side', DIRECTIONS.sagittal],
      ])('keep their side when the patient %s', (_, turn) => {
        const both = turnedBoth(sceneOf({ mask, ...rest }), turn);
        expect(numbersOf(marksOf(both), mask.dimensions)).toEqual(marks);
      });
    });

    it('stay as they are for an axial mask, whatever the numbers are', () => {
      // No short number stands behind these. Here all edges are shared.
      const grid = { spacing: [0.7, 0.3, 1], origin: [-2 / 7, 5 / 6, 5 / 6] };
      const mask = { ...grid, dimensions: [3, 3, 2] };
      const source = { ...grid, dimensions: [4, 4, 3] };
      const both = sceneOf({ mask, source, alone: [5, 18, 27, 38] });
      expect(numbersOf(marksOf(both), mask.dimensions)).toEqual(
        name === 'any'
          ? [1, 2, 4, 5, 7, 8, 10, 11, 13, 14, 16, 17]
          : [0, 3, 6, 9, 12, 15]
      );
    });

    it('have one side for all voxels of a tilted mask', () => {
      const {
        mask,
        [name]: marks,
        ...rest
      } = SHARED_EDGES['whole millimetres'];
      for (const place of [
        [0, 0, 0],
        [-13.5, 6.5, -1110],
        [43.5, -2, -1085],
      ]) {
        const both = turnedBoth(sceneOf({ mask, ...rest }), TILTED, place);
        expect(numbersOf(marksOf(both), mask.dimensions)).toEqual(marks);
      }
    });
  }
);

describe('a source that is not on its place', () => {
  const both = (turn) =>
    turnedBoth(
      {
        mask: {
          dimensions: [4, 4, 1],
          spacing: [1, 1, 1],
          origin: [0, 0, 0],
          direction: DIRECTIONS.axial,
        },
        source: {
          dimensions: [4, 4, 1],
          spacing: [1, 1, 1],
          origin: [0.1, 0.1, 0.1],
          direction: DIRECTIONS.axial,
          samples: new Int16Array(16).fill(100),
        },
        overlapType: 0,
      },
      turn
    );

  it.each([
    ['a mask that is tilted with it', both(TILTED)],
    [
      'an axial mask that it is tilted against',
      {
        ...both(DIRECTIONS.axial),
        source: both(aroundLength(0.05)).source,
      },
    ],
  ])('can move while it is read for %s', (_, scene) => {
    const marks = marksOf(scene, ({ imageData, voxelManager }) => {
      const read = voxelManager.getAtIJK;
      voxelManager.getAtIJK = (...index) => {
        imageData.setOrigin(0, 100, 0);
        return read(...index);
      };
    });
    // Only the first voxel finds it on its old place.
    expect(marks).toEqual([[0, 0, 0]]);
  });

  it('can say so in a transform of its own', () => {
    const marks = marksOf(both(DIRECTIONS.sagittal), (scan) => {
      const { imageData } = scan;
      const worldToIndex = (place) => {
        const [i, j, k] = imageData.worldToIndex(place);
        return [i - 2, j, k];
      };
      scan.imageData = { ...imageData, worldToIndex };
    });
    // It lies two columns further.
    expect(numbersOf(marks, [4, 4])).toEqual([2, 3, 6, 7, 10, 11, 14, 15]);
  });

  it('needs nothing but its transform', () => {
    const marks = marksOf(both(DIRECTIONS.sagittal), (scan) => {
      const { imageData } = scan;
      scan.imageData = {
        getWorldToIndex: imageData.getWorldToIndex,
        worldToIndex: imageData.worldToIndex,
        delete() {},
      };
    });
    expect(marks).toHaveLength(16);
  });
});
