#!/usr/bin/env node
// Assemble the single-file DSH web client (root client.js) from src/client fragments.
//
// The DSH browser host loads a plugin client as one classic <script> that calls
// window.__ModuleLoader__.load({ id, factory(require) { ... } }); it does not
// resolve relative ESM imports. The fragments in src/client are therefore plain
// statements inside that factory (one shared closure), concatenated in a fixed
// order below. Zero dependencies; Node >= 20.
//
// Usage:
//   node tools/build-client.mjs            write client.js
//   node tools/build-client.mjs --check    fail if client.js is stale (no write)

import { readFileSync, writeFileSync, existsSync, readdirSync, lstatSync } from 'node:fs';
import { Script } from 'node:vm';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(root, 'src', 'client');
const OUT = join(root, 'client.js');

const BANNER =
  '// AUTO-GENERATED from src/client/*.js by tools/build-client.mjs — edit sources, then run: node tools/build-client.mjs';

// Fixed fragment list inside factory(require). The second column records the
// original monolithic client.js line range each fragment was sliced from
// (Phase 0 baseline; it is documentation only and may drift after refactors).
const PARTS = [
  ['01-constants.js', '24-83'],       // NS, API URLs, page/sort/device constants, compareRows
  ['02-copy.zh.js', '85-352'],        // COPY_ZH dictionary entries
  ['02-copy.en.js', '354-622'],       // COPY_EN dictionary entries
  ['03-i18n.js', '626-667'],          // COPY composition, activeLocale, builtinCopy, translate, text, localized, plainDiagnostic
  ['04-sync-code.js', '668-769'],     // DSHU sync code encode/decode, supportsDevice, document builders
  ['05-store.js', '770-865'],         // store, stale-response guards, applyRunning, emit, commit
  ['06-api.js', '866-1076'],          // describe, fetch helpers, readStatus, checks, actions, settings queue
  ['07-actions.js', '1077-1566'],     // export/import/prompts, bulk upgrade, sync code, account, apply, open/source
  ['08-selectors.js', '1567-1743'],   // useStore, formatters, picker selectors, statusRank, describeAction
  ['09-styles.js', '1744-2549'],      // const CSS = `...`;
  ['10-marks.js', '2550-2651'],       // UpdaterMark, UpdaterGlyph
  ['14-icons.js', '3173-3224'],       // DSU_ICONS, DsuIcon, DSU_PRESETS
  ['15-page.js', '3225-4230'],        // shouldCheckOnOpen + UpdaterPage
  ['16-plugin.js', '4231-4350'],      // module return { inject, shouldCheckOnOpen, apply }
];

// Lines 18-23 of the original client.js: loader shell opening.
const WRAPPER_HEAD = [
  'window.__ModuleLoader__.load({',
  "  id: 'dsh-panel-updater',",
  '  factory(require) {',
  "    const React = require('react');",
  '    const h = React.createElement;',
  '',
  '',
].join('\n');

// Lines 4351-4352 of the original client.js: loader shell closing.
const TAIL = ['    return buildUpdaterPlugin();', '  },', '});', ''].join('\n');

// Anchors that must each appear exactly once. They pin the loader shape, the
// shared-closure entry points, and the strings/selectors asserted verbatim by
// tools/theme-check.mjs and tools/client-audit-test.mjs.
const ANCHORS = [
  'window.__ModuleLoader__.load({',
  "  id: 'dsh-panel-updater',",
  "    const React = require('react');",
  '    const store = {',
  "    let activeLocale = 'zh';",
  '    const CSS = `',
  '\n    `;\n',
  '    function UpdaterMark(',
  '    function UpdaterGlyph(',
  '    function useStore() {',
  '    function shouldCheckOnOpen(',
  '    function UpdaterPage(',
  "    return {\n      inject: ['slots'],",
  '      shouldCheckOnOpen,',
  '      apply(ctx) {',
];

// Test-pinned strings that must merely exist (not unique).
const REQUIRED_TEXT = [
  'updaterVersionMismatch',
  '已安装 v${installedUpdaterVersion',
  '运行中 v${updaterVersion',
  '重启 DSH 后加载',
  'dataset.scheme =',
];

function fail(message) {
  console.error(`build-client: ${message}`);
  process.exit(1);
}

function readFragment(name) {
  const file = join(SRC, name);
  if (!existsSync(file)) fail(`missing fragment: src/client/${name}`);
  let text = readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n/g, '\n');
  if (!text.endsWith('\n')) text += '\n';
  return text;
}

