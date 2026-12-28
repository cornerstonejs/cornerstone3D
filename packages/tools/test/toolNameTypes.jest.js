import { readdirSync, readFileSync } from 'fs';
import { join, relative, resolve } from 'path';
import { describe, expect, it } from '@jest/globals';

const src = resolve(__dirname, '../src');

/** The lines of the source that declare a static toolName. */
function declarations(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);

    if (entry.isDirectory()) {
      return declarations(path);
    }

    return entry.name.endsWith('.ts')
      ? [
          ...readFileSync(path, 'utf8').matchAll(
            /^\s*(?:public\s+)?static\s+(?:override\s+)?(?:readonly\s+)?toolName\b.*$/gm
          ),
        ].map(([line]) => ({ file: relative(src, path), line: line.trim() }))
      : [];
  });
}

describe('the static toolName of the tools', () => {
  /** Without a type or a value the published declaration of the tool says any. */
  it('has a type or a value in every class', () => {
    const found = declarations(src);

    expect(found.length).toBeGreaterThan(60);
    expect(found.filter(({ line }) => /toolName\s*;/.test(line))).toEqual([]);
  });
});
