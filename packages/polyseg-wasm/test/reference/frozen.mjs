import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const original = JSON.parse(
  readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8')
);
