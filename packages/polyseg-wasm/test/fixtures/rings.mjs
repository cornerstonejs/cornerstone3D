// No random seeds, patient data or downloads. All geometry is in millimeters.
export const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];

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
