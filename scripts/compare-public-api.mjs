/**
 * Compare installed declarations with the packages built by build:esm.
 * Run from the workspace root with the path to an installed node_modules.
 * This is a review inventory. A changed printed signature can be compatible.
 * Unchanged declarations cannot prove runtime compatibility.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const [installed, ...requested] = process.argv.slice(2);
if (!installed)
  throw new Error(
    'Usage: node scripts/compare-public-api.mjs <old node_modules> [core tools ...]'
  );
const names = requested.length ? requested : ['core', 'tools'];

function inventory(directory) {
  const { types, name, version } = JSON.parse(
    readFileSync(resolve(directory, 'package.json'), 'utf8')
  );
  const root = resolve(directory, types);
  const program = ts.createProgram([root], {
    types: [],
    module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
  });
  const entry = program.getSourceFile(root);
  if (!entry) throw new Error(`Build or install ${root} first`);
  const checker = program.getTypeChecker();
  const api = new Map();
  const flags =
    ts.TypeFormatFlags.NoTruncation |
    ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
  const path = (prefix, key) => (prefix ? prefix + '.' + key : key);

  function visit(key, symbol, parents) {
    if (symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    if (parents.has(symbol)) return;
    const next = new Set(parents).add(symbol);
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (!declaration) throw new Error(`Unresolved export ${key} in ${name}`);
    if (symbol.flags & ts.SymbolFlags.Module) {
      api.set(key, 'namespace');
      for (const child of checker.getExportsOfModule(symbol)) {
        visit(path(key, child.name), child, next);
      }
      return;
    }

    const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
    // Cover methods declared on each exported class once. A subclass does
    // not get a duplicate row for each member inherited from its base.
    if (ts.isClassDeclaration(declaration)) {
      api.set(key, 'class');
      const instance = checker.getDeclaredTypeOfSymbol(symbol);
      for (const [owner, prefix] of [
        [type, key],
        [instance, key + '.prototype'],
      ]) {
        for (const member of owner.getProperties()) {
          const decl = member.valueDeclaration ?? member.declarations?.[0];
          if (
            decl?.parent !== declaration ||
            member.name === 'prototype' ||
            member.name.startsWith('#') ||
            ts.getCombinedModifierFlags(decl) &
              (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)
          )
            continue;
          visit(path(prefix, member.name), member, next);
        }
      }
      return;
    }
    if (ts.isEnumDeclaration(declaration)) {
      api.set(key, 'enum');
      for (const item of declaration.members) {
        api.set(
          path(key, item.name.getText()),
          String(checker.getConstantValue(item))
        );
      }
      return;
    }
    if (symbol.flags & ts.SymbolFlags.Type) {
      // Count public type names. Do not recursively expand structural types.
      api.set(key, 'type');
      return;
    }
    if (type.getCallSignatures().length) {
      api.set(
        key,
        type
          .getCallSignatures()
          .map((sig) =>
            checker.signatureToString(
              sig,
              declaration,
              flags,
              ts.SignatureKind.Call
            )
          )
          .join(' | ')
      );
      return;
    }
    // Include namespace-like object exports such as annotation.state.
    if (declaration.type && ts.isTypeLiteralNode(declaration.type)) {
      api.set(key, 'object');
      for (const member of type.getProperties())
        visit(path(key, member.name), member, next);
      return;
    }
    api.set(key, checker.typeToString(type, declaration, flags));
  }

  for (const symbol of checker.getExportsOfModule(
    checker.getSymbolAtLocation(entry)
  )) {
    visit(symbol.name, symbol, new Set());
  }
  return { name, version, api };
}

for (const dir of names) {
  const before = inventory(resolve(installed, '@cornerstonejs', dir));
  const after = inventory(resolve('packages', dir));
  if (before.name !== after.name) throw new Error(`Package mismatch in ${dir}`);
  const all = Array.from(
    new Set([...before.api.keys(), ...after.api.keys()])
  ).sort();
  const counts = { added: 0, removed: 0, changed: 0, same: 0 };
  for (const name of all) {
    const old = before.api.get(name),
      current = after.api.get(name);
    const status =
      old === undefined
        ? 'added'
        : current === undefined
          ? 'removed'
          : old === current
            ? 'same'
            : 'changed';
    counts[status]++;
    if (status !== 'same') {
      console.log([dir, status, name, old ?? '', current ?? ''].join('\t'));
    }
  }
  console.error(
    before.name,
    before.version,
    before.api.size,
    '→ build',
    after.api.size,
    counts
  );
}
