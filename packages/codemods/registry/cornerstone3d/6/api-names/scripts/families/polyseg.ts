import { definitionAt } from '../lib.ts';
import { noteRewritten } from '../rules.ts';
import type { Run, Rules } from '../rules.ts';

export const rules: Rules = {};

/** Keep the local name, entry point and quote style of each ICR import. */
export function rewrite(run: Run) {
  const oldName = '@icr/polyseg-wasm';
  if (!run.rootNode.text().includes(oldName)) return;

  for (const node of run.rootNode.findAll({
    rule: {
      any: [
        { kind: 'import_statement' },
        { kind: 'export_statement' },
        { kind: 'call_expression' },
      ],
    },
  })) {
    let source = node.field('source');
    if (node.kind() === 'call_expression') {
      const fn = node.field('function');
      if (
        fn?.kind() !== 'import' &&
        (fn?.text() !== 'require' || definitionAt(fn))
      )
        continue;
      source = node
        .field('arguments')
        ?.children()
        .find((child) => child.isNamed());
    }
    if (source?.kind() !== 'string') continue;

    const text = source.text();
    const name = text.slice(1, -1);
    if (
      ![
        oldName,
        oldName + '/js',
        oldName + '/wasm',
        oldName + '/wasm?url',
      ].includes(name)
    )
      continue;

    if (
      run.edits.add(
        source.replace(text.replace(oldName, '@cornerstonejs/polyseg-wasm'))
      )
    ) {
      noteRewritten(run, 'PolySeg package import', source);
    }
  }
}
