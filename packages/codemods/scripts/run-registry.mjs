#!/usr/bin/env node
import { createTwoFilesPatch, diffLines } from 'diff';
import { parse as parseComponent } from '@vue/compiler-sfc';
import { exampleProject, upgradeExample } from './examples/project.mjs';
import { runCodemod } from './codemod-cli.mjs';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  lstatSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

/**
 * Runs the local Cornerstone3D 6.0 registry packages on code, step by step in
 * the order of the aggregate workflow, and counts what each step rewrote and
 * reported. The aggregate workflow itself takes its steps from the Codemod
 * registry, so a local rule can only be tried this way.
 *
 * Usage: node scripts/run-registry.mjs [options] <target> [<target> ...]
 * See `--help`.
 */

export const packageRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..'
);
export const defaultRegistry = resolve(packageRoot, 'registry/cornerstone3d/6');

/** The extensions of the files that the steps read. */
const SCRIPT_EXTENSIONS = new Set([
  'ts',
  'mts',
  'cts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
]);
const isScript = (path) => SCRIPT_EXTENSIONS.has(extname(path).slice(1));
const VUE_FILE = /\.vue$/;

/** The folders that the steps leave out. */
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'build', '.git']);

/** The metric of every rewritten site, which only some steps fill. */
export const REWRITTEN_METRIC = 'cornerstone3d-6-rewritten';

/** The metrics that the steps report. */
export const METRICS = {
  manual: 'cornerstone3d-6-manual',
  review: 'cornerstone3d-6-review',
  rewritten: REWRITTEN_METRIC,
};

/**
 * Returns the steps of the aggregate workflow of a registry folder, in their
 * order: the folder name of each `@cornerstonejs/cornerstone3d-6-<name>`.
 */
export function workflowSteps(registry = defaultRegistry) {
  const workflow = readFileSync(join(registry, 'workflow.yaml'), 'utf8');

  return [
    ...workflow.matchAll(
      /source:\s*['"]?@cornerstonejs\/cornerstone3d-6-([\w-]+)/g
    ),
  ].map((match) => match[1]);
}

/**
 * Returns the steps that a `--steps` value names, in the order of the
 * workflow: `all`, or names separated by commas.
 */
export function selectSteps(value, registry = defaultRegistry) {
  const all = workflowSteps(registry);

  if (!all.length || new Set(all).size !== all.length) {
    throw new Error('Expected a workflow with distinct migration steps');
  }
  if (!value || value === 'all') {
    return all;
  }

  const wanted = value
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = wanted.filter((name) => !all.includes(name));

  if (!wanted.length || unknown.length) {
    throw new Error(
      `Unknown step ${unknown.join(', ')}; the steps are ${all.join(', ')}`
    );
  }

  return all.filter((name) => wanted.includes(name));
}

/**
 * Returns a relative path with `/` between its parts. The report of the
 * codemod tool has `/` on Windows too, and the runner looks its files up.
 */
export function slashed(path, separator = sep) {
  return separator === '/' ? path : path.replaceAll(separator, '/');
}

/**
 * Returns the source files under a path, relative to it, without the
 * folders that the steps leave out. A file gives itself.
 */
export function sourceFiles(path, accept = isScript, found = [], base = path) {
  if (statSync(path).isFile()) {
    return accept(path) ? [slashed(relative(dirname(base), path))] : [];
  }

  for (const entry of readdirSync(path)) {
    const entryPath = join(path, entry);

    if (lstatSync(entryPath).isSymbolicLink()) continue;
    if (statSync(entryPath).isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry)) {
        sourceFiles(entryPath, accept, found, base);
      }
    } else if (accept(entry)) {
      found.push(slashed(relative(base, entryPath)));
    }
  }

  return found;
}

/**
 * Reads the source files under a folder into a map of path to text.
 */
export function snapshot(folder) {
  const texts = new Map();

  for (const path of sourceFiles(folder)) {
    texts.set(path, readFileSync(join(folder, path), 'utf8'));
  }

  return texts;
}

const COMPLETED = 'cornerstone3d-6-completed';

/**
 * Parse the pinned CLI format. A per-file receipt distinguishes a clean
 * result from a truncated run, a missing grammar or a changed CLI format.
 */
