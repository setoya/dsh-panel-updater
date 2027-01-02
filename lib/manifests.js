import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { safeSpec } from './checkpoints.js';
import { profileRoot } from './paths.js';
import { parseVersion } from './semver.js';

export function profileNodeModulesRoots() {
  const roots = [];
  const push = (value) => {
    if (typeof value === 'string' && value && !roots.includes(value)) roots.push(value);
  };
  if (process.env.DSH_PROFILE_DIR) push(join(process.env.DSH_PROFILE_DIR, 'node_modules'));
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const profile = process.env.DSH_PROFILE;
  if (profile) push(join(home, 'profiles', profile, 'node_modules'));
  push(join(home, 'profiles', 'desktop', 'node_modules'));
  push(join(home, 'profiles', 'web', 'node_modules'));
  return roots;
}

export const manifestCache = new Map();

/**
 * Versions already refused by the Host as unusable (for example a release that
 * requires a newer DSH). Retrying them every cycle cannot succeed, so the pair
 * is remembered and later cycles skip it without touching the installer.
 */
export const blockedVersions = new Map();

/** Read one installed package manifest; `null` when it cannot be read. */
export function readManifest(name) {
  if (manifestCache.has(name)) return manifestCache.get(name);
  let manifest = null;
  if (typeof name === 'string' && name && !name.includes('..')) {
    for (const root of profileNodeModulesRoots()) {
      try {
        manifest = JSON.parse(readFileSync(join(root, name, 'package.json'), 'utf8'));
        break;
      } catch {
        manifest = null;
      }
    }
  }
  manifestCache.set(name, manifest);
  return manifest;
}

