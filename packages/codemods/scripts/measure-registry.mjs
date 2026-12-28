import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  defaultRegistry,
  METRICS,
  packageRoot,
  runSteps,
  selectSteps,
  sourceFiles,
  summarize,
  unifiedDiff,
} from './run-registry.mjs';

/**
 * Measures the Cornerstone3D 6.0 codemod on real code: the examples of a
 * 5.x commit of this repository, or an OHIF checkout. See `--help` and the
 * section "Measure" of the README of this package.
 */

const repoRoot = resolve(packageRoot, '../..');

/**
 * The 5.x names that 6.0 removes or renames, by family, as patterns; a site
 * is one match in a file, outside comment lines. They are the patterns of
 * the measures of 19 to 21 November 2026 (lanes S6A to C2), unchanged, so
 * that the numbers compare.
 */
const SITE_PATTERNS = {
  'viewport types':
    /ViewportType\.(STACK|ORTHOGRAPHIC|PERSPECTIVE|PLANAR_NEXT|VOLUME_3D_NEXT|VIDEO_NEXT|WHOLE_SLIDE_NEXT|ECG_NEXT)\b/g,
  'types and classes':
    /\bTypes\.I(Stack|Volume|BaseVolume|Video|WSI|ECG|Generic)Viewport\b|\b(StackViewport|BaseVolumeViewport|LegacyVolumeViewport3D|GenericVolumeViewport3D|VideoGenericViewport|WSIGenericViewport|ECGGenericViewport)\b|\bVolumeViewport\b(?!3D)/g,
  events:
    /\b(STACK_NEW_IMAGE|VOLUME_NEW_IMAGE|IMAGE_LOAD_ERROR|PRE_STACK_NEW_IMAGE|STACK_VIEWPORT_SCROLL|PRESET_MODIFIED|ACTORS_CHANGED|CLIPPING_PLANES_UPDATED|StackNewImageEvent|VolumeNewImageEvent)\w*/g,
  settings:
    /\b(useGenericViewport|getUseGenericViewport|useCPURendering|setUseCPURendering|resetUseCPURendering|getShouldUseCPURendering)\b/g,
  data: /\.(setStack|setVolumes|addVolumes|setVideo|setEcg|setWSI|setDataIds|setDataList)\(|\b(setVolumesForViewports|addVolumesToViewports|convertStackToVolumeViewport|convertVolumeToStackViewport)\(/g,
  members:
    /\.(setProperties|getProperties|resetProperties|resetCamera|getCamera|setCamera|getViewPresentation|setViewPresentation|setBlendMode|getBlendMode|setSlabThickness|getSlabThickness|flip|jumpToWorld|getActor|getActorUIDs|getActorByIndex|getAllVolumeIds|getBounds|getCornerstoneImage|getIntensityFromWorld|isInAcquisitionPlane|getSliceViewInfo|getCurrentSlicePixelData|setDefaultProperties|togglePlayPause|setChannelVisibility|setFrameRange|getTargetImageIdIndex|resetCameraForResize|setAverageWhite)\(|\.(isDisabled|modality)\b/g,
};

/**
 * The legacy names whose rewrites the OHIF dry run of 20 November 2026 (lane
 * Q5) counted, by kind: the matches on removed lines of the diff less those
 * on added lines.
 */
const OHIF_KINDS = [
  ['Types.IStackViewport', /\bIStackViewport\b/g],
  ['Types.IVolumeViewport', /\bIVolumeViewport\b/g],
  ['Types.IBaseVolumeViewport', /\bIBaseVolumeViewport\b/g],
  ['Types.IECGViewport', /\bIECGViewport\b/g],
  ['BaseVolumeViewport (import)', /\bBaseVolumeViewport\b(?!\))/g],
  ['ViewportType.*_NEXT', /\b(PLANAR|VOLUME_3D|VIDEO|WHOLE_SLIDE|ECG)_NEXT\b/g],
  ['ViewportType.STACK', /ViewportType\.STACK\b/g],
  ['ViewportType.ORTHOGRAPHIC', /ViewportType\.ORTHOGRAPHIC\b/g],
  ['Events.STACK_NEW_IMAGE', /\bSTACK_NEW_IMAGE\b/g],
  ['Events.VOLUME_NEW_IMAGE', /\bVOLUME_NEW_IMAGE\b/g],
  ['Events.IMAGE_LOAD_ERROR', /\bIMAGE_LOAD_ERROR\b/g],
  ['setUseCPURendering', /\bsetUseCPURendering\(/g],
  ['getShouldUseCPURendering', /\bgetShouldUseCPURendering\(/g],
  ['setStack', /\.setStack\(/g],
  ['setEcg', /\.setEcg\(/g],
  ['setCamera({ flip })', /\.setCamera\(\{ flip/g],
  ['resetCamera', /\.resetCamera\(/g],
  ['getAllVolumeIds', /\.getAllVolumeIds\(/g],
];

/** The extensions of the files whose sites the examples measure counts. */
const MEASURED_FILE = /\.(ts|tsx|js)$/;

/**
 * Returns a text without its comment lines.
 */
function codeText(text = '') {
  return text
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n');
}

/**
 * Counts the sites of each family of `SITE_PATTERNS` in a text.
 */
function countSites(text) {
  return Object.fromEntries(
    Object.entries(SITE_PATTERNS).map(([family, pattern]) => [
      family,
      (text.match(pattern) ?? []).length,
    ])
  );
}

/**
 * Returns the hunks of a line diff of two texts: the start and the length
 * of each changed range, old and new.
 */
function hunks(before, after) {
  const scratch = join(tmpdir(), `codemod-hunks-${process.pid}`);

  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, 'a'), before);
  writeFileSync(join(scratch, 'b'), after);

  const { stdout } = spawnSync(
    'diff',
    ['-U0', join(scratch, 'a'), join(scratch, 'b')],
    { encoding: 'utf8', maxBuffer: 1 << 28 }
  );

  rmSync(scratch, { recursive: true, force: true });

  return [
    ...stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm),
  ].map((match) => ({
    oldStart: Number(match[1]),
    oldLines: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newLines: match[4] === undefined ? 1 : Number(match[4]),
  }));
}

/**
 * Returns a message of the type checker with the path of a checked tree, as
 * given and as the file system resolves it, replaced by `<tree>`: the type
 * checks of the input and of the output name their own tree, and an error
 * that names a type of the tree is the same error in both.
 */
function treeMessage(message, tree) {
  return [realpathSync(tree), tree].reduce(
    (text, root) => text.split(root).join('<tree>'),
    message
  );
}

/**
 * Returns the files with a syntax error, each with its first message, read
 * from a map of path to text with the TypeScript parser of this repository:
 * a `.ts` file as TypeScript, any other as TSX.
 */
function syntaxErrors(texts, files) {
  const ts = createRequire(join(repoRoot, 'package.json'))('typescript');
  const broken = new Map();

  for (const path of files) {
    const text = texts.get(path);

    if (text === undefined) {
      continue;
    }

    const kind = /\.(m|c)?ts$/.test(path)
      ? ts.ScriptKind.TS
      : ts.ScriptKind.TSX;
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
      kind
    );

    if (source.parseDiagnostics.length) {
      broken.set(
        path,
        ts.flattenDiagnosticMessageText(
          source.parseDiagnostics[0].messageText,
          '\n'
        )
      );
    }
  }

  return broken;
}

/**
 * Type checks the examples of a tree against the sources of this checkout:
 * the examples are copied into `<work>/tc-<name>` in the layout of the
 * repository, with `utils` linked to the checkout, so that their relative
 * imports of `utils/demo` resolve. Writes `<name>.tsc.log` and returns every
 * error in an example file.
 */
function typecheckExamples(work, tree, name) {
  const tc = join(work, `tc-${name}`);

  rmSync(tc, { recursive: true, force: true });
  mkdirSync(tc, { recursive: true });
  cpSync(join(tree, 'packages'), join(tc, 'packages'), { recursive: true });
  symlinkSync(join(repoRoot, 'utils'), join(tc, 'utils'));

  const packages = (name) => [`${name}/src`];
  const tsconfig = {
    extends: join(repoRoot, 'tsconfig.json'),
    compilerOptions: {
      noEmit: true,
      declaration: false,
      incremental: false,
      baseUrl: join(repoRoot, 'packages'),
      typeRoots: [join(repoRoot, 'node_modules/@types')],
      paths: {
        '@cornerstonejs/metadata': packages('metadata'),
        '@cornerstonejs/metadata/*': ['metadata/src/*'],
        '@cornerstonejs/utils': packages('utils'),
        '@cornerstonejs/utils/*': ['utils/src/*'],
        '@cornerstonejs/core': packages('core'),
        '@cornerstonejs/core/*': ['core/src/*'],
        '@cornerstonejs/tools': packages('tools'),
        '@cornerstonejs/tools/*': ['tools/src/*'],
        '@cornerstonejs/dicom-image-loader': packages('dicomImageLoader'),
        '@cornerstonejs/nifti-volume-loader': packages('nifti-volume-loader'),
        '@cornerstonejs/ai': packages('ai'),
        '@cornerstonejs/labelmap-interpolation': packages(
          'labelmap-interpolation'
        ),
        '@cornerstonejs/polymorphic-segmentation': packages(
          'polymorphic-segmentation'
        ),
        '@cornerstonejs/adapters': packages('adapters'),
        '*': [join(repoRoot, 'node_modules/*')],
      },
    },
    include: [
      join(tc, 'packages/*/examples/**/*'),
      join(repoRoot, 'utils/demo/**/*'),
    ],
    exclude: [
      join(repoRoot, 'node_modules'),
      join(repoRoot, 'packages/**/dist'),
      join(repoRoot, 'packages/docs'),
    ],
  };

  writeFileSync(join(tc, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2));

  const result = spawnSync(
    join(repoRoot, 'node_modules/.bin/tsc'),
    ['-p', join(tc, 'tsconfig.json'), '--pretty', 'false'],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 }
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;

  writeFileSync(join(work, `${name}.tsc.log`), output);

  const errors = [];

  for (const line of output.split('\n')) {
    const match = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line);
    const path = match ? resolve(repoRoot, match[1]) : '';

    if (match && path.startsWith(`${join(tc, 'packages')}/`)) {
      errors.push({
        file: relative(tc, path),
        line: Number(match[2]),
        column: Number(match[3]),
        code: match[4],
        message: treeMessage(match[5], tc),
      });
    }
  }

  return errors;
}

/**
 * Tells whether a type error on a changed line is at a site that a step
 * left and reported: a name that the message quotes stood in the same hunk
 * before the run, so no step wrote it, and a manual or review entry of the
 * file names it. `(<PlanarViewport>viewport).setStack(ids)` is such a line:
 * the cast was rewritten, the `setStack` was left with a report.
 */
function isAtLeftSite(error, hunk, beforeLines, rules) {
  const names = [
    ...error.message.matchAll(/'([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)'/g),
  ].flatMap((match) => {
    const parts = match[1].split('.');

    return parts.length > 1 ? [match[1], parts[parts.length - 1]] : parts;
  });
  const old = beforeLines
    .slice(hunk.oldStart - 1, hunk.oldStart - 1 + hunk.oldLines)
    .join('\n');

  return names.some((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    return (
      new RegExp(`(^|[^\\w$])${escaped}([^\\w$]|$)`, 'm').test(old) &&
      rules.some((rule) =>
        new RegExp(`(^|[^\\w$])${escaped}([^\\w$]|$)`).test(rule)
      )
    );
  });
}

/**
 * Returns where a line of the output stood in the input: the hunk that holds
 * it, with the range of its old lines, when the run changed the line;
 * otherwise the one old line, moved by the lines that the hunks above it
 * added or removed.
 */
function inputPlace(fileHunks, line) {
  let shift = 0;

  for (const hunk of fileHunks) {
    if (
      hunk.newLines > 0 &&
      line >= hunk.newStart &&
      line < hunk.newStart + hunk.newLines
    ) {
      return {
        hunk,
        from: hunk.oldLines ? hunk.oldStart : hunk.oldStart + 1,
        to: hunk.oldStart + hunk.oldLines - 1,
      };
    }

    const newEnd = hunk.newLines
      ? hunk.newStart + hunk.newLines - 1
      : hunk.newStart;

    if (newEnd >= line) {
      break;
    }

    shift += hunk.newLines - hunk.oldLines;
  }

  return { from: line - shift, to: line - shift };
}

/**
 * Returns the line of the output that a line of an input stood on: a line
 * that a hunk changed gives the first new line of its hunk; another line
 * moves by the lines that the hunks above it added or removed.
 */
function outputLine(fileHunks, line) {
  let shift = 0;

  for (const hunk of fileHunks) {
    if (
      hunk.oldLines > 0 &&
      line >= hunk.oldStart &&
      line < hunk.oldStart + hunk.oldLines
    ) {
      return Math.max(1, hunk.newStart);
    }

    const oldEnd = hunk.oldLines
      ? hunk.oldStart + hunk.oldLines - 1
      : hunk.oldStart;

    if (oldEnd >= line) {
      break;
    }

    shift += hunk.newLines - hunk.oldLines;
  }

  return line + shift;
}

/**
 * Gives each manual and review entry of a run the line of the output that
 * its site is on (`outputLine`): the line of an entry is a line of the input
 * of its step, and the later steps can add or remove lines above it.
 */
function placeEntries(run, entries) {
  const stepIndex = new Map(
    run.results.map((result, index) => [result.step, index])
  );
  const hunksOf = new Map();

  return entries.map((entry) => {
    const input = run.inputs[stepIndex.get(entry.step)]?.get(entry.file);
    const output = run.after.get(entry.file);
    const line = Number(entry.line);

    if (
      entry.metric === METRICS.rewritten ||
      input === undefined ||
      output === undefined ||
      !Number.isFinite(line)
    ) {
      return entry;
    }

    const key = `${entry.step}\n${entry.file}`;

    if (!hunksOf.has(key)) {
      hunksOf.set(key, input === output ? [] : hunks(input, output));
    }

    return { ...entry, outputLine: outputLine(hunksOf.get(key), line) };
  });
}

/**
 * Returns the type errors of the output that the input did not have, in
 * the files that the run changed. An error of the output is old when the
 * input had an error with the same code and message at the same place: on
 * the line that the output line stood on, or, for a changed line, on one of
 * the old lines of its hunk; each error of the input stands for one error
 * of the output. A new error on a changed line is a wrong rewrite or an
 * error at a site that a step left and reported; a new error on another
 * line of the file is `off changed lines`, as the error that a renamed
 * event gives on the line after an untyped listener (`evt => evt.detail`),
 * for a reader to judge. Without the errors of the input every error of a
 * changed line is new, and the other lines are not looked at.
 */
function newTypeErrors(errors, before, after, entries, beforeErrors) {
  const found = [];
  const hunksByFile = new Map();
  const unmatched = new Map();

  for (const error of beforeErrors ?? []) {
    const key = `${error.file}\n${error.code}\n${error.message}`;

    unmatched.set(key, [...(unmatched.get(key) ?? []), error.line]);
  }

  for (const error of errors) {
    const old = before.get(error.file);
    const text = after.get(error.file);

    if (old === undefined || text === undefined || old === text) {
      continue;
    }

    if (!hunksByFile.has(error.file)) {
      hunksByFile.set(error.file, hunks(old, text));
    }

    const place = inputPlace(hunksByFile.get(error.file), error.line);

    if (!place.hunk && !beforeErrors) {
      continue;
    }

    const lines =
      unmatched.get(`${error.file}\n${error.code}\n${error.message}`) ?? [];
    const index = lines.findIndex(
      (line) => line >= place.from && line <= place.to
    );

    if (index !== -1) {
      lines.splice(index, 1);
      continue;
    }

    if (!place.hunk) {
      const reported = entries.some(
        (entry) =>
          entry.file === error.file &&
          entry.outputLine === error.line &&
          (entry.metric === METRICS.manual || entry.metric === METRICS.review)
      );

      found.push({
        ...error,
        kind: 'off changed lines',
        reported,
      });
      continue;
    }

    const rules = entries
      .filter(
        (entry) =>
          entry.file === error.file &&
          (entry.metric === METRICS.manual || entry.metric === METRICS.review)
      )
      .map((entry) => entry.rule);

    found.push({
      ...error,
      kind: isAtLeftSite(error, place.hunk, old.split('\n'), rules)
        ? 'left and reported'
        : 'wrong',
    });
  }

  return found;
}

/**
 * Counts the type errors of the output in the files that the run did not
 * change that the input did not have (by file, line, code and message): a
 * change in one file that breaks another.
 */
function newErrorsInUnchangedFiles(errors, beforeErrors, before, after) {
  const key = (error) =>
    `${error.file}\n${error.line}\n${error.code}\n${error.message}`;
  const old = new Map();

  for (const error of beforeErrors) {
    old.set(key(error), (old.get(key(error)) ?? 0) + 1);
  }

  return errors.filter((error) => {
    if (before.get(error.file) !== after.get(error.file)) {
      return false;
    }

    const count = old.get(key(error)) ?? 0;

    old.set(key(error), count - 1);

    return count <= 0;
  });
}

/**
 * Prints the type errors of a measure: all of the output, the new ones in
 * the changed files by kind with file and line, and the new ones in the
 * other files.
 */
function printTypeErrors(result) {
  const byKind = (kind) =>
    result.newTypeErrors.filter((error) => error.kind === kind);
  const onChanged = result.newTypeErrors.filter(
    (error) => error.kind !== 'off changed lines'
  );

  console.log(
    `  type errors: ${result.typeErrors} (input ${result.inputTypeErrors}); new in the changed files ${result.newTypeErrors.length}: on changed lines ${onChanged.length} (${byKind('left and reported').length} at a site left and reported, ${byKind('wrong').length} wrong), new errors off changed lines ${byKind('off changed lines').length}`
  );

  const offReported = byKind('off changed lines').filter(
    (error) => error.reported
  ).length;

  console.log(
    `    of the new errors off changed lines, ${offReported} on a line with a manual or review entry, ${byKind('off changed lines').length - offReported} on a line with none`
  );

  for (const error of result.newTypeErrors) {
    const where =
      error.kind === 'off changed lines'
        ? error.reported
          ? ', reported on the line'
          : ', no report on the line'
        : '';

    console.log(
      `    ${error.kind}${where}: ${error.file}:${error.line} ${error.code} ${error.message}`
    );
  }

  console.log(
    `  new type errors in files the run did not change: ${result.unchangedFileTypeErrors.length}`
  );

  for (const error of result.unchangedFileTypeErrors) {
    console.log(
      `    ${error.file}:${error.line} ${error.code} ${error.message}`
    );
  }
}

/**
 * Returns the `node_modules` folders of a checkout, relative to it, without
 * those inside another `node_modules`.
 */
function nodeModulesFolders(checkout, folder = '', depth = 0, found = []) {
  if (depth > 5) {
    return found;
  }

  for (const entry of readdirSync(join(checkout, folder), {
    withFileTypes: true,
  })) {
    const path = join(folder, entry.name);

    if (!entry.isDirectory() || entry.name === '.git') {
      continue;
    }

    if (entry.name === 'node_modules') {
      found.push(path);
    } else {
      nodeModulesFolders(checkout, path, depth + 1, found);
    }
  }

  return found;
}

/**
 * The `@cornerstonejs` packages of this repository, by package name and
 * folder, for the paths of a type check.
 */
const CORNERSTONE_PACKAGES = [
  ['core', 'core'],
  ['tools', 'tools'],
  ['metadata', 'metadata'],
  ['utils', 'utils'],
  ['dicom-image-loader', 'dicomImageLoader'],
  ['adapters', 'adapters'],
  ['ai', 'ai'],
  ['labelmap-interpolation', 'labelmap-interpolation'],
  ['polymorphic-segmentation', 'polymorphic-segmentation'],
  ['nifti-volume-loader', 'nifti-volume-loader'],
];

/**
 * Type checks a copy of an OHIF tree against the sources of this checkout:
 * the `node_modules` folders of the OHIF checkout are linked into the copy,
 * and a `tsconfig` that extends OHIF's maps each `@cornerstonejs` package to
 * its `src` here. Returns every error in a file of the tree.
 */
function typecheckOhif(tree, checkout, log) {
  for (const folder of nodeModulesFolders(checkout)) {
    if (!existsSync(join(tree, folder))) {
      mkdirSync(join(tree, folder, '..'), { recursive: true });
      symlinkSync(join(checkout, folder), join(tree, folder));
    }
  }

  const base = JSON.parse(readFileSync(join(tree, 'tsconfig.json'), 'utf8'));
  const paths = { ...(base.compilerOptions?.paths ?? {}) };

  for (const [name, folder] of CORNERSTONE_PACKAGES) {
    paths[`@cornerstonejs/${name}`] = [
      join(repoRoot, 'packages', folder, 'src'),
    ];
    paths[`@cornerstonejs/${name}/*`] = [
      join(repoRoot, 'packages', folder, 'src/*'),
    ];
  }

  writeFileSync(
    join(tree, 'tsconfig.cs3d.json'),
    JSON.stringify(
      {
        extends: './tsconfig.json',
        compilerOptions: {
          noEmit: true,
          emitDeclarationOnly: false,
          declaration: false,
          sourceMap: false,
          paths,
        },
      },
      null,
      2
    )
  );

  const result = spawnSync(
    join(repoRoot, 'node_modules/.bin/tsc'),
    ['-p', 'tsconfig.cs3d.json', '--pretty', 'false'],
    { cwd: tree, encoding: 'utf8', maxBuffer: 1 << 28 }
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const errors = [];

  writeFileSync(`${tree}.tsc.log`, output);

  for (const line of output.split('\n')) {
    const match = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line);

    if (
      match &&
      !match[1].startsWith('/') &&
      !match[1].includes('node_modules')
    ) {
      errors.push({
        file: match[1],
        line: Number(match[2]),
        column: Number(match[3]),
        code: match[4],
        message: treeMessage(match[5], tree),
      });
    }
  }

  log(`  ${errors.length} type errors in ${tree}`);

  return errors;
}

/**
 * Returns the archive of a commit of a git checkout, unpacked into a
 * folder, with only the paths that the pathspecs name.
 */
function archive(checkout, ref, folder, pathspecs = []) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });

  // A file between git and tar, so that neither runs in a shell.
  const tarball = `${folder}.tar`;
  const run = (command, args) => {
    const result = spawnSync(command, args, { encoding: 'utf8' });

    if (result.status !== 0) {
      throw new Error(
        `git archive of ${ref} failed: ${result.stderr || result.error}`
      );
    }
  };

  try {
    run('git', [
      '-C',
      checkout,
      'archive',
      '--format=tar',
      `--output=${tarball}`,
      ref,
      '--',
      ...pathspecs,
    ]);
    run('tar', ['-x', '-f', tarball, '-C', folder]);
  } finally {
    rmSync(tarball, { force: true });
  }
}

/**
 * Returns the folder of a measure, which must lie outside this repository.
 */
function workFolder(value, name) {
  const work = resolve(value ?? join(tmpdir(), name));
  const fromRepo = relative(repoRoot, work);

  if (!fromRepo.startsWith('..')) {
    throw new Error(`The measure folder ${work} is inside the repository`);
  }

  return work;
}

/**
 * Sums the metric entries of one metric: sites and files.
 */
function reportCounts(entries, metric) {
  const list = entries.filter((entry) => entry.metric === metric);

  return {
    sites: list.reduce((sum, entry) => sum + entry.count, 0),
    files: new Set(list.map((entry) => entry.file)).size,
  };
}

/**
 * Writes the diff of a run and returns it.
 */
function writeDiff(work, before, after) {
  const diff = [...after]
    .filter(([path, text]) => before.get(path) !== text)
    .map(([path, text]) => unifiedDiff(path, before.get(path) ?? '', text))
    .join('');

  writeFileSync(join(work, 'diff.patch'), diff);

  return diff;
}

/**
 * Measures the codemod on the examples of a commit of this repository.
 */
function measureExamples(options) {
  const ref = options.ref ?? '7a6af7983';
  const work = workFolder(
    options.work,
    `cs3d-codemod-measure-${ref.replace(/\W/g, '_')}`
  );
  const tree = join(work, 'after');
  const steps = selectSteps(options.steps, options.registry);

  console.log(`Examples of ${ref} into ${work}`);
  rmSync(work, { recursive: true, force: true });
  archive(repoRoot, ref, tree, [':(glob)packages/*/examples/**']);

  const files = sourceFiles(tree).filter((path) => MEASURED_FILE.test(path));

  console.log(`${files.length} example files; steps ${steps.join(', ')}`);

  const run = runSteps(options.registry, steps, tree, (line) =>
    console.log(`  ${line}`)
  );
  const entries = placeEntries(
    run,
    run.results.flatMap((result) =>
      result.metrics.map((entry) => ({ ...entry, step: result.step }))
    )
  );
  const families = {};

  for (const path of files) {
    const input = countSites(codeText(run.before.get(path)));
    const output = countSites(codeText(run.after.get(path)));

    for (const family of Object.keys(SITE_PATTERNS)) {
      families[family] ??= { input: 0, left: 0 };
      families[family].input += input[family];
      families[family].left += output[family];
    }
  }

  const sites = Object.values(families).reduce(
    (sum, row) => sum + row.input,
    0
  );
  const left = Object.values(families).reduce((sum, row) => sum + row.left, 0);
  const syntaxBefore = syntaxErrors(run.before, files);
  const syntaxAfter = syntaxErrors(run.after, files);
  const newSyntax = [...syntaxAfter].filter(
    ([path]) => !syntaxBefore.has(path)
  );

  writeDiff(work, run.before, run.after);

  let typeErrors;
  let beforeErrors;
  let found = [];
  let unchangedFileErrors = [];

  if (!options['skip-typecheck']) {
    console.log(
      'Type check of the input and of the output against this checkout'
    );
    archive(repoRoot, ref, join(work, 'before'), [
      ':(glob)packages/*/examples/**',
    ]);
    beforeErrors = typecheckExamples(work, join(work, 'before'), 'before');
    typeErrors = typecheckExamples(work, tree, 'after');
    found = newTypeErrors(
      typeErrors,
      run.before,
      run.after,
      entries,
      beforeErrors
    );
    unchangedFileErrors = newErrorsInUnchangedFiles(
      typeErrors,
      beforeErrors,
      run.before,
      run.after
    );
  }

  const wrong = found.filter((error) => error.kind === 'wrong');
  const result = {
    input: `examples of ${ref}`,
    registry: options.registry,
    steps,
    files: files.length,
    filesChanged: [...run.after].filter(
      ([path, text]) => run.before.get(path) !== text
    ).length,
    sites,
    rewritten: sites - left,
    left,
    families,
    manual: reportCounts(entries, METRICS.manual),
    review: reportCounts(entries, METRICS.review),
    syntaxErrors: newSyntax.map(([path, message]) => ({ path, message })),
    typeErrors: typeErrors?.length,
    inputTypeErrors: beforeErrors?.length,
    newTypeErrors: found,
    unchangedFileTypeErrors: unchangedFileErrors,
    wrong: wrong.length + newSyntax.length,
    summary: summarize(run.results),
    entries,
  };

  writeFileSync(join(work, 'measure.json'), JSON.stringify(result, null, 2));
  printExamples(result, work);

  return result;
}

/**
 * Prints the numbers of a measure of the examples.
 */
function printExamples(result, work) {
  const percent = result.sites
    ? ((100 * result.rewritten) / result.sites).toFixed(1)
    : '0';

  console.log(`\nMeasure of the ${result.input} (${result.files} files)`);
  console.log(`  files changed: ${result.filesChanged}`);
  console.log(
    `  5.x sites: ${result.sites}; rewritten ${result.rewritten} (${percent}%), left ${result.left}`
  );

  for (const [family, row] of Object.entries(result.families)) {
    console.log(`    ${family}: ${row.input}, left ${row.left}`);
  }

  console.log(
    `  manual: ${result.manual.sites} sites in ${result.manual.files} files`
  );
  console.log(
    `  review: ${result.review.sites} sites in ${result.review.files} files`
  );
  console.log(`  syntax errors made by the run: ${result.syntaxErrors.length}`);

  if (result.typeErrors !== undefined) {
    printTypeErrors(result);
  }

  console.log(`  wrong: ${result.wrong}`);
  console.log(
    `\nFiles: ${work}/measure.json, diff.patch${result.typeErrors !== undefined ? ', before.tsc.log, after.tsc.log' : ''}`
  );
}

/**
 * Counts the rewrites of a unified diff by the kinds of `OHIF_KINDS`.
 */
function countKinds(diff) {
  const removed = [];
  const added = [];

  for (const line of diff.split('\n')) {
    if (line.startsWith('---') || line.startsWith('+++')) {
      continue;
    }

    if (line.startsWith('-')) {
      removed.push(line);
    } else if (line.startsWith('+')) {
      added.push(line);
    }
  }

  const count = (list, pattern) =>
    list.reduce((sum, line) => sum + (line.match(pattern)?.length ?? 0), 0);
  const kinds = {};

  for (const [name, pattern] of OHIF_KINDS) {
    const sites = count(removed, pattern) - count(added, pattern);

    if (sites) {
      kinds[name] = sites;
    }
  }

  return kinds;
}

/**
 * Measures the codemod on a commit of an OHIF checkout, copied with
 * `git archive`; the checkout is only read.
 */
function measureOhif(options) {
  const checkout = resolve(options.ohif);
  const ref = options['ohif-ref'] ?? 'HEAD';
  const commit = execFileSync('git', ['-C', checkout, 'rev-parse', ref], {
    encoding: 'utf8',
  }).trim();
  const work = workFolder(
    options.work,
    `cs3d-codemod-measure-ohif-${commit.slice(0, 10)}`
  );
  const tree = join(work, 'after');
  const steps = selectSteps(options.steps, options.registry);

  console.log(`OHIF ${commit} into ${work}`);
  rmSync(work, { recursive: true, force: true });
  archive(checkout, commit, tree);

  const run = runSteps(options.registry, steps, tree, (line) =>
    console.log(`  ${line}`)
  );
  const entries = placeEntries(
    run,
    run.results.flatMap((result) =>
      result.metrics.map((entry) => ({ ...entry, step: result.step }))
    )
  );
  const changed = [...run.after]
    .filter(([path, text]) => run.before.get(path) !== text)
    .map(([path]) => path);
  const diff = writeDiff(work, run.before, run.after);
  const kinds = countKinds(diff);
  const syntaxBefore = syntaxErrors(run.before, changed);
  const newSyntax = [...syntaxErrors(run.after, changed)].filter(
    ([path]) => !syntaxBefore.has(path)
  );
  let found;
  let typeErrors;
  let beforeErrors;
  let unchangedFileErrors;

  if (!options['skip-typecheck']) {
    const log = (line) => console.log(line);

    console.log(
      'Type check of the input and of the output against this checkout'
    );
    archive(checkout, commit, join(work, 'before'));

    beforeErrors = typecheckOhif(join(work, 'before'), checkout, log);
    typeErrors = typecheckOhif(tree, checkout, log);
    found = newTypeErrors(
      typeErrors,
      run.before,
      run.after,
      entries,
      beforeErrors
    );
    unchangedFileErrors = newErrorsInUnchangedFiles(
      typeErrors,
      beforeErrors,
      run.before,
      run.after
    );
  }

  const wrongTypes = (found ?? []).filter((error) => error.kind === 'wrong');
  const summary = summarize(run.results);
  const result = {
    input: `OHIF ${commit}`,
    registry: options.registry,
    steps,
    filesChanged: changed.length,
    rewritten: summary.totals.rewritten,
    kinds,
    manual: reportCounts(entries, METRICS.manual),
    review: reportCounts(entries, METRICS.review),
    syntaxErrors: newSyntax.map(([path, message]) => ({ path, message })),
    typeErrors: typeErrors?.length,
    inputTypeErrors: beforeErrors?.length,
    newTypeErrors: found,
    unchangedFileTypeErrors: unchangedFileErrors,
    wrong: newSyntax.length + wrongTypes.length,
    summary,
    entries,
  };

  writeFileSync(join(work, 'measure.json'), JSON.stringify(result, null, 2));
  console.log(`\nMeasure of ${result.input}`);
  console.log(`  files changed: ${result.filesChanged}`);
  console.log(`  rewritten (reported by transforms): ${result.rewritten}`);

  if (Object.keys(kinds).length) {
    console.log('  Selected patterns in the diff');
  }

  for (const [name, count] of Object.entries(kinds)) {
    console.log(`    ${name}: ${count}`);
  }

  console.log(
    `  manual: ${result.manual.sites} sites in ${result.manual.files} files`
  );
  console.log(
    `  review: ${result.review.sites} sites in ${result.review.files} files`
  );
  console.log(`  syntax errors made by the run: ${newSyntax.length}`);

  if (found) {
    printTypeErrors(result);
  }

  console.log(`  wrong: ${result.wrong}`);
  console.log(
    `\nFiles: ${work}/measure.json, diff.patch${found ? ', before.tsc.log, after.tsc.log' : ''}`
  );

  return result;
}

const HELP = `Usage:
  node scripts/measure-registry.mjs [--ref <commit>] [options]
  node scripts/measure-registry.mjs --ohif <checkout> [--ohif-ref <commit>] [options]

Measures the local Cornerstone3D 6.0 registry packages, all steps in the
order of registry/cornerstone3d/6/workflow.yaml, on real code copied with
git archive into a folder outside the repository.

The examples (the default): the example files of a commit of this
repository (--ref, default 7a6af7983, v5.29.5). Prints the 5.x sites, the rewritten
and left ones by family, the manual and review reports, the syntax errors
that the run made, the type errors, and the wrong sites.

OHIF (--ohif): a commit of an OHIF checkout (--ohif-ref, default HEAD), only
read. Prints the files changed, the rewritten sites by kind, the reports,
the syntax errors that the run made and the type errors.

Type errors: the input and the output are type checked against this
checkout. An error of the output is new when the input had no error with
the same code and message at the same place (the line that the output line
stood on, or for a changed line one of the old lines of its hunk). The new
errors of the changed files are printed with file and line: on changed
lines, a wrong rewrite or an error at a site that a step left and reported;
off changed lines, for a reader to judge (an untyped listener of a renamed
event gives its error on the next line). New errors in the files that the
run did not change are printed too. Only a wrong rewrite counts as wrong.

Options:
  --steps <names>    the steps, separated by commas, or all (the default)
  --registry <dir>   the registry folder of the steps (default: this
                     package's registry/cornerstone3d/6)
  --work <dir>       the measure folder (default: a folder in the temporary
                     folder of the system, named after the input)
  --skip-typecheck   no type check (the examples)
  --help             print this text`;

const { values: options } = parseArgs({
  options: {
    ref: { type: 'string' },
    ohif: { type: 'string' },
    'ohif-ref': { type: 'string' },
    steps: { type: 'string' },
    registry: { type: 'string' },
    work: { type: 'string' },
    'skip-typecheck': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (options.help) {
  console.log(HELP);
  process.exit(0);
}

options.registry = resolve(options.registry ?? defaultRegistry);

const result = options.ohif ? measureOhif(options) : measureExamples(options);

if (result.wrong) {
  process.exitCode = 1;
}
