const { BROWSERSTACK_USERNAME: user, BROWSERSTACK_ACCESS_KEY: key } = process.env;
if (!user || !key) throw Error('Missing BrowserStack credentials');
export const headers = {
  Authorization: 'Basic ' + Buffer.from(user + ':' + key).toString('base64'),
  'Content-Type': 'application/json',
};
async function get(name) {
  const res = await fetch('https://api.browserstack.com/automate/' + name + '.json', {headers, signal: AbortSignal.timeout(20000)});
  console.log(name, res.status);
  if (!res.ok) throw Error('BrowserStack API unavailable');
  return res.json();
}
const plan = await get('plan');
console.log('parallel sessions allowed', Number(plan.parallel_sessions_max_allowed));
export const devices = (await get('browsers')).filter(d => /iPhone 1[56]$|iPad Pro|Pixel [89]$|Galaxy S2[45]$/.test(d.device));
for (const {device,os_version} of devices) {
  if (/^[\w ().-]+$/.test(device) && /^[0-9.]+$/.test(os_version)) console.log(device, os_version);
}