/** Turn a `repository` field of any common shape into an openable https URL. */
export function repositoryUrl(raw) {
  const value = typeof raw === 'string' ? raw : raw?.url;
  if (typeof value !== 'string' || !value.trim()) return null;
  let url = value.trim().replace(/^git\+/, '');
  const shorthand = /^(github|gitlab|bitbucket):(.+)$/i.exec(url);
  if (shorthand) {
    const host = shorthand[1].toLowerCase();
    url = `https://${host}.com/${shorthand[2]}`;
  }
  if (/^git:\/\//i.test(url)) url = `https://${url.slice(6)}`;
  if (/^ssh:\/\/git@/i.test(url)) url = `https://${url.replace(/^ssh:\/\/git@/i, '')}`;
  if (/^git@[^:]+:/i.test(url)) url = `https://${url.slice(4).replace(':', '/')}`;
  url = url.replace(/\.git$/, '').replace(/\/+$/, '');
  const clean = safeSpec(url);
  return /^https?:\/\//i.test(clean) ? clean : null;
}

/** The public package page, used when a package names no home of its own. */
export function packagePage(name) {
  return `https://www.npmjs.com/package/${name}`;
}

/**
 * Split an npm alias spec into the package that is actually published.
 * pnpm records it as `<alias>@npm:<real-name>@<version>`, and a hand-written
 * `npm:<real-name>@<version>` means the same thing, so both shapes are read.
 */
export function aliasTarget(spec) {
  const raw = String(spec ?? '');
  const marker = raw.indexOf('npm:');
  if (marker < 0) return null;
  const rest = raw.slice(marker + 4);
  if (!rest) return null;
  const at = rest.lastIndexOf('@');
  if (at <= 0) return { name: rest, version: null };
  return { name: rest.slice(0, at), version: rest.slice(at + 1) };
}

/**
 * Install spec for a newer version of an npm-alias bundle (`name: npm:@scope/real`),
 * or null when the bundle is not an alias. `updateBundle(name, version)` would look
 * the local alias name up in the registry and fail, so the alias form is rebuilt.
 */
export function aliasInstallSpec(bundle, version) {
  const alias = aliasTarget(bundle.source);
  if (!alias || !alias.name || alias.name === bundle.name) return null;
  return `${bundle.name}@npm:${alias.name}@${version}`;
}

/**
 * Normalize a release tag into a strict three-part version string, or null.
 * `v1.2.3`, `1.2` and `1` are accepted; anything unparseable is rejected so
 * it can never be settled as an installed version or compared into a
 * "current" verdict.
 */
export function versionFromTag(tag) {
  const raw = String(tag ?? '').trim().replace(/^v(?=\d)/i, '');
  if (!raw) return null;
  const parts = raw.split('.');
  if (parts.length > 3) return null;
  if (!parts.every((part) => /^\d+$/.test(part))) return null;
  const normalized = [parts[0], parts[1] ?? '0', parts[2] ?? '0'].join('.');
  return parseVersion(normalized) ? normalized : null;
}

/** A `file:` tarball archive — the only local install the release updater may replace. */
export function isArchiveSpec(spec) {
  return /^file:.*\.(?:tgz|tar\.gz)(?:$|[?#])/i.test(String(spec ?? ''));
}

/**
 * Resolve where a plugin row should point.
 * `intro` prefers the package's own homepage, then its repository, then the
 * package page; `source` is the install origin (registry page, Git URL, or the
 * local path a `file:` / `link:` install points at) so the row can explain itself.
 */
export function buildLinks(bundle, listed) {
  const manifest = readManifest(bundle.name) ?? {};
  const repo =
    repositoryUrl(manifest.repository) ??
    repositoryUrl(listed?.repository) ??
    null;
  const declaredHome = typeof manifest.homepage === 'string' ? manifest.homepage.trim() : '';
  const cleanHome = safeSpec(declaredHome);
  const home = /^https?:\/\//i.test(cleanHome) ? cleanHome : null;
  const raw = String(bundle.source ?? '');
  // An npm alias is published under another name; point the reader there.
  const alias = aliasTarget(raw);
  const publishedName = alias && alias.name ? alias.name : bundle.name;
  let source = null;
  let sourceText = raw;
  // `link:` is pnpm's live link to a local directory; `file:` may point at a
  // directory or a packed tarball. Both are local installs, not npm packages.
  const local = /^(file|link):/i.test(raw);
  if (local) {
    source = null;
    sourceText = raw.replace(/^(file|link):(\/\/)?/i, '');
  } else if (/^https?:\/\//i.test(raw)) {
    source = safeSpec(raw);
  } else if (bundle.update === 'git' || /^git(\+|@|:)|\.git$/i.test(raw)) {
    source = repositoryUrl(raw) ?? repo;
  } else {
    source = packagePage(publishedName);
  }
  return {
    // A private local package such as `@local/...` has no npm page. Never send
    // its introduction link to a registry URL that does not exist.
    intro: home ?? repo ?? (local ? null : packagePage(publishedName)),
    repository: repo,
    source,
    // Only a local install has a path to reveal in the file manager. Registry
    // and Git specs are not paths, even though they are useful as diagnostics.
    sourceText: local ? sourceText || null : null,
    local,
    // Every installed plugin has a local directory, including registry and Git
    // installs. The panel offers this for the file-manager button; revealRoots
    // already allows the profile directory and each live local link target.
    localPath: local
      ? sourceText || null
      : bundle.availability === 'profile' && bundle.name
        ? join(profileRoot(), 'node_modules', ...String(bundle.name).split('/').filter(Boolean))
        : null,
    alias: publishedName !== bundle.name ? publishedName : null,
  };
}

/**
 * When this profile last installed the package, read from the directory the
 * package occupies. It is an approximation (pnpm rewrites the link on install),
 * but it is the only timestamp a profile reliably carries.
 */
export function installedMoment(name) {
  const parts = String(name ?? '').split('/').filter(Boolean);
  if (parts.length === 0) return null;
  try {
    return statSync(join(profileRoot(), 'node_modules', ...parts)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * The running Harness version, read from the installed package. A plugin release
 * refused for "needs a newer Host" must be retried once the Host actually moves.
 * Prefer the profile's active runtime version, then fall back to the installed
 * package for older hosts that do not expose profileContext.
 */
export function harnessVersion(ctx) {
  // DSH exposes the exact running version to profiles without relying on an
  // environment variable that may belong only to shell tools.
  try {
    const runtime = ctx && typeof ctx.get === 'function' ? ctx.get('profileContext')?.runtimeVersion : null;
    if (typeof runtime === 'string' && runtime.trim()) return runtime.trim();
  } catch {
    /* Fall through to the installed manifest. */
  }
  const dir = process.env.DSH_INSTALL_DIR;
  if (!dir) return null;
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

/**
 * Describe the Host interfaces this process actually exposes. DSH evolves
 * between releases, so the panel checks capabilities instead of assuming that
 * an older or newer pluginManager has every method this release knows about.
 * Method names are reported, never function objects or service internals.
 */
export const MANAGER_METHODS = [
  'listBundles',
  'listPlugins',
  'listVersions',
  'updateBundle',
  'installBundle',
  'removeBundle',
  'setBundleEnabled',
  'setPluginEnabled',
];
export const MARKET_METHODS = ['listIndexes', 'setIndexes', 'search'];

export function probeCapabilities(ctx) {
  const inspect = (serviceName, methods) => {
    let service;
    try {
      service = typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined;
    } catch {
      service = undefined;
    }
    const present = {};
    for (const method of methods) {
      present[method] = Boolean(service && typeof service[method] === 'function');
    }
    return {
      available: Boolean(service),
      methods: present,
      missing: methods.filter((method) => !present[method]),
    };
  };
  return {
    dsh: harnessVersion(ctx),
    pluginManager: inspect('pluginManager', MANAGER_METHODS),
    pluginMarket: inspect('pluginMarket', MARKET_METHODS),
    deepseekAccount: inspect('deepseekAccount', []),
  };
}

// ------------------------------------------------------- GitHub releases --
//
// A plugin installed from a local tarball or a git working tree has no registry
// to ask, but its own package.json still names a repository. Many of those
// repositories publish releases, so the updater can follow the release tag and
// fetch the published tarball instead of showing "no source to pull".


export function githubRepoOf(manifest) {
  const repo = manifest && manifest.repository;
  const raw =
    typeof repo === 'string' ? repo : repo && typeof repo.url === 'string' ? repo.url : '';
  const match = String(raw).match(/github\.com[:/]+([^/]+)\/([^/#]+?)(?:\.git)?(?:#.*)?$/i);
  if (!match) return null;
  const owner = match[1];
  const name = match[2].replace(/\.git$/i, '');
  // Owner and repository become path segments of an API URL: reject anything that
  // is not a plain GitHub name instead of letting it alter that URL.
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) return null;
  return { owner, repo: name };
}
