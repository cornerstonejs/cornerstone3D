import { expose, transfer } from 'comlink';
import { contourTask, readRing } from './contourData';
import './polySegConverters';

jest.mock('comlink', () => ({
  expose: jest.fn(),
  transfer: jest.fn((result) => result),
}));

// Native equivalence is tested against the original WASM in packages/polyseg-wasm/test.
// This mock simulates an abort on the middle crop of a worker message.
jest.mock('@cornerstonejs/polyseg-wasm', () => ({
  __esModule: true,
  default: class {
    instance = {
      updateProgress: undefined,
      // Reuse one scratch mask. A caller must finish projecting the current
      // surface before requesting the next one.
      mask: new Uint8Array(64),
      convertSurfaceToLabelmap(points) {
        if (!points) throw new Error('bad triangle');
        if (!points.length)
          return { data: new Uint8Array(), dimensions: [0, 0, 0] };
        this.mask.fill(0);
        for (const index of points) this.mask[index] = 1;
        return { ...grid, data: this.mask };
      },
      convertLabelmapToSurface(
        data,
        dims,
        spacing,
        direction,
        origin,
        [label]
      ) {
        if (this.aborted) throw new Error('reused aborted module');
        this.updateProgress(15);
        if (label === 9) return { points: undefined, polys: undefined };
        if (label === 2) {
          this.aborted = true;
          throw new Error('aborted');
        }
        return {
          points: new Float32Array([label, 1, 2]),
          polys: new Uint32Array([3, 0, 0, 0]),
        };
      },
    };
    async initialize() {}
  },
}));

const worker = (expose as jest.Mock).mock.calls[0][0];
const grid = {
  origin: [0, 0, 0],
  dimensions: [8, 8, 1],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  spacing: [1, 1, 1],
};
const square = (x, y) => [
  [x, x, 0],
  [y, x, 0],
  [y, y, 0],
  [x, y, 0],
];
const contour = {
  polyline: square(0.5, 6.5),
  referencedImageId: 'axial',
  // getAnnotationMapFromSegmentation can return 0 for an empty child list.
  holesPolyline: 0,
};
function outlines(item) {
  return {
    segmentIndices: [3],
    annotationUIDsInSegmentMap: new Map([[3, [item]]]),
  };
}

it('allocates a blank destination and preserves previous labels inside holes', async () => {
  const blank = await worker.convertContourToVolumeLabelmap({
    ...grid,
    ...outlines(contour),
  });
  expect(blank).toBeInstanceOf(Uint8Array);
  expect(blank.filter((x) => x === 3)).toHaveLength(36);
  const existing = new Uint16Array(64).fill(789);
  const filled = await worker.convertContourToVolumeLabelmap({
    ...grid,
    scalarData: existing,
    ...outlines({ ...contour, holesPolyline: [square(2.5, 4.5)] }),
  });
  expect(filled).toBe(existing);
  expect(filled[0]).toBe(789);
  expect(filled[9]).toBe(3);
  expect(filled[27]).toBe(789);
});

it('only allocates touched stack images and transfers owned buffers', async () => {
  const result = await worker.convertContourToStackLabelmap({
    ...outlines(contour),
    segmentationsInfo: new Map([
      ['other', { ...grid }],
      ['axial', { ...grid }],
    ]),
  });
  expect(result.get('other').scalarData).toBeUndefined();
  const filled = result.get('axial').scalarData;
  expect(filled.filter((x) => x === 3)).toHaveLength(36);
  expect(transfer).toHaveBeenLastCalledWith(result, [filled.buffer]);
});

it('streams surface masks and gives the first segment precedence on overlaps', async () => {
  const result = await worker.convertSurfacesToVolumeLabelmap({
    ...grid,
    segmentsInfo: new Map([
      [0, { points: [0] }],
      [7, { points: [0, 1, 2] }],
      [8, { points: [2, 3] }],
    ]),
  });
  expect(Array.from(result.slice(0, 5))).toEqual([0, 7, 7, 8, 0]);
  expect(transfer).toHaveBeenLastCalledWith(result, [result.buffer]);
});

it('replaces an aborted instance for jobs already waiting on that module', async () => {
  const convert = (segmentIndex, progress) =>
    worker.convertLabelmapToSurface(
      {
        ...grid,
        scalarData: new Uint8Array(64),
        segmentIndex,
      },
      progress
    );
  const first = jest.fn();
  const next = jest.fn();
  const firstResult = convert(2, first);
  const nextResult = convert(3, next);
  await expect(firstResult).rejects.toThrow('aborted');
  await expect(nextResult).resolves.toMatchObject({
    points: new Float32Array([3, 1, 2]),
  });
  expect(first).toHaveBeenCalledTimes(1);
  expect(next).toHaveBeenCalledTimes(1);
});

