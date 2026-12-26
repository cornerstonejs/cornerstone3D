// The host accepts only the current run's random token, which the runner puts
// in the page's query. Transfer individual frames so a slow device never
// needs a second copy of the full study.
export async function upload(report) {
  const token = new URLSearchParams(location.search).get('capture');
  if (!/^[0-9a-f]{32}$/.test(token ?? '')) return;
  const prefix = '/capture/' + token + '/';
  async function send(key, body) {
    const result = await fetch(prefix + key, { method: 'POST', body });
    if (!result.ok) throw Error('Capture upload failed for ' + key);
  }
  await send('report', JSON.stringify(report));
  for (const key of Object.keys(window.shots)) {
    const raw = atob(window.shots[key]);
    const data = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
    await send(key, data);
    delete window.shots[key];
  }
  await send('done', '');
}