// src/client and PARTS must be a bijection: an unlisted fragment would be
// silently excluded from the bundle, a listed-but-missing one would only fail
// as a generic read error, and duplicates would silently include the file
// twice. The header is prepended by the builder and must not be listed.
function validateFragmentSet() {
  const header = '00-header.js';
  const declared = PARTS.map(([name]) => name);
  const seen = new Set();
  const duplicates = new Set();
  for (const name of declared) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  if (duplicates.size > 0) {
    fail(`duplicate fragment(s) in PARTS: ${[...duplicates].sort().join(', ')}`);
  }
  if (seen.has(header)) {
    fail(`${header} is prepended by the builder and must not be listed in PARTS`);
  }
  const entries = readdirSync(SRC, { withFileTypes: true });
  const nonFiles = entries.filter((entry) => !entry.isFile()).map((entry) => entry.name);
  if (nonFiles.length > 0) {
    fail(`unexpected non-file entries in src/client: ${nonFiles.sort().join(', ')}`);
  }
  const actual = entries.map((entry) => entry.name).sort();
  const expected = [header, ...declared].sort();
  const unlisted = actual.filter((name) => !expected.includes(name));
  const missing = expected.filter((name) => !actual.includes(name));
  if (unlisted.length > 0 || missing.length > 0) {
    fail(
      `src/client and PARTS differ (unlisted: ${unlisted.join(', ') || 'none'}; missing from src/client: ${missing.join(', ') || 'none'})`,
    );
  }
}
validateFragmentSet();

function assemble() {
  const fragments = PARTS.map(([name]) => readFragment(name));
  return [
    BANNER,
    '\n',
    readFragment('00-header.js'),
    WRAPPER_HEAD,
    ...fragments,
    TAIL,
  ].join('');
}

const output = assemble();

// 1. Must parse as a classic (non-module) script. Top-level import/export and
//    unbalanced fragments fail here, before the browser ever sees the bundle.
try {
  new Script(output, { filename: 'client.js' });
} catch (error) {
  fail(`generated bundle is not a valid classic script: ${error.message}`);
}

// 2. The factory may only require the shared 'react' module. The client module
//    system resolves other ids from its own registry, and the audit test's
//    require stub asserts name === 'react'.
const requires = output.match(/\brequire\s*\(/g) || [];
if (requires.length !== 1) {
  fail(`expected exactly one require("react") call, found ${requires.length}`);
}

// 3. Loader id and closure entry points must exist exactly once.
for (const anchor of ANCHORS) {
  const count = output.split(anchor).length - 1;
  if (count !== 1) fail(`anchor must occur exactly once (found ${count}): ${JSON.stringify(anchor)}`);
}

for (const text of REQUIRED_TEXT) {
  if (!output.includes(text)) fail(`required test-pinned text is missing: ${JSON.stringify(text)}`);
}

// 4. Test-pinned text contracts (theme-check.mjs / client-audit-test.mjs).
const styleContracts = [
  /background:\s*'(#[0-9a-f]{6})'/g,
];
const glyphColors = [...output.matchAll(styleContracts[0])].map((m) => m[1]);
for (const color of ['#dc2626', '#c2760c', '#4a63c8']) {
  if (!glyphColors.includes(color)) fail(`missing test-pinned glyph color ${color}`);
}
if (glyphColors.length < 3) fail(`expected at least 3 literal background hex colors, found ${glyphColors.length}`);

if (process.argv.includes('--check')) {
  // The bundle must be a pure function of its checked-in fragments.
  if (assemble() !== output) {
    fail('build is not deterministic: two assemblies of src/client differ (or sources changed while checking)');
  }
  if (!existsSync(OUT)) fail('client.js is missing (run: node tools/build-client.mjs)');
  if (!lstatSync(OUT).isFile()) fail('client.js must be a regular file (not a directory or symlink)');
  let disk = readFileSync(OUT, 'utf8');
  if (disk.charCodeAt(0) === 0xfeff) disk = disk.slice(1);
  disk = disk.replace(/\r\n/g, '\n');
  if (disk !== output) {
    const max = Math.min(disk.length, output.length);
    let index = 0;
    let line = 1;
    while (index < max && disk.charCodeAt(index) === output.charCodeAt(index)) {
      if (output[index] === '\n') line += 1;
      index += 1;
    }
    fail(`client.js is stale (first difference at line ${line}). Run: node tools/build-client.mjs`);
  }
  // The build declares exactly one generated output. If another generated JS
  // appears at the repository root, the output set changed without this check
  // being updated.
  const generated = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .filter((entry) => readFileSync(join(root, entry.name), 'utf8').startsWith(BANNER))
    .map((entry) => entry.name);
  if (generated.length !== 1 || generated[0] !== 'client.js') {
    fail(`generated output set must be exactly client.js, found: ${generated.join(', ') || 'none'}`);
  }
  console.log(
    `build-client: client.js is up to date (${output.split('\n').length - 1} lines, ${Buffer.byteLength(output, 'utf8')} bytes)`,
  );
} else {
  writeFileSync(OUT, output, 'utf8');
  console.log(
    `build-client: wrote client.js (${output.split('\n').length - 1} lines, ${Buffer.byteLength(output, 'utf8')} bytes) from ${PARTS.length + 1} fragments`,
  );
}
