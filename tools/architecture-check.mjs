#!/usr/bin/env node
// Structural guardrails for the zero-dependency backend split.
//
// This is intentionally about architecture only: syntax, relative edges,
// cycles, dependency boundaries, route inventory, and the public module
// contract. Behavioural regressions live in the dedicated test scripts.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { builtinModules, isBuiltin } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const libRoot = resolve(root, 'lib');

const EXPECTED_NAMED_EXPORTS = [
  'apply',
  'fetchGithubReleaseAsset',
  'fetchTrustedRelease',
  'installableSpec',
  'internals',
  'portableInstallSpec',
  'revealAllowed',
  'trustedGithubAssetApiUrl',
  'trustedReleaseUrl',
];

const EXPECTED_INTERNALS = [
  'buildLinks',
  'categorize',
  'checkpointForUpdate',
  'compareVersions',
  'fetchGithubReleaseAsset',
  'fetchTrustedRelease',
  'harnessVersion',
  'installableSpec',
  'npmArchiveSource',
  'parseVersion',
  'portableInstallSpec',
  'probeCapabilities',
  'replacementInstallSpec',
  'requiredHostRange',
  'resolveRemoteSpec',
  'restorePoint',
  'revealAllowed',
  'revealRoots',
  'rollbackSourceInfo',
  'runOnce',
  'snapshot',
  'sourceKind',
  'trustedGithubAssetApiUrl',
  'trustedReleaseUrl',
];

const MAX_ENTRY_LINES = 500;
const MAX_MODULE_LINES = 900;
const EXPECTED_EXACT_ROUTES = 17;

const errors = [];

function walk(directory) {
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = resolve(directory, entry.name);
    if (entry.isDirectory()) result.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) result.push(full);
  }
  return result.sort();
}

function lineCount(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  return source.endsWith('\n') ? lines.length - 1 : lines.length;
}

function moduleName(file) {
  return relative(root, file).replaceAll('\\', '/');
}

if (!existsSync(libRoot) || !statSync(libRoot).isDirectory()) {
  console.error('architecture: lib directory is missing');
  process.exit(1);
}

const libFiles = walk(libRoot);
const libSet = new Set(libFiles);
const imports = new Map();
let exactRoutes = 0;

for (const file of libFiles) {
  const name = moduleName(file);
  const source = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const lines = lineCount(source);
  const limit = name === 'lib/index.js' ? MAX_ENTRY_LINES : MAX_MODULE_LINES;
  if (lines > limit) errors.push(`${name}: ${lines} lines exceeds ${limit}`);

  exactRoutes += (source.match(/\bkind\s*:\s*['"]exact['"]/g) || []).length;

  const relativeImports = [];
  const specs = [];
  for (const match of source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
    specs.push(match[1]);
  }
  for (const match of source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    specs.push(match[1]);
  }
  for (const specifier of specs) {
    if (specifier.startsWith('.')) {
      if (!specifier.endsWith('.js')) {
        errors.push(`${name}: relative import must end with .js: ${specifier}`);
        continue;
      }
      const target = resolve(dirname(file), specifier);
      if (!libSet.has(target)) {
        errors.push(`${name}: unresolved or out-of-lib import ${specifier}`);
        continue;
      }
      relativeImports.push(target);
    } else if (specifier.startsWith('node:')) {
      if (!isBuiltin(specifier)) errors.push(`${name}: unknown builtin ${specifier}`);
    } else if (isBuiltin(specifier)) {
      // Builtins such as `fs/promises` are valid bare specifiers in ESM too.
    } else if (!builtinModules.includes(specifier)) {
      errors.push(`${name}: external package import is forbidden: ${specifier}`);
    }
  }
  imports.set(file, relativeImports);

  const syntax = spawnSync(process.execPath, ['--check', file], {
    cwd: root,
    encoding: 'utf8',
  });
  if (syntax.status !== 0) {
    errors.push(`${name}: syntax error\n${(syntax.stderr || syntax.stdout || '').trim()}`);
  }
}

// Relative import graph must be acyclic and stay inside lib/.
const visiting = new Set();
const visited = new Set();
function visit(file, trail = []) {
  if (visiting.has(file)) {
    const cycle = trail.slice(trail.indexOf(file)).concat(file).map(moduleName).join(' -> ');
    errors.push(`import cycle: ${cycle}`);
    return;
  }
  if (visited.has(file)) return;
  visiting.add(file);
  for (const target of imports.get(file) || []) visit(target, trail.concat(file));
  visiting.delete(file);
  visited.add(file);
}
for (const file of libFiles) visit(file);

// checkpoints.js deliberately stays independent of the rest of the modules:
// restore safety must remain auditable in one file and usable in isolation.
const checkpointFile = resolve(libRoot, 'checkpoints.js');
if (!libSet.has(checkpointFile)) {
  errors.push('lib/checkpoints.js is missing');
} else if ((imports.get(checkpointFile) || []).length > 0) {
  errors.push('lib/checkpoints.js must not import other lib modules');
}

if (exactRoutes !== EXPECTED_EXACT_ROUTES) {
  errors.push(`expected ${EXPECTED_EXACT_ROUTES} exact routes, found ${exactRoutes}`);
}

let api;
try {
  api = await import(pathToFileURL(resolve(libRoot, 'index.js')).href);
} catch (error) {
  errors.push(`cannot import lib/index.js: ${error?.message || error}`);
}

if (api) {
  const named = Object.keys(api).sort();
  if (JSON.stringify(named) !== JSON.stringify(EXPECTED_NAMED_EXPORTS)) {
    errors.push(`named exports changed: expected ${JSON.stringify(EXPECTED_NAMED_EXPORTS)}, got ${JSON.stringify(named)}`);
  }
  const internals = api.internals && typeof api.internals === 'object'
    ? Object.keys(api.internals).sort()
    : [];
  if (JSON.stringify(internals) !== JSON.stringify(EXPECTED_INTERNALS)) {
    errors.push(`internals changed: expected ${JSON.stringify(EXPECTED_INTERNALS)}, got ${JSON.stringify(internals)}`);
  }
}

// The browser client is one classic script assembled from closure fragments:
// fragments must stay module-free, and obsolete renderers must not reappear.
const clientRoot = resolve(root, 'src', 'client');
if (!existsSync(clientRoot) || !statSync(clientRoot).isDirectory()) {
  errors.push('src/client directory is missing');
} else {
  const clientFiles = walk(clientRoot);
  for (const file of clientFiles) {
    const name = moduleName(file);
    const source = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    if (/(?:^|\n)\s*(?:import|export)\s/.test(source)) {
      errors.push(`${name}: client fragments must not use import/export`);
    }
    if (/\brequire\s*\(/.test(source)) {
      errors.push(`${name}: client fragments must not call require()`);
    }
  }
  for (const obsolete of ['11-settings-card.js', '12-plugin-row.js', '13-sync-card.js']) {
    if (clientFiles.some((file) => file.endsWith(obsolete))) {
      errors.push(`src/client/${obsolete}: obsolete renderer must stay removed`);
    }
  }
}

if (errors.length) {
  console.error('architecture-check: FAIL');
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

const largest = libFiles
  .map((file) => ({ name: moduleName(file), lines: lineCount(readFileSync(file, 'utf8')) }))
  .sort((a, b) => b.lines - a.lines)
  .slice(0, 5)
  .map(({ name, lines }) => `${name} (${lines})`)
  .join(', ');
console.log(`architecture-check: PASS (${libFiles.length} backend modules, ${exactRoutes} exact routes, acyclic imports)`);
console.log(`largest backend files: ${largest}`);
