// No random seeds, patient data or downloads. All geometry is in millimeters.
export const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function grid(dimensions, origin = [0, 0, 0]) {
  return { dimensions, origin, spacing: [1, 1, 1], direction: [...identity] };
}

// Keep ring density fixed when scaling the number of slices. The edit moves
// only the middle ring. Each plane uses the same basis, including obliques.
export function rings({
  slices = 9,
  density = 64,
  plane = 'axial',
  irregular = false,
  edited = false,
  reversed = false,
} = {}) {
  const counts = new Float32Array(slices).fill(density);
  const points = new Float32Array(slices * density * 3);
  const angle = plane === 'oblique' ? Math.PI / 6 : 0;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  let index = 0;
  for (let i = 0; i < slices; i++) {
    const z = 2 * i + (irregular && i % 2 ? 0.625 : 0);
    const dx = edited && i === Math.floor(slices / 2) ? 2 : 0;
    const r = 10 + Math.sin(i / 4);
    for (let j = 0; j < density; j++) {
      const a = ((reversed && i % 2 ? -1 : 1) * 2 * Math.PI * j) / density;
      const x = r * Math.cos(a) + dx;
      const y = 0.8 * r * Math.sin(a);
      // Use Float32 to match the upstream .dat input representation.
      points[index++] = plane === 'sagittal' ? z : x;
      points[index++] = plane === 'coronal' ? z : y * c - z * s;
      points[index++] =
        plane === 'sagittal' ? x : plane === 'coronal' ? y : y * s + z * c;
    }
  }
  return { counts, points };
}

// Padding changes, the object and its world coordinates do not. Occupancy and
// output size are constant, so this measures the cost of a larger volume.
export function paddedVolume(side) {
  const mid = side / 2;
  const data = new Uint8Array(side ** 3);
  for (let z = -16; z <= 16; z++) {
    for (let y = -20; y <= 20; y++) {
      for (let x = -24; x <= 24; x++) {
        if ((x / 24) ** 2 + (y / 20) ** 2 + (z / 16) ** 2 <= 1) {
          data[(mid + z) * side ** 2 + (mid + y) * side + mid + x] = 1;
        }
      }
    }
  }
  return { ...grid([side, side, side], [-mid, -mid, -mid]), data, iso: [1] };
}

// The same 100 disconnected cubes on every run. Only their labels change.
export function labeledVolume(labels) {
  const side = 96;
  const data = new Uint8Array(side ** 3);
  for (let i = 0; i < 100; i++) {
    const start = (3 + Math.floor(i / 10) * 9) * side + 3 + (i % 10) * 9;
    for (let z = 45; z < 50; z++) {
      for (let y = 0; y < 5; y++) {
        const k = start + z * side ** 2 + y * side;
        data.fill(1 + (i % labels), k, k + 5);
      }
    }
  }
  const iso = Array.from({ length: labels }, (_, i) => i + 1);
  return { ...grid([side, side, side]), data, iso };
}

// Half-integer boundaries make inclusion unambiguous at voxel centers.
// Expected foreground is computed analytically, independent of PolySeg.
export function hollowSlice() {
  const rect = (lo, hi) => [
    [lo, lo, 0],
    [hi, lo, 0],
    [hi, hi, 0],
    [lo, hi, 0],
  ];
  const contours = [
    { polyline: rect(4.5, 36.5), holesPolyline: [rect(12.5, 28.5)] },
    { polyline: rect(42.5, 50.5) },
  ].map((item) => ({ ...item, isClosed: true, referencedImageId: 'plane' }));
  const expected = new Uint8Array(64 * 64);
  for (let i = 0; i < expected.length; i++) {
    const x = i % 64;
    const y = Math.floor(i / 64);
    const inside = (lo, hi) => x >= lo && x <= hi && y >= lo && y <= hi;
    if ((inside(5, 36) && !inside(13, 28)) || inside(43, 50)) expected[i] = 1;
  }
  const volume = { ...grid([64, 64, 1]), scalarData: new Uint8Array(64 * 64) };
  const shared = {
    segmentIndices: [1],
    annotationUIDsInSegmentMap: new Map([[1, contours]]),
  };
  return {
    volume: { ...shared, ...volume },
    stack: { ...shared, segmentationsInfo: new Map([['plane', volume]]) },
    mask: { ...grid([64, 64, 1]), data: expected },
  };
}

// Extrude the analytic mask to obtain one object with a through-hole and
// a second isolated object. Anisotropic spacing tests world-space geometry.
export function hollowVolume() {
  const { mask } = hollowSlice();
  const data = new Uint8Array(64 * 64 * 16);
  for (let z = 3; z < 13; z++) data.set(mask.data, z * mask.data.length);
  return {
    ...grid([64, 64, 16], [-12, 3, 25]),
    spacing: [0.75, 0.75, 2.5],
    data,
    iso: [1],
  };
}
