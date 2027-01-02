import { readdirSync, readFileSync, writeFileSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { messageOf } from './util.js';
import { profileRoot, releaseDownloadDir } from './paths.js';
import { versionFromTag } from './manifests.js';

export async function latestGithubReleaseFromPage(owner, repo) {
  const headers = { 'user-agent': 'dsh-panel-updater' };
  const latest = await fetch(`https://github.com/${owner}/${repo}/releases/latest`, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  const location = latest.headers.get('location') ?? '';
  const match = location.match(/\/releases\/tag\/([^/?#]+)/);
  if (!match) {
    // A repository with no releases redirects to /releases rather than a tag.
    if (latest.status === 302 || latest.status === 404) return { tag: null, assets: [] };
    throw new Error(`HTTP ${latest.status}`);
  }
  const rawTag = decodeURIComponent(match[1]);
  // A tag that is not a SemVer version (for example "nightly") is not an
  // installable release for this updater; keep it out of the version flow.
  const tag = versionFromTag(rawTag);
  if (!tag) return { tag: null, assets: [] };
  const assetsResponse = await fetch(
    `https://github.com/${owner}/${repo}/releases/expanded_assets/${encodeURIComponent(rawTag)}`,
    { headers, signal: AbortSignal.timeout(15000) },
  );
  if (!assetsResponse.ok) return { tag, assets: [] };
  const html = await assetsResponse.text();
  const assets = [];
  const pattern = /href="([^"]*\/releases\/download\/[^"]+)"/g;
  let found;
  while ((found = pattern.exec(html)) !== null) {
    const href = decodeURIComponent(found[1]);
    const name = href.split('/').pop()?.split('?')[0] ?? '';
    if (!name || !/\.(tgz|tar\.gz)$/i.test(name)) continue;
    const url = href.startsWith('http') ? href : `https://github.com${href}`;
    assets.push({ name, url, size: 0 });
  }
  return { tag, assets };
}

/** Latest release of one repository; cached because the anonymous API is rate-limited. */
export const githubReleaseCache = new Map();
export async function latestGithubRelease(owner, repo) {
  const key = `${owner}/${repo}`;
  if (githubReleaseCache.size >= 64) {
    const now = Date.now();
    for (const [cachedKey, value] of githubReleaseCache) {
      if (!value || now >= value.until) githubReleaseCache.delete(cachedKey);
    }
  }
  const cached = githubReleaseCache.get(key);
  if (cached && Date.now() < cached.until) return cached;
  const entry = { at: Date.now(), until: Date.now() + 10 * 60 * 1000, tag: null, assets: [], error: null, status: 0 };
  try {
    let response = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, {
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-panel-updater' },
          // A hung connection must not stall the whole check cycle.
          signal: AbortSignal.timeout(15000),
        });
        break;
      } catch (error) {
        if (attempt === 1) throw error;
        // A transient DNS/TLS hiccup should not turn into a warning row.
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
    }
    entry.status = response.status;
    if (response.status === 404) {
      // No releases published: a normal state, not a failure worth a warning.
      entry.until = Date.now() + 30 * 60 * 1000;
    } else if (response.status === 403 || response.status === 429) {
      // Anonymous API quota (60 requests an hour per address). The public release
      // page is not part of that quota, so read the tag and assets from it before
      // giving up on this repository.
      try {
        const page = await latestGithubReleaseFromPage(owner, repo);
        if (page.tag) {
          entry.tag = page.tag;
          entry.assets = page.assets;
          entry.status = 200;
        } else if (page.noRelease) {
          entry.status = 404;
          entry.until = Date.now() + 30 * 60 * 1000;
        } else {
          // The page answered but carried no valid SemVer tag: not updatable,
          // not a network failure. Cache it like "no release".
          entry.status = 404;
          entry.until = Date.now() + 30 * 60 * 1000;
        }
      } catch (error) {
        const reset = Number(response.headers.get('x-ratelimit-reset'));
        entry.until =
          Number.isFinite(reset) && reset > 0
            ? Math.max(Date.now() + 60 * 1000, reset * 1000 + 5000)
            : Date.now() + 10 * 60 * 1000;
        entry.error = messageOf(error);
      }
    } else if (!response.ok) {
      entry.error = `HTTP ${response.status}`;
    } else {
      const data = await response.json();
      const tag = versionFromTag(data.tag_name);
      if (tag) entry.tag = tag;
      if (Array.isArray(data.assets)) {
        entry.assets = data.assets
          .map((asset) => ({
            name: String(asset.name ?? ''),
            url: String(asset.browser_download_url ?? ''),
            apiUrl: String(asset.url ?? ''),
            size: Number(asset.size) || 0,
          }))
          .filter((asset) => asset.url);
      }
    }
  } catch (error) {
    entry.error = messageOf(error);
  }
  githubReleaseCache.set(key, entry);
  return entry;
}

/** Latest published version of one npm name straight from the registry; cached. */
export const npmLatestCache = new Map();
export async function npmLatestVersion(name) {
  const key = String(name ?? '');
  if (npmLatestCache.size >= 64) {
    const now = Date.now();
    for (const [cachedKey, value] of npmLatestCache) {
      if (!value || now - value.at >= 10 * 60 * 1000) npmLatestCache.delete(cachedKey);
    }
  }
  const cached = npmLatestCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached;
  const entry = { at: Date.now(), version: null, error: null };
  try {
    const slug = key.startsWith('@') ? key.replace('/', '%2F') : key;
    const response = await fetch(`https://registry.npmjs.org/${slug}/latest`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (response.status !== 404 && !response.ok) {
      entry.error = `HTTP ${response.status}`;
    } else if (response.ok) {
      const data = await response.json();
      const version = typeof data?.version === 'string' ? data.version : '';
      if (version) entry.version = version;
    }
  } catch (error) {
    entry.error = messageOf(error);
  }
  npmLatestCache.set(key, entry);
  return entry;
}

/** Release downloads must stay on GitHub over https — never fetch an arbitrary URL. */
export function trustedReleaseUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'github.com' || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

/**
 * Follow GitHub's asset redirects one hop at a time. `redirect: 'follow'` only
 * checked the final URL after the request had already been sent elsewhere.
 */
export async function fetchTrustedRelease(url, fetchImpl = fetch, options = {}) {
  let currentUrl = String(url ?? '');
  const headers = options.headers && typeof options.headers === 'object' ? options.headers : {};
  const apiAsset = options.apiAsset && typeof options.apiAsset === 'object' ? options.apiAsset : null;
  for (let hop = 0; hop <= 5; hop += 1) {
    const allowed =
      trustedReleaseUrl(currentUrl) ||
      (hop === 0 && apiAsset && trustedGithubAssetApiUrl(currentUrl, apiAsset.owner, apiAsset.repo));
    if (!allowed) {
      throw new Error('release download was redirected away from GitHub');
    }
    const response = await fetchImpl(currentUrl, {
      headers: { 'user-agent': 'dsh-panel-updater', ...headers },
      signal: AbortSignal.timeout(60000),
      redirect: 'manual',
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) throw new Error('release download redirect has no target');
    currentUrl = new URL(location, currentUrl).href;
    await response.body?.cancel().catch(() => {});
    if (hop === 5) throw new Error('release download redirected too many times');
  }
  throw new Error('release download redirected too many times');
}

/**
 * REST asset endpoints are allowed for the first request only when they belong
 * to the exact repository being updated. This lets the updater use GitHub's
 * asset API (which can reach release-assets.githubusercontent.com) without
 * trusting a URL supplied by a repository manifest or release metadata.
 */
export function trustedGithubAssetApiUrl(url, owner, repo) {
  if (!/^[A-Za-z0-9_.-]+$/.test(String(owner ?? '')) || !/^[A-Za-z0-9_.-]+$/.test(String(repo ?? ''))) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname.toLowerCase() !== 'api.github.com') return false;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    const match = parsed.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/releases\/assets\/(\d+)$/);
    return Boolean(match && match[1] === owner && match[2] === repo);
  } catch {
    return false;
  }
}

export function releaseResponseTooLarge(response) {
  const declared = Number(response.headers?.get?.('content-length') || 0);
  return Number.isFinite(declared) && declared > MAX_RELEASE_BYTES;
}

export async function readReleaseResponse(response) {
  if (releaseResponseTooLarge(response)) throw new Error('release asset is too large');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_RELEASE_BYTES) throw new Error('release asset is too large');
  return bytes;
}

/**
 * Download one GitHub release asset. The REST asset endpoint is tried first:
 * it redirects to GitHub's asset CDN and works when github.com is unreachable.
 * If that endpoint fails, fall back to the public browser download URL.
 */
export async function fetchGithubReleaseAsset(asset, owner, repo, fetchImpl = fetch) {
  const errors = [];
  const apiUrl = String(asset?.apiUrl ?? '');
  if (trustedGithubAssetApiUrl(apiUrl, owner, repo)) {
    try {
      const response = await fetchTrustedRelease(apiUrl, fetchImpl, {
        headers: { accept: 'application/octet-stream' },
        apiAsset: { owner, repo },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const type = String(response.headers?.get?.('content-type') ?? '').toLowerCase();
      if (type.includes('application/json')) throw new Error('GitHub returned JSON instead of the package');
      if (response.url && !trustedGithubAssetApiUrl(response.url, owner, repo) && !trustedReleaseUrl(response.url)) {
        throw new Error('release download was redirected away from GitHub');
      }
      return { bytes: await readReleaseResponse(response), via: 'asset-api' };
    } catch (error) {
      errors.push(`api.github.com: ${messageOf(error)}`);
    }
  }
  try {
    if (!trustedReleaseUrl(asset?.url)) throw new Error('release asset URL is not hosted by GitHub');
    const response = await fetchTrustedRelease(asset.url, fetchImpl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (response.url && !trustedReleaseUrl(response.url)) {
      throw new Error('release download was redirected away from GitHub');
    }
    return { bytes: await readReleaseResponse(response), via: 'release-page' };
  } catch (error) {
    errors.push(`github.com: ${messageOf(error)}`);
  }
  throw new Error(errors.length ? `release asset download failed (${errors.join('; ')})` : 'release asset URL is not hosted by GitHub');
}

const RELEASE_SUFFIXES = /\.(?:tgz|tar\.gz)$/i;
const PLATFORM_SUFFIX_TOKEN =
  /^(?:linux|win|win32|win64|windows|darwin|mac|macos|osx|unix|freebsd|openbsd|netbsd|android|ios|x64|x86|x86_64|amd64|ia32|i386|i686|arm|arm64|aarch64|armv7l?|ppc64le?|s390x|riscv64|universal|musl|glibc|gnu|node|npm|web|browser|cli|server|standalone|portable)$/i;
const PRERELEASE_SUFFIX =
  /^[-_.](?:alpha|beta|rc|pre|preview|dev|nightly|canary|next|snapshot|insiders?|test)(?:[-_.]|$)/i;

function releaseStem(name) {
  return String(name ?? '').replace(RELEASE_SUFFIXES, '');
}

/**
 * Does the release asset name carry exactly this version token? The token
 * must not be part of a longer number (1.2.6 must not match 1.2.60 or
 * 11.2.6), while a `v` prefix and platform/platform-extension suffixes are
 * still accepted. Anything after the version that is not a known platform
 * token (notably a prerelease marker) is not this release and does not match.
 */
function assetMatchesVersion(name, version) {
  if (!version) return false;
  const stem = releaseStem(name);
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|[^0-9A-Za-z.])v?${escaped}(?=$|[^0-9A-Za-z.]|\\.(?![0-9]))`, 'i');
  const found = pattern.exec(stem);
  if (!found) return false;
  const end = found.index + found[0].length;
  const rest = stem.slice(end);
  if (!rest) return true;
  if (rest.startsWith('+')) return /^\+[0-9A-Za-z.-]+$/.test(rest);
  if (!/^[-_.]/.test(rest)) return false;
  if (PRERELEASE_SUFFIX.test(rest)) return false;
  const tokens = rest
    .slice(1)
    .replace(/x86_64/gi, 'x64')
    .split(/[-_.]+/)
    .filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => PLATFORM_SUFFIX_TOKEN.test(token));
}

function hasVersionToken(name) {
  // Any digit in an otherwise-unmatched archive name is treated as a possible
  // version marker. Legacy fallback is only safe for a single plainly
  // unversioned tarball; guessing around "updater-2.tgz" could install the
  // wrong release for a v3 tag.
  return /\d/.test(releaseStem(name));
}

/**
 * Pick the one tarball belonging to this release. Any package/platform/version
 * ambiguity returns null so the caller refuses with a clear error instead of
 * downloading the wrong archive.
 */
export function pickReleaseAsset(assets, tag) {
  const tarballs = (Array.isArray(assets) ? assets : []).filter(
    (asset) => asset && RELEASE_SUFFIXES.test(String(asset.name ?? '')) && trustedReleaseUrl(asset.url),
  );
  if (tarballs.length === 0) return null;
  const version = versionFromTag(tag);
  if (!version) return null;
  const matching = tarballs.filter((asset) => assetMatchesVersion(asset.name, version));
  if (matching.length === 1) return matching[0];
  if (matching.length > 1) return null;
  // Legacy releases may not put the version in the file name. That is only
  // safe when there is exactly one tarball and its name carries no version
  // token at all (a different/no parseable version must not be downloaded).
  if (tarballs.some((asset) => hasVersionToken(asset.name))) return null;
  return tarballs.length === 1 ? tarballs[0] : null;
}

/** Refuse an absurdly large release asset before downloading it into the temp dir. */
export const MAX_RELEASE_BYTES = 80 * 1024 * 1024;

/**
 * One package-manager mutation at a time, across every entry point in this Host
 * module: manual actions, bulk upgrades, sync imports and background auto-updates.
 * Two installs running together can corrupt the profile's lockfile.
 */

export function safePathPart(value) {
  return String(value ?? '').replace(/[^a-z0-9._-]/gi, '_');
}

/**
 * Fetch a published GitHub release tarball into the updater's own download
 * directory and hand it to the plugin manager. Shared by background updates,
 * single upgrades and bulk upgrades so limits and failure handling stay equal.
 * The caller must own the package lock while this runs.
 * @returns the release tag and the raw plugin-manager result.
 */
export async function installGithubRelease(manager, name, owner, repo, known = null) {
  const latest = known ?? (await latestGithubRelease(owner, repo));
  if (!latest.tag) throw new Error(latest.error || 'no GitHub release found');
  const version = versionFromTag(latest.tag);
  if (!version) throw new Error(`release tag ${latest.tag} is not a supported version`);
  const asset = pickReleaseAsset(latest.assets, latest.tag);
  if (!asset) {
    throw new Error(`release ${latest.tag} has no unique .tgz asset for version ${version}`);
  }
  if (Number(asset.size) > MAX_RELEASE_BYTES) {
    throw new Error(`release asset is too large (${asset.size} bytes)`);
  }
  const file = join(
    releaseDownloadDir(),
    `dsh-updater-${safePathPart(name)}-${safePathPart(latest.tag)}.tgz`,
  );
  const { bytes } = await fetchGithubReleaseAsset(asset, owner, repo);
  writeFileSync(file, bytes);
  let done;
  try {
    done = await manager.installBundle(`file:${file}`);
  } finally {
    try {
      pruneReleaseDownloads(file);
    } catch {
      /* cleanup must never turn a successful install into a failure */
    }
  }
  return { tag: latest.tag, done };
}

export const MAX_RELEASE_DOWNLOAD_FILES = 8;
export const MAX_RELEASE_DOWNLOAD_BYTES = MAX_RELEASE_BYTES * 4;
export const MAX_RELEASE_DOWNLOAD_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const CHECKPOINT_DIR = 'dsh-updater-checkpoints';

export function releaseDownloadName(spec) {
  const text = String(spec ?? '');
  if (!/^file:/i.test(text)) return null;
  const leaf = text.replace(/[?#].*$/, '').split(/[\\/]/).pop();
  return leaf && /^dsh-updater-.*\.tgz$/i.test(leaf) ? leaf : null;
}

/**
 * Drop stale download copies while preserving every archive still referenced
 * by the profile or a live restore point. Deleting a referenced file would
 * break a later package-manager install; retention here is best-effort only.
 */
export function pruneReleaseDownloads(keepFile = null) {
  const dir = releaseDownloadDir();
  const protectedNames = new Set();
  if (keepFile) {
    const keep = String(keepFile).split(/[\\/]/).pop();
    if (keep) protectedNames.add(keep);
  }
  const addSpec = (spec) => {
    const name = releaseDownloadName(spec);
    if (name) protectedNames.add(name);
  };
  try {
    const manifest = JSON.parse(readFileSync(join(profileRoot(), 'package.json'), 'utf8'));
    for (const section of [manifest?.dependencies, manifest?.optionalDependencies, manifest?.devDependencies]) {
      if (!section || typeof section !== 'object') continue;
      for (const spec of Object.values(section)) addSpec(spec);
    }
  } catch {
    /* a missing or malformed profile manifest must not block cleanup */
  }
  try {
    const root = join(profileRoot(), CHECKPOINT_DIR);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const meta = JSON.parse(readFileSync(join(root, entry.name, 'checkpoint.json'), 'utf8'));
        addSpec(meta?.sourceSpec);
      } catch {
        /* ignore partial checkpoints */
      }
    }
  } catch {
    /* no checkpoint directory yet */
  }
  let entries = [];
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^dsh-updater-.*\.tgz$/i.test(entry.name)) continue;
      const info = statSync(join(dir, entry.name), { throwIfNoEntry: false });
      if (info?.isFile()) entries.push({ name: entry.name, size: info.size, mtimeMs: info.mtimeMs, removed: false });
    }
  } catch {
    return [];
  }
  const now = Date.now();
  for (const entry of entries) {
    if (protectedNames.has(entry.name)) continue;
    if (now - entry.mtimeMs <= MAX_RELEASE_DOWNLOAD_AGE_MS) continue;
    try {
      unlinkSync(join(dir, entry.name));
      entry.removed = true;
    } catch {
      /* keep going; another entry may still be removable */
    }
  }
  entries = entries.filter((entry) => !entry.removed);
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let count = entries.length;
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  for (const entry of entries) {
    if (count <= MAX_RELEASE_DOWNLOAD_FILES && total <= MAX_RELEASE_DOWNLOAD_BYTES) break;
    if (protectedNames.has(entry.name)) continue;
    try {
      unlinkSync(join(dir, entry.name));
      entry.removed = true;
      count -= 1;
      total -= entry.size;
    } catch {
      /* leave it for a later attempt */
    }
  }
  return entries.filter((entry) => !entry.removed).map((entry) => entry.name);
}
