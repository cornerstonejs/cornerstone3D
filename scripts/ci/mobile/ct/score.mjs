// Independent CPU reference for the fixed, centered NLST fixture. Do not
// use the viewport's transforms to compute the reference for that viewport.
const side = 512,
  pitch = 0.742188,
  dz = 2,
  slices = 65;
const plane = side * side;
const clamp = (value, last) => Math.max(0, Math.min(last, value));
const round = (n) => Number(n.toFixed(5));
const chroma = (pixels, i) =>
  Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) -
  Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
const mix = (a, b, t) => a + (b - a) * t;

// Axial at slice 32. Sagittal at column 155, with +Z up. The sagittal
// image occupies only part of the square viewport, leaving black bars.
function compare({ data, width, height }, source, sagittal, mask) {
  const levels = new Set();
  let samples = 0,
    error = 0,
    expected = 0,
    painted = 0,
    hits = 0,
    colorError = 0;
  const rowStep = sagittal ? plane : side;
  const columnStep = sagittal ? side : 1;
  const base = sagittal ? 155 : 32 * plane;
  const rows = sagittal ? slices : side;
  for (let y = 0; y < height; y++) {
    const raw = sagittal
      ? 32 + ((0.5 - (y + 0.5) / height) * side * pitch) / dz
      : ((y + 0.5) * side) / height - 0.5;
    const inside = raw >= -0.5 && raw < rows - 0.5;
    const v = clamp(raw, rows - 1);
    const y0 = Math.floor(v),
      y1 = Math.min(y0 + 1, rows - 1);
    for (let x = 0; x < width; x++) {
      const u = clamp(((x + 0.5) * side) / width - 0.5, side - 1);
      const i = (y * width + x) * 4;
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      if (mask) {
        const label = inside
          ? source[base + Math.round(v) * rowStep + Math.round(u) * columnStep]
          : 0;
        const displayed = chroma(data, i) > 24 ? (b > r ? 1 : 2) : 0;
        if (label) expected++;
        if (displayed) painted++;
        if (label && label === displayed) {
          hits++;
          // Chroma is independent of the underlying gray value. The
          // reference palette at 55% opacity has these channel differences.
          colorError +=
            label === 1
              ? Math.abs(b - r - 125) + Math.abs(g - r - 115)
              : Math.abs(r - b - 123) + Math.abs(g - b - 61);
        }
        continue;
      }
      if (!inside) continue;
      const x0 = Math.floor(u),
        x1 = Math.min(x0 + 1, side - 1);
      const a = base + y0 * rowStep,
        c = base + y1 * rowStep;
      const hu = mix(
        mix(source[a + x0 * columnStep], source[a + x1 * columnStep], u - x0),
        mix(source[c + x0 * columnStep], source[c + x1 * columnStep], u - x0),
        v - y0
      );
      const gray = clamp(((hu + 1000) * 255) / 1500, 255);
      error += Math.abs(r - gray) + Math.abs(g - gray) + Math.abs(b - gray);
      samples++;
      levels.add(g);
    }
  }
  return mask
    ? {
        dice: round((2 * hits) / (expected + painted)),
        expected,
        painted,
        colorError: round(colorError / Math.max(hits, 1)),
      }
    : { levels: levels.size, meanError: round(error / (3 * samples)) };
}
function delta(a, b) {
  let changed = 0,
    outside = 0;
  const width = a.width;
  if (width !== b.width || a.height !== b.height)
    throw Error('Frame size changed');
  for (let i = 0; i < a.data.length; i += 4) {
    const d =
      Math.abs(a.data[i] - b.data[i]) +
      Math.abs(a.data[i + 1] - b.data[i + 1]) +
      Math.abs(a.data[i + 2] - b.data[i + 2]);
    if (d <= 60) continue;
    changed++;
    const x = ((((i / 4) % width) + 0.5) * 288) / width;
    const y = ((Math.floor(i / 4 / width) + 0.5) * 288) / a.height;
    if (x < 118 || x > 170 || y < 81 || y > 105) outside++;
  }
  return { changed, outside };
}
export function score(frame, ct, labels, report, { pilot = false } = {}) {
  const errors = [],
    metrics = {};
  // Released 5.29.5 draws the same study as a baseline. It is held to the
  // same CT and label geometry. Its own behavior is not a device fault: it
  // blends the fill more lightly, has no smooth edges or eye on the source,
  // writes the brush preview into the labelmap, and an undo there brings back
  // preview voxels that reject no longer removes.
  const released = report.version === 'v5';
  const full = !pilot && !released;
  function check(ok, why) {
    if (!ok) errors.push(why);
  }
  const { shots } = report;
  check(report.done && !report.errors?.length, 'incomplete or failed study');
  const beforeEqual = (a, b) => frame(a).data.equals(frame(b).data);
  const baseline = frame('ct');
  for (const key of ['ct', 'sagittalCT']) {
    const c = compare(frame(key), ct, key === 'sagittalCT', false);
    metrics[key] = c;
    check(
      c.levels >= 128 && c.meanError < 8,
      key + ' contrast or source mismatch'
    );
  }
  const peers = report.panes === 4;
  for (const key of [
    'plain',
    'reference',
    ...(!pilot ? ['plainAfterEdit'] : []),
    ...(peers ? ['peerCT'] : []),
  ]) {
    const other = frame(key);
    check(
      baseline.data.equals(other.data) && shots[key].colored === 0,
      key + ' changed the plain pane'
    );
  }
  check(shots.outline.colored > 80, 'outline absent');
  for (const key of [
    'fill',
    'sagittal',
    ...(full || shots.smooth ? ['smooth'] : []),
    ...(full ? ['isolated'] : []),
    ...(peers ? ['peerFill'] : []),
  ]) {
    const m = compare(frame(key), labels, key === 'sagittal', true);
    metrics[key] = m;
    check(m.dice > 0.99 && m.painted > 1000, key + ' label position');
    if (!released) check(m.colorError < 8, key + ' label colors');
  }
  if (full) {
    const samples = Object.values(shots)
      .map((s) => s.memory)
      .filter(Boolean);
    if (samples.length) {
      metrics.gpuLedgerPeakBytes = Math.max(...samples.map((s) => s.pageBytes));
      check(
        samples.every(
          (s) =>
            Number.isFinite(s.pageBytes) &&
            s.pageBytes >= 0 &&
            (!s.hard || s.pageBytes <= s.limitBytes)
        ),
        'reported GPU budget exceeded'
      );
    }
    check(
      beforeEqual('before', 'restored'),
      'reject did not restore the baseline'
    );
    check(
      shots.isolated.gray === 0,
      'source still visible with the eye closed'
    );
    for (const k of ['fill', 'sagittal']) {
      const plan = shots[k].plan;
      check(
        ['source', 'overlay'].every((role) =>
          plan.some(
            (x) =>
              x.role === role &&
              x.draw === (report.renderBackend === 'cpu' ? 'canvas' : 'webgl')
          )
        ),
        k + ' renderer'
      );
      // The mask in this fixture is a stack of axial frames. The CT's
      // texture choice does not change how the mask's plane is prepared.
      check(
        plan.find((x) => x.role === 'overlay')?.reslice ===
          (k === 'sagittal' ? 'gather' : 'none'),
        k + ' mask reslice'
      );
    }
    check(
      report.accepted && report.undone && report.rejected,
      'action refused'
    );
  }
  check(
    report.preview && report.canUndo && (released || report.restoredPreview),
    'preview lifecycle'
  );
  const before = frame('before');
  for (const key of ['before', 'preview', 'accepted', 'undo', 'restored']) {
    const s = shots[key];
    const pending = key === 'preview' || key === 'undo';
    check(
      released
        ? key !== 'before' || s.changed === 0
        : (key === 'accepted' || s.changed === 0) &&
            (pilot || (!s.stray && s.pending === pending)),
      key + ' stored labels or preview'
    );
    const d = delta(before, frame(key));
    metrics[key] = d;
    if (released && key === 'restored') continue;
    const edited = pending || key === 'accepted';
    const footprint = shots.accepted.changed * (before.width / 512) ** 2;
    check(
      !d.outside &&
        (edited
          ? d.changed > footprint * 0.9 && d.changed < footprint * 1.1
          : !d.changed),
      key + ' paint footprint'
    );
  }
  check(
    shots.accepted.changed > 1500 && shots.accepted.changed < 1800,
    'stored brush size'
  );
  check(beforeEqual('preview', 'undo'), 'undo did not restore preview');
  if (peers) {
    check(
      !delta(frame('peerAccepted'), frame('accepted')).changed,
      'missing accepted edit in peer'
    );
    check(
      !delta(frame('peerPreview'), frame('preview')).changed,
      'missing preview in peer'
    );
    check(
      !delta(frame('peerUndo'), frame('undo')).changed,
      'missing reopened preview in peer'
    );
    check(!delta(frame('peerRestored'), before).changed, 'peer did not reset');
  }
  return { metrics, errors };
}