export function parseMetrics(output, files) {
  const lines = output.replaceAll('\r', '').trimEnd().split('\n');
  const start = lines.findIndex((line) => /^Metrics:\s*$/.test(line));
  if (
    start < 0 ||
    !lines.some((line) => line.startsWith('Workflow completed in '))
  ) {
    throw new Error('Incomplete workflow or missing metrics');
  }
  const entries = [];
  const pending = new Set(files.keys());
  let metric;
  let needsItem = false;

  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue;
    const header = /^ {2}(\S+):$/.exec(line);
    if (header) {
      if (needsItem) throw new Error(`Missing values for ${metric}`);
      needsItem = true;
      metric = header[1];
      if (metric !== COMPLETED && !Object.values(METRICS).includes(metric)) {
        throw new Error(`Unknown metric ${metric}`);
      }
      continue;
    }
    const item = /^ {4}(.*): ([1-9]\d*)$/.exec(line);
    if (!metric || !item) throw new Error(`Malformed metric ${line}`);
    needsItem = false;
    const count = Number(item[2]);
    if (!Number.isSafeInteger(count))
      throw new Error(`Invalid count for ${metric}`);
    const fields = Object.fromEntries(
      item[1]
        .split(/, (?=(?:file|line|rule)=)/)
        .map((part) => [
          part.slice(0, part.indexOf('=')),
          part.slice(part.indexOf('=') + 1),
        ])
    );
    const file = fields.file;
    if (metric === COMPLETED) {
      if (!pending.delete(file) || count !== 1) {
        throw new Error(`Unexpected completion record for ${file}`);
      }
      continue;
    }
    const position = Number(fields.line);
    if (
      !fields.rule ||
      !files.has(file) ||
      !Number.isSafeInteger(position) ||
      position < 1
    ) {
      throw new Error(`Invalid metric location ${line}`);
    }
    entries.push({ metric, file, line: position, rule: fields.rule, count });
  }
  if (needsItem) throw new Error(`Missing values for ${metric}`);
  if (pending.size)
    throw new Error(
      `No completion record for ${[...pending].slice(0, 5).join(', ')}`
    );
  // The CLI processes files concurrently. Keep the report deterministic.
  return entries.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.metric.localeCompare(b.metric) ||
      a.rule.localeCompare(b.rule)
  );
}

/** Line numbers in the result and an input-to-output map for diagnostics. */
function lineChanges(before, after) {
  const added = [];
  const mapping = new Map();
  let input = 1;
  let output = 1;
  const hunks = diffLines(before, after, { stripTrailingCr: true });
  for (let i = 0; i < hunks.length; i++) {
    const { count, removed, added: inserted } = hunks[i];
    if (removed) {
      // One replaced line maps exactly. In larger edits we can only
      // identify the original input, so leave the line unmapped.
      if (count === 1 && hunks[i + 1]?.added && hunks[i + 1].count === 1) {
        mapping.set(input, output);
      }
      input += count;
    } else if (inserted) {
      for (let j = 0; j < count; j++) added.push(output++);
    } else {
      for (let j = 0; j < count; j++) mapping.set(input++, output++);
    }
  }
  return { added, mapping };
}

export function changedLines(before, after) {
  return lineChanges(before, after).added;
}

export function unifiedDiff(path, before, after) {
  return createTwoFilesPatch('a/' + path, 'b/' + path, before, after);
}

/**
 * Runs one step of a registry on a folder in place, with the metric of the
 * rewritten sites turned on, and returns its exit code, its time, its output
 * and its metric entries.
 */
export function runStep(registry, step, folder, files = snapshot(folder)) {
  const start = Date.now();
  const result = runCodemod(
    [
      'workflow',
      'run',
      '-w',
      join(registry, step),
      '-t',
      folder,
      '--allow-dirty',
      '--no-interactive',
      '--param',
      `${REWRITTEN_METRIC}=true`,
      '--param',
      `${COMPLETED}=true`,
    ],
    { cwd: tmpdir(), encoding: 'utf8', maxBuffer: 1 << 28 }
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0) {
    throw new Error(
      `Step ${step} failed (${result.status ?? result.signal})\n${output.slice(-4096)}`
    );
  }
  let metrics;
  try {
    metrics = parseMetrics(result.stdout, files);
  } catch (error) {
    throw new Error(
      `Step ${step} has no reliable report. ${error.message}\n${output.slice(-800)}`
    );
  }

  return {
    step,
    status: result.status ?? 1,
    seconds: (Date.now() - start) / 1000,
    output,
    metrics,
  };
}

