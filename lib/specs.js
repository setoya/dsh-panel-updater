import { join } from 'node:path';
import { safeSpec } from './checkpoints.js';
import { repositoryUrl, aliasTarget, aliasInstallSpec } from './manifests.js';

export function sourceKind(spec) {
  const value = String(spec ?? '');
  if (/^(file|link):/i.test(value)) return 'local';
  if (/^(git\+|git:|https?:\/\/[^\s]*\.git|git@)/i.test(value)) return 'git';
  return 'registry';
}

export function validRemoteGitSpec(value) {
  if (/^git@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?:[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(value)) return true;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (!parsed.hostname || parsed.pathname === '/' || parsed.pathname.includes('//')) return false;
  if (parsed.protocol === 'git+https:') return !parsed.username && !parsed.password;
  if (parsed.protocol === 'git+ssh:') {
    return !parsed.password && (!parsed.username || parsed.username === 'git');
  }
  return false;
}

export function validHttpsArchive(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    Boolean(parsed.hostname) &&
    !parsed.username &&
    !parsed.password &&
    !parsed.pathname.includes('//') &&
    /\.(?:tgz|tar\.gz|git)$/i.test(parsed.pathname)
  );
}

/** Whether a snapshot spec may be installed on this machine. */
export function installableSpec(spec) {
  const value = String(spec ?? '').trim();
  if (!value || value.length > 2048 || /\s/.test(value)) return false;
  // safeSpec keeps the address-like `git@` SSH username but strips real
  // userinfo and query/fragment tokens. Any change means the spec carried
  // something we must not copy to another machine, so reject it.
  if (safeSpec(value) !== value) return false;
  if (/^(file|link):/i.test(value)) return false;
  if (/^[\\/~]/.test(value)) return false;
  const pkg = String.raw`(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*`;
  const version = String.raw`[0-9A-Za-z*^~<>=|.+_-]+`;
  const plain = new RegExp(String.raw`^${pkg}(?:@${version})?$`, 'i');
  const npm = new RegExp(String.raw`^npm:${pkg}(?:@${version})?$`, 'i');
  const alias = new RegExp(String.raw`^${pkg}@npm:${pkg}(?:@${version})?$`, 'i');
  if (plain.test(value) || npm.test(value) || alias.test(value)) return true;
  if (/^(?:git\+(?:https|ssh):\/\/|git@)/i.test(value)) return validRemoteGitSpec(value);
  // Portable imports are HTTPS-only. Plain HTTP archives and git remotes can
  // be swapped in transit before the installer ever sees them.
  return /^https:\/\//i.test(value) && validHttpsArchive(value);
}

export function registryTargetName(spec) {
  let value = String(spec ?? '');
  value = value.replace(/^npm:/i, '');
  const slash = value.startsWith('@') ? value.indexOf('/') : -1;
  const at = value.lastIndexOf('@');
  if (at > slash) value = value.slice(0, at);
  return value;
}

/** Build the exact install spec for a snapshot entry, preserving npm aliases. */
export function portableInstallSpec(name, remote, fallback = '') {
  const candidate = String(remote && remote.spec ? remote.spec : fallback ?? '').trim();
  if (!name || !installableSpec(candidate)) return null;
  if (/^(?:git\+|git:|https?:\/\/|git@)/i.test(candidate)) return candidate;
  const aliasAt = candidate.indexOf('@npm:');
  const targetSpec = aliasAt > 0 ? `npm:${candidate.slice(aliasAt + 5)}` : candidate;
  if (registryTargetName(targetSpec) === name) return targetSpec;
  const normalizedTarget = /^npm:/i.test(targetSpec) ? targetSpec : `npm:${targetSpec}`;
  return `${name}@${normalizedTarget}`;
}

/**
 * Find a spec another device could actually install this plugin from.
 *
 * A local `file:` install is not portable, but the plugin usually still has a
 * source: a market entry that names an installable spec, or a public repository.
 * Only when neither exists is the plugin genuinely manual.
 */
