import { hash, describe } from './outputs.mjs';
import { hollowVolume } from './inputs.mjs';
import { compareMasks } from './geometry.mjs';

export async function signature(cut) {
  if (
    !cut?.numberOfCells ||
    !cut.points.length ||
    cut.points.length % 3 ||
    !cut.points.every(Number.isFinite) ||
    !cut.lines.length
  )
    throw new Error('Invalid cut');
  let cells = 0;
  for (let i = 0; i < cut.lines.length; ) {
    const count = cut.lines[i++];
    if (!Number.isInteger(count) || count < 2 || count > cut.lines.length - i)
      throw new Error('Invalid polyline');
    for (let j = 0; j < count; j++) {
      const index = cut.lines[i++];
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= cut.points.length / 3
      )
        throw new Error('Invalid line index');
    }
    cells++;
  }
  if (cells !== cut.numberOfCells) throw new Error('Missing cells');
  return [
    await hash(cut.points),
    await hash(Uint32Array.from(cut.lines)),
    cells,
  ];
}

// Use the actual worker to take two labels through extraction, culling, MPR
// cuts and resampling onto a common grid. No viewport or renderer is needed.
export async function multiPlane({ result, time, worker }) {
  const work = worker();
  const { data, iso: _iso, ...volume } = hollowVolume();
  for (let i = 0; i < data.length; i++) {
    if (data[i] && i % 64 > 40) data[i] = 2;
  }
  const surfacesInfo = [];
  for (const segmentIndex of [1, 2]) {
    const mesh = await time('worker.extract.' + segmentIndex, () =>
      work('convertLabelmapToSurface', {
        ...volume,
        scalarData: data,
        segmentIndex,
      })
    );
    surfacesInfo.push({ ...mesh, id: 'object-' + segmentIndex, segmentIndex });
  }
  const surfacesAABB = await time(
    'worker.getSurfacesAABBs',
    () => work('getSurfacesAABBs', { surfacesInfo }),
    {
      inspect: (bounds) => {
        if (bounds.size !== 2) throw new Error('Missing bounding box');
        return Object.fromEntries(bounds);
      },
    }
  );

  const planesInfo = [
    [0, 0, 1],
    [1, 0, 0],
    [0, 1, 0],
    [0, 1, 1],
  ].map((normal, sliceIndex) => ({
    sliceIndex,
    planes: [{ normal, origin: [3.375, 18.375, 42.8125] }],
  }));
  await time(
    'worker.cutSurfacesIntoPlanes',
    async () => {
      const cuts = new Map();
      await work(
        'cutSurfacesIntoPlanes',
        { surfacesInfo, surfacesAABB, planesInfo },
        ({ sliceIndex, polyDataResults }) => {
          cuts.set(sliceIndex, polyDataResults);
        }
      );
      return cuts;
    },
    {
      inspect: async (cuts) => {
        if (cuts.size !== planesInfo.length || cuts.get(0)?.size !== 2)
          throw new Error('Missing MPR cuts');
        const output = [];
        for (const { sliceIndex } of planesInfo) {
          const items = cuts.get(sliceIndex);
          if (!items?.has(1))
            throw new Error('Missing primary structure in MPR');
          for (const [label, cut] of items)
            output.push([sliceIndex, label, ...(await signature(cut))]);
        }
        return output;
      },
    }
  );

  const segmentsInfo = new Map(
    surfacesInfo.map((mesh) => [mesh.segmentIndex, mesh])
  );
  const output = await time(
    'worker.convertSurfacesToVolumeLabelmap',
    async () => ({
      ...volume,
      data: await work('convertSurfacesToVolumeLabelmap', {
        ...volume,
        segmentsInfo,
      }),
    }),
    { inspect: describe }
  );
  // Smoothing and resampling need not reproduce the source mask exactly.
  result.roundTrip = [1, 2].map((label) => ({
    label,
    ...compareMasks({ ...volume, data }, output, label),
  }));
  if (result.roundTrip.some((item) => !item.volume))
    throw new Error('A segment disappeared');
}