/**
 * Returns the text after a step with the line endings of the text before it.
 * A step writes `\n` for a line that it adds, and the codemod tool can write
 * a whole file with the endings of the platform. A text that had both kinds
 * stays as it is.
 */
export function keepLineEndings(before, after) {
  if (!before.includes('\r\n')) {
    return after.replaceAll('\r\n', '\n');
  }

  return /(^|[^\r])\n/.test(before) ? after : after.replace(/\r?\n/g, '\r\n');
}

/**
 * Runs steps one after the other on a folder in place. Before each step it
 * reads the files, so that each step's changed files and lines are known.
 * Returns the result of each step, the texts before the first and after
 * the last, and the texts that each step read (`inputs`, in the order of the
 * steps): the line of a metric entry of a step is a line of its input.
 */
export function runSteps(registry, steps, folder, log = () => {}, project) {
  const before = snapshot(folder);
  let current = before;
  const results = [];
  const inputs = [];

  for (const step of steps) {
    inputs.push(current);

    if (!current.size) throw new Error('No source files to migrate');
    let result;
    if (step === 'example-project' && project) {
      const start = Date.now();
      const { changes, metrics } = upgradeExample(project, current, METRICS);
      for (const [path, text] of changes)
        writeFileSync(join(folder, path), text);
      result = {
        step,
        status: 0,
        metrics,
        seconds: (Date.now() - start) / 1000,
      };
    } else {
      result = runStep(registry, step, folder, current);
    }
    const after = snapshot(folder);
    if (
      after.size !== current.size ||
      [...after.keys()].some((file) => !current.has(file))
    ) {
      throw new Error(`Step ${step} changed the source file list`);
    }
    for (const [path, text] of after) {
      const kept = keepLineEndings(current.get(path), text);

      if (kept !== text) {
        writeFileSync(join(folder, path), kept);
        after.set(path, kept);
      }
    }
    const files = {};

    for (const [path, text] of after) {
      const old = current.get(path);

      if (old !== undefined && old !== text) {
        files[path] = { changedLines: changedLines(old, text).length };
      }
    }

    result.files = files;
    results.push(result);
    current = after;
    log(
      `${step}: exit ${result.status}, ${result.seconds.toFixed(1)} s, ${Object.keys(files).length} files changed`
    );
  }

  // package.json is part of the same preview and write-back, but never a
  // script for the registry steps (which require one receipt per script).
  if (project) {
    const index = steps.indexOf('example-project');
    const path = 'package.json';
    const text = keepLineEndings(
      project.original,
      readFileSync(join(folder, path), 'utf8')
    );
    before.set(path, project.original);
    inputs[index].set(path, project.original);
    current.set(path, text);
    if (text !== project.original) {
      results[index].files[path] = {
        changedLines: changedLines(project.original, text).length,
      };
    }
  }
  return { results, before, after: current, inputs };
}

/**
 * Returns a label for a target path: its path from the working directory,
 * or from this repository, or its name for a path outside both.
 */
function targetLabel(target, used) {
  const inside = [process.cwd(), resolve(packageRoot, '../..')]
    .map((base) => slashed(relative(base, target)))
    // From another drive of Windows the relative path is the absolute one.
    .find((path) => path && !path.startsWith('..') && !isAbsolute(path));
  const original = inside ?? basename(target);
  let label = original;
  const extension = extname(original);

  for (let index = 2; used.has(label); index += 1) {
    label = `${basename(original, extension)}-${index}${extension}`;
  }

  used.add(label);

  return label;
}

/** The languages of a fenced code block of Markdown, by their file extension. */
const SNIPPET_EXTENSIONS = {
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  jsx: 'jsx',
};