export function resolveRemoteSpec(bundle, listed, manifest) {
  const raw = String(bundle.source ?? '');
  const safe = safeSpec(raw);
  const local = /^(file|link):/i.test(raw);
  if (!local) {
    if (/^(git\+|git:|https?:\/\/[^\s]*\.git|git@)/i.test(raw)) {
      return { spec: safe, kind: 'git', from: 'source' };
    }
    return { spec: safe || `${bundle.name}@${bundle.version}`, kind: 'registry', from: 'source' };
  }
  if (listed && listed.installSpec && installableSpec(listed.installSpec)) {
    return { spec: listed.installSpec, kind: 'registry', from: 'market' };
  }
  const repo = repositoryUrl(manifest && manifest.repository) ?? repositoryUrl(listed && listed.repository);
  if (repo) return { spec: `git+${repo}.git`, kind: 'git', from: 'repository' };
  if (listed && listed.version) {
    return { spec: `${bundle.name}@${listed.version}`, kind: 'registry', from: 'market-version' };
  }
  return null;
}

/**
 * Whether a plugin can run on the requesting device.
 * The package declares this through `dsh.compatibility.profiles` and the client
 * platform; a package that declares nothing is allowed but flagged as unknown.
 * Snapshots carry this metadata so a device can judge a plugin it has not
 * installed yet.
 */
export function platformSupport(meta, device) {
  const profiles = Array.isArray(meta?.profiles) ? meta.profiles : null;
  const clientPlatform = typeof meta?.client === 'string' ? meta.client : null;
  if (!profiles && !clientPlatform) return { compatible: true, reason: 'undeclared' };
  if (device === 'mobile') {
    if (profiles && profiles.length > 0 && !profiles.includes('web')) {
      return { compatible: false, reason: `desktop-only (${profiles.join('/')})` };
    }
    if (clientPlatform === 'desktop') {
      return { compatible: false, reason: 'desktop client only' };
    }
  }
  return { compatible: true, reason: profiles ? profiles.join('/') : clientPlatform };
}

/** Extract the platform metadata a snapshot stores for one package. */
export function platformMeta(manifest) {
  const dsh = manifest && manifest.dsh ? manifest.dsh : {};
  return {
    profiles: Array.isArray(dsh.compatibility && dsh.compatibility.profiles)
      ? dsh.compatibility.profiles
      : null,
    client: dsh.client && typeof dsh.client.platform === 'string' ? dsh.client.platform : null,
  };
}

export const NPM_ARCHIVE_HOSTS = new Set(['registry.npmjs.org', 'registry.npmmirror.com']);

export function npmArchiveSource(bundle) {
  const raw = String(bundle?.source ?? '');
  const name = String(bundle?.name ?? '');
  if (!raw || !name) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || !NPM_ARCHIVE_HOSTS.has(url.hostname.toLowerCase())) {
    return null;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const prefix = `/${name}/-/`;
  if (!pathname.startsWith(prefix)) return null;
  const filename = pathname.slice(prefix.length);
  const leaf = name.includes('/') ? name.split('/').pop() : name;
  if (!filename || filename.includes('/') || !filename.startsWith(`${leaf}-`) || !filename.endsWith('.tgz')) return null;
  return { name, url: safeSpec(raw) };
}

/**
 * The replacement spec for sources that `updateBundle` cannot move directly:
 * npm aliases need their alias rebuilt, while npm mirror archives need to be
 * replaced by an exact registry version.
 */
export function replacementInstallSpec(bundle, version) {
  const aliasSpec = aliasInstallSpec(bundle, version);
  if (aliasSpec) return aliasSpec;
  return npmArchiveSource(bundle) ? `${bundle.name}@${version}` : null;
}

/**
 * Whether an installed bundle can be moved to another published npm version.
 * Registry and npm-alias installs are resolved from npm; local links, Git
 * checkouts and downloaded release archives do not have a registry history.
 */
export function rollbackSourceInfo(bundle) {
  const name = String(bundle?.name ?? '');
  const source = String(bundle?.source ?? '');
  if (npmArchiveSource(bundle)) return { kind: 'registry', lookupName: name };
  if (!name || bundle?.update === 'git' || /^(file|link|workspace|portal|git):/i.test(source) || /^(https?:\/\/|github:)/i.test(source)) {
    return null;
  }
  const alias = aliasTarget(source);
  if (alias && alias.name && alias.name !== name) {
    return { kind: 'alias', lookupName: alias.name };
  }
  return { kind: 'registry', lookupName: name };
}
