// Reads the vertex probe's report. Layout A is how vtk.js lays out an image
// quad; B is A with the padding Cornerstone adds to every vertex buffer; D
// takes the texture coordinate from the position instead.
export function probeVerdict(report) {
  if (report.errors?.length) return 'not run: ' + report.errors.join('; ');
  const ok = Object.fromEntries(
    (report.variants ?? []).map((v) => [v.name, v.ok])
  );
  const names = ['A', 'B', 'C', 'D', 'E'];
  if (!names.every((name) => name in ok)) return 'incomplete';
  const layouts = names
    .map((name) => name + (ok[name] ? ' right' : ' wrong'))
    .join(', ');
  if (ok.A) return layouts + ': this device reads every vertex';
  if (ok.B)
    return layouts + ': the device drops the last vertex; padding is enough';
  if (ok.D)
    return (
      layouts +
      ': padding is not enough; the backup fix is needed (texture coordinate from the position)'
    );
  return layouts + ': a fault that neither padding nor the position avoids';
}