/**
 * Returns the fenced code blocks of a Markdown text whose language the steps
 * read: the lines of each, without the indent of its fence, with the
 * extension of its language.
 */
export function markdownSnippets(text) {
  const lines = text.split('\n');
  const snippets = [];

  for (let index = 0; index < lines.length; index += 1) {
    const open = /^(\s*)(```+|~~~+)\s*([\w-]+)?/.exec(lines[index]);

    if (!open) {
      continue;
    }

    const [, indent, fence, language] = open;
    const close = lines.findIndex(
      (line, at) =>
        at > index && line.trimEnd() === `${indent}${fence}`.trimEnd()
    );

    if (close === -1) {
      break;
    }

    const extension = SNIPPET_EXTENSIONS[(language ?? '').toLowerCase()];

    if (extension) {
      snippets.push({
        start: index + 1,
        end: close,
        indent,
        extension,
        text: lines
          .slice(index + 1, close)
          .map((line) =>
            line.startsWith(indent) ? line.slice(indent.length) : line
          )
          .join('\n'),
      });
    }

    index = close;
  }

  return snippets;
}

/** Parse only top-level scripts. Vue gives exact offsets, including when
 * a tag and the first statement share a line or the file uses CRLF. */
function vueScripts(text, filename) {
  const { descriptor, errors } = parseComponent(text, {
    filename,
    sourceMap: false,
  });
  if (errors.length) {
    throw new Error(`Cannot parse ${filename}: ${errors.join('\n')}`);
  }
  return [descriptor.script, descriptor.scriptSetup]
    .filter(Boolean)
    .sort((a, b) => a.loc.start.offset - b.loc.start.offset)
    .flatMap(({ src, lang, content, loc }) => {
      if (src) {
        console.warn(
          `${filename}: include external script ${src} in the migration targets`
        );
        return [];
      }
      const extension = (lang ?? 'js').toLowerCase();
      if (!SCRIPT_EXTENSIONS.has(extension)) {
        throw new Error(`${filename}: unsupported script language ${lang}`);
      }
      return [
        {
          start: loc.start.line - 1,
          from: loc.start.offset,
          to: loc.end.offset,
          extension,
          text: content,
        },
      ];
    });
}

/** Replace just the script bodies or the indented Markdown fences. */
export function replaceSnippets(text, snippets, texts) {
  if (snippets[0]?.from !== undefined) {
    for (let i = snippets.length - 1; i >= 0; i--) {
      const { from, to } = snippets[i];
      text =
        text.slice(0, from) + (texts[i] ?? snippets[i].text) + text.slice(to);
    }
    return text;
  }
  const lines = text.split('\n');

  for (let index = snippets.length - 1; index >= 0; index -= 1) {
    const snippet = snippets[index];
    const code = texts[index];

    if (code === undefined || code === snippet.text) {
      continue;
    }

    lines.splice(
      snippet.start,
      snippet.end - snippet.start,
      ...code
        .split('\n')
        .map((line) => (line ? `${snippet.indent}${line}` : line))
    );
  }

  return lines.join('\n');
}

/**
 * The temporary script for a Vue block or Markdown fence, for example
 * `guide.md.snippet-3.ts` for the third snippet.
 */
function snippetPath(path, index, extension) {
  return `${path}.snippet-${index + 1}.${extension}`;
}

/**
 * Copies the targets into a work folder, each under its label: their source
 * files, Vue scripts, and with `markdown` the code blocks of their Markdown files as
 * files of their own. The Markdown files of a `migration-guides` folder are
 * left out (`guides` counts them): they show the old code on purpose.
 * Returns what is needed to write the result back: each work file with its
 * target file, and each document with its snippets.
 */
export function copyTargets(targets, work, { markdown = false } = {}) {
  const used = new Set();
  const sources = new Set();
  const files = [];
  const documents = [];
  let guides = 0;

  for (const target of targets) {
    if (lstatSync(target).isSymbolicLink()) {
      throw new Error(
        `Choose the original source instead of a symbolic link: ${target}`
      );
    }
    const label = targetLabel(target, used);
    const isFile = statSync(target).isFile();
    const base = isFile ? dirname(target) : target;
    const paths = isFile
      ? [basename(target)]
      : sourceFiles(
          target,
          (name) =>
            isScript(name) ||
            VUE_FILE.test(name) ||
            (markdown && MARKDOWN_FILE.test(name))
        );

    for (const path of paths) {
      const from = join(base, path);
      const key = realpathSync(from);
      if (sources.has(key)) continue;
      sources.add(key);
      const to = isFile ? label : `${label}/${path}`;

      if (isScript(path)) {
        if (existsSync(join(work, to)))
          throw new Error(`Duplicate work path ${to}`);
        mkdirSync(dirname(join(work, to)), { recursive: true });
        cpSync(from, join(work, to));
        files.push({ work: to, target: from });
        continue;
      }

      const vue = VUE_FILE.test(path);
      if (!vue && (!markdown || !MARKDOWN_FILE.test(path))) {
        continue;
      }

      if (!vue && GUIDE_FOLDER.test(from)) {
        guides += 1;
        continue;
      }

      const text = readFileSync(from, 'utf8');
      const snippets = vue ? vueScripts(text, from) : markdownSnippets(text);
      const snippetFiles = snippets.map((snippet, index) =>
        snippetPath(to, index, snippet.extension)
      );

      snippets.forEach((snippet, index) => {
        mkdirSync(dirname(join(work, snippetFiles[index])), {
          recursive: true,
        });
        writeFileSync(join(work, snippetFiles[index]), snippet.text, {
          flag: 'wx',
        });
      });

      if (snippets.length) {
        documents.push({
          work: to,
          target: from,
          text,
          snippets,
          snippetFiles,
        });
      }
    }
  }

  return { files, documents, guides };
}

/** The extensions of a Markdown file. */
const MARKDOWN_FILE = /\.(md|mdx)$/;

/** A path in a folder of migration guides, whose code shows old names on purpose. */
const GUIDE_FOLDER = /(^|[\\/])migration-guides[\\/]/;

/**
 * Returns the texts of a copy as its targets read: each source file as it
 * is, each component or Markdown file with its snippets put back.
 */
export function targetTexts(copy, texts) {
  const result = new Map();
  const inDocuments = new Set(
    copy.documents.flatMap((doc) => doc.snippetFiles)
  );

  for (const file of copy.files) {
    if (texts.has(file.work)) {
      result.set(file.work, texts.get(file.work));
    }
  }

  for (const doc of copy.documents) {
    result.set(
      doc.work,
      replaceSnippets(
        doc.text,
        doc.snippets,
        doc.snippetFiles.map((path) => texts.get(path))
      )
    );
  }

  for (const [path, text] of texts) {
    if (!result.has(path) && !inDocuments.has(path)) {
      result.set(path, text);
    }
  }

  return result;
}

/**
 * Writes the files that a run changed back to their targets.
 */
export function writeBack(copy, before, after) {
  const targets = new Map([
    ...copy.files.map((file) => [file.work, file.target]),
    ...copy.documents.map((doc) => [doc.work, doc.target]),
  ]);
  let written = 0;
  // Never replace an edit made while the workflow was running.
  for (const [path, target] of targets) {
    if (
      lstatSync(target).isSymbolicLink() ||
      readFileSync(target, 'utf8') !== before.get(path)
    ) {
      throw new Error(`Source changed during migration: ${target}`);
    }
  }
  for (const [path, text] of after) {
    if (before.get(path) !== text && targets.has(path)) {
      writeFileSync(targets.get(path), text);
      written += 1;
    }
  }

  return written;
}

/**
 * Sums the metric entries by a key.
 */
function sumBy(entries, key) {
  const sums = new Map();

  for (const entry of entries) {
    const name = key(entry);

    sums.set(name, (sums.get(name) ?? 0) + entry.count);
  }

  return sums;
}

/**
 * Returns the counts of a run: per step, per rule and per file, with the
 * totals.
 */
export function summarize(results, documents = []) {
  const hosts = new Map(
    documents.flatMap((doc) => doc.snippetFiles.map((file) => [file, doc.work]))
  );
  const host = (file) => hosts.get(file) ?? file;
  const paths = (result) => Object.keys(result.files).map(host);
  const entries = results.flatMap((result) =>
    result.metrics.map((entry) => ({ ...entry, step: result.step }))
  );
  const files = new Map();
  const fileRow = (file) => {
    const path = host(file);
    if (!files.has(path)) {
      files.set(path, { changedLines: 0, rewritten: 0, manual: 0, review: 0 });
    }

    return files.get(path);
  };

  for (const result of results) {
    for (const [path, { changedLines: lines }] of Object.entries(
      result.files
    )) {
      fileRow(path).changedLines += lines;
    }
  }

  for (const entry of entries) {
    const name = Object.keys(METRICS).find(
      (key) => METRICS[key] === entry.metric
    );

    if (name) {
      fileRow(entry.file)[name] += entry.count;
    }
  }

  const rules = [
    ...sumBy(entries, (entry) => JSON.stringify([entry.step, entry.rule])),
  ]
    .map(([key, count]) => {
      const [step, rule] = JSON.parse(key);
      const of = (metric) =>
        entries
          .filter(
            (entry) =>
              entry.step === step &&
              entry.rule === rule &&
              entry.metric === metric
          )
          .reduce((sum, entry) => sum + entry.count, 0);

      return {
        step,
        rule,
        rewritten: of(METRICS.rewritten),
        manual: of(METRICS.manual),
        review: of(METRICS.review),
        count,
      };
    })
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule));
  const steps = results.map((result) => {
    const of = (metric) =>
      result.metrics
        .filter((entry) => entry.metric === metric)
        .reduce((sum, entry) => sum + entry.count, 0);

    return {
      step: result.step,
      status: result.status,
      seconds: result.seconds,
      filesChanged: new Set(paths(result)).size,
      changedLines: Object.values(result.files).reduce(
        (sum, file) => sum + file.changedLines,
        0
      ),
      rewritten: of(METRICS.rewritten),
      countsRewrites: result.metrics.some(
        (entry) => entry.metric === METRICS.rewritten
      ),
      manual: of(METRICS.manual),
      review: of(METRICS.review),
    };
  });
  const filesWith = (name) =>
    [...files.values()].filter((row) => row[name] > 0).length;

  return {
    steps,
    rules,
    files: Object.fromEntries(
      [...files].sort(([a], [b]) => a.localeCompare(b))
    ),
    totals: {
      // Not by `changedLines`: a file that only lost lines has none.
      filesChanged: new Set(results.flatMap(paths)).size,
      changedLines: steps.reduce((sum, step) => sum + step.changedLines, 0),
      rewritten: steps.reduce((sum, step) => sum + step.rewritten, 0),
      manual: steps.reduce((sum, step) => sum + step.manual, 0),
      manualFiles: filesWith('manual'),
      review: steps.reduce((sum, step) => sum + step.review, 0),
      reviewFiles: filesWith('review'),
    },
  };
}

/**
 * Prints the counts of a run.
 */
export function printSummary(summary, { byFile = true } = {}) {
  const counted = summary.steps
    .filter((step) => step.countsRewrites)
    .map((step) => step.step);
  const heading = counted.length ? 'rewritten / ' : '';
  const counts = (row) =>
    [...(counted.length ? [row.rewritten] : []), row.manual, row.review]
      .map((n) => String(n).padStart(5))
      .join(' ');

  console.log('\nSteps (changed lines from the diff):');

  for (const step of summary.steps) {
    const rewritten = step.countsRewrites
      ? `, rewritten ${step.rewritten}`
      : '';

    console.log(
      `  ${step.step}: exit ${step.status}, ${step.filesChanged} files, ${step.changedLines} changed lines${rewritten}, manual ${step.manual}, review ${step.review}`
    );
  }

  console.log(`\nRules (${heading}manual / review):`);

  for (const rule of summary.rules) {
    console.log(`  ${counts(rule)}  [${rule.step}] ${rule.rule}`);
  }

  if (byFile) {
    console.log(`\nFiles (changed lines / ${heading}manual / review):`);

    for (const [path, row] of Object.entries(summary.files)) {
      console.log(
        `  ${String(row.changedLines).padStart(5)} ${counts(row)}  ${path}`
      );
    }
  }

  const { totals } = summary;
  const rewritten = counted.length
    ? `, rewritten ${totals.rewritten} (counted by ${counted.join(', ')})`
    : '';

  console.log(
    `\nTotal: ${totals.filesChanged} files changed, ${totals.changedLines} changed lines${rewritten}, manual ${totals.manual} in ${totals.manualFiles} files, review ${totals.review} in ${totals.reviewFiles} files`
  );
}

const HELP = `Usage: cornerstone-migrate [options] <target> [<target> ...]

Runs the local Cornerstone3D 6.0 registry packages on JS and TS files and
inline Vue scripts (including <script setup>), step by
step in the order of registry/cornerstone3d/6/workflow.yaml, and prints what
each step rewrote and reported, per step, per rule and per file. The steps
run on a copy of the targets in a work folder; the changed files are
written back to the targets at the end, unless --dry-run.

Options:
  --steps <names>   the steps to run, separated by commas (folders of the
                    registry, such as api-names), or all (the default)
  --registry <dir>  the registry folder of the steps (default: this package's
                    registry/cornerstone3d/6)
  --dry-run         leave the targets as they are
  --example-project upgrade one private React/Vite or Next.js example root,
                    including package.json and public demo data URLs
  --markdown        also run the steps on the ts, tsx, js and jsx code
                    blocks of the .md and .mdx files of the targets (each
                    block as a file of its own, path.md.snippet-<n>.<ext>),
                    and write changed blocks back into the Markdown; the
                    files of a migration-guides folder are left out, as
                    their code shows the old names on purpose
  --work <dir>      an empty work folder, kept afterwards (default: a temporary
                    folder, deleted afterwards)
  --diff <file>     write the diff of the run, as the targets read it
  --json <file>     write the counts and every metric entry as JSON
  --no-files        do not print the counts per file
  --help            print this text`;

/** Map a diagnostic through later edits. Snippets use the host's line numbers. */
export function locatedEntries(run, copy) {
  const paths = new Map(
    copy.files.map(({ work, target }) => [
      work,
      { file: work, target, offset: 0 },
    ])
  );
  const originals = new Map();
  const cache = new Map();
  for (const doc of copy.documents) {
    let delta = 0;
    const inputDeltas = run.inputs.map(() => 0);
    doc.snippetFiles.forEach((path, i) => {
      const snippet = doc.snippets[i];
      paths.set(path, {
        file: doc.work,
        target: doc.target,
        offset: snippet.start + delta,
        // Earlier blocks can change length at every migration step.
        inputOffsets: VUE_FILE.test(doc.work)
          ? inputDeltas.map((lines) => snippet.start + lines)
          : undefined,
      });
      const original = snippet.text.split('\n').length;
      delta += run.after.get(path).split('\n').length - original;
      if (VUE_FILE.test(doc.work)) {
        run.inputs.forEach((input, index) => {
          inputDeltas[index] += input.get(path).split('\n').length - original;
        });
      }
    });
  }
  return run.results.flatMap(({ step, metrics }, index) =>
    metrics.map((entry) => {
      const path = entry.file;
      const source = run.inputs[index].get(path);
      const final = run.after.get(path);
      const { file, target, offset, inputOffsets } = paths.get(path);
      const key = index + ':' + path;
      if (!originals.has(key)) originals.set(key, source.split('\n'));
      if (!cache.has(key)) {
        cache.set(key, {
          lines: final.split('\n'),
          mapping: source === final ? null : lineChanges(source, final).mapping,
        });
      }
      const inputLine = entry.line;
      const input = originals.get(key)[inputLine - 1];
      if (input === undefined)
        throw new Error(`Invalid input line ${path}:${inputLine} in ${step}`);
      const { mapping, lines } = cache.get(key);
      const at = mapping ? mapping.get(inputLine) : inputLine;
      const snippet = at ? lines[at - 1] : input;
      const sourceLine = inputLine + (inputOffsets?.[index] ?? 0);
      return {
        ...entry,
        step,
        file,
        target,
        inputLine: sourceLine,
        line: at ? at + offset : sourceLine,
        location: at ? 'final' : 'step-input',
        ...(!at && !inputOffsets && file !== path ? { inputFile: path } : {}),
        snippet: snippet.trim().slice(0, 320),
      };
    })
  );
}

/** A report may be replaced, but must never alias code or another report. */
function reportPath(path) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && (!entry.isFile() || entry.nlink > 1)) {
    throw new Error(`Expected a regular file for the report: ${path}`);
  }
  return entry
    ? realpathSync(path)
    : join(realpathSync(dirname(path)), basename(path));
}

/** Run each step on a disposable copy. No write-back until reporting succeeds. */
export function migrate(targets, options = {}) {
  const registry = resolve(options.registry ?? defaultRegistry);
  const steps = selectSteps(options.steps, registry);
  const resolved = targets.map((target) => resolve(target));
  const work = options.work
    ? resolve(options.work)
    : mkdtempSync(join(tmpdir(), 'codemod-run-'));
  try {
    if (options.work) {
      if (existsSync(work) && readdirSync(work).length)
        throw new Error('Choose an empty work folder');
      mkdirSync(work, { recursive: true });
    }
    const project = options['example-project']
      ? exampleProject(resolved, options)
      : undefined;
    const copy = copyTargets(project?.sources ?? resolved, work, {
      markdown: options.markdown,
    });
    if (project) {
      copy.files.push({ work: 'package.json', target: project.manifest });
      // Use the resolved viewport ID, before the display-set step expands
      // setVolumesForViewports and loses the original list of target IDs.
      steps.splice(steps.indexOf('display-sets'), 0, 'example-project');
    }
    const sources = new Set(
      [...copy.files, ...copy.documents].map((file) =>
        realpathSync(file.target)
      )
    );
    const reports = [options.json, options.diff]
      .filter(Boolean)
      .map(reportPath);
    if (
      new Set(reports).size !== reports.length ||
      reports.some((file) => sources.has(file))
    ) {
      throw new Error('Choose distinct output paths outside the source files');
    }
    console.log(
      `Migrating ${copy.files.length} source files and ${copy.documents.length} documents in a working copy`
    );
    const run = runSteps(
      registry,
      steps,
      work,
      (line) => console.log(`  ${line}`),
      project
    );
    const before = targetTexts(copy, run.before);
    const after = targetTexts(copy, run.after);
    const entries = locatedEntries(run, copy);
    const summary = summarize(run.results, copy.documents);
    const report = { registry, steps, targets: resolved, summary, entries };
    printSummary(summary, { byFile: !options['no-files'] });

    if (options.diff) {
      const diff = [...after]
        .filter(([path, text]) => before.get(path) !== text)
        .map(([path, text]) => unifiedDiff(path, before.get(path) ?? '', text))
        .join('');
      writeFileSync(options.diff, diff);
    }
    if (options.json) {
      const result = JSON.stringify(report, null, 2) + '\n';
      writeFileSync(options.json, result);
      if (readFileSync(options.json, 'utf8') !== result) {
        throw new Error('Could not verify the migration report');
      }
      console.log(`Report saved to ${options.json}`);
    } else {
      for (const entry of entries) {
        if (entry.metric === METRICS.rewritten) continue;
        const location =
          entry.location === 'final' ? '' : ` (${entry.step} input)`;
        console.log(
          `${entry.inputFile ?? entry.target}:${entry.line}${location} ${entry.rule}\n  ${entry.snippet}`
        );
      }
    }
    if (options['dry-run']) {
      console.log('Dry run completed. Source files are unchanged.');
    } else {
      console.log(`Wrote ${writeBack(copy, before, after)} files`);
    }
    return report;
  } finally {
    if (!options.work) rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  const { values: options, positionals: targets } = parseArgs({
    allowPositionals: true,
    options: {
      steps: { type: 'string' },
      registry: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'example-project': { type: 'boolean', default: false },
      markdown: { type: 'boolean', default: false },
      work: { type: 'string' },
      diff: { type: 'string' },
      json: { type: 'string' },
      'no-files': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (options.help || !targets.length) {
    console.log(HELP);
    process.exitCode = options.help ? 0 : 1;
    return;
  }
  try {
    migrate(targets, options);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  main();
}