it('continues after one failed crop and returns progress and buffers per block', async () => {
  const result = await worker.convertLabelmapBlocks({
    blocks: [1, 2, 3].map((segmentIndex) => ({
      ...grid,
      scalarData: new Uint8Array(64),
      segmentIndex,
    })),
  });
  expect(result[0].surface.points[0]).toBe(1);
  expect(result[1].error).toMatch(/aborted/);
  expect(result[2].surface.points[0]).toBe(3);
  expect(result.map((r) => r.progress)).toEqual([[15], [15], [15]]);
  expect(transfer).toHaveBeenLastCalledWith(result, [
    result[0].surface.points.buffer,
    result[0].surface.polys.buffer,
    result[2].surface.points.buffer,
    result[2].surface.polys.buffer,
  ]);
});

it('chains cuts through repeated vertices in polygon fans with strict plane ties', async () => {
  const points = new Float32Array([
    99, 99, 99, 0, 0, -1, 1, 0, -1, 1, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0, 1, 1, 1,
    -1, 1, 1, 1, -99, -99, -99,
  ]).subarray(3, 27);
  const surface = {
    points,
    polys: [4, 0, 1, 2, 3, 4, 4, 6, 7, 5],
    id: 'box',
    segmentIndex: 3,
  };
  const cuts = new Map();
  const planesInfo = [1, -1, 0, 0].map((z, sliceIndex) => ({
    sliceIndex,
    planes: [{ normal: [0, 0, 1], origin: [0, 0, z] }],
  }));
  await worker.cutSurfacesIntoPlanes(
    { planesInfo, surfacesInfo: [surface] },
    () => {},
    ({ sliceIndex, polyDataResults }) =>
      cuts.set(sliceIndex, polyDataResults.get(3))
  );
  expect([...cuts.keys()]).toEqual([2, 3, 0]);
  expect(cuts.get(2)).toEqual(cuts.get(3));
  expect(cuts.get(2)).toEqual({
    segmentIndex: 3,
    numberOfCells: 1,
    lines: [5, 0, 1, 2, 3, 4],
    points: new Float32Array([1, 1, 0, 1, 0.5, 0, 1, 0, 0, 0.5, 0, 0, 0, 0, 0]),
  });
});

it('cuts each slice midway between its two clipping planes', async () => {
  const surface = {
    id: 'tetrahedron',
    segmentIndex: 2,
    points: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    polys: [3, 0, 1, 2, 3, 0, 1, 3, 3, 0, 2, 3, 3, 1, 2, 3],
  };
  // The two planes of a slice, as core's getSlicesClippingPlanes gives them.
  const planes = [
    { normal: [0, 0, 1], origin: [0, 0, 0.25] },
    { normal: [0, 0, -1], origin: [0, 0, 0.75] },
  ];
  const receive = jest.fn();
  await worker.cutSurfacesIntoPlanes(
    { planesInfo: [{ sliceIndex: 4, planes }], surfacesInfo: [surface] },
    () => {},
    receive
  );
  const { points, numberOfCells } =
    receive.mock.calls[0][0].polyDataResults.get(2);
  expect(numberOfCells).toBe(1);
  // At z = 0.5 on the three edges to the apex, not at the first plane.
  expect(points).toEqual(
    new Float32Array([0.5, 0, 0.5, 0, 0, 0.5, 0, 0.5, 0.5])
  );
});

it('cuts a shared mesh once per view without mixing overlapping slice numbers', async () => {
  const surface = {
    id: 'pyramid',
    segmentIndex: 7,
    points: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    polys: [3, 0, 1, 2, 3, 0, 1, 3, 3, 0, 2, 3, 3, 1, 2, 3],
  };
  const normals = [
    [1, 0, 0],
    [0, 1, 0],
    [1, 1e-7, 0],
  ];
  const planesByView = normals.map((normal) => [
    {
      sliceIndex: 5,
      planes: [{ normal, origin: [0.2, 0.25, 0.1] }],
    },
  ]);
  const surfacesInfo = [surface];
  const { cuts, surfacesAABB } = await worker.cutSurfacesIntoPlanes(
    { planesByView, surfacesInfo },
    () => {}
  );
  expect(surfacesAABB.has('pyramid')).toBe(true);
  expect(cuts).toHaveLength(3);
  const buffers = cuts.flatMap((view) => {
    const { points, lines } = view.get(5).get(7);
    expect(lines).toBeInstanceOf(Uint32Array);
    return [points.buffer, lines.buffer];
  });
  expect(transfer).toHaveBeenLastCalledWith({ cuts, surfacesAABB }, buffers);
  for (const [index, planesInfo] of planesByView.entries()) {
    const receive = jest.fn();
    await worker.cutSurfacesIntoPlanes(
      { planesInfo, surfacesInfo },
      () => {},
      receive
    );
    const result = cuts[index].get(5).get(7);
    expect({ ...result, lines: Array.from(result.lines) }).toEqual(
      receive.mock.calls[0][0].polyDataResults.get(7)
    );
  }
});

