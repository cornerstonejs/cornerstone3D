// Optional input from tests/fixtures/planarRenderingFixture. Download and
// decode once, outside every benchmark. Keep only the ordered voxel bytes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import charls from '@cornerstonejs/codec-charls/decodewasmjs';

const {
  values: { pet, out },
} = parseArgs({
  options: { pet: { type: 'boolean' }, out: { type: 'string' } },
});
const output = out ?? 'dist/reslice-benchmark/' + (pet ? 'pet.f32' : 'ct.i16');
const width = pet ? 128 : 512;
const root = 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb';
const study =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';
const series = pet
  ? '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015'
  : '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561';
const base = root + '/studies/' + study + '/series/' + series;
const sha256 = pet
  ? 'a52a2bade590c7aef1646c727a72290498ce5f126431298903912376ee4b4851'
  : '1f36ed6c44c3d6d81106d8528fbc71673fa929c7f20dbc560e421f130243262e';

async function get(path) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw Error(response.status + ' fetching ' + path);
  return response;
}
const frames = await (await get('/metadata')).json();
assert.equal(frames.length, 135);
const z = (frame) => frame['00200032'].Value[2];
frames.sort((a, b) => z(a) - z(b));
const size = width * width;
const Output = pet ? Float32Array : Int16Array;
const data = new Output(size * frames.length);
const require = createRequire(import.meta.url);
const codec = await charls({
  wasmBinary: readFileSync(
    require.resolve('@cornerstonejs/codec-charls/decodewasm')
  ),
});
const decoder = new codec.JpegLSDecoder();
let next = 0;
async function download() {
  while (next < frames.length) {
    const i = next++;
    const frame = frames[i];
    const uid = frame['00080018'].Value[0];
    const response = await get('/instances/' + uid + '/frames/1');
    const part = Buffer.from(await response.arrayBuffer());
    const start = part.indexOf('\r\n\r\n') + 4;
    const end = part.lastIndexOf('\r\n--');
    assert.ok(
      start >= 4 && end > start && part.readUInt16BE(start) === 0xffd8,
      'Expected multipart JPEG-LS frame'
    );
    decoder.getEncodedBuffer(end - start).set(part.subarray(start, end));
    decoder.decode();
    const voxels = decoder.getDecodedBuffer();
    assert.equal(voxels.byteLength, size * 2);
    const pixels = new Int16Array(voxels.buffer, voxels.byteOffset, size);
    if (pet) {
      // The PET series has a different rescale slope for every frame.
      const slope = frame['00281053'].Value[0];
      const intercept = frame['00281052'].Value[0];
      for (let j = 0; j < size; j++)
        data[i * size + j] = pixels[j] * slope + intercept;
    } else {
      data.set(pixels, i * size);
    }
  }
}
await Promise.all(Array.from({ length: 6 }, download));
decoder.delete();
assert.equal(createHash('sha256').update(data).digest('hex'), sha256);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, data);
console.log('Verified', pet ? 'PET' : 'CT', sha256, output);
