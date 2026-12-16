// Match exact phone families. The S24 Ultra, for example, can exercise a
// different GPU than the S24. Record the actual GL renderer on every run.
const phones = {
  iphone: /\biPhone 16$/,
  pixel: /\bPixel 9$/,
  galaxy: /\bGalaxy S24$/,
};
const extended = {
  ipad: /\biPad Pro\b/,
  galaxyM32: /\bGalaxy M32$/,
  pixel6: /\bPixel 6$/,
};
export function devicePlan(catalog, includeTablets = false) {
  return Object.entries(
    includeTablets ? { ...phones, ...extended } : phones
  ).map(([id, re]) => {
    const choice = catalog
      .filter((d) => re.test(d.device) && /^(?:\d+\.)?\d+$/.test(d.os_version))
      .sort((a, b) => parseFloat(b.os_version) - parseFloat(a.os_version))[0];
    const apple = id === 'iphone' || id === 'ipad';
    return {
      id,
      device: choice?.device,
      osVersion: choice?.os_version,
      browser: apple ? 'safari' : 'chrome',
      tablet: id === 'ipad',
      cases: includeTablets
        ? ['synthetic', 'auto', 'canvas', '2d', '3d']
        : ['synthetic', 'auto'],
    };
  });
}
export function capacity(plan) {
  const {
    parallel_sessions_max_allowed: limit,
    parallel_sessions_running: inUse,
  } = plan;
  return (
    Number.isInteger(limit) &&
    limit > 0 &&
    Number.isInteger(inUse) &&
    inUse >= 0 &&
    limit > inUse
  );
}

export function category(e) {
  return e?.name === 'TimeoutError' ? 'timeout' : 'unavailable';
}