it('distinguishes crossed edges whose keys have identical low 32 bits', async () => {
  const points = new Float32Array(3 * 131072);
  points.set([0, 0, -1], 0);
  points.set([2, 0, -1], 3 * 32768);
  points.set([1, 1, 1], 3 * 65536);
  const surface = {
    points,
    polys: [3, 0, 32768, 65536],
    id: 'large',
    segmentIndex: 1,
  };
  const receive = jest.fn();
  await worker.cutSurfacesIntoPlanes(
    {
      planesInfo: [
        { sliceIndex: 1, planes: [{ normal: [0, 0, 1], origin: [0, 0, 0] }] },
      ],
      surfacesInfo: [surface],
    },
    () => {},
    receive
  );
  const cut = receive.mock.calls[0][0].polyDataResults.get(1);
  expect(cut.lines).toEqual([2, 0, 1]);
  expect(cut.points).toEqual(new Float32Array([1.5, 0.5, 0, 0.5, 0.5, 0]));
});

it('retains double precision after rotating a native mesh about its image origin', async () => {
  const [ox, oy, oz] = [0.12345678901, -2.2, 0.33];
  const result = await worker.convertLabelmapToSurface(
    {
      ...grid,
      scalarData: new Uint8Array(64),
      direction: [0, 1, 0, -1, 0, 0, 0, 0, 1],
      origin: [ox, oy, oz],
      segmentIndex: 3,
    },
    () => {}
  );
  expect(result.points).toEqual(
    new Float64Array([ox - (1 - oy), oy + (3 - ox), oz + (2 - oz)])
  );
  expect(transfer).toHaveBeenLastCalledWith(result, [
    result.points.buffer,
    result.polys.buffer,
  ]);
});

it('transfers one private buffer and fills the same holes on stacks and volumes', async () => {
  const outline = {
    ...contour,
    polyline: square(0.999999999, 6.5),
    holesPolyline: [square(2.5, 4.5)],
  };
  const input = { ...grid, ...outlines(outline) };
  const expected = await worker.convertContourToVolumeLabelmap({ ...input });
  const task = contourTask(input);
  const [packed] = task.annotationUIDsInSegmentMap.get(3);
  expect(packed.polyline).toBeInstanceOf(Float64Array);
  expect(readRing(packed.polyline)).toEqual(outline.polyline);
  expect(readRing(packed.holesPolyline[0])).toEqual(outline.holesPolyline[0]);
  expect(packed.polyline.buffer).toBe(packed.holesPolyline[0].buffer);
  expect(transfer).toHaveBeenLastCalledWith(task, [packed.polyline.buffer]);
  outline.polyline[0][0] = 3;
  expect(packed.polyline[0]).toBe(0.999999999);
  expect(await worker.convertContourToVolumeLabelmap({ ...task })).toEqual(
    expected
  );
  const stack = await worker.convertContourToStackLabelmap({
    ...task,
    segmentationsInfo: new Map([['axial', { ...grid }]]),
  });
  expect(stack.get('axial').scalarData).toEqual(expected);
});

it('keeps empty oblique labelmaps transferable without rotating missing points', async () => {
  const result = await worker.convertLabelmapToSurface(
    {
      ...grid,
      direction: new Float32Array([0, 1, 0, -1, 0, 0, 0, 0, 1]),
      scalarData: new Uint8Array(64),
      segmentIndex: 9,
    },
    () => {}
  );
  expect(result.points).toEqual(new Float32Array());
  expect(result.polys).toEqual(new Uint32Array());
});

