// Expensive checks only run outside the timer on bounded geometry probes.
// Timed large cases use structural checks and exact hashes instead.
export function compareMasks(reference, candidate, label = 1) {
  for (const field of ['dimensions', 'spacing', 'direction', 'origin']) {
    if (
      reference[field].length !== candidate[field].length ||
      reference[field].some((v, i) => v !== candidate[field][i])
    ) {
      throw new Error(
        'Cannot compare masks on different grids (' + field + ')'
      );
    }
  }
  const size = reference.dimensions.reduce((s, d) => s * d, 1);
  if (reference.data.length !== size || candidate.data.length !== size) {
    throw new Error('Invalid mask size');
  }
  let a = 0,
    b = 0,
    common = 0,
    different = 0;
  for (let i = 0; i < size; i++) {
    const x = reference.data[i],
      y = candidate.data[i];
    if (x === label) a++;
    if (y === label) b++;
    if (x === label && y === label) common++;
    if (x !== y) different++;
  }
  const voxelVolume = reference.spacing.reduce((s, v) => s * v, 1);
  return {
    dice: a + b === 0 ? 1 : (2 * common) / (a + b),
    different,
    referenceVolume: a * voxelVolume,
    volume: b * voxelVolume,
  };
}

// Edges are indexed by the two point IDs. Use native indices, without
// welding coincident points or repairing boundary edges in the benchmark.
export function meshMetrics({ points, polys }) {
  const n = points.length / 3;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  function root(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  const edges = new Map();
  const used = new Set();
  function edge(i, j) {
    const key = Math.min(i, j) * n + Math.max(i, j);
    edges.set(key, (edges.get(key) ?? 0) + 1);
    parent[root(i)] = root(j);
    used.add(i);
  }
  let area = 0,
    signedVolume = 0,
    faces = 0,
    degenerateFaces = 0;
  for (let i = 0; i < polys.length; i += 4) {
    if (polys[i] !== 3 || i + 3 >= polys.length)
      throw new Error('Expected triangles');
    const a = polys[i + 1],
      b = polys[i + 2],
      c = polys[i + 3];
    if (Math.max(a, b, c) >= n || Math.min(a, b, c) < 0)
      throw new Error('Invalid vertex');
    edge(a, b);
    edge(b, c);
    edge(c, a);
    const x = points[3 * a],
      y = points[3 * a + 1],
      z = points[3 * a + 2];
    const ux = points[3 * b] - x,
      uy = points[3 * b + 1] - y,
      uz = points[3 * b + 2] - z;
    const vx = points[3 * c] - x,
      vy = points[3 * c + 1] - y,
      vz = points[3 * c + 2] - z;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const faceArea = Math.hypot(nx, ny, nz) / 2;
    if (faceArea === 0) degenerateFaces++;
    area += faceArea;
    signedVolume += (x * nx + y * ny + z * nz) / 6;
    faces++;
  }
  let boundaryEdges = 0,
    nonManifoldEdges = 0;
  for (const count of edges.values()) {
    if (count === 1) boundaryEdges++;
    if (count > 2) nonManifoldEdges++;
  }
  return {
    components: new Set([...used].map(root)).size,
    euler: used.size - edges.size + faces,
    boundaryEdges,
    nonManifoldEdges,
    degenerateFaces,
    area,
    volume: boundaryEdges || nonManifoldEdges ? null : Math.abs(signedVolume),
  };
}

// Exact symmetric distance between finite vertex sets, not point-to-triangle
// surface distance. Quadratic comparison is bounded to the small probes.
function directedDistance(a, b) {
  let max = 0;
  for (let i = 0; i < a.length; i += 3) {
    let min = Infinity;
    for (let j = 0; j < b.length; j += 3) {
      const d =
        (a[i] - b[j]) ** 2 +
        (a[i + 1] - b[j + 1]) ** 2 +
        (a[i + 2] - b[j + 2]) ** 2;
      if (d < min) min = d;
      if (min <= max) break;
    }
    max = Math.max(max, min);
  }
  return Math.sqrt(max);
}

export function compareMeshes(reference, candidate) {
  const a = meshMetrics(reference),
    b = meshMetrics(candidate);
  const same =
    reference.points.length === candidate.points.length &&
    reference.points.every((v, i) => v === candidate.points[i]);
  const hausdorff = same
    ? 0
    : Math.max(
        directedDistance(reference.points, candidate.points),
        directedDistance(candidate.points, reference.points)
      );
  const topologyMatches = [
    'components',
    'euler',
    'boundaryEdges',
    'nonManifoldEdges',
    'degenerateFaces',
  ].every((key) => a[key] === b[key]);
  return {
    reference: a,
    candidate: b,
    vertexHausdorff: hausdorff,
    topologyMatches,
    areaDelta: b.area - a.area,
    volumeDelta:
      a.volume === null || b.volume === null ? null : b.volume - a.volume,
  };
}