it('keeps successful masks around a failed or empty surface and reports the failed ID', async () => {
  const progress = jest.fn();
  const result = await worker.convertSurfacesToVolumeLabelmap(
    {
      ...grid,
      segmentsInfo: new Map([
        [5, { points: [3] }],
        [7, { points: [] }],
        [6, {}],
        [8, { points: [1, 2] }],
      ]),
    },
    progress
  );
  expect(progress).toHaveBeenCalledWith(
    100,
    6,
    expect.stringContaining('bad triangle')
  );
  expect(Array.from(result.slice(0, 5))).toEqual([0, 8, 8, 5, 0]);
  await expect(
    worker.convertSurfacesToVolumeLabelmap(
      {
        ...grid,
        segmentsInfo: new Map([[6, {}]]),
      },
      progress
    )
  ).rejects.toThrow('bad triangle');
});

it('reports a malformed surface without dropping a successful cut in the same plane', async () => {
  const progress = jest.fn();
  const source = {
    points: [0, 0, -1, 1, 0, 1, 1, 1, 1],
    polys: [3, 0, 1, 2],
    id: 'ok',
    segmentIndex: 3,
  };
  const opts = {
    planesInfo: [
      { sliceIndex: 0, planes: [{ normal: [0, 0, 1], origin: [0, 0, 0] }] },
    ],
    surfacesInfo: [
      source,
      { ...source, id: 'bad', segmentIndex: 5, polys: [3, 0, 1, 10] },
    ],
  };
  const result = await worker.cutSurfacesIntoPlanes(opts, progress);
  expect(result.cuts[0].get(0).get(3)).toBeDefined();
  expect(result.cuts[0].get(0).has(5)).toBe(false);
  expect(progress).toHaveBeenCalledWith(
    expect.objectContaining({ segmentIndex: 5, error: expect.any(String) })
  );
  await expect(
    worker.cutSurfacesIntoPlanes(
      { ...opts, surfacesInfo: [opts.surfacesInfo[1]] },
      progress
    )
  ).rejects.toThrow(/point index/);
});

it('reports failed cache writes and accepts an empty intersection', async () => {
  const opts = {
    planesInfo: [
      { sliceIndex: 0, planes: [{ normal: [0, 0, 1], origin: [0, 0, 0] }] },
    ],
    surfacesInfo: [
      {
        points: [0, 0, -1, 1, 0, 1, 1, 1, 1],
        polys: [3, 0, 1, 2],
        id: 'ok',
        segmentIndex: 3,
      },
    ],
  };
  await expect(
    worker.cutSurfacesIntoPlanes(
      opts,
      () => {},
      async () => {
        throw new Error('cache write failed');
      }
    )
  ).rejects.toThrow('cache write failed');
  const result = await worker.cutSurfacesIntoPlanes({
    ...opts,
    surfacesInfo: [],
  });
  expect(result.cuts[0].size).toBe(0);
});

it('projects a native surface onto two different image grids without a temporary volume', async () => {
  const a = { ...grid };
  const b = { ...grid, origin: [1, 0, 0] };
  const result = await worker.convertSurfacesToVolumeLabelmap({
    segmentationsInfo: new Map([
      ['a', a],
      ['b', b],
    ]),
    segmentsInfo: new Map([[7, { points: [1, 2] }]]),
  });
  const first = result.get('a').scalarData;
  const second = result.get('b').scalarData;
  expect(Array.from(first.slice(0, 4))).toEqual([0, 7, 7, 0]);
  expect(Array.from(second.slice(0, 4))).toEqual([7, 7, 0, 0]);
  expect(transfer).toHaveBeenLastCalledWith(result, [
    first.buffer,
    second.buffer,
  ]);
});

it('preserves label 256 on regular and irregular grids for both conversion paths', async () => {
  const segmentsInfo = new Map([[256, { points: [2], polys: [3, 0, 1, 2] }]]);
  const outline = {
    segmentIndices: [256],
    annotationUIDsInSegmentMap: new Map([[256, [contour]]]),
  };
  const volume = await worker.convertContourToVolumeLabelmap({
    ...grid,
    ...outline,
  });
  const frames = await worker.convertContourToStackLabelmap({
    segmentationsInfo: new Map([['axial', { ...grid }]]),
    ...outline,
  });
  for (const pixels of [volume, frames.get('axial').scalarData]) {
    expect(pixels).toBeInstanceOf(Uint16Array);
    expect(pixels).toContain(256);
  }
  const surface = await worker.convertSurfacesToVolumeLabelmap({
    ...grid,
    segmentsInfo,
  });
  const slices = await worker.convertSurfacesToVolumeLabelmap({
    segmentationsInfo: new Map([['axial', { ...grid }]]),
    segmentsInfo,
  });
  expect(surface[2]).toBe(256);
  expect(slices.get('axial').scalarData[2]).toBe(256);
});
